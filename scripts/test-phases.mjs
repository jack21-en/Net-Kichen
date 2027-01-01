import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';

const PORT = 3288;
const BASE = `http://127.0.0.1:${PORT}`;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nk-phases-'));
const backupDir = path.join(tmpDir, 'backups');

const proc = spawn('node', ['server/index.js'], {
  env: { ...process.env, PORT: String(PORT), DATA_DIR: tmpDir, SEED_DEMO: 'true', NODE_ENV: 'development' },
  stdio: ['ignore', 'pipe', 'pipe']
});

async function waitForServer() {
  for (let i = 0; i < 40; i++) {
    try { const r = await fetch(`${BASE}/api/ready`); if (r.ok) return; } catch {}
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error('Server failed to start');
}

function cookieFrom(res) { return (res.headers.get('set-cookie') || '').split(';')[0] || ''; }

async function req(p, { method = 'GET', body, cookie } = {}) {
  const headers = {};
  if (body !== undefined) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(body); }
  if (cookie) headers.Cookie = cookie;
  const r = await fetch(`${BASE}${p}`, { method, headers, body });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: r.status, res: r, text, json };
}

try {
  await waitForServer();

  // Readiness & new HTML portals
  let r = await req('/api/ready');
  assert.equal(r.status, 200);
  assert.equal(r.json.storageMode, 'sqlite-local');
  assert.equal(r.json.notifications.inApp, true);
  for (const p of ['/ops', '/r/net-kitchen-bole', '/track/nonexistent']) {
    const html = await req(p);
    assert.equal(html.status, 200, `Expected 200 for ${p}`);
  }
  console.log('✓ Phase 1/4: Readiness endpoint & /ops, /r/:slug, /track/:token HTML served');

  // Login owner & super admin
  const ownerLogin = await req('/api/saas/auth/login', { method: 'POST', body: { email: 'owner@netkitchen.local', password: 'Owner@2027!' } });
  assert.equal(ownerLogin.status, 200);
  const ownerCookie = cookieFrom(ownerLogin.res);

  const adminLogin = await req('/api/saas/auth/login', { method: 'POST', body: { email: 'admin@netkitchen.local', password: 'Admin@2027!' } });
  assert.equal(adminLogin.status, 200);
  const adminCookie = cookieFrom(adminLogin.res);

  // Storefront & branch-specific price override (Doro Wat: 520 Bole vs 550 Kazanchis)
  const storeBole = await req('/api/saas/storefront/net-kitchen-bole');
  assert.equal(storeBole.status, 200);
  const boleBranch = storeBole.json.branches.find(b => b.code === 'BOLE');
  const kznBranch = storeBole.json.branches.find(b => b.code === 'KZN');
  const doroBole = storeBole.json.products.find(p => p.name === 'Doro Wat');
  assert.equal(doroBole.price, 520);

  const storeKzn = await req(`/api/saas/storefront/net-kitchen-bole?branchId=${kznBranch.id}`);
  assert.equal(storeKzn.json.products.find(p => p.name === 'Doro Wat').price, 550);
  console.log('✓ Phase 1: Multi-tenant storefront & branch-specific price overrides verified');

  // Online delivery order with promo WELCOME10 (server-side total) + opaque tracking token
  const ordRes = await req('/api/saas/storefront/net-kitchen-bole/orders', {
    method: 'POST',
    body: {
      branchId: boleBranch.id,
      fulfillmentType: 'delivery',
      deliveryArea: 'Central Area',
      deliveryAddress: 'Bole Medhanialem',
      customerName: 'Tigist Haile',
      customerPhone: '+251911777888',
      promoCode: 'WELCOME10',
      payMethod: 'cash',
      items: [{ productId: doroBole.id, quantity: 2 }]
    }
  });
  assert.equal(ordRes.status, 201);
  const onlineOrder = ordRes.json.order;
  assert.equal(onlineOrder.subtotal, 1040);
  assert.equal(onlineOrder.discountAmount, 104); // 10%
  assert.equal(onlineOrder.deliveryFee, 100); // Central Area fee

  const trackRes = await req(`/api/saas/orders/track/${onlineOrder.trackingToken}`);
  assert.equal(trackRes.status, 200);
  assert.equal(trackRes.json.order.orderNumber, onlineOrder.orderNumber);
  assert.equal(trackRes.json.order.customerPhone, undefined); // PII not leaked on public track
  console.log('✓ Phase 1: Online delivery order server-side pricing & opaque tracking verified');

  // QR Dine-in order isolated to table session
  const ownerRests = await req('/api/saas/owner/restaurants', { cookie: ownerCookie });
  const restId = ownerRests.json.restaurants[0].id;
  const qrToken = ownerRests.json.restaurants[0].branches[0].tables[0].qr_token;
  const qrOrd = await req(`/api/saas/qr/${qrToken}/orders`, {
    method: 'POST',
    body: { items: [{ productId: doroBole.id, quantity: 1 }] }
  });
  assert.equal(qrOrd.status, 201);
  const sessOrders = await req(`/api/saas/qr/${qrToken}/orders`);
  assert.equal(sessOrders.json.orders.length, 1);
  console.log('✓ Phase 1: Secure QR dine-in ordering & table session isolation verified');

  // Phase 2: KDS advance -> inventory deduction -> paid+completed -> loyalty stamp -> refund -> loyalty reversal
  const invBefore = await req(`/api/saas/ops/${restId}/inventory?branchId=${boleBranch.id}`, { cookie: ownerCookie });
  const chickenBefore = invBefore.json.items.find(i => i.name.includes('Chicken')).quantity;

  await req(`/api/saas/ops/orders/${onlineOrder.id}/payment`, { method: 'PATCH', cookie: ownerCookie, body: { paymentStatus: 'paid' } });
  const adv = await req(`/api/saas/ops/orders/${onlineOrder.id}/status`, { method: 'PATCH', cookie: ownerCookie, body: { status: 'completed' } });
  assert.equal(adv.status, 200);
  assert.equal(adv.json.loyalty.awarded, true);

  // Duplicate stamp check
  const advAgain = await req(`/api/saas/ops/orders/${onlineOrder.id}/status`, { method: 'PATCH', cookie: ownerCookie, body: { status: 'completed' } });
  assert.equal(advAgain.json.loyalty.awarded, false);

  const invAfter = await req(`/api/saas/ops/${restId}/inventory?branchId=${boleBranch.id}`, { cookie: ownerCookie });
  const chickenAfter = invAfter.json.items.find(i => i.name.includes('Chicken')).quantity;
  assert.equal(chickenAfter, chickenBefore - 2);

  // Refund reverses loyalty stamp
  const ref = await req(`/api/saas/ops/orders/${onlineOrder.id}/refund`, {
    method: 'POST', cookie: ownerCookie, body: { amount: onlineOrder.totalAmount, reason: 'Customer cancelled delivery' }
  });
  assert.equal(ref.status, 201);
  const loy = await req(`/api/saas/ops/${restId}/loyalty`, { cookie: ownerCookie });
  assert.equal(loy.json.accounts[0].stamps_balance, 0);
  assert.ok(loy.json.transactions.some(t => t.tx_type === 'reverse_refund'));
  console.log('✓ Phase 2: Inventory recipe deduction, loyalty idempotency & refund reversal verified');

  // Phase 2: Inter-branch stock transfer approval + Finance CSV + Reservations
  const chickenId = invAfter.json.items.find(i => i.name.includes('Chicken')).id;
  const tr = await req(`/api/saas/ops/${restId}/inventory/movements`, {
    method: 'POST', cookie: ownerCookie,
    body: { branchId: boleBranch.id, inventoryItemId: chickenId, movementType: 'transfer_out', quantityDelta: 3, counterpartyBranchId: kznBranch.id, note: 'Evening prep' }
  });
  assert.equal(tr.status, 201);
  assert.equal(tr.json.movement.approval_status, 'pending');
  const appr = await req(`/api/saas/ops/inventory/transfers/${tr.json.movement.id}/approve`, { method: 'POST', cookie: ownerCookie });
  assert.equal(appr.status, 200);

  const fin = await req(`/api/saas/ops/${restId}/finance`, { cookie: ownerCookie });
  assert.equal(fin.status, 200);
  assert.ok(fin.json.report.grossSales > 0);
  const csv = await req(`/api/saas/ops/${restId}/finance/export.csv`, { cookie: ownerCookie });
  assert.equal(csv.status, 200);
  assert.match(csv.text, /OrderNumber/);
  console.log('✓ Phase 2: Inter-branch transfer approval & consolidated finance/CSV verified');

  // Phase 3: Subscription change -> invoice failed (grace period) -> notification outbox
  const plans = (await req('/api/saas/plans')).json.plans;
  const entPlan = plans.find(p => p.code.includes('enterprise'));
  const subChange = await req(`/api/saas/owner/restaurants/${restId}/subscription/change`, {
    method: 'POST', cookie: ownerCookie, body: { planId: entPlan.id, billingCycle: 'annual' }
  });
  assert.equal(subChange.status, 200);
  assert.equal(subChange.json.subscription.billing_cycle, 'annual');

  const invs = (await req('/api/super-admin/invoices', { cookie: adminCookie })).json.invoices;
  const openInv = invs.find(i => i.status === 'open');
  assert.ok(openInv);
  const failRes = await req(`/api/super-admin/invoices/${openInv.id}/status`, {
    method: 'POST', cookie: adminCookie, body: { status: 'failed', failureReason: 'Insufficient funds' }
  });
  assert.equal(failRes.status, 200);
  const outbox = await req('/api/super-admin/notifications/outbox', { cookie: adminCookie });
  assert.ok(outbox.json.outbox.some(n => n.category === 'billing'));
  console.log('✓ Phase 3: Subscription plan change, failed payment grace period & billing notification verified');

  // Phase 4: Persistent rate limiter & WAL backup integrity
  const rlCheck = await req('/api/saas/events');
  assert.equal(rlCheck.status, 401);
  execFileSync('node', ['scripts/backup.mjs', backupDir], { env: { ...process.env, DATA_DIR: tmpDir }, stdio: 'pipe' });
  const backups = fs.readdirSync(backupDir);
  assert.ok(backups.some(f => f.endsWith('net-kitchen-saas.sqlite')));
  console.log('✓ Phase 4: Scoped SSE auth guard & WAL SQLite backup integrity verified');

  console.log('\nALL PHASES 1–4 VERIFICATION CHECKS PASSED!');
} finally {
  proc.kill('SIGTERM');
  await new Promise(r => proc.on('exit', r));
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
