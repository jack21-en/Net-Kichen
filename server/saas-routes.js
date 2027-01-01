import { parseCookies, SESSION_TTL_MS } from './auth.js';
import { SAAS_SESSION_COOKIE } from './saas-db.js';
import { listPaymentProviders, getPaymentAdapter } from './payments/index.js';
import { persistImageInput } from './uploads.js';

function buildSaasCookie(token, maxAgeSec, req) {
  const parts = [
    `${SAAS_SESSION_COOKIE}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSec}`
  ];
  const isSecure =
    process.env.COOKIE_SECURE === 'true' ||
    (process.env.COOKIE_SECURE !== 'false' &&
      String(req?.headers?.['x-forwarded-proto'] || '').split(',')[0].trim() === 'https');
  if (isSecure) parts.push('Secure');
  return parts.join('; ');
}

function extractSaasToken(req) {
  const auth = req.headers.authorization;
  if (auth && /^Bearer\s+/i.test(auth)) return auth.replace(/^Bearer\s+/i, '').trim();
  const cookies = parseCookies(req.headers.cookie);
  return cookies[SAAS_SESSION_COOKIE] || '';
}

function readRawBody(req, maxBytes = 2 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on('data', chunk => {
      total += chunk.length;
      if (total > maxBytes) {
        req.destroy();
        reject(Object.assign(new Error('Request body too large'), { status: 413 }));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

export function createSaasHandler({ saasDb, uploadsDir, sendJson, readJsonBody, loginLimiter, clientIp }) {
  function currentUser(req) {
    return saasDb.getSessionUser(extractSaasToken(req));
  }

  function requireUser(req, res) {
    const u = currentUser(req);
    if (!u) {
      sendJson(res, 401, { error: 'Please sign in to your NET Kitchen account.' });
      return null;
    }
    return u;
  }

  function requireSuperAdmin(req, res) {
    const u = requireUser(req, res);
    if (!u) return null;
    if (!u.isPlatformAdmin) {
      sendJson(res, 403, { error: 'Platform Super Admin access required.' });
      return null;
    }
    return u;
  }

  return async function handleSaasApi(req, res, url) {
    const p = url.pathname;
    const m = req.method;

    // -------------------------------------------------------------------------
    // Public catalog, plans, QR resolution & payment provider metadata
    // -------------------------------------------------------------------------
    if (p === '/api/saas/plans' && m === 'GET') {
      return sendJson(res, 200, { plans: saasDb.listPlans() });
    }

    if (p === '/api/saas/roles' && m === 'GET') {
      return sendJson(res, 200, { roles: saasDb.listRoles() });
    }

    let match = p.match(/^\/api\/saas\/restaurants\/([^/]+)$/);
    if (match && m === 'GET') {
      const rest = saasDb.getPublicRestaurantBySlug(decodeURIComponent(match[1]));
      if (!rest) return sendJson(res, 404, { error: 'Restaurant not found or inactive.' });
      return sendJson(res, 200, { restaurant: rest });
    }

    match = p.match(/^\/api\/saas\/qr\/([^/]+)$/);
    if (match && m === 'GET') {
      const info = saasDb.resolveQrToken(decodeURIComponent(match[1]));
      if (!info) return sendJson(res, 404, { error: 'This QR code is invalid, disabled, or the restaurant is inactive.' });
      return sendJson(res, 200, { tableSession: info });
    }

    match = p.match(/^\/api\/saas\/qr\/([^/]+)\/request$/);
    if (match && m === 'POST') {
      const body = await readJsonBody(req, 16 * 1024);
      const out = saasDb.requestTableAssistance(decodeURIComponent(match[1]), body.type);
      return sendJson(res, out.error ? 400 : 200, out);
    }

    // Payments
    if (p === '/api/payments/providers' && m === 'GET') {
      return sendJson(res, 200, { providers: listPaymentProviders() });
    }

    if (p === '/api/payments/checkout' && m === 'POST') {
      const body = await readJsonBody(req, 32 * 1024);
      const adapter = getPaymentAdapter(body.provider || 'cash');
      if (!adapter) return sendJson(res, 400, { error: 'Unsupported payment provider.' });
      const amount = Number(body.amount);
      if (!Number.isFinite(amount) || amount <= 0) return sendJson(res, 400, { error: 'Valid positive amount is required.' });
      const idempotencyKey = String(body.idempotencyKey || '').trim() || `pay-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      const init = await adapter.initiateCheckout({ amount, currency: body.currency || 'ETB', idempotencyKey });
      if (init.error) return sendJson(res, 501, init);
      const recorded = saasDb.recordPaymentAttempt({
        restaurantId: body.restaurantId || null,
        idempotencyKey,
        provider: adapter.id,
        amount,
        currency: body.currency || 'ETB',
        status: init.status,
        reference: init.reference
      });
      return sendJson(res, recorded.duplicate ? 200 : 201, { duplicate: recorded.duplicate, checkout: init, payment: recorded.payment });
    }

    match = p.match(/^\/api\/payments\/webhooks\/([^/]+)$/);
    if (match && m === 'POST') {
      const provider = decodeURIComponent(match[1]).toLowerCase();
      const adapter = getPaymentAdapter(provider);
      if (!adapter) return sendJson(res, 404, { error: 'Unknown payment provider.' });
      const raw = await readRawBody(req);
      let payload = {};
      try { payload = JSON.parse(raw || '{}'); } catch { return sendJson(res, 400, { error: 'Invalid JSON webhook body.' }); }
      const check = adapter.verifyWebhook(raw, req.headers);
      const eventId = String(payload.event_id || payload.id || payload.tx_ref || '').trim();
      if (!eventId) return sendJson(res, 400, { error: 'Webhook missing event identifier.' });
      if (!check.valid) {
        saasDb.recordWebhook(provider, `invalid:${eventId}:${Date.now()}`, false, payload);
        return sendJson(res, 401, { error: 'Invalid webhook signature.' });
      }
      const resRec = saasDb.recordWebhook(provider, eventId, true, payload);
      return sendJson(res, 200, { ok: true, duplicate: resRec.duplicate });
    }

    // -------------------------------------------------------------------------
    // Individual User Authentication (Owner / Employee / Super Admin)
    // -------------------------------------------------------------------------
    if (p === '/api/saas/auth/me' && m === 'GET') {
      const u = currentUser(req);
      return sendJson(res, 200, { authenticated: !!u, user: u });
    }

    if (p === '/api/saas/auth/register' && m === 'POST') {
      const body = await readJsonBody(req, 32 * 1024);
      const out = saasDb.registerUser(body);
      if (out.error) return sendJson(res, 400, out);
      return sendJson(res, 201, { user: out.user, verificationToken: out.verificationToken }, {
        'Set-Cookie': buildSaasCookie(out.token, Math.floor(SESSION_TTL_MS / 1000), req)
      });
    }

    if (p === '/api/saas/auth/verify-email' && m === 'POST') {
      const body = await readJsonBody(req, 16 * 1024);
      const out = saasDb.verifyEmail(body.token);
      return sendJson(res, out.error ? 400 : 200, out);
    }

    if (p === '/api/saas/auth/login' && m === 'POST') {
      const ip = clientIp(req);
      const limit = loginLimiter.check(`saas:${ip}`);
      if (!limit.allowed) {
        return sendJson(res, 429, { error: `Too many login attempts. Retry in ${limit.retryAfterSec}s.` });
      }
      const body = await readJsonBody(req, 16 * 1024);
      const out = saasDb.loginUser(body);
      if (out.error) {
        loginLimiter.fail(`saas:${ip}`);
        return sendJson(res, 401, out);
      }
      loginLimiter.reset(`saas:${ip}`);
      return sendJson(res, 200, { user: out.user }, {
        'Set-Cookie': buildSaasCookie(out.token, Math.floor(SESSION_TTL_MS / 1000), req)
      });
    }

    if (p === '/api/saas/auth/logout' && m === 'POST') {
      saasDb.revokeSession(extractSaasToken(req));
      return sendJson(res, 200, { ok: true }, { 'Set-Cookie': buildSaasCookie('', 0, req) });
    }

    if (p === '/api/saas/notifications' && m === 'GET') {
      const u = requireUser(req, res);
      if (!u) return;
      return sendJson(res, 200, { notifications: saasDb.listNotifications(u.id) });
    }

    // -------------------------------------------------------------------------
    // Restaurant Onboarding Applications & Owner/Branch Management
    // -------------------------------------------------------------------------
    if (p === '/api/saas/applications' && m === 'POST') {
      const u = requireUser(req, res);
      if (!u) return;
      const body = await readJsonBody(req, 8 * 1024 * 1024);
      const logoUrl = body.logoUrl ? persistImageInput(body.logoUrl, uploadsDir, 'logo') : '';
      const coverUrl = body.coverUrl ? persistImageInput(body.coverUrl, uploadsDir, 'cover') : '';
      const out = saasDb.submitApplication(u, { ...body, logoUrl, coverUrl });
      return sendJson(res, out.error ? 400 : 201, out);
    }

    if (p === '/api/saas/applications/mine' && m === 'GET') {
      const u = requireUser(req, res);
      if (!u) return;
      return sendJson(res, 200, { applications: saasDb.listOwnerApplications(u.id) });
    }

    match = p.match(/^\/api\/saas\/applications\/([^/]+)\/resubmit$/);
    if (match && m === 'POST') {
      const u = requireUser(req, res);
      if (!u) return;
      const body = await readJsonBody(req, 64 * 1024);
      const out = saasDb.resubmitApplication(u, decodeURIComponent(match[1]), body);
      return sendJson(res, out.error ? 400 : 200, out);
    }

    if (p === '/api/saas/owner/restaurants' && m === 'GET') {
      const u = requireUser(req, res);
      if (!u) return;
      return sendJson(res, 200, { restaurants: saasDb.listOwnerRestaurants(u.id) });
    }

    match = p.match(/^\/api\/saas\/owner\/restaurants\/([^/]+)\/branches$/);
    if (match && m === 'POST') {
      const u = requireUser(req, res);
      if (!u) return;
      const body = await readJsonBody(req, 32 * 1024);
      const out = saasDb.createBranch(u, decodeURIComponent(match[1]), body);
      return sendJson(res, out.error ? 400 : 201, out);
    }

    match = p.match(/^\/api\/saas\/owner\/restaurants\/([^/]+)\/branches\/([^/]+)\/tables$/);
    if (match && m === 'POST') {
      const u = requireUser(req, res);
      if (!u) return;
      const body = await readJsonBody(req, 16 * 1024);
      const out = saasDb.createTable(u, decodeURIComponent(match[1]), decodeURIComponent(match[2]), body);
      return sendJson(res, out.error ? 400 : 201, out);
    }

    match = p.match(/^\/api\/saas\/owner\/tables\/([^/]+)\/rotate-qr$/);
    if (match && m === 'POST') {
      const u = requireUser(req, res);
      if (!u) return;
      const out = saasDb.rotateTableQr(u, decodeURIComponent(match[1]));
      return sendJson(res, out.error ? 400 : 200, out);
    }

    match = p.match(/^\/api\/saas\/owner\/tables\/([^/]+)\/toggle-qr$/);
    if (match && m === 'PATCH') {
      const u = requireUser(req, res);
      if (!u) return;
      const out = saasDb.toggleTableQr(u, decodeURIComponent(match[1]));
      return sendJson(res, out.error ? 400 : 200, out);
    }

    match = p.match(/^\/api\/saas\/owner\/restaurants\/([^/]+)\/members$/);
    if (match && m === 'POST') {
      const u = requireUser(req, res);
      if (!u) return;
      const body = await readJsonBody(req, 32 * 1024);
      const out = saasDb.addEmployee(u, decodeURIComponent(match[1]), body);
      return sendJson(res, out.error ? 400 : 201, out);
    }

    // -------------------------------------------------------------------------
    // Platform Super Admin Routes
    // -------------------------------------------------------------------------
    if (p === '/api/super-admin/overview' && m === 'GET') {
      if (!requireSuperAdmin(req, res)) return;
      return sendJson(res, 200, { overview: saasDb.getSuperAdminOverview() });
    }

    if (p === '/api/super-admin/restaurants' && m === 'GET') {
      if (!requireSuperAdmin(req, res)) return;
      return sendJson(res, 200, { restaurants: saasDb.listRestaurantsAdmin() });
    }

    match = p.match(/^\/api\/super-admin\/restaurants\/([^/]+)\/suspend$/);
    if (match && m === 'POST') {
      const admin = requireSuperAdmin(req, res);
      if (!admin) return;
      const body = await readJsonBody(req, 16 * 1024);
      const out = saasDb.setRestaurantStatus(admin, decodeURIComponent(match[1]), 'suspended', body.reason || 'Suspended by administrator');
      return sendJson(res, out.error ? 400 : 200, out);
    }

    match = p.match(/^\/api\/super-admin\/restaurants\/([^/]+)\/reactivate$/);
    if (match && m === 'POST') {
      const admin = requireSuperAdmin(req, res);
      if (!admin) return;
      const out = saasDb.setRestaurantStatus(admin, decodeURIComponent(match[1]), 'active');
      return sendJson(res, out.error ? 400 : 200, out);
    }

    if (p === '/api/super-admin/applications' && m === 'GET') {
      if (!requireSuperAdmin(req, res)) return;
      return sendJson(res, 200, { applications: saasDb.listApplicationsAdmin() });
    }

    match = p.match(/^\/api\/super-admin\/applications\/([^/]+)\/approve$/);
    if (match && m === 'POST') {
      const admin = requireSuperAdmin(req, res);
      if (!admin) return;
      const out = saasDb.approveApplication(admin, decodeURIComponent(match[1]));
      return sendJson(res, out.error ? 400 : 200, out);
    }

    match = p.match(/^\/api\/super-admin\/applications\/([^/]+)\/reject$/);
    if (match && m === 'POST') {
      const admin = requireSuperAdmin(req, res);
      if (!admin) return;
      const body = await readJsonBody(req, 16 * 1024);
      const out = saasDb.rejectApplication(admin, decodeURIComponent(match[1]), body.reason);
      return sendJson(res, out.error ? 400 : 200, out);
    }

    if (p === '/api/super-admin/plans' && m === 'GET') {
      if (!requireSuperAdmin(req, res)) return;
      return sendJson(res, 200, { plans: saasDb.listPlans({ includeInactive: true }) });
    }

    if (p === '/api/super-admin/plans' && m === 'POST') {
      const admin = requireSuperAdmin(req, res);
      if (!admin) return;
      const body = await readJsonBody(req, 32 * 1024);
      const out = saasDb.createPlan(admin, body);
      return sendJson(res, out.error ? 400 : 201, out);
    }

    match = p.match(/^\/api\/super-admin\/plans\/([^/]+)$/);
    if (match && m === 'PATCH') {
      const admin = requireSuperAdmin(req, res);
      if (!admin) return;
      const body = await readJsonBody(req, 32 * 1024);
      const out = saasDb.updatePlan(admin, decodeURIComponent(match[1]), body);
      return sendJson(res, out.error ? 400 : 200, out);
    }

    if (p === '/api/super-admin/invoices' && m === 'GET') {
      if (!requireSuperAdmin(req, res)) return;
      return sendJson(res, 200, { invoices: saasDb.listInvoicesAdmin() });
    }

    if (p === '/api/super-admin/settings' && m === 'GET') {
      if (!requireSuperAdmin(req, res)) return;
      return sendJson(res, 200, { settings: saasDb.getPlatformSettings() });
    }

    if (p === '/api/super-admin/settings' && m === 'PATCH') {
      const admin = requireSuperAdmin(req, res);
      if (!admin) return;
      const body = await readJsonBody(req, 32 * 1024);
      return sendJson(res, 200, saasDb.updatePlatformSettings(admin, body));
    }

    if (p === '/api/super-admin/audit-logs' && m === 'GET') {
      if (!requireSuperAdmin(req, res)) return;
      return sendJson(res, 200, { logs: saasDb.listAuditLogs() });
    }

    return sendJson(res, 404, { error: 'SaaS API endpoint not found.' });
  };
}
