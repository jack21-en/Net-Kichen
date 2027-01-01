import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { hashToken, createSessionToken, SESSION_TTL_MS } from './auth.js';

export const SAAS_SESSION_COOKIE = 'nk_saas_session';

function hashPassword(pw) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(String(pw), salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(pw, stored) {
  if (!stored || !String(stored).includes(':')) return false;
  const [salt, expectedHex] = String(stored).split(':');
  if (!salt || !expectedHex) return false;
  const derived = crypto.scryptSync(String(pw), salt, 64);
  const expected = Buffer.from(expectedHex, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function safeStr(v, max = 500) {
  if (v === null || v === undefined) return '';
  return String(v).trim().slice(0, max);
}

function safeSlug(v) {
  return safeStr(v, 80)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || `restaurant-${crypto.randomBytes(3).toString('hex')}`;
}

function safeNum(v, fallback = 0, min = 0, max = 1e9) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function parseJson(raw, fallback) {
  try { return raw ? JSON.parse(raw) : fallback; } catch { return fallback; }
}

function genId() {
  return crypto.randomUUID();
}

function genToken(bytes = 18) {
  return crypto.randomBytes(bytes).toString('base64url');
}

const ALL_PERMISSIONS = [
  ['overview.view', 'overview', 'View dashboard overview and KPIs'],
  ['orders.view', 'orders', 'View orders'],
  ['orders.manage', 'orders', 'Create, update, and fulfill orders'],
  ['pos.use', 'pos', 'Use POS to place manual counter orders'],
  ['kds.use', 'kds', 'Access Kitchen Display System'],
  ['menu.manage', 'menu', 'Manage categories, products, prices, modifiers, and promos'],
  ['tables.manage', 'tables', 'Manage tables, QR codes, and sessions'],
  ['inventory.view', 'inventory', 'View inventory and stock levels'],
  ['inventory.manage', 'inventory', 'Record stock movements, purchases, wastage, and transfers'],
  ['finance.view', 'finance', 'View sales and financial summaries'],
  ['finance.manage', 'finance', 'Manage expenses, refunds, and cash reconciliation'],
  ['payments.view', 'payments', 'View and verify payments'],
  ['reservations.manage', 'reservations', 'Manage customer table reservations'],
  ['customers.view', 'customers', 'View customer directory and order history'],
  ['loyalty.manage', 'loyalty', 'Manage loyalty rules, stamps, and reward redemptions'],
  ['employees.manage', 'employees', 'Invite and configure employee roles and permissions'],
  ['branches.manage', 'branches', 'Create and configure restaurant branches'],
  ['reports.view', 'reports', 'View branch and consolidated reports'],
  ['settings.manage', 'settings', 'Update restaurant and branch settings'],
  ['subscription.manage', 'subscription', 'Manage SaaS subscription and invoices'],
  ['audit.view', 'audit', 'View restaurant audit logs']
];

const ROLE_DEFS = [
  ['owner', 'Restaurant Owner', ALL_PERMISSIONS.map(p => p[0])],
  ['manager', 'Manager', ALL_PERMISSIONS.map(p => p[0]).filter(c => c !== 'branches.manage' && c !== 'subscription.manage')],
  ['cashier', 'Cashier', ['orders.view', 'orders.manage', 'pos.use', 'payments.view', 'finance.view', 'customers.view', 'loyalty.manage']],
  ['waiter', 'Waiter', ['orders.view', 'orders.manage', 'pos.use', 'tables.manage', 'reservations.manage', 'payments.view']],
  ['chef', 'Chef', ['orders.view', 'kds.use']],
  ['inventory_manager', 'Inventory Manager', ['inventory.view', 'inventory.manage', 'reports.view']]
];

export function createSaasDatabase({ dbPath, seedDemo = true }) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      full_name TEXT NOT NULL,
      phone TEXT NOT NULL DEFAULT '',
      is_platform_admin INTEGER NOT NULL DEFAULT 0,
      email_verified_at INTEGER,
      verify_token_hash TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS saas_sessions (
      token_hash TEXT PRIMARY KEY,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS platform_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      brand_name TEXT NOT NULL DEFAULT 'NET Kitchen',
      brand_tagline TEXT NOT NULL DEFAULT 'Multi-Restaurant Ordering & Operations SaaS',
      registration_mode TEXT NOT NULL DEFAULT 'manual_approval',
      maintenance_mode INTEGER NOT NULL DEFAULT 0,
      maintenance_message TEXT NOT NULL DEFAULT '',
      support_email TEXT NOT NULL DEFAULT '',
      default_currency TEXT NOT NULL DEFAULT 'ETB',
      payment_providers_json TEXT NOT NULL,
      notification_config_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS permissions (
      code TEXT PRIMARY KEY,
      module TEXT NOT NULL,
      description TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS roles (
      code TEXT PRIMARY KEY,
      label TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS role_permissions (
      role_code TEXT NOT NULL REFERENCES roles(code) ON DELETE CASCADE,
      permission_code TEXT NOT NULL REFERENCES permissions(code) ON DELETE CASCADE,
      PRIMARY KEY (role_code, permission_code)
    );

    CREATE TABLE IF NOT EXISTS subscription_plans (
      id TEXT PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      currency TEXT NOT NULL DEFAULT 'ETB',
      monthly_price REAL NOT NULL DEFAULT 0,
      annual_price REAL NOT NULL DEFAULT 0,
      trial_days INTEGER NOT NULL DEFAULT 0,
      grace_period_days INTEGER NOT NULL DEFAULT 7,
      max_branches INTEGER NOT NULL DEFAULT 1,
      max_employees INTEGER NOT NULL DEFAULT 10,
      max_tables_per_branch INTEGER NOT NULL DEFAULT 20,
      features_json TEXT NOT NULL DEFAULT '{}',
      is_active INTEGER NOT NULL DEFAULT 1,
      is_sample_default INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS restaurants (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL REFERENCES users(id),
      slug TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      logo_url TEXT NOT NULL DEFAULT '',
      cover_url TEXT NOT NULL DEFAULT '',
      primary_color TEXT NOT NULL DEFAULT '#e8590c',
      secondary_color TEXT NOT NULL DEFAULT '#12633f',
      phone TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      city TEXT NOT NULL DEFAULT '',
      operating_hours_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'pending_review',
      suspended_reason TEXT NOT NULL DEFAULT '',
      verified_at INTEGER,
      verified_by TEXT REFERENCES users(id),
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS restaurant_applications (
      id TEXT PRIMARY KEY,
      owner_id TEXT NOT NULL REFERENCES users(id),
      restaurant_id TEXT REFERENCES restaurants(id),
      plan_id TEXT REFERENCES subscription_plans(id),
      billing_cycle TEXT NOT NULL DEFAULT 'monthly',
      restaurant_name TEXT NOT NULL,
      requested_slug TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      logo_url TEXT NOT NULL DEFAULT '',
      cover_url TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL,
      address TEXT NOT NULL,
      city TEXT NOT NULL,
      operating_hours_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'pending',
      rejection_reason TEXT NOT NULL DEFAULT '',
      submission_number INTEGER NOT NULL DEFAULT 1,
      reviewed_by TEXT REFERENCES users(id),
      reviewed_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS branches (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      code TEXT NOT NULL,
      address TEXT NOT NULL DEFAULT '',
      city TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      operating_hours_json TEXT NOT NULL DEFAULT '{}',
      is_primary INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      delivery_enabled INTEGER NOT NULL DEFAULT 1,
      pickup_enabled INTEGER NOT NULL DEFAULT 1,
      dine_in_enabled INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE (restaurant_id, code)
    );

    CREATE TABLE IF NOT EXISTS restaurant_members (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      branch_id TEXT REFERENCES branches(id) ON DELETE SET NULL,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role_code TEXT NOT NULL REFERENCES roles(code),
      custom_permissions_json TEXT NOT NULL DEFAULT '{"grant":[],"revoke":[]}',
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS subscriptions (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL UNIQUE REFERENCES restaurants(id) ON DELETE CASCADE,
      plan_id TEXT NOT NULL REFERENCES subscription_plans(id),
      billing_cycle TEXT NOT NULL DEFAULT 'monthly',
      status TEXT NOT NULL DEFAULT 'trialing',
      price_locked REAL NOT NULL DEFAULT 0,
      currency TEXT NOT NULL DEFAULT 'ETB',
      trial_ends_at INTEGER,
      current_period_start INTEGER NOT NULL,
      current_period_end INTEGER NOT NULL,
      grace_ends_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS subscription_invoices (
      id TEXT PRIMARY KEY,
      invoice_number TEXT NOT NULL UNIQUE,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      subscription_id TEXT NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
      billing_cycle TEXT NOT NULL,
      amount REAL NOT NULL DEFAULT 0,
      currency TEXT NOT NULL DEFAULT 'ETB',
      status TEXT NOT NULL DEFAULT 'open',
      provider TEXT NOT NULL DEFAULT '',
      provider_reference TEXT NOT NULL DEFAULT '',
      failure_reason TEXT NOT NULL DEFAULT '',
      due_at INTEGER NOT NULL,
      paid_at INTEGER,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS branch_tables (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      table_number TEXT NOT NULL,
      label TEXT NOT NULL DEFAULT '',
      capacity INTEGER NOT NULL DEFAULT 4,
      qr_token TEXT NOT NULL UNIQUE,
      qr_enabled INTEGER NOT NULL DEFAULT 1,
      status TEXT NOT NULL DEFAULT 'available',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE (branch_id, table_number)
    );

    CREATE TABLE IF NOT EXISTS table_sessions (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      table_id TEXT NOT NULL REFERENCES branch_tables(id) ON DELETE CASCADE,
      session_token TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL DEFAULT 'open',
      waiter_requested_at INTEGER,
      bill_requested_at INTEGER,
      opened_at INTEGER NOT NULL,
      closed_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS saas_payments (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT REFERENCES restaurants(id) ON DELETE SET NULL,
      idempotency_key TEXT NOT NULL UNIQUE,
      provider TEXT NOT NULL,
      amount REAL NOT NULL DEFAULT 0,
      currency TEXT NOT NULL DEFAULT 'ETB',
      status TEXT NOT NULL DEFAULT 'pending',
      reference TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS payment_webhooks (
      id TEXT PRIMARY KEY,
      provider TEXT NOT NULL,
      external_event_id TEXT NOT NULL,
      signature_valid INTEGER NOT NULL DEFAULT 0,
      payload_json TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      UNIQUE (provider, external_event_id)
    );

    CREATE TABLE IF NOT EXISTS notifications (
      id TEXT PRIMARY KEY,
      recipient_user_id TEXT REFERENCES users(id) ON DELETE CASCADE,
      restaurant_id TEXT REFERENCES restaurants(id) ON DELETE CASCADE,
      category TEXT NOT NULL,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      read_at INTEGER,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS saas_audit_logs (
      id TEXT PRIMARY KEY,
      scope TEXT NOT NULL,
      restaurant_id TEXT,
      actor_user_id TEXT,
      actor_email TEXT NOT NULL DEFAULT '',
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT NOT NULL DEFAULT '',
      details_json TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL
    );
  `);

  function runTx(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const res = fn();
      db.exec('COMMIT');
      return res;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  function logAudit({ scope = 'platform', restaurantId = null, actor = null, action, entityType, entityId = '', details = {} }) {
    db.prepare(`
      INSERT INTO saas_audit_logs (id, scope, restaurant_id, actor_user_id, actor_email, action, entity_type, entity_id, details_json, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(genId(), scope, restaurantId, actor?.id || null, actor?.email || '', action, entityType, String(entityId || ''), JSON.stringify(details || {}), Date.now());
  }

  function seedBase() {
    const now = Date.now();
    db.prepare(`
      INSERT OR IGNORE INTO platform_settings (id, payment_providers_json, notification_config_json, updated_at)
      VALUES (1, ?, ?, ?)
    `).run(
      JSON.stringify({
        chapa: { enabled: false, configured: false },
        telebirr: { enabled: false, configured: false },
        arifpay: { enabled: false, configured: false },
        cash: { enabled: true, configured: true }
      }),
      JSON.stringify({ in_app: true, email: true, sms: false, whatsapp: false }),
      now
    );

    const insPerm = db.prepare('INSERT OR IGNORE INTO permissions (code, module, description) VALUES (?, ?, ?)');
    for (const [code, mod, desc] of ALL_PERMISSIONS) insPerm.run(code, mod, desc);

    const insRole = db.prepare('INSERT OR IGNORE INTO roles (code, label) VALUES (?, ?)');
    const insRp = db.prepare('INSERT OR IGNORE INTO role_permissions (role_code, permission_code) VALUES (?, ?)');
    for (const [code, label, perms] of ROLE_DEFS) {
      insRole.run(code, label);
      for (const perm of perms) insRp.run(code, perm);
    }

    const planCount = db.prepare('SELECT COUNT(*) AS c FROM subscription_plans').get().c;
    if (planCount === 0) {
      const insPlan = db.prepare(`
        INSERT INTO subscription_plans
          (id, code, name, description, currency, monthly_price, annual_price, trial_days, grace_period_days, max_branches, max_employees, max_tables_per_branch, features_json, is_active, is_sample_default, sort_order, created_at, updated_at)
        VALUES (?, ?, ?, ?, 'ETB', ?, ?, ?, 7, ?, ?, ?, ?, 1, 1, ?, ?, ?)
      `);
      insPlan.run(genId(), 'starter-sample', 'Starter (Draft)', 'Sample single-branch plan — pricing & limits pending approval.', 1500, 15000, 14, 1, 8, 15, JSON.stringify({ qr_ordering: true, pos: true, kds: true, loyalty: true, inventory: false }), 1, now, now);
      insPlan.run(genId(), 'growth-sample', 'Growth (Draft)', 'Sample multi-branch plan — pricing & limits pending approval.', 3500, 35000, 14, 3, 25, 40, JSON.stringify({ qr_ordering: true, pos: true, kds: true, loyalty: true, inventory: true, consolidated_reports: true }), 2, now, now);
      insPlan.run(genId(), 'enterprise-sample', 'Enterprise (Draft)', 'Sample chain plan — pricing & limits pending approval.', 7500, 75000, 14, 15, 100, 100, JSON.stringify({ qr_ordering: true, pos: true, kds: true, loyalty: true, inventory: true, consolidated_reports: true, priority_support: true }), 3, now, now);
    }

    // Securely provision Super Admin from env vars if provided
    const envAdminEmail = safeStr(process.env.SUPER_ADMIN_EMAIL, 160).toLowerCase();
    const envAdminPw = String(process.env.SUPER_ADMIN_PASSWORD || '');
    if (envAdminEmail && envAdminPw.length >= 8) {
      const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(envAdminEmail);
      if (!existing) {
        db.prepare(`
          INSERT INTO users (id, email, password_hash, full_name, is_platform_admin, email_verified_at, created_at, updated_at)
          VALUES (?, ?, ?, ?, 1, ?, ?, ?)
        `).run(genId(), envAdminEmail, hashPassword(envAdminPw), 'Platform Super Admin', now, now, now);
      }
    }

    if (seedDemo && process.env.NODE_ENV !== 'production') {
      const adminExists = db.prepare('SELECT COUNT(*) AS c FROM users WHERE is_platform_admin = 1').get().c;
      if (adminExists === 0) {
        const adminId = genId();
        db.prepare(`
          INSERT INTO users (id, email, password_hash, full_name, is_platform_admin, email_verified_at, created_at, updated_at)
          VALUES (?, 'admin@netkitchen.local', ?, 'Platform Super Admin (Dev)', 1, ?, ?, ?)
        `).run(adminId, hashPassword('Admin@2027!'), now, now, now);

        const growthPlan = db.prepare("SELECT * FROM subscription_plans WHERE code = 'growth-sample'").get();
        const ownerId = genId();
        db.prepare(`
          INSERT INTO users (id, email, password_hash, full_name, phone, email_verified_at, created_at, updated_at)
          VALUES (?, 'owner@netkitchen.local', ?, 'Selamawit Bekele', '+251911223344', ?, ?, ?)
        `).run(ownerId, hashPassword('Owner@2027!'), now, now, now);

        const restId = genId();
        db.prepare(`
          INSERT INTO restaurants (id, owner_id, slug, name, description, phone, address, city, status, verified_at, verified_by, created_at, updated_at)
          VALUES (?, ?, 'net-kitchen-bole', 'NET Kitchen — Bole Flagship', 'Ethiopian food, buna ceremony & smoothies', '+251110000000', 'Bole Road near Edna Mall', 'Addis Ababa', 'active', ?, ?, ?, ?)
        `).run(restId, ownerId, now, adminId, now, now);

        const branchA = genId();
        const branchB = genId();
        db.prepare(`
          INSERT INTO branches (id, restaurant_id, name, code, address, city, phone, is_primary, created_at, updated_at)
          VALUES (?, ?, 'Bole Branch', 'BOLE', 'Bole Road near Edna Mall', 'Addis Ababa', '+251110000000', 1, ?, ?),
                 (?, ?, 'Kazanchis Branch', 'KZN', 'Kazanchis Business District', 'Addis Ababa', '+251110000001', 0, ?, ?)
        `).run(branchA, restId, now, now, branchB, restId, now, now);

        db.prepare(`
          INSERT INTO restaurant_members (id, restaurant_id, branch_id, user_id, role_code, created_at, updated_at)
          VALUES (?, ?, NULL, ?, 'owner', ?, ?)
        `).run(genId(), restId, ownerId, now, now);

        const insTable = db.prepare(`
          INSERT INTO branch_tables (id, restaurant_id, branch_id, table_number, label, capacity, qr_token, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, 4, ?, ?, ?)
        `);
        insTable.run(genId(), restId, branchA, '1', 'Window 1', genToken(18), now, now);
        insTable.run(genId(), restId, branchA, '2', 'Buna Corner', genToken(18), now, now);
        insTable.run(genId(), restId, branchB, '1', 'Main Hall 1', genToken(18), now, now);

        if (growthPlan) {
          const subId = genId();
          const periodEnd = now + 30 * 86400000;
          db.prepare(`
            INSERT INTO subscriptions (id, restaurant_id, plan_id, billing_cycle, status, price_locked, currency, current_period_start, current_period_end, created_at, updated_at)
            VALUES (?, ?, ?, 'monthly', 'active', ?, 'ETB', ?, ?, ?, ?)
          `).run(subId, restId, growthPlan.id, growthPlan.monthly_price, now, periodEnd, now, now);

          db.prepare(`
            INSERT INTO subscription_invoices (id, invoice_number, restaurant_id, subscription_id, billing_cycle, amount, currency, status, provider, due_at, paid_at, created_at)
            VALUES (?, 'INV-2027-0001', ?, ?, 'monthly', ?, 'ETB', 'paid', 'manual', ?, ?, ?)
          `).run(genId(), restId, subId, growthPlan.monthly_price, now, now, now);
        }

        // One pending application for Super Admin review
        const applicantId = genId();
        db.prepare(`
          INSERT INTO users (id, email, password_hash, full_name, phone, email_verified_at, created_at, updated_at)
          VALUES (?, 'habesha@example.et', ?, 'Dawit Tesfaye', '+251922445566', ?, ?, ?)
        `).run(applicantId, hashPassword('Demo@2027!'), now, now, now);

        db.prepare(`
          INSERT INTO restaurant_applications (id, owner_id, plan_id, billing_cycle, restaurant_name, requested_slug, description, phone, address, city, status, created_at, updated_at)
          VALUES (?, ?, ?, 'annual', 'Piassa Heritage Grill', 'piassa-heritage-grill', 'Traditional Ethiopian grill & buna lounge', '+251922445566', 'Churchill Ave, Piassa', 'Addis Ababa', 'pending', ?, ?)
        `).run(genId(), applicantId, growthPlan?.id || null, now, now);

        logAudit({
          scope: 'platform',
          actor: { id: adminId, email: 'admin@netkitchen.local' },
          action: 'seed.initialized',
          entityType: 'platform',
          entityId: '1',
          details: { note: 'Development sample data initialized (non-production)' }
        });
      }
    }
  }

  seedBase();

  function getUserPermissions(userId, restaurantId, branchId = null) {
    const user = db.prepare('SELECT id, is_platform_admin FROM users WHERE id = ?').get(userId);
    if (!user) return [];
    if (user.is_platform_admin) return ALL_PERMISSIONS.map(p => p[0]);
    const rest = db.prepare('SELECT owner_id FROM restaurants WHERE id = ?').get(restaurantId);
    if (rest && rest.owner_id === userId) return ALL_PERMISSIONS.map(p => p[0]);

    const rows = db.prepare(`
      SELECT role_code, custom_permissions_json, branch_id
      FROM restaurant_members
      WHERE restaurant_id = ? AND user_id = ? AND is_active = 1
    `).all(restaurantId, userId);

    const set = new Set();
    for (const r of rows) {
      if (r.branch_id && branchId && r.branch_id !== branchId) continue;
      const rolePerms = db.prepare('SELECT permission_code FROM role_permissions WHERE role_code = ?').all(r.role_code);
      for (const rp of rolePerms) set.add(rp.permission_code);
      const custom = parseJson(r.custom_permissions_json, { grant: [], revoke: [] });
      for (const g of custom.grant || []) set.add(g);
      for (const rev of custom.revoke || []) set.delete(rev);
    }
    return [...set];
  }

  function hasPermission(userId, restaurantId, permission, branchId = null) {
    return getUserPermissions(userId, restaurantId, branchId).includes(permission);
  }

  function mapUser(u) {
    if (!u) return null;
    const memberships = db.prepare(`
      SELECT m.id, m.restaurant_id, m.branch_id, m.role_code, m.is_active,
             r.name AS restaurant_name, r.slug AS restaurant_slug, r.status AS restaurant_status,
             b.name AS branch_name
      FROM restaurant_members m
      JOIN restaurants r ON r.id = m.restaurant_id
      LEFT JOIN branches b ON b.id = m.branch_id
      WHERE m.user_id = ?
    `).all(u.id);
    return {
      id: u.id,
      email: u.email,
      fullName: u.full_name,
      phone: u.phone,
      isPlatformAdmin: !!u.is_platform_admin,
      emailVerified: !!u.email_verified_at,
      memberships: memberships.map(m => ({
        ...m,
        isActive: !!m.is_active,
        permissions: getUserPermissions(u.id, m.restaurant_id, m.branch_id)
      })),
      createdAt: u.created_at
    };
  }

  function mapPlan(p) {
    if (!p) return null;
    return {
      id: p.id,
      code: p.code,
      name: p.name,
      description: p.description,
      currency: p.currency,
      monthlyPrice: p.monthly_price,
      annualPrice: p.annual_price,
      trialDays: p.trial_days,
      gracePeriodDays: p.grace_period_days,
      maxBranches: p.max_branches,
      maxEmployees: p.max_employees,
      maxTablesPerBranch: p.max_tables_per_branch,
      features: parseJson(p.features_json, {}),
      isActive: !!p.is_active,
      isSampleDefault: !!p.is_sample_default,
      sortOrder: p.sort_order
    };
  }

  // ---- Auth ----
  function registerUser({ email, password, fullName, phone = '' }) {
    const cleanEmail = safeStr(email, 160).toLowerCase();
    const cleanName = safeStr(fullName, 120);
    if (!cleanEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
      return { error: 'Please provide a valid email address.' };
    }
    if (!password || String(password).length < 8) {
      return { error: 'Password must be at least 8 characters.' };
    }
    if (!cleanName) return { error: 'Full name is required.' };
    const existing = db.prepare('SELECT id FROM users WHERE email = ?').get(cleanEmail);
    if (existing) return { error: 'An account with this email already exists.' };

    const settings = db.prepare('SELECT registration_mode FROM platform_settings WHERE id = 1').get();
    if (settings?.registration_mode === 'closed') {
      return { error: 'New restaurant registrations are temporarily closed.' };
    }

    const verifyToken = genToken(20);
    const id = genId();
    const now = Date.now();
    db.prepare(`
      INSERT INTO users (id, email, password_hash, full_name, phone, is_platform_admin, verify_token_hash, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 0, ?, ?, ?)
    `).run(id, cleanEmail, hashPassword(password), cleanName, safeStr(phone, 40), hashToken(verifyToken), now, now);

    const sessionToken = createSessionToken();
    db.prepare('INSERT INTO saas_sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(
      hashToken(sessionToken), id, now, now + SESSION_TTL_MS
    );

    logAudit({ scope: 'platform', actor: { id, email: cleanEmail }, action: 'user.registered', entityType: 'user', entityId: id });
    return {
      user: mapUser(db.prepare('SELECT * FROM users WHERE id = ?').get(id)),
      token: sessionToken,
      // Returned in dev/non-SMTP mode so onboarding can be tested end-to-end
      verificationToken: process.env.NODE_ENV === 'production' ? undefined : verifyToken
    };
  }

  function verifyEmail(token) {
    if (!token) return { error: 'Verification token is required.' };
    const row = db.prepare('SELECT * FROM users WHERE verify_token_hash = ?').get(hashToken(String(token).trim()));
    if (!row) return { error: 'Invalid or already used verification token.' };
    const now = Date.now();
    db.prepare('UPDATE users SET email_verified_at = ?, verify_token_hash = NULL, updated_at = ? WHERE id = ?').run(now, now, row.id);
    logAudit({ scope: 'platform', actor: { id: row.id, email: row.email }, action: 'user.email_verified', entityType: 'user', entityId: row.id });
    return { user: mapUser(db.prepare('SELECT * FROM users WHERE id = ?').get(row.id)) };
  }

  function loginUser({ email, password }) {
    const cleanEmail = safeStr(email, 160).toLowerCase();
    const row = db.prepare('SELECT * FROM users WHERE email = ?').get(cleanEmail);
    if (!row || !verifyPassword(password, row.password_hash)) {
      return { error: 'Invalid email or password.' };
    }
    const token = createSessionToken();
    const now = Date.now();
    db.prepare('INSERT INTO saas_sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run(
      hashToken(token), row.id, now, now + SESSION_TTL_MS
    );
    return { token, user: mapUser(row) };
  }

  function getSessionUser(token) {
    if (!token) return null;
    const s = db.prepare('SELECT * FROM saas_sessions WHERE token_hash = ?').get(hashToken(token));
    if (!s) return null;
    if (s.expires_at <= Date.now()) {
      db.prepare('DELETE FROM saas_sessions WHERE token_hash = ?').run(s.token_hash);
      return null;
    }
    const u = db.prepare('SELECT * FROM users WHERE id = ?').get(s.user_id);
    return u ? mapUser(u) : null;
  }

  function revokeSession(token) {
    if (token) db.prepare('DELETE FROM saas_sessions WHERE token_hash = ?').run(hashToken(token));
  }

  // ---- Plans ----
  function listPlans({ includeInactive = false } = {}) {
    const rows = includeInactive
      ? db.prepare('SELECT * FROM subscription_plans ORDER BY sort_order ASC, monthly_price ASC').all()
      : db.prepare('SELECT * FROM subscription_plans WHERE is_active = 1 ORDER BY sort_order ASC, monthly_price ASC').all();
    return rows.map(mapPlan);
  }

  function createPlan(actor, body) {
    const name = safeStr(body.name, 80);
    if (!name) return { error: 'Plan name is required.' };
    const code = safeSlug(body.code || name);
    const exists = db.prepare('SELECT id FROM subscription_plans WHERE code = ?').get(code);
    if (exists) return { error: 'Plan code already exists.' };
    const id = genId();
    const now = Date.now();
    db.prepare(`
      INSERT INTO subscription_plans
        (id, code, name, description, currency, monthly_price, annual_price, trial_days, grace_period_days, max_branches, max_employees, max_tables_per_branch, features_json, is_active, is_sample_default, sort_order, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, ?, ?, ?)
    `).run(
      id, code, name, safeStr(body.description, 300), safeStr(body.currency || 'ETB', 8).toUpperCase(),
      safeNum(body.monthlyPrice, 0), safeNum(body.annualPrice, 0),
      Math.round(safeNum(body.trialDays, 0, 0, 365)), Math.round(safeNum(body.gracePeriodDays, 7, 0, 90)),
      Math.round(safeNum(body.maxBranches, 1, 1, 1000)), Math.round(safeNum(body.maxEmployees, 10, 1, 5000)),
      Math.round(safeNum(body.maxTablesPerBranch, 20, 1, 1000)),
      JSON.stringify(body.features && typeof body.features === 'object' ? body.features : {}),
      Math.round(safeNum(body.sortOrder, 10, 0, 999)), now, now
    );
    logAudit({ scope: 'platform', actor, action: 'plan.created', entityType: 'subscription_plan', entityId: id, details: { name, code } });
    return { plan: mapPlan(db.prepare('SELECT * FROM subscription_plans WHERE id = ?').get(id)) };
  }

  function updatePlan(actor, id, body) {
    const existing = db.prepare('SELECT * FROM subscription_plans WHERE id = ?').get(id);
    if (!existing) return { error: 'Plan not found.' };
    const now = Date.now();
    db.prepare(`
      UPDATE subscription_plans SET
        name = ?, description = ?, monthly_price = ?, annual_price = ?,
        trial_days = ?, grace_period_days = ?, max_branches = ?, max_employees = ?,
        max_tables_per_branch = ?, is_active = ?, is_sample_default = 0, updated_at = ?
      WHERE id = ?
    `).run(
      safeStr(body.name ?? existing.name, 80),
      safeStr(body.description ?? existing.description, 300),
      safeNum(body.monthlyPrice ?? existing.monthly_price, existing.monthly_price),
      safeNum(body.annualPrice ?? existing.annual_price, existing.annual_price),
      Math.round(safeNum(body.trialDays ?? existing.trial_days, existing.trial_days, 0, 365)),
      Math.round(safeNum(body.gracePeriodDays ?? existing.grace_period_days, existing.grace_period_days, 0, 90)),
      Math.round(safeNum(body.maxBranches ?? existing.max_branches, existing.max_branches, 1, 1000)),
      Math.round(safeNum(body.maxEmployees ?? existing.max_employees, existing.max_employees, 1, 5000)),
      Math.round(safeNum(body.maxTablesPerBranch ?? existing.max_tables_per_branch, existing.max_tables_per_branch, 1, 1000)),
      body.isActive === undefined ? existing.is_active : (body.isActive ? 1 : 0),
      now, id
    );
    logAudit({ scope: 'platform', actor, action: 'plan.updated', entityType: 'subscription_plan', entityId: id });
    return { plan: mapPlan(db.prepare('SELECT * FROM subscription_plans WHERE id = ?').get(id)) };
  }

  // ---- Applications & Onboarding ----
  function submitApplication(user, body) {
    if (!user.emailVerified) {
      return { error: 'Please verify your email address before submitting a restaurant application.' };
    }
    const name = safeStr(body.restaurantName, 120);
    const phone = safeStr(body.phone, 40);
    const address = safeStr(body.address, 200);
    const city = safeStr(body.city, 80);
    if (!name || !phone || !address || !city) {
      return { error: 'Restaurant name, phone, address, and city are required.' };
    }
    const requestedSlug = safeSlug(body.requestedSlug || name);
    const slugTaken = db.prepare('SELECT id FROM restaurants WHERE slug = ?').get(requestedSlug);
    if (slugTaken) return { error: 'That public URL slug is already taken. Please choose another.' };

    const billingCycle = body.billingCycle === 'annual' ? 'annual' : 'monthly';
    const plan = body.planId
      ? db.prepare('SELECT id FROM subscription_plans WHERE id = ? AND is_active = 1').get(body.planId)
      : db.prepare('SELECT id FROM subscription_plans WHERE is_active = 1 ORDER BY sort_order ASC LIMIT 1').get();
    if (!plan) return { error: 'Please select a valid active subscription plan.' };

    const id = genId();
    const now = Date.now();
    db.prepare(`
      INSERT INTO restaurant_applications
        (id, owner_id, plan_id, billing_cycle, restaurant_name, requested_slug, description, logo_url, cover_url, phone, address, city, operating_hours_json, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)
    `).run(
      id, user.id, plan.id, billingCycle, name, requestedSlug,
      safeStr(body.description, 400), safeStr(body.logoUrl, 1000), safeStr(body.coverUrl, 1000),
      phone, address, city, JSON.stringify(body.operatingHours || {}), now, now
    );

    const admins = db.prepare('SELECT id FROM users WHERE is_platform_admin = 1').all();
    const insNotif = db.prepare('INSERT INTO notifications (id, recipient_user_id, category, title, body, created_at) VALUES (?, ?, ?, ?, ?, ?)');
    for (const a of admins) {
      insNotif.run(genId(), a.id, 'application', 'New restaurant application', `${name} (${city}) is awaiting review.`, now);
    }

    logAudit({ scope: 'platform', actor: user, action: 'application.submitted', entityType: 'restaurant_application', entityId: id, details: { name, city } });
    return { application: db.prepare('SELECT * FROM restaurant_applications WHERE id = ?').get(id) };
  }

  function resubmitApplication(user, appId, body) {
    const app = db.prepare('SELECT * FROM restaurant_applications WHERE id = ? AND owner_id = ?').get(appId, user.id);
    if (!app) return { error: 'Application not found.' };
    if (app.status !== 'rejected') return { error: 'Only rejected applications can be resubmitted.' };
    const now = Date.now();
    const requestedSlug = safeSlug(body.requestedSlug || app.requested_slug);
    db.prepare(`
      UPDATE restaurant_applications SET
        restaurant_name = ?, requested_slug = ?, description = ?, phone = ?,
        address = ?, city = ?, status = 'pending', rejection_reason = '',
        submission_number = submission_number + 1, updated_at = ?
      WHERE id = ?
    `).run(
      safeStr(body.restaurantName || app.restaurant_name, 120),
      requestedSlug,
      safeStr(body.description ?? app.description, 400),
      safeStr(body.phone || app.phone, 40),
      safeStr(body.address || app.address, 200),
      safeStr(body.city || app.city, 80),
      now, appId
    );
    logAudit({ scope: 'platform', actor: user, action: 'application.resubmitted', entityType: 'restaurant_application', entityId: appId });
    return { application: db.prepare('SELECT * FROM restaurant_applications WHERE id = ?').get(appId) };
  }

  function approveApplication(admin, appId) {
    const app = db.prepare('SELECT * FROM restaurant_applications WHERE id = ?').get(appId);
    if (!app) return { error: 'Application not found.' };
    if (app.status !== 'pending') return { error: `Application is already ${app.status}.` };

    const slugConflict = db.prepare('SELECT id FROM restaurants WHERE slug = ?').get(app.requested_slug);
    if (slugConflict) return { error: `Slug "${app.requested_slug}" is already in use.` };

    const plan = app.plan_id
      ? db.prepare('SELECT * FROM subscription_plans WHERE id = ?').get(app.plan_id)
      : db.prepare('SELECT * FROM subscription_plans WHERE is_active = 1 ORDER BY sort_order ASC LIMIT 1').get();
    if (!plan) return { error: 'No active subscription plan available.' };

    const now = Date.now();
    const restId = genId();
    const branchId = genId();
    const subId = genId();
    const isTrial = plan.trial_days > 0;
    const price = app.billing_cycle === 'annual' ? plan.annual_price : plan.monthly_price;
    const periodMs = (app.billing_cycle === 'annual' ? 365 : 30) * 86400000;
    const trialEndsAt = isTrial ? now + plan.trial_days * 86400000 : null;

    runTx(() => {
      db.prepare(`
        INSERT INTO restaurants (id, owner_id, slug, name, description, logo_url, cover_url, phone, address, city, operating_hours_json, status, verified_at, verified_by, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?)
      `).run(restId, app.owner_id, app.requested_slug, app.restaurant_name, app.description, app.logo_url, app.cover_url, app.phone, app.address, app.city, app.operating_hours_json, now, admin.id, now, now);

      db.prepare(`
        INSERT INTO branches (id, restaurant_id, name, code, address, city, phone, operating_hours_json, is_primary, created_at, updated_at)
        VALUES (?, ?, 'Main Branch', 'MAIN', ?, ?, ?, ?, 1, ?, ?)
      `).run(branchId, restId, app.address, app.city, app.phone, app.operating_hours_json, now, now);

      db.prepare(`
        INSERT INTO restaurant_members (id, restaurant_id, branch_id, user_id, role_code, created_at, updated_at)
        VALUES (?, ?, NULL, ?, 'owner', ?, ?)
      `).run(genId(), restId, app.owner_id, now, now);

      db.prepare(`
        INSERT INTO subscriptions (id, restaurant_id, plan_id, billing_cycle, status, price_locked, currency, trial_ends_at, current_period_start, current_period_end, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(subId, restId, plan.id, app.billing_cycle, isTrial ? 'trialing' : 'active', price, plan.currency, trialEndsAt, now, now + periodMs, now, now);

      db.prepare(`
        INSERT INTO subscription_invoices (id, invoice_number, restaurant_id, subscription_id, billing_cycle, amount, currency, status, due_at, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)
      `).run(genId(), `INV-${new Date().getFullYear()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`, restId, subId, app.billing_cycle, price, plan.currency, trialEndsAt || (now + 7 * 86400000), now);

      db.prepare(`
        UPDATE restaurant_applications SET status = 'approved', restaurant_id = ?, reviewed_by = ?, reviewed_at = ?, updated_at = ? WHERE id = ?
      `).run(restId, admin.id, now, now, appId);

      db.prepare(`
        INSERT INTO notifications (id, recipient_user_id, restaurant_id, category, title, body, created_at)
        VALUES (?, ?, ?, 'application', 'Restaurant approved!', ?, ?)
      `).run(genId(), app.owner_id, restId, `${app.restaurant_name} is now active. Configure your menu, tables, and staff.`, now);
    });

    logAudit({ scope: 'platform', restaurantId: restId, actor: admin, action: 'application.approved', entityType: 'restaurant_application', entityId: appId, details: { restaurantId: restId, plan: plan.code } });
    return { restaurant: db.prepare('SELECT * FROM restaurants WHERE id = ?').get(restId) };
  }

  function rejectApplication(admin, appId, reason) {
    const cleanReason = safeStr(reason, 500);
    if (!cleanReason) return { error: 'A rejection reason is required.' };
    const app = db.prepare('SELECT * FROM restaurant_applications WHERE id = ?').get(appId);
    if (!app) return { error: 'Application not found.' };
    if (app.status !== 'pending') return { error: `Application is already ${app.status}.` };
    const now = Date.now();
    db.prepare(`
      UPDATE restaurant_applications SET status = 'rejected', rejection_reason = ?, reviewed_by = ?, reviewed_at = ?, updated_at = ? WHERE id = ?
    `).run(cleanReason, admin.id, now, now, appId);
    db.prepare(`
      INSERT INTO notifications (id, recipient_user_id, category, title, body, created_at)
      VALUES (?, ?, 'application', 'Application needs changes', ?, ?)
    `).run(genId(), app.owner_id, `${app.restaurant_name} was rejected: ${cleanReason}. You can update and resubmit.`, now);
    logAudit({ scope: 'platform', actor: admin, action: 'application.rejected', entityType: 'restaurant_application', entityId: appId, details: { reason: cleanReason } });
    return { application: db.prepare('SELECT * FROM restaurant_applications WHERE id = ?').get(appId) };
  }

  function setRestaurantStatus(admin, restaurantId, status, reason = '') {
    const rest = db.prepare('SELECT * FROM restaurants WHERE id = ?').get(restaurantId);
    if (!rest) return { error: 'Restaurant not found.' };
    const now = Date.now();
    db.prepare('UPDATE restaurants SET status = ?, suspended_reason = ?, updated_at = ? WHERE id = ?')
      .run(status, status === 'suspended' ? safeStr(reason, 400) : '', now, restaurantId);
    if (status === 'suspended') {
      db.prepare("UPDATE subscriptions SET status = 'suspended', updated_at = ? WHERE restaurant_id = ?").run(now, restaurantId);
    } else if (status === 'active') {
      db.prepare("UPDATE subscriptions SET status = 'active', updated_at = ? WHERE restaurant_id = ? AND status = 'suspended'").run(now, restaurantId);
    }
    logAudit({ scope: 'platform', restaurantId, actor: admin, action: `restaurant.${status}`, entityType: 'restaurant', entityId: restaurantId, details: { reason } });
    return { restaurant: db.prepare('SELECT * FROM restaurants WHERE id = ?').get(restaurantId) };
  }

  // ---- Branches, Tables (Secure QR) & Employees ----
  function createBranch(actor, restaurantId, body) {
    if (!actor.isPlatformAdmin && !hasPermission(actor.id, restaurantId, 'branches.manage')) {
      return { error: 'Insufficient permissions to manage branches.' };
    }
    const sub = db.prepare(`
      SELECT s.*, p.max_branches FROM subscriptions s
      JOIN subscription_plans p ON p.id = s.plan_id
      WHERE s.restaurant_id = ?
    `).get(restaurantId);
    const branchCount = db.prepare('SELECT COUNT(*) AS c FROM branches WHERE restaurant_id = ?').get(restaurantId).c;
    if (sub && branchCount >= sub.max_branches) {
      return { error: `Branch limit reached (${sub.max_branches} on your current plan). Upgrade to add more branches.` };
    }
    const name = safeStr(body.name, 100);
    if (!name) return { error: 'Branch name is required.' };
    const code = safeStr(body.code || name, 16).toUpperCase().replace(/[^A-Z0-9]/g, '') || `BR${branchCount + 1}`;
    const id = genId();
    const now = Date.now();
    try {
      db.prepare(`
        INSERT INTO branches (id, restaurant_id, name, code, address, city, phone, operating_hours_json, is_primary, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)
      `).run(id, restaurantId, name, code, safeStr(body.address, 200), safeStr(body.city, 80), safeStr(body.phone, 40), JSON.stringify(body.operatingHours || {}), now, now);
    } catch {
      return { error: 'Branch code already exists for this restaurant.' };
    }
    logAudit({ scope: 'restaurant', restaurantId, actor, action: 'branch.created', entityType: 'branch', entityId: id, details: { name, code } });
    return { branch: db.prepare('SELECT * FROM branches WHERE id = ?').get(id) };
  }

  function createTable(actor, restaurantId, branchId, body) {
    if (!actor.isPlatformAdmin && !hasPermission(actor.id, restaurantId, 'tables.manage', branchId)) {
      return { error: 'Insufficient permissions to manage tables.' };
    }
    const branch = db.prepare('SELECT id FROM branches WHERE id = ? AND restaurant_id = ?').get(branchId, restaurantId);
    if (!branch) return { error: 'Branch not found.' };
    const tableNumber = safeStr(body.tableNumber, 20);
    if (!tableNumber) return { error: 'Table number is required.' };
    const id = genId();
    const qrToken = genToken(18);
    const now = Date.now();
    try {
      db.prepare(`
        INSERT INTO branch_tables (id, restaurant_id, branch_id, table_number, label, capacity, qr_token, qr_enabled, status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 1, 'available', ?, ?)
      `).run(id, restaurantId, branchId, tableNumber, safeStr(body.label || `Table ${tableNumber}`, 60), Math.round(safeNum(body.capacity, 4, 1, 50)), qrToken, now, now);
    } catch {
      return { error: 'Table number already exists in this branch.' };
    }
    logAudit({ scope: 'restaurant', restaurantId, actor, action: 'table.created', entityType: 'table', entityId: id, details: { tableNumber } });
    return { table: db.prepare('SELECT * FROM branch_tables WHERE id = ?').get(id) };
  }

  function rotateTableQr(actor, tableId) {
    const tbl = db.prepare('SELECT * FROM branch_tables WHERE id = ?').get(tableId);
    if (!tbl) return { error: 'Table not found.' };
    if (!actor.isPlatformAdmin && !hasPermission(actor.id, tbl.restaurant_id, 'tables.manage', tbl.branch_id)) {
      return { error: 'Insufficient permissions.' };
    }
    const newToken = genToken(18);
    const now = Date.now();
    db.prepare('UPDATE branch_tables SET qr_token = ?, updated_at = ? WHERE id = ?').run(newToken, now, tableId);
    logAudit({ scope: 'restaurant', restaurantId: tbl.restaurant_id, actor, action: 'table.qr_rotated', entityType: 'table', entityId: tableId });
    return { table: db.prepare('SELECT * FROM branch_tables WHERE id = ?').get(tableId) };
  }

  function toggleTableQr(actor, tableId) {
    const tbl = db.prepare('SELECT * FROM branch_tables WHERE id = ?').get(tableId);
    if (!tbl) return { error: 'Table not found.' };
    if (!actor.isPlatformAdmin && !hasPermission(actor.id, tbl.restaurant_id, 'tables.manage', tbl.branch_id)) {
      return { error: 'Insufficient permissions.' };
    }
    const next = tbl.qr_enabled ? 0 : 1;
    db.prepare('UPDATE branch_tables SET qr_enabled = ?, updated_at = ? WHERE id = ?').run(next, Date.now(), tableId);
    logAudit({ scope: 'restaurant', restaurantId: tbl.restaurant_id, actor, action: next ? 'table.qr_enabled' : 'table.qr_disabled', entityType: 'table', entityId: tableId });
    return { table: db.prepare('SELECT * FROM branch_tables WHERE id = ?').get(tableId) };
  }

  function resolveQrToken(qrToken) {
    const row = db.prepare(`
      SELECT t.*, r.name AS restaurant_name, r.slug AS restaurant_slug, r.status AS restaurant_status, r.primary_color,
             b.name AS branch_name
      FROM branch_tables t
      JOIN restaurants r ON r.id = t.restaurant_id
      JOIN branches b ON b.id = t.branch_id
      WHERE t.qr_token = ?
    `).get(String(qrToken || '').trim());
    if (!row || !row.qr_enabled || row.restaurant_status !== 'active') return null;

    let session = db.prepare("SELECT * FROM table_sessions WHERE table_id = ? AND status IN ('open','bill_requested') ORDER BY opened_at DESC LIMIT 1").get(row.id);
    if (!session) {
      const sid = genId();
      const now = Date.now();
      db.prepare('INSERT INTO table_sessions (id, restaurant_id, branch_id, table_id, session_token, status, opened_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(sid, row.restaurant_id, row.branch_id, row.id, genToken(24), 'open', now);
      session = db.prepare('SELECT * FROM table_sessions WHERE id = ?').get(sid);
    }
    // Deliberately does NOT expose raw table_number, table UUID, or other tables' orders
    return {
      restaurantName: row.restaurant_name,
      restaurantSlug: row.restaurant_slug,
      branchName: row.branch_name,
      primaryColor: row.primary_color,
      tableLabel: row.label || 'Table',
      sessionToken: session.session_token,
      sessionStatus: session.status
    };
  }

  function requestTableAssistance(qrToken, type) {
    const row = db.prepare(`
      SELECT t.id, t.restaurant_id, t.branch_id, t.qr_enabled, r.status AS restaurant_status
      FROM branch_tables t JOIN restaurants r ON r.id = t.restaurant_id WHERE t.qr_token = ?
    `).get(String(qrToken || '').trim());
    if (!row || !row.qr_enabled || row.restaurant_status !== 'active') return { error: 'Invalid or disabled QR code.' };
    const session = db.prepare("SELECT * FROM table_sessions WHERE table_id = ? AND status IN ('open','bill_requested') ORDER BY opened_at DESC LIMIT 1").get(row.id);
    if (!session) return { error: 'No active table session found.' };
    const now = Date.now();
    if (type === 'bill') {
      db.prepare("UPDATE table_sessions SET status = 'bill_requested', bill_requested_at = ? WHERE id = ?").run(now, session.id);
    } else {
      db.prepare('UPDATE table_sessions SET waiter_requested_at = ? WHERE id = ?').run(now, session.id);
    }
    return { ok: true, type: type === 'bill' ? 'bill' : 'waiter', sessionStatus: type === 'bill' ? 'bill_requested' : session.status };
  }

  function addEmployee(actor, restaurantId, body) {
    if (!actor.isPlatformAdmin && !hasPermission(actor.id, restaurantId, 'employees.manage')) {
      return { error: 'Insufficient permissions to manage employees.' };
    }
    const email = safeStr(body.email, 160).toLowerCase();
    const roleCode = safeStr(body.roleCode, 40);
    const validRole = db.prepare('SELECT code FROM roles WHERE code = ?').get(roleCode);
    if (!validRole) return { error: 'Invalid employee role.' };
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { error: 'Valid email is required.' };

    const now = Date.now();
    let user = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
    if (!user) {
      const uid = genId();
      const tempPw = body.password && String(body.password).length >= 8 ? String(body.password) : genToken(12);
      db.prepare('INSERT INTO users (id, email, password_hash, full_name, phone, email_verified_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(uid, email, hashPassword(tempPw), safeStr(body.fullName || email.split('@')[0], 100), safeStr(body.phone, 40), now, now, now);
      user = db.prepare('SELECT * FROM users WHERE id = ?').get(uid);
    }
    const branchId = body.branchId || null;
    const memberId = genId();
    db.prepare(`
      INSERT INTO restaurant_members (id, restaurant_id, branch_id, user_id, role_code, custom_permissions_json, is_active, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
    `).run(memberId, restaurantId, branchId, user.id, roleCode, JSON.stringify(body.customPermissions || { grant: [], revoke: [] }), now, now);
    logAudit({ scope: 'restaurant', restaurantId, actor, action: 'employee.added', entityType: 'restaurant_member', entityId: memberId, details: { email, roleCode, branchId } });
    return { member: { id: memberId, email, fullName: user.full_name, roleCode, branchId, isActive: true } };
  }

  // ---- Super Admin Overview & Lists ----
  function getSuperAdminOverview() {
    const restByStatus = db.prepare('SELECT status, COUNT(*) AS c FROM restaurants GROUP BY status').all();
    const statusMap = Object.fromEntries(restByStatus.map(r => [r.status, r.c]));
    const pendingApps = db.prepare("SELECT COUNT(*) AS c FROM restaurant_applications WHERE status = 'pending'").get().c;
    const rejectedApps = db.prepare("SELECT COUNT(*) AS c FROM restaurant_applications WHERE status = 'rejected'").get().c;
    const totalUsers = db.prepare('SELECT COUNT(*) AS c FROM users').get().c;
    const activeSubs = db.prepare("SELECT * FROM subscriptions WHERE status IN ('active','trialing')").all();
    let mrr = 0;
    for (const s of activeSubs) {
      mrr += s.billing_cycle === 'annual' ? (s.price_locked / 12) : s.price_locked;
    }
    const paidInvoices = db.prepare("SELECT COUNT(*) AS c, COALESCE(SUM(amount),0) AS sum FROM subscription_invoices WHERE status = 'paid'").get();
    const failedInvoices = db.prepare("SELECT COUNT(*) AS c FROM subscription_invoices WHERE status = 'failed'").get().c;
    const recentActivity = db.prepare('SELECT * FROM saas_audit_logs ORDER BY created_at DESC LIMIT 20').all().map(r => ({
      id: r.id, scope: r.scope, actorEmail: r.actor_email, action: r.action, entityType: r.entity_type, entityId: r.entity_id, details: parseJson(r.details_json, {}), createdAt: r.created_at
    }));
    return {
      totalRestaurants: db.prepare('SELECT COUNT(*) AS c FROM restaurants').get().c,
      activeRestaurants: statusMap.active || 0,
      suspendedRestaurants: statusMap.suspended || 0,
      pendingApplications: pendingApps,
      rejectedApplications: rejectedApps,
      totalUsers,
      activeSubscriptions: activeSubs.length,
      mrr: Math.round(mrr * 100) / 100,
      arr: Math.round(mrr * 12 * 100) / 100,
      paidInvoicesCount: paidInvoices.c,
      paidInvoicesTotal: paidInvoices.sum,
      failedPaymentsCount: failedInvoices,
      recentActivity
    };
  }

  function listRestaurantsAdmin() {
    const rows = db.prepare(`
      SELECT r.*, u.email AS owner_email, u.full_name AS owner_name,
             s.status AS sub_status, s.billing_cycle, s.price_locked, p.name AS plan_name,
             (SELECT COUNT(*) FROM branches b WHERE b.restaurant_id = r.id) AS branch_count
      FROM restaurants r
      JOIN users u ON u.id = r.owner_id
      LEFT JOIN subscriptions s ON s.restaurant_id = r.id
      LEFT JOIN subscription_plans p ON p.id = s.plan_id
      ORDER BY r.created_at DESC
    `).all();
    return rows.map(r => ({
      ...r,
      branches: db.prepare('SELECT id, name, code, city, is_primary, is_active FROM branches WHERE restaurant_id = ?').all(r.id)
    }));
  }

  function listApplicationsAdmin() {
    return db.prepare(`
      SELECT a.*, u.email AS owner_email, u.full_name AS owner_name, p.name AS plan_name
      FROM restaurant_applications a
      JOIN users u ON u.id = a.owner_id
      LEFT JOIN subscription_plans p ON p.id = a.plan_id
      ORDER BY CASE a.status WHEN 'pending' THEN 0 WHEN 'rejected' THEN 1 ELSE 2 END, a.created_at DESC
    `).all();
  }

  function listOwnerRestaurants(userId) {
    const rows = db.prepare(`
      SELECT DISTINCT r.*, s.status AS sub_status, s.billing_cycle, s.price_locked, s.current_period_end,
             p.name AS plan_name, p.max_branches, p.max_employees
      FROM restaurants r
      LEFT JOIN restaurant_members m ON m.restaurant_id = r.id AND m.user_id = ? AND m.is_active = 1
      LEFT JOIN subscriptions s ON s.restaurant_id = r.id
      LEFT JOIN subscription_plans p ON p.id = s.plan_id
      WHERE r.owner_id = ? OR m.user_id IS NOT NULL
      ORDER BY r.created_at DESC
    `).all(userId, userId);

    return rows.map(r => ({
      ...r,
      branches: db.prepare('SELECT * FROM branches WHERE restaurant_id = ? ORDER BY is_primary DESC, name ASC').all(r.id).map(b => ({
        ...b,
        tables: db.prepare('SELECT * FROM branch_tables WHERE branch_id = ? ORDER BY table_number ASC').all(b.id)
      })),
      members: db.prepare(`
        SELECT m.id, m.role_code, m.branch_id, m.is_active, u.email, u.full_name
        FROM restaurant_members m JOIN users u ON u.id = m.user_id
        WHERE m.restaurant_id = ?
      `).all(r.id),
      invoices: db.prepare('SELECT * FROM subscription_invoices WHERE restaurant_id = ? ORDER BY created_at DESC LIMIT 12').all(r.id)
    }));
  }

  function listInvoicesAdmin() {
    return db.prepare(`
      SELECT i.*, r.name AS restaurant_name, r.slug AS restaurant_slug
      FROM subscription_invoices i JOIN restaurants r ON r.id = i.restaurant_id
      ORDER BY i.created_at DESC LIMIT 100
    `).all();
  }

  function getPlatformSettings() {
    const s = db.prepare('SELECT * FROM platform_settings WHERE id = 1').get();
    return {
      brandName: s.brand_name,
      brandTagline: s.brand_tagline,
      registrationMode: s.registration_mode,
      maintenanceMode: !!s.maintenance_mode,
      maintenanceMessage: s.maintenance_message,
      supportEmail: s.support_email,
      defaultCurrency: s.default_currency,
      paymentProviders: parseJson(s.payment_providers_json, {}),
      notificationConfig: parseJson(s.notification_config_json, {})
    };
  }

  function updatePlatformSettings(actor, body) {
    const cur = getPlatformSettings();
    const now = Date.now();
    const regMode = ['manual_approval', 'invite_only', 'closed'].includes(body.registrationMode) ? body.registrationMode : cur.registrationMode;
    db.prepare(`
      UPDATE platform_settings SET
        brand_name = ?, brand_tagline = ?, registration_mode = ?, maintenance_mode = ?,
        maintenance_message = ?, support_email = ?, updated_at = ?
      WHERE id = 1
    `).run(
      safeStr(body.brandName ?? cur.brandName, 80),
      safeStr(body.brandTagline ?? cur.brandTagline, 180),
      regMode,
      body.maintenanceMode === undefined ? (cur.maintenanceMode ? 1 : 0) : (body.maintenanceMode ? 1 : 0),
      safeStr(body.maintenanceMessage ?? cur.maintenanceMessage, 300),
      safeStr(body.supportEmail ?? cur.supportEmail, 160),
      now
    );
    logAudit({ scope: 'platform', actor, action: 'platform.settings_updated', entityType: 'platform_settings', entityId: '1' });
    return { settings: getPlatformSettings() };
  }

  function recordWebhook(provider, externalEventId, signatureValid, payload) {
    try {
      db.prepare(`
        INSERT INTO payment_webhooks (id, provider, external_event_id, signature_valid, payload_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(genId(), provider, String(externalEventId), signatureValid ? 1 : 0, JSON.stringify(payload || {}), Date.now());
      return { duplicate: false };
    } catch {
      return { duplicate: true };
    }
  }

  function getPublicRestaurantBySlug(slug) {
    const r = db.prepare("SELECT id, slug, name, description, logo_url, cover_url, primary_color, secondary_color, phone, address, city, operating_hours_json FROM restaurants WHERE slug = ? AND status = 'active'").get(safeSlug(slug));
    if (!r) return null;
    const branches = db.prepare('SELECT id, name, code, address, city, phone, delivery_enabled, pickup_enabled, dine_in_enabled FROM branches WHERE restaurant_id = ? AND is_active = 1').all(r.id);
    return { ...r, operatingHours: parseJson(r.operating_hours_json, {}), branches };
  }

  return {
    registerUser,
    verifyEmail,
    loginUser,
    getSessionUser,
    revokeSession,
    hasPermission,
    listPlans,
    createPlan,
    updatePlan,
    submitApplication,
    resubmitApplication,
    approveApplication,
    rejectApplication,
    setRestaurantStatus,
    listOwnerApplications: (userId) => db.prepare('SELECT * FROM restaurant_applications WHERE owner_id = ? ORDER BY created_at DESC').all(userId),
    listOwnerRestaurants,
    createBranch,
    createTable,
    rotateTableQr,
    toggleTableQr,
    resolveQrToken,
    requestTableAssistance,
    addEmployee,
    getSuperAdminOverview,
    listRestaurantsAdmin,
    listApplicationsAdmin,
    listInvoicesAdmin,
    listAuditLogs: () => db.prepare('SELECT * FROM saas_audit_logs ORDER BY created_at DESC LIMIT 100').all().map(r => ({ ...r, details: parseJson(r.details_json, {}) })),
    listNotifications: (userId) => db.prepare('SELECT * FROM notifications WHERE recipient_user_id = ? ORDER BY created_at DESC LIMIT 50').all(userId),
    listRoles: () => ROLE_DEFS.map(([code, label, permissions]) => ({ code, label, permissions })),
    getPlatformSettings,
    updatePlatformSettings,
    getPublicRestaurantBySlug,
    recordWebhook,
    recordPaymentAttempt: ({ restaurantId = null, idempotencyKey, provider, amount, currency, status, reference }) => {
      try {
        const id = genId();
        db.prepare('INSERT INTO saas_payments (id, restaurant_id, idempotency_key, provider, amount, currency, status, reference, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(id, restaurantId, idempotencyKey, provider, amount, currency, status, reference || '', Date.now());
        return { duplicate: false, payment: db.prepare('SELECT * FROM saas_payments WHERE id = ?').get(id) };
      } catch {
        return { duplicate: true, payment: db.prepare('SELECT * FROM saas_payments WHERE idempotency_key = ?').get(idempotencyKey) };
      }
    },
    _rawDb: db,
    runTx,
    logAudit,
    getUserPermissions,
    close: () => db.close()
  };
}
