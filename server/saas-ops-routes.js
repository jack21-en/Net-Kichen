import { parseCookies } from './auth.js';
import { SAAS_SESSION_COOKIE } from './saas-db.js';
import { listPaymentProviders } from './payments/index.js';

function extractSaasToken(req) {
  const auth = req.headers.authorization;
  if (auth && /^Bearer\s+/i.test(auth)) return auth.replace(/^Bearer\s+/i, '').trim();
  const cookies = parseCookies(req.headers.cookie);
  return cookies[SAAS_SESSION_COOKIE] || '';
}

export function createSaasOpsHandler({
  saasDb,
  opsDb,
  sseHub,
  notifier,
  supabase,
  sendJson,
  sendText,
  readJsonBody
}) {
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

  function requirePerm(req, res, restaurantId, perm, branchId = null) {
    const u = requireUser(req, res);
    if (!u) return null;
    if (!u.isPlatformAdmin && !saasDb.hasPermission(u.id, restaurantId, perm, branchId)) {
      sendJson(res, 403, { error: `Permission required: ${perm}` });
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

  return async function handleOpsApi(req, res, url) {
    const p = url.pathname;
    const m = req.method;

    // ---- Phase 4: Readiness & System Status ----
    if (p === '/api/ready' && m === 'GET') {
      const sb = supabase.status();
      return sendJson(res, 200, {
        ok: true,
        service: 'net-kitchen',
        storageMode: sb.mode,
        supabaseConfigured: sb.configured,
        notifications: notifier.providerStatus(),
        paymentProviders: listPaymentProviders().map(x => ({ id: x.id, configured: x.configured })),
        sseClients: sseHub.size(),
        ts: Date.now()
      });
    }

    // ---- Phase 1 & 2: Scoped Real-Time SSE ----
    if (p === '/api/saas/events' && m === 'GET') {
      const u = currentUser(req);
      const trackingToken = url.searchParams.get('trackingToken') || '';
      const sessionToken = url.searchParams.get('sessionToken') || '';
      const branchId = url.searchParams.get('branchId') || null;
      const restaurantIds = new Set((u?.memberships || []).map(x => x.restaurant_id));
      if (!u && !trackingToken && !sessionToken) {
        return sendJson(res, 401, { error: 'Authentication or valid tracking/session token required.' });
      }
      sseHub.addClient({ res, restaurantIds, branchId, isPlatformAdmin: !!u?.isPlatformAdmin, trackingToken, sessionToken });
      return;
    }

    // ---- Phase 1: Public Storefront, Orders, Tracking, Reservations & Loyalty Lookup ----
    let match = p.match(/^\/api\/saas\/storefront\/([^/]+)$/);
    if (match && m === 'GET') {
      const data = opsDb.getPublicStorefront(decodeURIComponent(match[1]), url.searchParams.get('branchId') || null);
      if (!data) return sendJson(res, 404, { error: 'Restaurant storefront not found or inactive.' });
      return sendJson(res, 200, data);
    }

    match = p.match(/^\/api\/saas\/storefront\/([^/]+)\/orders$/);
    if (match && m === 'POST') {
      const store = opsDb.getPublicStorefront(decodeURIComponent(match[1]));
      if (!store) return sendJson(res, 404, { error: 'Restaurant not found.' });
      const body = await readJsonBody(req, 128 * 1024);
      const branchId = body.branchId || store.selectedBranch?.id;
      const out = opsDb.createOrder({
        restaurantId: store.restaurant.id,
        branchId,
        channel: 'website',
        fulfillmentType: ['pickup', 'delivery', 'dine_in'].includes(body.fulfillmentType) ? body.fulfillmentType : 'pickup',
        customerName: body.customerName || 'Guest',
        customerPhone: body.customerPhone || '',
        deliveryAddress: body.deliveryAddress || '',
        deliveryArea: body.deliveryArea || '',
        pickupTime: body.pickupTime || 'ASAP',
        promoCode: body.promoCode || '',
        payMethod: body.payMethod || 'cash',
        tipAmount: body.tipAmount || 0,
        notes: body.notes || '',
        items: body.items || []
      });
      if (out.error) return sendJson(res, 400, out);
      sseHub.broadcast('new-order', { orderId: out.order.id, orderNumber: out.order.orderNumber, channel: 'website' }, { restaurantId: store.restaurant.id, branchId });
      await notifier.dispatch({
        restaurantId: store.restaurant.id,
        branchId,
        category: 'order',
        title: `New online order ${out.order.orderNumber}`,
        body: `${out.order.customerName} placed a ${out.order.fulfillmentType} order (${out.order.totalAmount} ETB).`,
        sendEmail: false
      });
      return sendJson(res, 201, { order: out.order, trackingUrl: `/track/${out.order.trackingToken}` });
    }

    match = p.match(/^\/api\/saas\/storefront\/([^/]+)\/reservations$/);
    if (match && m === 'POST') {
      const store = opsDb.getPublicStorefront(decodeURIComponent(match[1]));
      if (!store) return sendJson(res, 404, { error: 'Restaurant not found.' });
      const body = await readJsonBody(req, 32 * 1024);
      const out = opsDb.createReservation(store.restaurant.id, body.branchId || store.selectedBranch?.id, body);
      return sendJson(res, out.error ? 400 : 201, out);
    }

    match = p.match(/^\/api\/saas\/storefront\/([^/]+)\/loyalty\/([^/]+)$/);
    if (match && m === 'GET') {
      const pass = opsDb.lookupPublicLoyaltyPass(decodeURIComponent(match[1]), decodeURIComponent(match[2]));
      if (!pass) return sendJson(res, 404, { error: 'Loyalty pass not found.' });
      return sendJson(res, 200, { pass });
    }

    match = p.match(/^\/api\/saas\/orders\/track\/([^/]+)$/);
    if (match && m === 'GET') {
      const data = opsDb.trackOrderByToken(decodeURIComponent(match[1]));
      if (!data) return sendJson(res, 404, { error: 'Order tracking token not found.' });
      return sendJson(res, 200, data);
    }

    // ---- Phase 1: Full QR Dine-In Ordering ----
    match = p.match(/^\/api\/saas\/qr\/([^/]+)\/menu$/);
    if (match && m === 'GET') {
      const qrToken = decodeURIComponent(match[1]);
      const info = saasDb.resolveQrToken(qrToken);
      if (!info) return sendJson(res, 404, { error: 'Invalid or disabled QR code.' });
      const store = opsDb.getPublicStorefront(info.restaurantSlug);
      return sendJson(res, 200, { tableSession: info, ...store });
    }

    match = p.match(/^\/api\/saas\/qr\/([^/]+)\/orders$/);
    if (match && m === 'GET') {
      const orders = opsDb.listSessionOrders(decodeURIComponent(match[1]));
      if (orders === null) return sendJson(res, 404, { error: 'Invalid or disabled QR code.' });
      return sendJson(res, 200, { orders });
    }
    if (match && m === 'POST') {
      const qrToken = decodeURIComponent(match[1]);
      const body = await readJsonBody(req, 64 * 1024);
      const out = opsDb.createQrOrder(qrToken, body);
      if (out.error) return sendJson(res, 400, out);
      sseHub.broadcast('new-order', { orderId: out.order.id, orderNumber: out.order.orderNumber, channel: 'qr_dine_in' }, { restaurantId: out.order.restaurantId, branchId: out.order.branchId });
      return sendJson(res, 201, { order: out.order, trackingUrl: `/track/${out.order.trackingToken}` });
    }

    // ---- Phase 2: Multi-Branch Operations APIs ----
    match = p.match(/^\/api\/saas\/ops\/([^/]+)\/orders$/);
    if (match && m === 'GET') {
      const restId = decodeURIComponent(match[1]);
      const branchId = url.searchParams.get('branchId') || null;
      if (!requirePerm(req, res, restId, 'orders.view', branchId)) return;
      return sendJson(res, 200, { orders: opsDb.listBranchOrders(restId, branchId) });
    }
    if (match && m === 'POST') {
      const restId = decodeURIComponent(match[1]);
      const body = await readJsonBody(req, 128 * 1024);
      const u = requirePerm(req, res, restId, 'pos.use', body.branchId || null);
      if (!u) return;
      const out = opsDb.createOrder({
        restaurantId: restId,
        branchId: body.branchId,
        channel: 'pos',
        fulfillmentType: body.fulfillmentType || 'dine_in',
        tableId: body.tableId || null,
        customerName: body.customerName || 'Counter Guest',
        customerPhone: body.customerPhone || '',
        payMethod: body.payMethod || 'cash',
        paidNow: !!body.paidNow,
        manualDiscount: Number(body.manualDiscount || 0),
        tipAmount: Number(body.tipAmount || 0),
        notes: body.notes || '',
        items: body.items || [],
        actorUserId: u.id
      });
      if (out.error) return sendJson(res, 400, out);
      sseHub.broadcast('new-order', { orderId: out.order.id, orderNumber: out.order.orderNumber, channel: 'pos' }, { restaurantId: restId, branchId: body.branchId });
      return sendJson(res, 201, out);
    }

    match = p.match(/^\/api\/saas\/ops\/orders\/([^/]+)\/status$/);
    if (match && m === 'PATCH') {
      const u = requireUser(req, res);
      if (!u) return;
      const body = await readJsonBody(req, 16 * 1024);
      const out = opsDb.updateOrderStatus(u, decodeURIComponent(match[1]), body.status);
      if (out.error) return sendJson(res, 400, out);
      sseHub.broadcast('order-status', { orderId: out.order.id, status: out.order.status }, { restaurantId: out.order.restaurantId, branchId: out.order.branchId });
      sseHub.broadcast('order-status', { orderNumber: out.order.orderNumber, status: out.order.status }, { trackingToken: out.order.trackingToken });
      return sendJson(res, 200, out);
    }

    match = p.match(/^\/api\/saas\/ops\/orders\/([^/]+)\/payment$/);
    if (match && m === 'PATCH') {
      const u = requireUser(req, res);
      if (!u) return;
      const body = await readJsonBody(req, 16 * 1024);
      const out = opsDb.updateOrderPayment(u, decodeURIComponent(match[1]), body.paymentStatus);
      return sendJson(res, out.error ? 400 : 200, out);
    }

    match = p.match(/^\/api\/saas\/ops\/orders\/([^/]+)\/refund$/);
    if (match && m === 'POST') {
      const u = requireUser(req, res);
      if (!u) return;
      const body = await readJsonBody(req, 16 * 1024);
      const out = opsDb.createRefund(u, decodeURIComponent(match[1]), body);
      return sendJson(res, out.error ? 400 : 201, out);
    }

    match = p.match(/^\/api\/saas\/ops\/orders\/([^/]+)\/delivery$/);
    if (match && m === 'POST') {
      const u = requireUser(req, res);
      if (!u) return;
      const body = await readJsonBody(req, 16 * 1024);
      const out = opsDb.assignDeliveryDriver(u, decodeURIComponent(match[1]), body);
      return sendJson(res, out.error ? 400 : 200, out);
    }

    // Menu & branch overrides
    match = p.match(/^\/api\/saas\/ops\/([^/]+)\/menu$/);
    if (match && m === 'GET') {
      const restId = decodeURIComponent(match[1]);
      if (!requirePerm(req, res, restId, 'orders.view')) return;
      const row = saasDb._rawDb.prepare('SELECT slug FROM restaurants WHERE id = ?').get(restId);
      const data = row ? opsDb.getPublicStorefront(row.slug, url.searchParams.get('branchId') || null) : null;
      return sendJson(res, data ? 200 : 404, data || { error: 'Not found.' });
    }
    match = p.match(/^\/api\/saas\/ops\/([^/]+)\/categories$/);
    if (match && m === 'POST') {
      const restId = decodeURIComponent(match[1]);
      if (!requirePerm(req, res, restId, 'menu.manage')) return;
      const body = await readJsonBody(req, 16 * 1024);
      return sendJson(res, 201, opsDb.addCategory(restId, body));
    }
    match = p.match(/^\/api\/saas\/ops\/([^/]+)\/products$/);
    if (match && m === 'POST') {
      const restId = decodeURIComponent(match[1]);
      if (!requirePerm(req, res, restId, 'menu.manage')) return;
      const body = await readJsonBody(req, 64 * 1024);
      return sendJson(res, 201, opsDb.addProduct(restId, body));
    }
    match = p.match(/^\/api\/saas\/ops\/([^/]+)\/branches\/([^/]+)\/overrides$/);
    if (match && m === 'PUT') {
      const restId = decodeURIComponent(match[1]);
      const branchId = decodeURIComponent(match[2]);
      if (!requirePerm(req, res, restId, 'menu.manage', branchId)) return;
      const body = await readJsonBody(req, 16 * 1024);
      return sendJson(res, 200, opsDb.setBranchProductOverride(branchId, body.productId, body));
    }

    // Delivery settings
    match = p.match(/^\/api\/saas\/ops\/([^/]+)\/branches\/([^/]+)\/delivery$/);
    if (match && m === 'PUT') {
      const restId = decodeURIComponent(match[1]);
      const branchId = decodeURIComponent(match[2]);
      if (!requirePerm(req, res, restId, 'settings.manage', branchId)) return;
      const body = await readJsonBody(req, 16 * 1024);
      return sendJson(res, 200, opsDb.updateDeliverySettings(restId, branchId, body));
    }

    // Close table session
    match = p.match(/^\/api\/saas\/ops\/([^/]+)\/branches\/([^/]+)\/tables\/([^/]+)\/close$/);
    if (match && m === 'POST') {
      const u = requireUser(req, res);
      if (!u) return;
      const out = opsDb.closeTableSession(u, decodeURIComponent(match[1]), decodeURIComponent(match[2]), decodeURIComponent(match[3]));
      return sendJson(res, out.error ? 400 : 200, out);
    }

    // Inventory
    match = p.match(/^\/api\/saas\/ops\/([^/]+)\/inventory$/);
    if (match && m === 'GET') {
      const restId = decodeURIComponent(match[1]);
      const branchId = url.searchParams.get('branchId');
      if (!requirePerm(req, res, restId, 'inventory.view', branchId)) return;
      return sendJson(res, 200, opsDb.listInventorySnapshot(restId, branchId));
    }
    match = p.match(/^\/api\/saas\/ops\/([^/]+)\/inventory\/items$/);
    if (match && m === 'POST') {
      const restId = decodeURIComponent(match[1]);
      const body = await readJsonBody(req, 16 * 1024);
      if (!requirePerm(req, res, restId, 'inventory.manage', body.branchId || null)) return;
      const out = opsDb.addInventoryItem(restId, body);
      return sendJson(res, out.error ? 400 : 201, out);
    }
    match = p.match(/^\/api\/saas\/ops\/([^/]+)\/inventory\/movements$/);
    if (match && m === 'POST') {
      const restId = decodeURIComponent(match[1]);
      const body = await readJsonBody(req, 16 * 1024);
      const u = requirePerm(req, res, restId, 'inventory.manage', body.branchId || null);
      if (!u) return;
      const out = opsDb.recordStockMovement(u, restId, body.branchId, body);
      return sendJson(res, out.error ? 400 : 201, out);
    }
    match = p.match(/^\/api\/saas\/ops\/inventory\/transfers\/([^/]+)\/approve$/);
    if (match && m === 'POST') {
      const u = requireUser(req, res);
      if (!u) return;
      const out = opsDb.approveStockTransfer(u, decodeURIComponent(match[1]));
      return sendJson(res, out.error ? 400 : 200, out);
    }

    // Reservations
    match = p.match(/^\/api\/saas\/ops\/([^/]+)\/reservations$/);
    if (match && m === 'GET') {
      const restId = decodeURIComponent(match[1]);
      const branchId = url.searchParams.get('branchId') || null;
      if (!requirePerm(req, res, restId, 'reservations.manage', branchId)) return;
      return sendJson(res, 200, { reservations: opsDb.listReservations(restId, branchId) });
    }
    match = p.match(/^\/api\/saas\/ops\/([^/]+)\/reservations\/([^/]+)$/);
    if (match && m === 'PATCH') {
      const restId = decodeURIComponent(match[1]);
      if (!requirePerm(req, res, restId, 'reservations.manage')) return;
      const body = await readJsonBody(req, 16 * 1024);
      return sendJson(res, 200, opsDb.updateReservationStatus(restId, decodeURIComponent(match[2]), body.status));
    }

    // Finance & Reporting
    match = p.match(/^\/api\/saas\/ops\/([^/]+)\/finance$/);
    if (match && m === 'GET') {
      const restId = decodeURIComponent(match[1]);
      const branchId = url.searchParams.get('branchId') || null;
      if (!requirePerm(req, res, restId, 'finance.view', branchId)) return;
      return sendJson(res, 200, { report: opsDb.getFinanceReport(restId, branchId) });
    }
    match = p.match(/^\/api\/saas\/ops\/([^/]+)\/finance\/export\.csv$/);
    if (match && m === 'GET') {
      const restId = decodeURIComponent(match[1]);
      const branchId = url.searchParams.get('branchId') || null;
      if (!requirePerm(req, res, restId, 'reports.view', branchId)) return;
      return sendText(res, 200, opsDb.exportFinanceCsv(restId, branchId), 'text/csv; charset=utf-8', {
        'Content-Disposition': 'attachment; filename="net-kitchen-finance.csv"',
        'Cache-Control': 'no-store'
      });
    }
    match = p.match(/^\/api\/saas\/ops\/([^/]+)\/expenses$/);
    if (match && m === 'POST') {
      const restId = decodeURIComponent(match[1]);
      const body = await readJsonBody(req, 16 * 1024);
      const u = requirePerm(req, res, restId, 'finance.manage', body.branchId || null);
      if (!u) return;
      return sendJson(res, 201, opsDb.addExpense(u, restId, body.branchId, body));
    }
    match = p.match(/^\/api\/saas\/ops\/([^/]+)\/cash-reconciliation$/);
    if (match && m === 'POST') {
      const restId = decodeURIComponent(match[1]);
      const body = await readJsonBody(req, 16 * 1024);
      const u = requirePerm(req, res, restId, 'finance.manage', body.branchId || null);
      if (!u) return;
      return sendJson(res, 201, opsDb.recordCashReconciliation(u, restId, body.branchId, body));
    }

    // Loyalty
    match = p.match(/^\/api\/saas\/ops\/([^/]+)\/loyalty$/);
    if (match && m === 'GET') {
      const restId = decodeURIComponent(match[1]);
      if (!requirePerm(req, res, restId, 'loyalty.manage')) return;
      return sendJson(res, 200, opsDb.getLoyaltySummary(restId));
    }
    if (match && m === 'PATCH') {
      const restId = decodeURIComponent(match[1]);
      if (!requirePerm(req, res, restId, 'loyalty.manage')) return;
      const body = await readJsonBody(req, 16 * 1024);
      return sendJson(res, 200, opsDb.updateLoyaltySettings(restId, body));
    }
    match = p.match(/^\/api\/saas\/ops\/([^/]+)\/loyalty\/redeem$/);
    if (match && m === 'POST') {
      const restId = decodeURIComponent(match[1]);
      const u = requirePerm(req, res, restId, 'loyalty.manage');
      if (!u) return;
      const body = await readJsonBody(req, 16 * 1024);
      const out = opsDb.redeemLoyaltyReward(u, restId, body.passCode);
      return sendJson(res, out.error ? 400 : 200, out);
    }

    // ---- Phase 3: Subscription Lifecycle & Notification Outbox ----
    match = p.match(/^\/api\/saas\/owner\/restaurants\/([^/]+)\/subscription\/change$/);
    if (match && m === 'POST') {
      const restId = decodeURIComponent(match[1]);
      const u = requirePerm(req, res, restId, 'subscription.manage');
      if (!u) return;
      const body = await readJsonBody(req, 16 * 1024);
      const out = opsDb.changeSubscriptionPlan(u, restId, body);
      return sendJson(res, out.error ? 400 : 200, out);
    }

    match = p.match(/^\/api\/super-admin\/invoices\/([^/]+)\/status$/);
    if (match && m === 'POST') {
      const admin = requireSuperAdmin(req, res);
      if (!admin) return;
      const body = await readJsonBody(req, 16 * 1024);
      const out = opsDb.recordInvoicePaymentResult(admin, decodeURIComponent(match[1]), body);
      if (!out.error && body.status === 'failed') {
        const rest = saasDb._rawDb.prepare('SELECT owner_id, name FROM restaurants WHERE id = ?').get(out.invoice.restaurant_id);
        if (rest) {
          const owner = saasDb._rawDb.prepare('SELECT email FROM users WHERE id = ?').get(rest.owner_id);
          await notifier.dispatch({
            recipientUserId: rest.owner_id,
            recipientEmail: owner?.email || '',
            restaurantId: out.invoice.restaurant_id,
            category: 'billing',
            title: `Payment failed for ${rest.name}`,
            body: `Invoice ${out.invoice.invoice_number} failed. A grace period is active until resolved.`
          });
        }
      }
      return sendJson(res, out.error ? 400 : 200, out);
    }

    if (p === '/api/super-admin/notifications/outbox' && m === 'GET') {
      if (!requireSuperAdmin(req, res)) return;
      return sendJson(res, 200, { provider: notifier.providerStatus(), outbox: notifier.listOutbox({ limit: 50 }) });
    }

    return false; // Let caller continue to other handlers
  };
}
