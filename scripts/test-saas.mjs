import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';

const PORT = 3277;
const BASE = `http://127.0.0.1:${PORT}`;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nk-test-'));

const proc = spawn('node', ['server/index.js'], {
  env: {
    ...process.env,
    PORT: String(PORT),
    DATA_DIR: tmpDir,
    SEED_DEMO: 'true',
    NODE_ENV: 'development',
    CHAPA_WEBHOOK_SECRET: 'test-webhook-secret'
  },
  stdio: ['ignore', 'pipe', 'pipe']
});

async function waitForServer() {
  for (let i = 0; i < 40; i++) {
    try {
      const r = await fetch(`${BASE}/api/health`);
      if (r.ok) return;
    } catch {}
    await new Promise(r => setTimeout(r, 150));
  }
  throw new Error('Server did not start in time');
}

function cookieFrom(res) {
  const raw = res.headers.get('set-cookie') || '';
  return raw.split(';')[0] || '';
}

async function req(p, { method = 'GET', body, cookie, headers = {} } = {}) {
  const h = { ...headers };
  if (body !== undefined && typeof body !== 'string') {
    h['Content-Type'] = 'application/json';
    body = JSON.stringify(body);
  }
  if (cookie) h.Cookie = cookie;
  const r = await fetch(`${BASE}${p}`, { method, headers: h, body });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: r.status, res: r, text, json };
}

try {
  await waitForServer();
  console.log('✓ Server started');

  // 1. Existing single-restaurant routes preserved
  let r = await req('/api/health');
  assert.equal(r.status, 200);
  assert.equal(r.json.ok, true);

  r = await req('/api/bootstrap');
  assert.equal(r.status, 200);
  assert.equal(r.json.products.length, 14);
  console.log('✓ Legacy /api/health & /api/bootstrap preserved (14 products)');

  // 2. Portal HTML routes
  for (const p of ['/', '/super-admin', '/register', '/owner']) {
    r = await req(p);
    assert.equal(r.status, 200, `Expected 200 for ${p}`);
    assert.match(r.text, /<!doctype html>/i);
  }
  console.log('✓ All portal HTML routes serve cleanly');

  // 3. Super Admin auth guard
  r = await req('/api/super-admin/overview');
  assert.equal(r.status, 401);

  const adminLogin = await req('/api/saas/auth/login', {
    method: 'POST',
    body: { email: 'admin@netkitchen.local', password: 'Admin@2027!' }
  });
  assert.equal(adminLogin.status, 200);
  assert.equal(adminLogin.json.user.isPlatformAdmin, true);
  const adminCookie = cookieFrom(adminLogin.res);

  r = await req('/api/super-admin/overview', { cookie: adminCookie });
  assert.equal(r.status, 200);
  assert.ok(r.json.overview.totalRestaurants >= 1);
  assert.ok(r.json.overview.pendingApplications >= 1);
  console.log('✓ Super Admin login & overview KPIs verified');

  // 4. Full owner onboarding: register -> unverified blocked -> verify -> submit -> reject -> resubmit -> approve
  const reg = await req('/api/saas/auth/register', {
    method: 'POST',
    body: { fullName: 'Abebe Kebede', email: 'abebe@test.et', phone: '+251911998877', password: 'StrongPassword1!' }
  });
  assert.equal(reg.status, 201);
  const ownerCookie = cookieFrom(reg.res);
  const vToken = reg.json.verificationToken;
  assert.ok(vToken);

  // Non-admin blocked from super-admin
  r = await req('/api/super-admin/overview', { cookie: ownerCookie });
  assert.equal(r.status, 403);

  // Unverified blocked from submitting application
  r = await req('/api/saas/applications', {
    method: 'POST', cookie: ownerCookie,
    body: { restaurantName: 'Abebe Kitfo', phone: '+251911998877', address: 'Megenagna', city: 'Addis Ababa' }
  });
  assert.equal(r.status, 400);

  // Verify email
  r = await req('/api/saas/auth/verify-email', { method: 'POST', body: { token: vToken } });
  assert.equal(r.status, 200);
  assert.equal(r.json.user.emailVerified, true);

  // Submit application
  r = await req('/api/saas/applications', {
    method: 'POST', cookie: ownerCookie,
    body: { restaurantName: 'Abebe Kitfo', requestedSlug: 'abebe-kitfo', phone: '+251911998877', address: 'Megenagna', city: 'Addis Ababa', billingCycle: 'annual' }
  });
  assert.equal(r.status, 201);
  const appId = r.json.application.id;

  // Reject with reason
  r = await req(`/api/super-admin/applications/${appId}/reject`, {
    method: 'POST', cookie: adminCookie, body: { reason: 'Please add street number.' }
  });
  assert.equal(r.status, 200);
  assert.equal(r.json.application.status, 'rejected');

  // Resubmit
  r = await req(`/api/saas/applications/${appId}/resubmit`, {
    method: 'POST', cookie: ownerCookie, body: { address: 'Megenagna Plaza #12' }
  });
  assert.equal(r.status, 200);
  assert.equal(r.json.application.status, 'pending');
  assert.equal(r.json.application.submission_number, 2);

  // Approve
  r = await req(`/api/super-admin/applications/${appId}/approve`, { method: 'POST', cookie: adminCookie });
  assert.equal(r.status, 200);
  const restId = r.json.restaurant.id;
  assert.equal(r.json.restaurant.status, 'active');
  console.log('✓ Onboarding workflow (verify → submit → reject → resubmit → approve) verified');

  // 5. Multi-branch + cryptographic QR token rotation & isolation
  const ownerRests = await req('/api/saas/owner/restaurants', { cookie: ownerCookie });
  assert.equal(ownerRests.status, 200);
  const mainBranchId = ownerRests.json.restaurants[0].branches[0].id;

  // Starter plan defaults to max_branches = 1, so adding a 2nd branch is enforced!
  const branchDenied = await req(`/api/saas/owner/restaurants/${restId}/branches`, {
    method: 'POST', cookie: ownerCookie, body: { name: 'Second Branch', code: 'BR2' }
  });
  assert.equal(branchDenied.status, 400);
  assert.match(branchDenied.json.error, /Branch limit reached/i);

  // Create table & resolve opaque QR token
  const tblRes = await req(`/api/saas/owner/restaurants/${restId}/branches/${mainBranchId}/tables`, {
    method: 'POST', cookie: ownerCookie, body: { tableNumber: '7', label: 'Garden 7', capacity: 4 }
  });
  assert.equal(tblRes.status, 201);
  const tbl = tblRes.json.table;
  assert.ok(tbl.qr_token.length >= 20);

  const qrInfo = await req(`/api/saas/qr/${tbl.qr_token}`);
  assert.equal(qrInfo.status, 200);
  assert.equal(qrInfo.json.tableSession.tableLabel, 'Garden 7');
  assert.equal(qrInfo.json.tableSession.table_number, undefined); // never leaks raw table number

  const assist = await req(`/api/saas/qr/${tbl.qr_token}/request`, { method: 'POST', body: { type: 'bill' } });
  assert.equal(assist.status, 200);
  assert.equal(assist.json.sessionStatus, 'bill_requested');

  // Rotate QR token -> old token immediately invalid
  const rot = await req(`/api/saas/owner/tables/${tbl.id}/rotate-qr`, { method: 'POST', cookie: ownerCookie });
  assert.equal(rot.status, 200);
  const oldQrCheck = await req(`/api/saas/qr/${tbl.qr_token}`);
  assert.equal(oldQrCheck.status, 404);
  const newQrCheck = await req(`/api/saas/qr/${rot.json.table.qr_token}`);
  assert.equal(newQrCheck.status, 200);
  console.log('✓ Plan limit enforcement, opaque QR session & QR rotation verified');

  // 6. Employee RBAC backend enforcement
  r = await req(`/api/saas/owner/restaurants/${restId}/members`, {
    method: 'POST', cookie: ownerCookie,
    body: { fullName: 'Chef Dawit', email: 'chef@abebe.et', roleCode: 'chef', password: 'ChefPassword1!', branchId: mainBranchId }
  });
  assert.equal(r.status, 201);

  const chefLogin = await req('/api/saas/auth/login', {
    method: 'POST', body: { email: 'chef@abebe.et', password: 'ChefPassword1!' }
  });
  const chefCookie = cookieFrom(chefLogin.res);
  const chefCreateBranch = await req(`/api/saas/owner/restaurants/${restId}/branches`, {
    method: 'POST', cookie: chefCookie, body: { name: 'Unauthorized Branch', code: 'NOPE' }
  });
  assert.equal(chefCreateBranch.status, 400);
  assert.match(chefCreateBranch.json.error, /Insufficient permissions/i);
  console.log('✓ Backend RBAC permission enforcement verified');

  // 7. Payment providers, idempotency & HMAC webhook validation
  r = await req('/api/payments/providers');
  assert.equal(r.status, 200);
  assert.deepEqual(r.json.providers.map(p => p.id).sort(), ['arifpay', 'cash', 'chapa', 'telebirr']);

  const pay1 = await req('/api/payments/checkout', {
    method: 'POST', body: { provider: 'cash', amount: 520, currency: 'ETB', idempotencyKey: 'idem-abc-123' }
  });
  assert.equal(pay1.status, 201);
  assert.equal(pay1.json.duplicate, false);

  const pay2 = await req('/api/payments/checkout', {
    method: 'POST', body: { provider: 'cash', amount: 520, currency: 'ETB', idempotencyKey: 'idem-abc-123' }
  });
  assert.equal(pay2.status, 200);
  assert.equal(pay2.json.duplicate, true);

  // Unsigned webhook rejected
  const badHook = await req('/api/payments/webhooks/chapa', {
    method: 'POST', body: { event_id: 'evt_1', status: 'success' }
  });
  assert.equal(badHook.status, 401);

  // Signed webhook accepted & duplicate detected
  const hookBody = JSON.stringify({ event_id: 'evt_signed_1', status: 'success' });
  const sig = crypto.createHmac('sha256', 'test-webhook-secret').update(hookBody).digest('hex');
  const goodHook1 = await req('/api/payments/webhooks/chapa', {
    method: 'POST', body: hookBody, headers: { 'Content-Type': 'application/json', 'chapa-signature': sig }
  });
  assert.equal(goodHook1.status, 200);
  assert.equal(goodHook1.json.duplicate, false);
  const goodHook2 = await req('/api/payments/webhooks/chapa', {
    method: 'POST', body: hookBody, headers: { 'Content-Type': 'application/json', 'chapa-signature': sig }
  });
  assert.equal(goodHook2.status, 200);
  assert.equal(goodHook2.json.duplicate, true);
  console.log('✓ Payment adapter registry, idempotency & HMAC webhooks verified');

  console.log('\nALL SAAS & LEGACY CHECKS PASSED!');
} finally {
  proc.kill('SIGTERM');
  await new Promise(r => proc.on('exit', r));
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
