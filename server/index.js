import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDatabase } from './db.js';
import {
  extractToken,
  buildSessionCookie,
  clearSessionCookie,
  createLoginLimiter,
  SESSION_TTL_MS
} from './auth.js';
import { resolveSafeUploadPath, mimeForFile } from './uploads.js';
import { createSaasDatabase } from './saas-db.js';
import { createSaasHandler } from './saas-routes.js';
import { createSaasOpsDb } from './saas-ops-db.js';
import { createSaasOpsHandler } from './saas-ops-routes.js';
import { createSaasSseHub } from './saas-sse.js';
import { createNotificationService } from './notifications.js';
import { createSupabaseClient } from './supabase-client.js';
import { createPersistentRateLimiter } from './rate-limit.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT_DIR, 'data'));
const DB_PATH = path.resolve(process.env.DB_PATH || path.join(DATA_DIR, 'net-kitchen.sqlite'));
const SAAS_DB_PATH = path.resolve(process.env.SAAS_DB_PATH || path.join(DATA_DIR, 'net-kitchen-saas.sqlite'));
const UPLOADS_DIR = path.resolve(process.env.UPLOADS_DIR || path.join(DATA_DIR, 'uploads'));
const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '0.0.0.0';
const SEED_DEMO = process.env.SEED_DEMO !== 'false';

const db = createDatabase({ dbPath: DB_PATH, uploadsDir: UPLOADS_DIR, seedDemo: SEED_DEMO });
const saasDb = createSaasDatabase({ dbPath: SAAS_DB_PATH, seedDemo: SEED_DEMO });
const opsDb = createSaasOpsDb({ saasDb, seedDemo: SEED_DEMO });
const sseHub = createSaasSseHub();
const notifier = createNotificationService(saasDb._rawDb);
const supabase = createSupabaseClient();
const loginLimiter = createPersistentRateLimiter(saasDb._rawDb, { maxAttempts: 10, windowMs: 5 * 60 * 1000 });
const handleSaasApi = createSaasHandler({ saasDb, uploadsDir: UPLOADS_DIR, sendJson, readJsonBody, loginLimiter, clientIp });
const handleOpsApi = createSaasOpsHandler({ saasDb, opsDb, sseHub, notifier, supabase, sendJson, sendText, readJsonBody });

// Periodic cleanup of expired sessions
const sessionCleanupTimer = setInterval(() => {
  try { db.purgeExpiredSessions(); } catch {}
  try { loginLimiter.purgeExpired(); } catch {}
}, 30 * 60 * 1000);
sessionCleanupTimer.unref?.();

// ---- SSE Real-Time Hub ----
const sseClients = new Set();

function broadcastEvent(type, payload = {}, { staffOnly = false, orderId = null } = {}) {
  const msg = `event: ${type}\ndata: ${JSON.stringify({ type, ts: Date.now(), ...payload })}\n\n`;
  for (const client of sseClients) {
    if (staffOnly && !client.role) continue;
    if (orderId && !client.role && !client.orderIds.has(Number(orderId))) continue;
    try {
      client.res.write(msg);
    } catch {
      sseClients.delete(client);
    }
  }
}

const sseHeartbeat = setInterval(() => {
  for (const client of sseClients) {
    try {
      client.res.write(': ping\n\n');
    } catch {
      sseClients.delete(client);
    }
  }
}, 25000);
sseHeartbeat.unref?.();

// ---- HTTP Helpers ----
function setSecurityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
}

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  setSecurityHeaders(res);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...extraHeaders
  });
  res.end(body);
}

function sendText(res, status, text, contentType, extraHeaders = {}) {
  setSecurityHeaders(res);
  res.writeHead(status, {
    'Content-Type': contentType,
    ...extraHeaders
  });
  res.end(text);
}

function readJsonBody(req, maxBytes = 12 * 1024 * 1024) {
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
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch {
        reject(Object.assign(new Error('Invalid JSON payload'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

function clientIp(req) {
  const xff = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  return xff || req.socket.remoteAddress || 'unknown';
}

function getAuthSession(req) {
  const token = extractToken(req);
  if (!token) return null;
  const session = db.getSession(token);
  return session ? { ...session, token } : null;
}

function requireRole(req, res, roles) {
  const session = getAuthSession(req);
  if (!session) {
    sendJson(res, 401, { error: 'Staff sign-in required.' });
    return null;
  }
  if (!roles.includes(session.role)) {
    sendJson(res, 403, { error: 'Insufficient permissions for this action.' });
    return null;
  }
  return session;
}

function serveFile(res, filePath, cacheControl = 'public, max-age=3600') {
  try {
    const stat = fs.statSync(filePath);
    if (!stat.isFile()) return false;
    setSecurityHeaders(res);
    res.writeHead(200, {
      'Content-Type': mimeForFile(filePath),
      'Content-Length': stat.size,
      'Cache-Control': cacheControl
    });
    fs.createReadStream(filePath).pipe(res);
    return true;
  } catch {
    return false;
  }
}

async function handleApi(req, res, url) {
  const p = url.pathname;
  const m = req.method;

  // Health check
  if (p === '/api/health' && m === 'GET') {
    return sendJson(res, 200, { ok: true, service: 'net-kitchen', ts: Date.now() });
  }

  // Real-time SSE stream
  if (p === '/api/events' && m === 'GET') {
    const session = getAuthSession(req);
    const idsParam = url.searchParams.get('orderIds') || '';
    const orderIds = new Set(
      idsParam.split(',').map(x => Number(x.trim())).filter(n => Number.isInteger(n) && n > 0)
    );
    setSecurityHeaders(res);
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no'
    });
    res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, role: session?.role || null })}\n\n`);
    const client = { res, role: session?.role || null, orderIds };
    sseClients.add(client);
    req.on('close', () => sseClients.delete(client));
    return;
  }

  // Public bootstrap
  if (p === '/api/bootstrap' && m === 'GET') {
    const idsParam = url.searchParams.get('orderIds') || '';
    const orderIds = idsParam.split(',').map(x => Number(x.trim())).filter(n => Number.isInteger(n) && n > 0);
    const passCode = url.searchParams.get('passCode') || '';
    const data = db.getPublicBootstrap({ orderIds, passCode });
    const session = getAuthSession(req);
    return sendJson(res, 200, { ...data, staffRole: session?.role || null });
  }

  // Auth routes
  if (p === '/api/auth/me' && m === 'GET') {
    const session = getAuthSession(req);
    if (!session) return sendJson(res, 200, { authenticated: false, role: null });
    return sendJson(res, 200, { authenticated: true, role: session.role });
  }

  if (p === '/api/auth/login' && m === 'POST') {
    const ip = clientIp(req);
    const limit = loginLimiter.check(ip);
    if (!limit.allowed) {
      return sendJson(res, 429, { error: `Too many attempts. Try again in ${limit.retryAfterSec}s.` }, { 'Retry-After': String(limit.retryAfterSec) });
    }
    const body = await readJsonBody(req, 16 * 1024);
    const auth = db.authenticatePin(body.pin);
    if (!auth) {
      loginLimiter.fail(ip);
      return sendJson(res, 401, { error: 'Invalid PIN. Please check with your manager.' });
    }
    loginLimiter.reset(ip);
    const snapshot = db.getStaffSnapshot(auth.role);
    return sendJson(
      res,
      200,
      { authenticated: true, role: auth.role, roleLabel: auth.roleLabel, snapshot },
      { 'Set-Cookie': buildSessionCookie(auth.token, Math.floor(SESSION_TTL_MS / 1000), req) }
    );
  }

  if (p === '/api/auth/logout' && m === 'POST') {
    const session = getAuthSession(req);
    if (session?.token) db.revokeSession(session.token);
    return sendJson(res, 200, { ok: true }, { 'Set-Cookie': clearSessionCookie(req) });
  }

  // Public promo check
  if (p === '/api/promos/validate' && m === 'POST') {
    const body = await readJsonBody(req, 16 * 1024);
    const out = db.validatePromo(body.code, body.subtotal);
    return sendJson(res, out.ok ? 200 : 400, out);
  }

  // Public guest order placement
  if (p === '/api/orders' && m === 'POST') {
    const body = await readJsonBody(req, 8 * 1024 * 1024);
    const result = db.createGuestOrder(body);
    if (result.error) return sendJson(res, 400, { error: result.error });
    broadcastEvent('new-order', { orderId: result.staffOrder.id, mode: result.staffOrder.mode, table: result.staffOrder.table }, { staffOnly: true });
    return sendJson(res, 201, { order: result.order });
  }

  // Public waiter/bill alert
  if (p === '/api/alerts' && m === 'POST') {
    const body = await readJsonBody(req, 16 * 1024);
    const alert = db.createAlert(body.table, body.type);
    broadcastEvent('alert', { alert }, { staffOnly: true });
    return sendJson(res, 201, { alert });
  }

  // Public reservations
  if (p === '/api/reservations' && m === 'POST') {
    const body = await readJsonBody(req, 16 * 1024);
    const result = db.createReservation(body);
    if (result.error) return sendJson(res, 400, { error: result.error });
    broadcastEvent('sync', { scope: 'res' }, { staffOnly: true });
    return sendJson(res, 201, result);
  }

  let match = p.match(/^\/api\/reservations\/([^/]+)$/);
  if (match && m === 'GET') {
    const resObj = db.findReservationByCode(decodeURIComponent(match[1]));
    if (!resObj) return sendJson(res, 404, { error: 'Reservation not found.' });
    return sendJson(res, 200, { reservation: resObj });
  }

  // Public feedback
  if (p === '/api/feedback' && m === 'POST') {
    const body = await readJsonBody(req, 32 * 1024);
    const result = db.addFeedback(body);
    if (result.error) return sendJson(res, 400, { error: result.error });
    broadcastEvent('sync', { scope: 'feedback' }, { staffOnly: true });
    return sendJson(res, 201, result);
  }

  // Public loyalty join & lookup
  if (p === '/api/loyalty/join' && m === 'POST') {
    const body = await readJsonBody(req, 16 * 1024);
    const result = db.createLoyaltyPass(body);
    if (result.error) return sendJson(res, 400, { error: result.error });
    broadcastEvent('sync', { scope: 'loyalty' }, { staffOnly: true });
    return sendJson(res, 201, result);
  }

  match = p.match(/^\/api\/loyalty\/pass\/([^/]+)$/);
  if (match && m === 'GET') {
    const pass = db.getLoyaltyPass(decodeURIComponent(match[1]));
    if (!pass) return sendJson(res, 404, { error: 'Pass not found.' });
    return sendJson(res, 200, { pass });
  }

  // =========================================================================
  // STAFF ROUTES (Authentication + Role-Based Authorization Required)
  // =========================================================================
  if (p === '/api/staff/snapshot' && m === 'GET') {
    const session = requireRole(req, res, ['chef', 'waiter', 'manager']);
    if (!session) return;
    return sendJson(res, 200, { role: session.role, snapshot: db.getStaffSnapshot(session.role) });
  }

  // POS Order (Waiter / Manager)
  if (p === '/api/staff/orders' && m === 'POST') {
    const session = requireRole(req, res, ['waiter', 'manager']);
    if (!session) return;
    const body = await readJsonBody(req, 128 * 1024);
    const result = db.createPosOrder(body, session.role);
    if (result.error) return sendJson(res, 400, { error: result.error });
    broadcastEvent('new-order', { orderId: result.order.id, mode: result.order.mode, table: result.order.table }, { staffOnly: true });
    return sendJson(res, 201, result);
  }

  // Order status advance (All staff roles)
  match = p.match(/^\/api\/staff\/orders\/(\d+)\/status$/);
  if (match && m === 'PATCH') {
    const session = requireRole(req, res, ['chef', 'waiter', 'manager']);
    if (!session) return;
    const body = await readJsonBody(req, 16 * 1024);
    const result = db.advanceOrder(match[1], body.scope || 'all');
    if (result.error) return sendJson(res, 400, { error: result.error });
    broadcastEvent('order-status', { orderId: result.order.id, status: result.order.status, order: result.publicOrder }, { orderId: result.order.id });
    broadcastEvent('sync', { scope: 'orders' }, { staffOnly: true });
    return sendJson(res, 200, result);
  }

  // Order undo
  match = p.match(/^\/api\/staff\/orders\/(\d+)\/undo$/);
  if (match && m === 'POST') {
    const session = requireRole(req, res, ['chef', 'waiter', 'manager']);
    if (!session) return;
    const result = db.undoOrder(match[1]);
    if (result.error) return sendJson(res, 400, { error: result.error });
    broadcastEvent('order-status', { orderId: result.order.id, status: result.order.status, order: result.publicOrder }, { orderId: result.order.id });
    broadcastEvent('sync', { scope: 'orders' }, { staffOnly: true });
    return sendJson(res, 200, result);
  }

  // Order void (Waiter / Manager)
  match = p.match(/^\/api\/staff\/orders\/(\d+)\/void$/);
  if (match && m === 'POST') {
    const session = requireRole(req, res, ['waiter', 'manager']);
    if (!session) return;
    const body = await readJsonBody(req, 16 * 1024);
    const result = db.voidOrder(match[1], session.role, body.reasonPreset, body.reasonNote);
    if (result.error) return sendJson(res, 400, { error: result.error });
    broadcastEvent('order-status', { orderId: result.order.id, status: result.order.status, order: result.publicOrder }, { orderId: result.order.id });
    broadcastEvent('sync', { scope: 'orders' }, { staffOnly: true });
    return sendJson(res, 200, result);
  }

  // Order payment verify/reject/paid (Waiter / Manager)
  match = p.match(/^\/api\/staff\/orders\/(\d+)\/payment$/);
  if (match && m === 'PATCH') {
    const session = requireRole(req, res, ['waiter', 'manager']);
    if (!session) return;
    const body = await readJsonBody(req, 16 * 1024);
    const result = db.updateOrderPayment(match[1], body.action);
    if (result.error) return sendJson(res, 400, { error: result.error });
    broadcastEvent('order-status', { orderId: result.order.id, status: result.order.status, order: result.publicOrder }, { orderId: result.order.id });
    broadcastEvent('sync', { scope: 'orders' }, { staffOnly: true });
    return sendJson(res, 200, result);
  }

  // Order hold toggle (All staff)
  match = p.match(/^\/api\/staff\/orders\/(\d+)\/hold$/);
  if (match && m === 'PATCH') {
    const session = requireRole(req, res, ['chef', 'waiter', 'manager']);
    if (!session) return;
    const result = db.toggleHold(match[1]);
    if (result.error) return sendJson(res, 400, { error: result.error });
    broadcastEvent('order-status', { orderId: result.order.id, status: result.order.status, order: result.publicOrder }, { orderId: result.order.id });
    broadcastEvent('sync', { scope: 'orders' }, { staffOnly: true });
    return sendJson(res, 200, result);
  }

  // Order extend prep time (All staff)
  match = p.match(/^\/api\/staff\/orders\/(\d+)\/extend$/);
  if (match && m === 'PATCH') {
    const session = requireRole(req, res, ['chef', 'waiter', 'manager']);
    if (!session) return;
    const body = await readJsonBody(req, 16 * 1024);
    const result = db.extendOrder(match[1], body.mins || 5);
    if (result.error) return sendJson(res, 400, { error: result.error });
    broadcastEvent('order-status', { orderId: result.order.id, status: result.order.status, order: result.publicOrder }, { orderId: result.order.id });
    broadcastEvent('sync', { scope: 'orders' }, { staffOnly: true });
    return sendJson(res, 200, result);
  }

  // Order item checklist toggle (All staff)
  match = p.match(/^\/api\/staff\/orders\/(\d+)\/check$/);
  if (match && m === 'PATCH') {
    const session = requireRole(req, res, ['chef', 'waiter', 'manager']);
    if (!session) return;
    const body = await readJsonBody(req, 16 * 1024);
    const result = db.toggleCheckItem(match[1], body.idx);
    if (result.error) return sendJson(res, 400, { error: result.error });
    broadcastEvent('sync', { scope: 'orders' }, { staffOnly: true });
    return sendJson(res, 200, result);
  }

  // Clear served orders (Manager)
  if (p === '/api/staff/orders/served' && m === 'DELETE') {
    const session = requireRole(req, res, ['manager']);
    if (!session) return;
    db.clearServedOrders();
    broadcastEvent('sync', { scope: 'orders' }, { staffOnly: true });
    return sendJson(res, 200, { ok: true });
  }

  // Settle & close table (Waiter / Manager)
  match = p.match(/^\/api\/staff\/tables\/(\d+)\/settle$/);
  if (match && m === 'POST') {
    const session = requireRole(req, res, ['waiter', 'manager']);
    if (!session) return;
    const result = db.settleTable(match[1]);
    broadcastEvent('sync', { scope: 'orders' });
    return sendJson(res, 200, result);
  }

  // Alerts (Waiter / Manager)
  if (p === '/api/staff/alerts' && m === 'DELETE') {
    const session = requireRole(req, res, ['waiter', 'manager']);
    if (!session) return;
    db.clearAlerts();
    broadcastEvent('sync', { scope: 'alerts' }, { staffOnly: true });
    return sendJson(res, 200, { ok: true });
  }
  match = p.match(/^\/api\/staff\/alerts\/(\d+)$/);
  if (match && m === 'DELETE') {
    const session = requireRole(req, res, ['waiter', 'manager']);
    if (!session) return;
    db.deleteAlert(match[1]);
    broadcastEvent('sync', { scope: 'alerts' }, { staffOnly: true });
    return sendJson(res, 200, { ok: true });
  }

  // Reservations (Waiter / Manager)
  match = p.match(/^\/api\/staff\/reservations\/(\d+)$/);
  if (match && m === 'PATCH') {
    const session = requireRole(req, res, ['waiter', 'manager']);
    if (!session) return;
    const body = await readJsonBody(req, 16 * 1024);
    const result = db.updateReservationStatus(match[1], body.status);
    if (result.error) return sendJson(res, 400, { error: result.error });
    broadcastEvent('sync', { scope: 'res' }, { staffOnly: true });
    return sendJson(res, 200, result);
  }

  // Products / Menu (Manager)
  if (p === '/api/staff/products' && m === 'POST') {
    const session = requireRole(req, res, ['manager']);
    if (!session) return;
    const body = await readJsonBody(req, 10 * 1024 * 1024);
    const result = db.upsertProduct('new', body);
    if (result.error) return sendJson(res, 400, { error: result.error });
    broadcastEvent('sync', { scope: 'menu' });
    return sendJson(res, 201, result);
  }
  match = p.match(/^\/api\/staff\/products\/(\d+)\/toggle$/);
  if (match && m === 'PATCH') {
    const session = requireRole(req, res, ['manager']);
    if (!session) return;
    const body = await readJsonBody(req, 16 * 1024);
    const result = db.patchProductFlag(match[1], body.field);
    if (result.error) return sendJson(res, 400, { error: result.error });
    broadcastEvent('sync', { scope: 'menu' });
    return sendJson(res, 200, result);
  }
  match = p.match(/^\/api\/staff\/products\/(\d+)$/);
  if (match && m === 'PUT') {
    const session = requireRole(req, res, ['manager']);
    if (!session) return;
    const body = await readJsonBody(req, 10 * 1024 * 1024);
    const result = db.upsertProduct(match[1], body);
    if (result.error) return sendJson(res, 400, { error: result.error });
    broadcastEvent('sync', { scope: 'menu' });
    return sendJson(res, 200, result);
  }
  if (match && m === 'DELETE') {
    const session = requireRole(req, res, ['manager']);
    if (!session) return;
    db.deleteProduct(match[1]);
    broadcastEvent('sync', { scope: 'menu' });
    return sendJson(res, 200, { ok: true });
  }

  // Inventory (Manager)
  if (p === '/api/staff/inventory' && m === 'POST') {
    const session = requireRole(req, res, ['manager']);
    if (!session) return;
    const body = await readJsonBody(req, 32 * 1024);
    const result = db.addInventory(body);
    if (result.error) return sendJson(res, 400, { error: result.error });
    broadcastEvent('sync', { scope: 'inventory' }, { staffOnly: true });
    return sendJson(res, 201, result);
  }
  match = p.match(/^\/api\/staff\/inventory\/([^/]+)\/adjust$/);
  if (match && m === 'PATCH') {
    const session = requireRole(req, res, ['manager']);
    if (!session) return;
    const body = await readJsonBody(req, 16 * 1024);
    const result = db.adjustInventory(decodeURIComponent(match[1]), body.delta);
    if (result.error) return sendJson(res, 400, { error: result.error });
    broadcastEvent('sync', { scope: 'inventory' }, { staffOnly: true });
    return sendJson(res, 200, result);
  }

  // Expenses (Manager)
  if (p === '/api/staff/expenses' && m === 'POST') {
    const session = requireRole(req, res, ['manager']);
    if (!session) return;
    const body = await readJsonBody(req, 32 * 1024);
    const result = db.addExpense(body);
    if (result.error) return sendJson(res, 400, { error: result.error });
    broadcastEvent('sync', { scope: 'finance' }, { staffOnly: true });
    return sendJson(res, 201, result);
  }
  match = p.match(/^\/api\/staff\/expenses\/(\d+)$/);
  if (match && m === 'DELETE') {
    const session = requireRole(req, res, ['manager']);
    if (!session) return;
    db.deleteExpense(match[1]);
    broadcastEvent('sync', { scope: 'finance' }, { staffOnly: true });
    return sendJson(res, 200, { ok: true });
  }

  // Promos (Manager)
  if (p === '/api/staff/promos' && m === 'POST') {
    const session = requireRole(req, res, ['manager']);
    if (!session) return;
    const body = await readJsonBody(req, 16 * 1024);
    const result = db.addPromo(body);
    if (result.error) return sendJson(res, 400, { error: result.error });
    broadcastEvent('sync', { scope: 'promos' }, { staffOnly: true });
    return sendJson(res, 201, result);
  }
  match = p.match(/^\/api\/staff\/promos\/([^/]+)\/toggle$/);
  if (match && m === 'PATCH') {
    const session = requireRole(req, res, ['manager']);
    if (!session) return;
    const result = db.togglePromo(decodeURIComponent(match[1]));
    if (result.error) return sendJson(res, 400, { error: result.error });
    broadcastEvent('sync', { scope: 'promos' }, { staffOnly: true });
    return sendJson(res, 200, result);
  }
  match = p.match(/^\/api\/staff\/promos\/([^/]+)$/);
  if (match && m === 'DELETE') {
    const session = requireRole(req, res, ['manager']);
    if (!session) return;
    db.deletePromo(decodeURIComponent(match[1]));
    broadcastEvent('sync', { scope: 'promos' }, { staffOnly: true });
    return sendJson(res, 200, { ok: true });
  }

  // Ingredients (Manager)
  if (p === '/api/staff/ingredients' && m === 'POST') {
    const session = requireRole(req, res, ['manager']);
    if (!session) return;
    const body = await readJsonBody(req, 16 * 1024);
    const result = db.addIngredient(body);
    if (result.error) return sendJson(res, 400, { error: result.error });
    broadcastEvent('sync', { scope: 'cfg' });
    return sendJson(res, 201, result);
  }
  match = p.match(/^\/api\/staff\/ingredients\/([^/]+)$/);
  if (match && m === 'PATCH') {
    const session = requireRole(req, res, ['manager']);
    if (!session) return;
    const body = await readJsonBody(req, 16 * 1024);
    const result = db.updateIngredient(decodeURIComponent(match[1]), body);
    if (result.error) return sendJson(res, 400, { error: result.error });
    broadcastEvent('sync', { scope: 'cfg' });
    return sendJson(res, 200, result);
  }
  if (match && m === 'DELETE') {
    const session = requireRole(req, res, ['manager']);
    if (!session) return;
    db.deleteIngredient(decodeURIComponent(match[1]));
    broadcastEvent('sync', { scope: 'cfg' });
    return sendJson(res, 200, { ok: true });
  }

  // Loyalty actions (Waiter / Manager)
  if (p === '/api/staff/loyalty/stamp' && m === 'POST') {
    const session = requireRole(req, res, ['waiter', 'manager']);
    if (!session) return;
    const body = await readJsonBody(req, 16 * 1024);
    const result = db.addStampToPass(body.code);
    if (result.error) return sendJson(res, 400, { error: result.error });
    broadcastEvent('sync', { scope: 'loyalty', passCode: result.pass.code });
    return sendJson(res, 200, result);
  }
  if (p === '/api/staff/loyalty/redeem-reward' && m === 'POST') {
    const session = requireRole(req, res, ['waiter', 'manager']);
    if (!session) return;
    const body = await readJsonBody(req, 16 * 1024);
    const result = db.redeemPassReward(body.code);
    if (result.error) return sendJson(res, 400, { error: result.error });
    broadcastEvent('sync', { scope: 'loyalty', passCode: result.pass.code });
    return sendJson(res, 200, result);
  }
  if (p === '/api/staff/loyalty/redeem-points' && m === 'POST') {
    const session = requireRole(req, res, ['waiter', 'manager']);
    if (!session) return;
    const body = await readJsonBody(req, 16 * 1024);
    const result = db.redeemLoyaltyPoints(body.customerKey);
    if (result.error) return sendJson(res, 400, { error: result.error });
    broadcastEvent('sync', { scope: 'loyalty' }, { staffOnly: true });
    return sendJson(res, 200, result);
  }

  // Feedback clear (Manager)
  if (p === '/api/staff/feedback' && m === 'DELETE') {
    const session = requireRole(req, res, ['manager']);
    if (!session) return;
    db.clearFeedback();
    broadcastEvent('sync', { scope: 'feedback' }, { staffOnly: true });
    return sendJson(res, 200, { ok: true });
  }

  // Settings (Manager)
  if (p === '/api/staff/settings' && m === 'PATCH') {
    const session = requireRole(req, res, ['manager']);
    if (!session) return;
    const body = await readJsonBody(req, 8 * 1024 * 1024);
    const cfg = db.patchConfig(body);
    broadcastEvent('sync', { scope: 'cfg' });
    return sendJson(res, 200, { cfg });
  }
  if (p === '/api/staff/settings/staff' && m === 'PUT') {
    const session = requireRole(req, res, ['manager']);
    if (!session) return;
    const body = await readJsonBody(req, 16 * 1024);
    const result = db.updateStaffAuth(body);
    if (result.error) return sendJson(res, 400, { error: result.error });
    broadcastEvent('sync', { scope: 'cfg' });
    return sendJson(res, 200, result);
  }
  if (p === '/api/staff/settings/reset' && m === 'POST') {
    const session = requireRole(req, res, ['manager']);
    if (!session) return;
    const result = db.resetSettingsOnly();
    broadcastEvent('sync', { scope: 'cfg' });
    return sendJson(res, 200, result);
  }

  // Finance CSV export & full backup/restore (Manager)
  if (p === '/api/staff/finance/export.csv' && m === 'GET') {
    const session = requireRole(req, res, ['manager']);
    if (!session) return;
    const csv = db.exportCsv();
    return sendText(res, 200, csv, 'text/csv; charset=utf-8', {
      'Content-Disposition': 'attachment; filename="net-finance.csv"',
      'Cache-Control': 'no-store'
    });
  }
  if (p === '/api/staff/export' && m === 'GET') {
    const session = requireRole(req, res, ['manager']);
    if (!session) return;
    return sendJson(res, 200, db.exportBackup(), {
      'Content-Disposition': 'attachment; filename="net-kitchen-backup.json"'
    });
  }
  if (p === '/api/staff/import' && m === 'POST') {
    const session = requireRole(req, res, ['manager']);
    if (!session) return;
    const body = await readJsonBody(req, 12 * 1024 * 1024);
    const result = db.importBackup(body);
    if (result.error) return sendJson(res, 400, { error: result.error });
    broadcastEvent('sync', { scope: 'all' });
    return sendJson(res, 200, { ok: true, snapshot: db.getStaffSnapshot('manager') });
  }
  if (p === '/api/staff/reset' && m === 'POST') {
    const session = requireRole(req, res, ['manager']);
    if (!session) return;
    db.resetAllData();
    broadcastEvent('sync', { scope: 'all' });
    return sendJson(res, 200, { ok: true, snapshot: db.getStaffSnapshot('manager') });
  }

  return sendJson(res, 404, { error: 'API endpoint not found.' });
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
    if (
      url.pathname === '/api/ready' ||
      url.pathname.startsWith('/api/saas/') ||
      url.pathname.startsWith('/api/super-admin/') ||
      url.pathname.startsWith('/api/payments/')
    ) {
      const handled = await handleOpsApi(req, res, url);
      if (handled !== false) return;
      return await handleSaasApi(req, res, url);
    }
    if (url.pathname.startsWith('/api/')) {
      return await handleApi(req, res, url);
    }

    // Serve uploaded images safely
    if (url.pathname.startsWith('/uploads/')) {
      const name = decodeURIComponent(url.pathname.slice('/uploads/'.length));
      const safePath = resolveSafeUploadPath(UPLOADS_DIR, name);
      if (safePath && serveFile(res, safePath, 'public, max-age=86400')) return;
      return sendJson(res, 404, { error: 'Upload not found.' });
    }

    // Serve static assets from public/
    if (url.pathname.startsWith('/assets/')) {
      const name = decodeURIComponent(url.pathname.slice('/assets/'.length));
      const safePath = resolveSafeUploadPath(path.join(PUBLIC_DIR, 'assets'), name);
      if (safePath && serveFile(res, safePath, 'public, max-age=604800, immutable')) return;
      return sendJson(res, 404, { error: 'Asset not found.' });
    }

    // SaaS Portal Pages
    if (url.pathname === '/super-admin' || url.pathname === '/super-admin/') {
      if (serveFile(res, path.join(PUBLIC_DIR, 'super-admin.html'), 'no-cache')) return;
    }
    if (url.pathname === '/register' || url.pathname === '/register/' || url.pathname === '/owner' || url.pathname === '/owner/') {
      if (serveFile(res, path.join(PUBLIC_DIR, 'portal.html'), 'no-cache')) return;
    }
    if (url.pathname === '/ops' || url.pathname === '/ops/') {
      if (serveFile(res, path.join(PUBLIC_DIR, 'ops.html'), 'no-cache')) return;
    }
    if (url.pathname.startsWith('/r/') || url.pathname.startsWith('/track/')) {
      if (serveFile(res, path.join(PUBLIC_DIR, 'storefront.html'), 'no-cache')) return;
    }
    if (url.pathname.startsWith('/qr/')) {
      if (serveFile(res, path.join(PUBLIC_DIR, 'qr.html'), 'no-cache')) return;
    }

    // Default SPA shell (preserved existing NET Kitchen app)
    const indexPath = path.join(PUBLIC_DIR, 'index.html');
    if (serveFile(res, indexPath, 'no-cache')) return;
    return sendText(res, 404, 'Not Found', 'text/plain; charset=utf-8');
  } catch (err) {
    const status = err?.status || 500;
    if (status >= 500) console.error('[server error]', err);
    if (!res.headersSent) {
      return sendJson(res, status, { error: status >= 500 ? 'Internal server error' : err.message });
    }
    res.end();
  }
});

server.listen(PORT, HOST, () => {
  console.log(`NET Kitchen server running at http://${HOST}:${PORT}`);
  console.log(`SQLite DB:      ${DB_PATH}`);
  console.log(`SaaS SQLite DB: ${SAAS_DB_PATH}`);
  console.log(`Uploads:        ${UPLOADS_DIR}`);
  console.log(`Storage Mode:   ${supabase.status().mode}`);
  console.log(`Portals:        /  |  /r/:slug  |  /qr/:token  |  /ops  |  /owner  |  /super-admin`);
});

function shutdown(signal) {
  console.log(`\nReceived ${signal}, shutting down...`);
  for (const client of sseClients) {
    try { client.res.end(); } catch {}
  }
  sseClients.clear();
  sseHub.closeAll();
  server.close(() => {
    try { db.close(); } catch {}
    try { saasDb.close(); } catch {}
    process.exit(0);
  });
  setTimeout(() => process.exit(1), 5000).unref?.();
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
