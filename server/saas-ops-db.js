import crypto from 'node:crypto';

function genId() { return crypto.randomUUID(); }
function genToken(bytes = 18) { return crypto.randomBytes(bytes).toString('base64url'); }
function safeStr(v, max = 400) { return v === null || v === undefined ? '' : String(v).trim().slice(0, max); }
function safeNum(v, fb = 0, min = -1e9, max = 1e9) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fb;
}
function parseJson(raw, fb) { try { return raw ? JSON.parse(raw) : fb; } catch { return fb; } }
function csvCell(v) {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
}

const VALID_ORDER_STATUS = new Set(['new', 'accepted', 'preparing', 'ready', 'served', 'dispatched', 'completed', 'cancelled', 'voided']);
const NEXT_STATUS = {
  new: 'accepted',
  accepted: 'preparing',
  preparing: 'ready',
  ready: 'served',
  served: 'completed',
  dispatched: 'completed'
};

export function createSaasOpsDb({ saasDb, seedDemo = true }) {
  const db = saasDb._rawDb;
  const runTx = saasDb.runTx;
  const logAudit = saasDb.logAudit;

  db.exec(`
    CREATE TABLE IF NOT EXISTS categories (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      name_am TEXT NOT NULL DEFAULT '',
      sort_order INTEGER NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS saas_products (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      category_id TEXT REFERENCES categories(id) ON DELETE SET NULL,
      name TEXT NOT NULL,
      name_am TEXT NOT NULL DEFAULT '',
      description TEXT NOT NULL DEFAULT '',
      price REAL NOT NULL DEFAULT 0,
      cost REAL NOT NULL DEFAULT 0,
      image_url TEXT NOT NULL DEFAULT '',
      station TEXT NOT NULL DEFAULT 'food',
      is_featured INTEGER NOT NULL DEFAULT 0,
      is_fasting_friendly INTEGER NOT NULL DEFAULT 0,
      is_available INTEGER NOT NULL DEFAULT 1,
      modifiers_json TEXT NOT NULL DEFAULT '[]',
      sort_order INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS branch_product_overrides (
      branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      product_id TEXT NOT NULL REFERENCES saas_products(id) ON DELETE CASCADE,
      is_available INTEGER NOT NULL DEFAULT 1,
      override_price REAL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (branch_id, product_id)
    );

    CREATE TABLE IF NOT EXISTS saas_promos (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      code TEXT NOT NULL,
      discount_type TEXT NOT NULL DEFAULT 'pct',
      value REAL NOT NULL DEFAULT 0,
      min_order REAL NOT NULL DEFAULT 0,
      is_active INTEGER NOT NULL DEFAULT 1,
      uses INTEGER NOT NULL DEFAULT 0,
      total_discount REAL NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      UNIQUE (restaurant_id, code)
    );

    CREATE TABLE IF NOT EXISTS customers (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      full_name TEXT NOT NULL,
      phone TEXT NOT NULL,
      email TEXT NOT NULL DEFAULT '',
      preferences_json TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE (restaurant_id, phone)
    );

    CREATE TABLE IF NOT EXISTS saas_orders (
      id TEXT PRIMARY KEY,
      order_number TEXT NOT NULL,
      tracking_token TEXT NOT NULL UNIQUE,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      channel TEXT NOT NULL,
      fulfillment_type TEXT NOT NULL,
      table_id TEXT REFERENCES branch_tables(id) ON DELETE SET NULL,
      table_session_id TEXT REFERENCES table_sessions(id) ON DELETE SET NULL,
      customer_id TEXT REFERENCES customers(id) ON DELETE SET NULL,
      customer_name TEXT NOT NULL DEFAULT 'Guest',
      customer_phone TEXT NOT NULL DEFAULT '',
      delivery_address TEXT NOT NULL DEFAULT '',
      delivery_area TEXT NOT NULL DEFAULT '',
      pickup_time TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'new',
      currency TEXT NOT NULL DEFAULT 'ETB',
      subtotal REAL NOT NULL DEFAULT 0,
      discount_amount REAL NOT NULL DEFAULT 0,
      promo_code TEXT NOT NULL DEFAULT '',
      delivery_fee REAL NOT NULL DEFAULT 0,
      tax_amount REAL NOT NULL DEFAULT 0,
      tip_amount REAL NOT NULL DEFAULT 0,
      total_amount REAL NOT NULL DEFAULT 0,
      pay_method TEXT NOT NULL DEFAULT 'cash',
      payment_status TEXT NOT NULL DEFAULT 'unpaid',
      inventory_deducted INTEGER NOT NULL DEFAULT 0,
      notes TEXT NOT NULL DEFAULT '',
      prep_mins INTEGER NOT NULL DEFAULT 18,
      created_by TEXT,
      completed_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE (branch_id, order_number)
    );
    CREATE INDEX IF NOT EXISTS idx_saas_orders_branch ON saas_orders(branch_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_saas_orders_session ON saas_orders(table_session_id);

    CREATE TABLE IF NOT EXISTS saas_order_items (
      id TEXT PRIMARY KEY,
      order_id TEXT NOT NULL REFERENCES saas_orders(id) ON DELETE CASCADE,
      product_id TEXT REFERENCES saas_products(id) ON DELETE SET NULL,
      product_name TEXT NOT NULL,
      station TEXT NOT NULL DEFAULT 'food',
      quantity INTEGER NOT NULL,
      unit_price REAL NOT NULL,
      modifiers_json TEXT NOT NULL DEFAULT '[]',
      notes TEXT NOT NULL DEFAULT '',
      is_checked INTEGER NOT NULL DEFAULT 0,
      line_total REAL NOT NULL
    );

    CREATE TABLE IF NOT EXISTS delivery_settings (
      branch_id TEXT PRIMARY KEY REFERENCES branches(id) ON DELETE CASCADE,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      is_enabled INTEGER NOT NULL DEFAULT 1,
      base_fee REAL NOT NULL DEFAULT 120,
      service_areas_json TEXT NOT NULL DEFAULT '[]',
      estimated_mins INTEGER NOT NULL DEFAULT 30,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS delivery_assignments (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      order_id TEXT NOT NULL UNIQUE REFERENCES saas_orders(id) ON DELETE CASCADE,
      driver_name TEXT NOT NULL,
      driver_phone TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'assigned',
      assigned_at INTEGER NOT NULL,
      delivered_at INTEGER
    );

    CREATE TABLE IF NOT EXISTS inventory_items (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      sku TEXT NOT NULL DEFAULT '',
      name TEXT NOT NULL,
      unit TEXT NOT NULL DEFAULT 'pcs',
      default_min_stock REAL NOT NULL DEFAULT 5,
      unit_cost REAL NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS branch_inventory (
      branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      inventory_item_id TEXT NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
      quantity REAL NOT NULL DEFAULT 0,
      min_stock REAL NOT NULL DEFAULT 5,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (branch_id, inventory_item_id)
    );

    CREATE TABLE IF NOT EXISTS recipe_ingredients (
      product_id TEXT NOT NULL REFERENCES saas_products(id) ON DELETE CASCADE,
      inventory_item_id TEXT NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
      quantity_per_unit REAL NOT NULL,
      PRIMARY KEY (product_id, inventory_item_id)
    );

    CREATE TABLE IF NOT EXISTS stock_movements (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      inventory_item_id TEXT NOT NULL REFERENCES inventory_items(id) ON DELETE CASCADE,
      movement_type TEXT NOT NULL,
      quantity_delta REAL NOT NULL,
      reference_order_id TEXT,
      counterparty_branch_id TEXT,
      approval_status TEXT NOT NULL DEFAULT 'approved',
      note TEXT NOT NULL DEFAULT '',
      created_by TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_stock_mov_branch ON stock_movements(branch_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS saas_reservations (
      id TEXT PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      table_id TEXT REFERENCES branch_tables(id) ON DELETE SET NULL,
      customer_name TEXT NOT NULL,
      customer_phone TEXT NOT NULL,
      guests INTEGER NOT NULL DEFAULT 2,
      reserved_for TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending',
      notes TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS saas_expenses (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      branch_id TEXT REFERENCES branches(id) ON DELETE SET NULL,
      category TEXT NOT NULL,
      label TEXT NOT NULL,
      amount REAL NOT NULL DEFAULT 0,
      currency TEXT NOT NULL DEFAULT 'ETB',
      recorded_by TEXT,
      occurred_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS saas_refunds (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      branch_id TEXT REFERENCES branches(id) ON DELETE SET NULL,
      order_id TEXT NOT NULL REFERENCES saas_orders(id) ON DELETE CASCADE,
      amount REAL NOT NULL,
      reason TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'completed',
      processed_by TEXT,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS cash_reconciliations (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      branch_id TEXT NOT NULL REFERENCES branches(id) ON DELETE CASCADE,
      expected_cash REAL NOT NULL,
      counted_cash REAL NOT NULL,
      variance REAL NOT NULL,
      note TEXT NOT NULL DEFAULT '',
      closed_by TEXT,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS loyalty_settings (
      restaurant_id TEXT PRIMARY KEY REFERENCES restaurants(id) ON DELETE CASCADE,
      is_enabled INTEGER NOT NULL DEFAULT 1,
      stamps_required INTEGER NOT NULL DEFAULT 10,
      min_qualifying_order REAL NOT NULL DEFAULT 0,
      reward_type TEXT NOT NULL DEFAULT 'free_item',
      reward_description TEXT NOT NULL DEFAULT 'Free Buna or selected reward (editable default)',
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS loyalty_accounts (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
      pass_code TEXT NOT NULL UNIQUE,
      stamps_balance INTEGER NOT NULL DEFAULT 0,
      rewards_available INTEGER NOT NULL DEFAULT 0,
      lifetime_stamps INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      UNIQUE (restaurant_id, customer_id)
    );

    CREATE TABLE IF NOT EXISTS loyalty_transactions (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      account_id TEXT NOT NULL REFERENCES loyalty_accounts(id) ON DELETE CASCADE,
      order_id TEXT,
      tx_type TEXT NOT NULL,
      stamp_delta INTEGER NOT NULL,
      reward_delta INTEGER NOT NULL DEFAULT 0,
      note TEXT NOT NULL DEFAULT '',
      created_by TEXT,
      created_at INTEGER NOT NULL
    );
    CREATE UNIQUE INDEX IF NOT EXISTS idx_saas_loyalty_unique_earn
      ON loyalty_transactions(order_id) WHERE tx_type = 'earn_order' AND order_id IS NOT NULL;

    CREATE TABLE IF NOT EXISTS saas_feedback (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      branch_id TEXT,
      order_id TEXT,
      customer_name TEXT NOT NULL DEFAULT '',
      rating INTEGER NOT NULL,
      comment TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS subscription_events (
      id TEXT PRIMARY KEY,
      restaurant_id TEXT NOT NULL REFERENCES restaurants(id) ON DELETE CASCADE,
      subscription_id TEXT NOT NULL REFERENCES subscriptions(id) ON DELETE CASCADE,
      event_type TEXT NOT NULL,
      details_json TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL
    );
  `);

  function ensureTenantDefaults(restaurantId) {
    const now = Date.now();
    db.prepare('INSERT OR IGNORE INTO loyalty_settings (restaurant_id, updated_at) VALUES (?, ?)').run(restaurantId, now);
    const branches = db.prepare('SELECT id FROM branches WHERE restaurant_id = ?').all(restaurantId);
    for (const b of branches) {
      db.prepare('INSERT OR IGNORE INTO delivery_settings (branch_id, restaurant_id, service_areas_json, updated_at) VALUES (?, ?, ?, ?)')
        .run(b.id, restaurantId, JSON.stringify([{ name: 'Central Area', fee: 100 }, { name: 'Outer Zone', fee: 160 }]), now);
    }
  }

  function seedDemoOps() {
    if (!seedDemo || process.env.NODE_ENV === 'production') return;
    const rest = db.prepare("SELECT * FROM restaurants WHERE slug = 'net-kitchen-bole'").get();
    if (!rest) return;
    ensureTenantDefaults(rest.id);

    const hasCats = db.prepare('SELECT COUNT(*) AS c FROM categories WHERE restaurant_id = ?').get(rest.id).c;
    if (hasCats > 0) return;

    const now = Date.now();
    const catStarters = genId(), catMains = genId(), catDrinks = genId(), catDessert = genId();
    const insCat = db.prepare('INSERT INTO categories (id, restaurant_id, name, name_am, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?)');
    insCat.run(catStarters, rest.id, 'Starters', 'መግቢያ', 1, now);
    insCat.run(catMains, rest.id, 'Main course', 'ዋና ምግብ', 2, now);
    insCat.run(catDrinks, rest.id, 'Drinks', 'መጠጦች', 3, now);
    insCat.run(catDessert, rest.id, 'Desserts', 'ጣፋጭ', 4, now);

    const spiceMods = JSON.stringify([{ name: 'Spice', required: false, options: [{ name: 'Mild', priceDelta: 0 }, { name: 'Medium', priceDelta: 0 }, { name: 'Hot', priceDelta: 0 }] }]);
    const sizeMods = JSON.stringify([{ name: 'Size', required: false, options: [{ name: 'Regular', priceDelta: 0 }, { name: 'Large', priceDelta: 90 }] }]);

    const insProd = db.prepare(`
      INSERT INTO saas_products (id, restaurant_id, category_id, name, description, price, cost, image_url, station, is_featured, is_fasting_friendly, modifiers_json, sort_order, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    const pSambusa = genId(), pDoro = genId(), pKitfo = genId(), pBey = genId(), pBurger = genId(), pPizza = genId(), pBuna = genId(), pSpris = genId();
    insProd.run(pSambusa, rest.id, catStarters, 'Sambusa (3 pcs)', 'Crisp pastry triangles filled with spiced lentils.', 180, 65, '', 'food', 0, 1, spiceMods, 1, now, now);
    insProd.run(pDoro, rest.id, catMains, 'Doro Wat', 'Slow-simmered chicken stew in berbere with boiled egg on injera.', 520, 220, '/assets/c1.jpg', 'food', 1, 0, spiceMods, 2, now, now);
    insProd.run(pKitfo, rest.id, catMains, 'Kitfo', 'Hand-minced lean beef with mitmita, niter kibbeh, ayib & gomen.', 640, 280, '/assets/c3.jpg', 'food', 1, 0, spiceMods, 3, now, now);
    insProd.run(pBey, rest.id, catMains, 'Beyaynetu Platter', 'Fasting-day sampler of lentils, split peas, greens on injera.', 420, 150, '/assets/c4.jpg', 'food', 1, 1, spiceMods, 4, now, now);
    insProd.run(pBurger, rest.id, catMains, 'Classic Burger', 'Double smashed beef, cheddar, red onion & house sauce.', 480, 210, '/assets/burger.jpg', 'food', 1, 0, sizeMods, 5, now, now);
    insProd.run(pPizza, rest.id, catMains, 'Diavola Pizza M', 'Wood-fired sourdough crust, mozzarella & spicy salami.', 590, 240, '/assets/pizza.jpg', 'food', 1, 0, sizeMods, 6, now, now);
    insProd.run(pBuna, rest.id, catDrinks, 'Buna (Coffee Ceremony)', 'Fresh-roasted Ethiopian coffee served with popcorn.', 90, 25, '/assets/hubLatte.jpg', 'bar', 1, 1, '[]', 7, now, now);
    insProd.run(pSpris, rest.id, catDrinks, 'Spris Smoothie', 'Layered avocado, mango & berry smoothie with fresh lime.', 200, 75, '/assets/smoothie.jpg', 'bar', 1, 1, sizeMods, 8, now, now);

    db.prepare('INSERT OR IGNORE INTO saas_promos (id, restaurant_id, code, discount_type, value, min_order, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(genId(), rest.id, 'WELCOME10', 'pct', 10, 0, now);

    // Inventory + recipes across branches
    const branches = db.prepare('SELECT id, code FROM branches WHERE restaurant_id = ?').all(rest.id);
    const iChicken = genId(), iBeef = genId(), iInjera = genId(), iCoffee = genId(), iFruit = genId();
    const insInv = db.prepare('INSERT INTO inventory_items (id, restaurant_id, sku, name, unit, default_min_stock, unit_cost, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    insInv.run(iChicken, rest.id, 'CHK-01', 'Chicken (portions)', 'pcs', 6, 120, now);
    insInv.run(iBeef, rest.id, 'BEF-01', 'Beef (portions)', 'pcs', 6, 180, now);
    insInv.run(iInjera, rest.id, 'INJ-01', 'Injera', 'pcs', 12, 22, now);
    insInv.run(iCoffee, rest.id, 'BUN-01', 'Coffee Beans (Buna)', 'shots', 10, 12, now);
    insInv.run(iFruit, rest.id, 'FRT-01', 'Mango / Avocado Mix', 'portions', 6, 40, now);

    for (const b of branches) {
      const insBi = db.prepare('INSERT OR IGNORE INTO branch_inventory (branch_id, inventory_item_id, quantity, min_stock, updated_at) VALUES (?, ?, ?, ?, ?)');
      insBi.run(b.id, iChicken, b.code === 'BOLE' ? 24 : 14, 6, now);
      insBi.run(b.id, iBeef, b.code === 'BOLE' ? 22 : 12, 6, now);
      insBi.run(b.id, iInjera, b.code === 'BOLE' ? 50 : 30, 12, now);
      insBi.run(b.id, iCoffee, b.code === 'BOLE' ? 40 : 25, 10, now);
      insBi.run(b.id, iFruit, b.code === 'BOLE' ? 18 : 10, 6, now);
    }

    const insRec = db.prepare('INSERT OR IGNORE INTO recipe_ingredients (product_id, inventory_item_id, quantity_per_unit) VALUES (?, ?, ?)');
    insRec.run(pDoro, iChicken, 1); insRec.run(pDoro, iInjera, 1);
    insRec.run(pKitfo, iBeef, 1); insRec.run(pKitfo, iInjera, 1);
    insRec.run(pBuna, iCoffee, 1);
    insRec.run(pSpris, iFruit, 1);

    // Override on Kazanchis branch to demonstrate branch-specific availability/pricing
    const kzn = branches.find(b => b.code === 'KZN');
    if (kzn) {
      db.prepare('INSERT OR IGNORE INTO branch_product_overrides (branch_id, product_id, is_available, override_price, updated_at) VALUES (?, ?, 1, 550, ?)')
        .run(kzn.id, pDoro, now);
    }

    // Seed sample expense & reservation
    const bole = branches.find(b => b.code === 'BOLE') || branches[0];
    if (bole) {
      db.prepare('INSERT INTO saas_expenses (id, restaurant_id, branch_id, category, label, amount, occurred_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(genId(), rest.id, bole.id, 'Ingredients', 'Teff & injera delivery', 1850, now, now);
      db.prepare('INSERT INTO saas_reservations (id, code, restaurant_id, branch_id, customer_name, customer_phone, guests, reserved_for, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, 4, ?, ?, ?, ?)')
        .run(genId(), 'RES-' + crypto.randomBytes(3).toString('hex').toUpperCase(), rest.id, bole.id, 'Hana Mulugeta', '+251911001122', new Date(now + 4 * 3600000).toISOString().slice(0, 16), 'confirmed', now, now);
    }
  }

  seedDemoOps();

  // ---- Storefront & Branch-Aware Menu ----
  function getPublicStorefront(slug, branchId = null) {
    const r = db.prepare("SELECT id, slug, name, description, logo_url, cover_url, primary_color, secondary_color, phone, address, city, operating_hours_json, status FROM restaurants WHERE slug = ? AND status = 'active'").get(safeStr(slug, 80).toLowerCase());
    if (!r) return null;
    ensureTenantDefaults(r.id);
    const branches = db.prepare('SELECT id, name, code, address, city, phone, operating_hours_json, is_primary, delivery_enabled, pickup_enabled, dine_in_enabled FROM branches WHERE restaurant_id = ? AND is_active = 1 ORDER BY is_primary DESC, name ASC').all(r.id);
    const selectedBranch = (branchId && branches.find(b => b.id === branchId)) || branches[0] || null;

    const categories = db.prepare('SELECT * FROM categories WHERE restaurant_id = ? AND is_active = 1 ORDER BY sort_order ASC, name ASC').all(r.id);
    const products = db.prepare('SELECT * FROM saas_products WHERE restaurant_id = ? ORDER BY sort_order ASC, name ASC').all(r.id);
    const overrides = selectedBranch
      ? Object.fromEntries(db.prepare('SELECT * FROM branch_product_overrides WHERE branch_id = ?').all(selectedBranch.id).map(o => [o.product_id, o]))
      : {};
    const delivery = selectedBranch
      ? db.prepare('SELECT * FROM delivery_settings WHERE branch_id = ?').get(selectedBranch.id)
      : null;
    const loyalty = db.prepare('SELECT * FROM loyalty_settings WHERE restaurant_id = ?').get(r.id);

    return {
      restaurant: { ...r, operatingHours: parseJson(r.operating_hours_json, {}) },
      branches: branches.map(b => ({ ...b, operatingHours: parseJson(b.operating_hours_json, {}) })),
      selectedBranch: selectedBranch ? { ...selectedBranch, operatingHours: parseJson(selectedBranch.operating_hours_json, {}) } : null,
      categories,
      products: products.map(p => {
        const ov = overrides[p.id];
        return {
          id: p.id,
          categoryId: p.category_id,
          name: p.name,
          nameAm: p.name_am,
          description: p.description,
          price: ov?.override_price !== null && ov?.override_price !== undefined ? ov.override_price : p.price,
          basePrice: p.price,
          imageUrl: p.image_url,
          station: p.station,
          isFeatured: !!p.is_featured,
          isFastingFriendly: !!p.is_fasting_friendly,
          isAvailable: ov ? (!!p.is_available && !!ov.is_available) : !!p.is_available,
          modifiers: parseJson(p.modifiers_json, [])
        };
      }),
      delivery: delivery ? {
        isEnabled: !!delivery.is_enabled,
        baseFee: delivery.base_fee,
        estimatedMins: delivery.estimated_mins,
        serviceAreas: parseJson(delivery.service_areas_json, [])
      } : { isEnabled: false, baseFee: 0, estimatedMins: 30, serviceAreas: [] },
      loyalty: loyalty ? {
        isEnabled: !!loyalty.is_enabled,
        stampsRequired: loyalty.stamps_required,
        minQualifyingOrder: loyalty.min_qualifying_order,
        rewardDescription: loyalty.reward_description
      } : { isEnabled: false, stampsRequired: 10 }
    };
  }

  function mapOrderRow(row) {
    if (!row) return null;
    const items = db.prepare('SELECT * FROM saas_order_items WHERE order_id = ?').all(row.id).map(it => ({
      id: it.id,
      productId: it.product_id,
      productName: it.product_name,
      station: it.station,
      quantity: it.quantity,
      unitPrice: it.unit_price,
      modifiers: parseJson(it.modifiers_json, []),
      notes: it.notes,
      isChecked: !!it.is_checked,
      lineTotal: it.line_total
    }));
    const delivery = db.prepare('SELECT * FROM delivery_assignments WHERE order_id = ?').get(row.id) || null;
    return {
      id: row.id,
      orderNumber: row.order_number,
      trackingToken: row.tracking_token,
      restaurantId: row.restaurant_id,
      branchId: row.branch_id,
      channel: row.channel,
      fulfillmentType: row.fulfillment_type,
      tableId: row.table_id,
      tableSessionId: row.table_session_id,
      customerName: row.customer_name,
      customerPhone: row.customer_phone,
      deliveryAddress: row.delivery_address,
      deliveryArea: row.delivery_area,
      pickupTime: row.pickup_time,
      status: row.status,
      currency: row.currency,
      subtotal: row.subtotal,
      discountAmount: row.discount_amount,
      promoCode: row.promo_code,
      deliveryFee: row.delivery_fee,
      taxAmount: row.tax_amount,
      tipAmount: row.tip_amount,
      totalAmount: row.total_amount,
      payMethod: row.pay_method,
      paymentStatus: row.payment_status,
      notes: row.notes,
      prepMins: row.prep_mins,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      completedAt: row.completed_at,
      items,
      deliveryAssignment: delivery
    };
  }

  function nextOrderNumber(branchId) {
    const c = db.prepare('SELECT COUNT(*) AS c FROM saas_orders WHERE branch_id = ?').get(branchId).c;
    return `NK-${1001 + c}`;
  }

  function findOrCreateCustomer(restaurantId, name, phone, email = '') {
    const cleanPhone = safeStr(phone, 40);
    if (!cleanPhone) return null;
    let c = db.prepare('SELECT * FROM customers WHERE restaurant_id = ? AND phone = ?').get(restaurantId, cleanPhone);
    const now = Date.now();
    if (!c) {
      const id = genId();
      db.prepare('INSERT INTO customers (id, restaurant_id, full_name, phone, email, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(id, restaurantId, safeStr(name || 'Guest', 120), cleanPhone, safeStr(email, 160), now, now);
      c = db.prepare('SELECT * FROM customers WHERE id = ?').get(id);
    }
    return c;
  }

  // ---- Server-Side Order Creation (Website, QR Dine-In, POS) ----
  function createOrder({
    restaurantId,
    branchId,
    channel = 'website',
    fulfillmentType = 'pickup',
    tableId = null,
    tableSessionId = null,
    customerName = 'Guest',
    customerPhone = '',
    deliveryAddress = '',
    deliveryArea = '',
    pickupTime = 'ASAP',
    promoCode = '',
    payMethod = 'cash',
    paidNow = false,
    tipAmount = 0,
    manualDiscount = 0,
    notes = '',
    items = [],
    actorUserId = null
  }) {
    const rest = db.prepare("SELECT * FROM restaurants WHERE id = ?").get(restaurantId);
    if (!rest || rest.status !== 'active') return { error: 'Restaurant is not active.' };
    const branch = db.prepare('SELECT * FROM branches WHERE id = ? AND restaurant_id = ? AND is_active = 1').get(branchId, restaurantId);
    if (!branch) return { error: 'Branch not found or inactive.' };
    if (!Array.isArray(items) || items.length === 0) return { error: 'Order must contain at least one item.' };

    const overrides = Object.fromEntries(
      db.prepare('SELECT * FROM branch_product_overrides WHERE branch_id = ?').all(branchId).map(o => [o.product_id, o])
    );

    let subtotal = 0;
    const resolvedItems = [];
    for (const reqItem of items) {
      const qty = Math.round(safeNum(reqItem.quantity, 0, 1, 99));
      if (qty < 1) continue;
      const prod = db.prepare('SELECT * FROM saas_products WHERE id = ? AND restaurant_id = ?').get(reqItem.productId, restaurantId);
      if (!prod) return { error: 'One or more menu items were not found.' };
      const ov = overrides[prod.id];
      const avail = ov ? (!!prod.is_available && !!ov.is_available) : !!prod.is_available;
      if (!avail) return { error: `${prod.name} is currently unavailable at this branch.` };

      const basePrice = ov?.override_price !== null && ov?.override_price !== undefined ? ov.override_price : prod.price;
      let modDelta = 0;
      const selectedMods = [];
      const modGroups = parseJson(prod.modifiers_json, []);
      if (Array.isArray(reqItem.modifiers)) {
        for (const chosen of reqItem.modifiers) {
          const grp = modGroups.find(g => g.name === chosen.group);
          const opt = grp?.options?.find(o => o.name === chosen.option);
          if (opt) {
            modDelta += Number(opt.priceDelta || 0);
            selectedMods.push({ group: grp.name, option: opt.name, priceDelta: Number(opt.priceDelta || 0) });
          }
        }
      }
      const unitPrice = Math.max(0, basePrice + modDelta);
      const lineTotal = unitPrice * qty;
      subtotal += lineTotal;
      resolvedItems.push({
        productId: prod.id,
        productName: prod.name,
        station: prod.station,
        quantity: qty,
        unitPrice,
        modifiers: selectedMods,
        notes: safeStr(reqItem.notes, 200),
        lineTotal
      });
    }
    if (!resolvedItems.length) return { error: 'No valid items in order.' };

    // Promo validation (server-side)
    let discountAmount = 0;
    let appliedPromo = '';
    if (promoCode) {
      const code = safeStr(promoCode, 32).toUpperCase();
      const promo = db.prepare('SELECT * FROM saas_promos WHERE restaurant_id = ? AND code = ? AND is_active = 1').get(restaurantId, code);
      if (promo && subtotal >= promo.min_order) {
        discountAmount = promo.discount_type === 'pct'
          ? Math.round(subtotal * (promo.value / 100) * 100) / 100
          : Math.min(subtotal, promo.value);
        appliedPromo = promo.code;
      }
    } else if (channel === 'pos' && manualDiscount > 0) {
      discountAmount = Math.min(subtotal, safeNum(manualDiscount, 0, 0, subtotal));
    }

    // Delivery fee (server-side)
    let deliveryFee = 0;
    if (fulfillmentType === 'delivery') {
      const ds = db.prepare('SELECT * FROM delivery_settings WHERE branch_id = ?').get(branchId);
      if (!ds || !ds.is_enabled) return { error: 'Delivery is currently disabled for this branch.' };
      const areas = parseJson(ds.service_areas_json, []);
      const areaMatch = deliveryArea ? areas.find(a => a.name.toLowerCase() === String(deliveryArea).toLowerCase()) : null;
      deliveryFee = areaMatch ? safeNum(areaMatch.fee, ds.base_fee, 0) : safeNum(ds.base_fee, 0, 0);
    }

    const taxable = Math.max(0, subtotal - discountAmount);
    const taxAmount = Math.round(taxable * 0.10 * 100) / 100;
    const tip = safeNum(tipAmount, 0, 0, 10000);
    const totalAmount = Math.round((taxable + taxAmount + deliveryFee + tip) * 100) / 100;

    const orderId = genId();
    const trackingToken = genToken(20);
    const now = Date.now();
    const cust = findOrCreateCustomer(restaurantId, customerName, customerPhone);

    const created = runTx(() => {
      const orderNumber = nextOrderNumber(branchId);
      db.prepare(`
        INSERT INTO saas_orders (
          id, order_number, tracking_token, restaurant_id, branch_id, channel, fulfillment_type,
          table_id, table_session_id, customer_id, customer_name, customer_phone,
          delivery_address, delivery_area, pickup_time, status, currency,
          subtotal, discount_amount, promo_code, delivery_fee, tax_amount, tip_amount, total_amount,
          pay_method, payment_status, notes, created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'new', 'ETB', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        orderId, orderNumber, trackingToken, restaurantId, branchId, channel, fulfillmentType,
        tableId, tableSessionId, cust?.id || null, safeStr(customerName || 'Guest', 120), safeStr(customerPhone, 40),
        safeStr(deliveryAddress, 240), safeStr(deliveryArea, 80), safeStr(pickupTime, 60),
        subtotal, discountAmount, appliedPromo, deliveryFee, taxAmount, tip, totalAmount,
        safeStr(payMethod, 32), paidNow ? 'paid' : 'unpaid', safeStr(notes, 400), actorUserId, now, now
      );

      const insItem = db.prepare(`
        INSERT INTO saas_order_items (id, order_id, product_id, product_name, station, quantity, unit_price, modifiers_json, notes, line_total)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const it of resolvedItems) {
        insItem.run(genId(), orderId, it.productId, it.productName, it.station, it.quantity, it.unitPrice, JSON.stringify(it.modifiers), it.notes, it.lineTotal);
      }

      if (appliedPromo) {
        db.prepare('UPDATE saas_promos SET uses = uses + 1, total_discount = total_discount + ? WHERE restaurant_id = ? AND code = ?')
          .run(discountAmount, restaurantId, appliedPromo);
      }

      return mapOrderRow(db.prepare('SELECT * FROM saas_orders WHERE id = ?').get(orderId));
    });

    return { order: created };
  }

  function createQrOrder(qrToken, body) {
    const row = db.prepare(`
      SELECT t.id AS table_id, t.restaurant_id, t.branch_id, t.qr_enabled, r.status AS rest_status
      FROM branch_tables t JOIN restaurants r ON r.id = t.restaurant_id
      WHERE t.qr_token = ?
    `).get(String(qrToken || '').trim());
    if (!row || !row.qr_enabled || row.rest_status !== 'active') return { error: 'Invalid or disabled QR code.' };
    let session = db.prepare("SELECT * FROM table_sessions WHERE table_id = ? AND status IN ('open','bill_requested') ORDER BY opened_at DESC LIMIT 1").get(row.table_id);
    if (!session) {
      const sid = genId();
      db.prepare('INSERT INTO table_sessions (id, restaurant_id, branch_id, table_id, session_token, status, opened_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
        .run(sid, row.restaurant_id, row.branch_id, row.table_id, genToken(24), 'open', Date.now());
      session = db.prepare('SELECT * FROM table_sessions WHERE id = ?').get(sid);
    }
    return createOrder({
      restaurantId: row.restaurant_id,
      branchId: row.branch_id,
      channel: 'qr_dine_in',
      fulfillmentType: 'dine_in',
      tableId: row.table_id,
      tableSessionId: session.id,
      customerName: body.customerName || 'Dine-in Guest',
      customerPhone: body.customerPhone || '',
      payMethod: body.payMethod || 'cash',
      tipAmount: body.tipAmount || 0,
      promoCode: body.promoCode || '',
      notes: body.notes || '',
      items: body.items || []
    });
  }

  function listSessionOrders(qrToken) {
    const row = db.prepare(`
      SELECT t.id AS table_id, t.qr_enabled, r.status AS rest_status
      FROM branch_tables t JOIN restaurants r ON r.id = t.restaurant_id
      WHERE t.qr_token = ?
    `).get(String(qrToken || '').trim());
    if (!row || !row.qr_enabled || row.rest_status !== 'active') return null;
    const session = db.prepare("SELECT * FROM table_sessions WHERE table_id = ? AND status IN ('open','bill_requested') ORDER BY opened_at DESC LIMIT 1").get(row.table_id);
    if (!session) return [];
    return db.prepare('SELECT * FROM saas_orders WHERE table_session_id = ? ORDER BY created_at DESC').all(session.id).map(mapOrderRow);
  }

  function trackOrderByToken(trackingToken) {
    const row = db.prepare('SELECT * FROM saas_orders WHERE tracking_token = ?').get(String(trackingToken || '').trim());
    if (!row) return null;
    const order = mapOrderRow(row);
    const rest = db.prepare('SELECT name, slug, primary_color FROM restaurants WHERE id = ?').get(row.restaurant_id);
    const branch = db.prepare('SELECT name, address, phone FROM branches WHERE id = ?').get(row.branch_id);
    return {
      order: {
        orderNumber: order.orderNumber,
        status: order.status,
        fulfillmentType: order.fulfillmentType,
        paymentStatus: order.paymentStatus,
        subtotal: order.subtotal,
        discountAmount: order.discountAmount,
        deliveryFee: order.deliveryFee,
        taxAmount: order.taxAmount,
        tipAmount: order.tipAmount,
        totalAmount: order.totalAmount,
        currency: order.currency,
        prepMins: order.prepMins,
        createdAt: order.createdAt,
        items: order.items.map(i => ({ productName: i.productName, quantity: i.quantity, unitPrice: i.unitPrice, lineTotal: i.lineTotal, modifiers: i.modifiers })),
        deliveryStatus: order.deliveryAssignment?.status || null
      },
      restaurant: rest,
      branch
    };
  }

  // ---- Atomic Inventory Consumption & Loyalty Stamp Award ----
  function deductInventoryForOrder(orderId, actorUserId = null) {
    const order = db.prepare('SELECT * FROM saas_orders WHERE id = ?').get(orderId);
    if (!order || order.inventory_deducted) return false;
    const items = db.prepare('SELECT * FROM saas_order_items WHERE order_id = ?').all(orderId);
    const now = Date.now();
    for (const it of items) {
      if (!it.product_id) continue;
      const recipes = db.prepare('SELECT * FROM recipe_ingredients WHERE product_id = ?').all(it.product_id);
      for (const rec of recipes) {
        const delta = -1 * rec.quantity_per_unit * it.quantity;
        db.prepare('INSERT OR IGNORE INTO branch_inventory (branch_id, inventory_item_id, quantity, min_stock, updated_at) VALUES (?, ?, 0, 5, ?)')
          .run(order.branch_id, rec.inventory_item_id, now);
        db.prepare('UPDATE branch_inventory SET quantity = quantity + ?, updated_at = ? WHERE branch_id = ? AND inventory_item_id = ?')
          .run(delta, now, order.branch_id, rec.inventory_item_id);
        db.prepare(`
          INSERT INTO stock_movements (id, restaurant_id, branch_id, inventory_item_id, movement_type, quantity_delta, reference_order_id, approval_status, note, created_by, created_at)
          VALUES (?, ?, ?, ?, 'order_consumption', ?, ?, 'approved', ?, ?, ?)
        `).run(genId(), order.restaurant_id, order.branch_id, rec.inventory_item_id, delta, orderId, `Order ${order.order_number}`, actorUserId, now);
      }
    }
    db.prepare('UPDATE saas_orders SET inventory_deducted = 1, updated_at = ? WHERE id = ?').run(now, orderId);
    return true;
  }

  function awardLoyaltyForOrder(orderId) {
    const order = db.prepare('SELECT * FROM saas_orders WHERE id = ?').get(orderId);
    if (!order || !order.customer_id) return { awarded: false, reason: 'No customer attached' };
    if (order.status !== 'completed' || order.payment_status !== 'paid') return { awarded: false, reason: 'Order must be completed and paid' };

    ensureTenantDefaults(order.restaurant_id);
    const cfg = db.prepare('SELECT * FROM loyalty_settings WHERE restaurant_id = ?').get(order.restaurant_id);
    if (!cfg || !cfg.is_enabled) return { awarded: false, reason: 'Loyalty disabled' };
    if (order.total_amount < cfg.min_qualifying_order) return { awarded: false, reason: 'Below minimum qualifying order' };

    const now = Date.now();
    let acc = db.prepare('SELECT * FROM loyalty_accounts WHERE restaurant_id = ? AND customer_id = ?').get(order.restaurant_id, order.customer_id);
    if (!acc) {
      const aid = genId();
      db.prepare('INSERT INTO loyalty_accounts (id, restaurant_id, customer_id, pass_code, stamps_balance, rewards_available, lifetime_stamps, created_at, updated_at) VALUES (?, ?, ?, ?, 0, 0, 0, ?, ?)')
        .run(aid, order.restaurant_id, order.customer_id, `NK-${crypto.randomBytes(3).toString('hex').toUpperCase()}`, now, now);
      acc = db.prepare('SELECT * FROM loyalty_accounts WHERE id = ?').get(aid);
    }

    try {
      db.prepare(`
        INSERT INTO loyalty_transactions (id, restaurant_id, account_id, order_id, tx_type, stamp_delta, reward_delta, note, created_at)
        VALUES (?, ?, ?, ?, 'earn_order', 1, 0, ?, ?)
      `).run(genId(), order.restaurant_id, acc.id, orderId, `Order ${order.order_number}`, now);
    } catch {
      return { awarded: false, reason: 'Duplicate stamp prevented' };
    }

    let stamps = acc.stamps_balance + 1;
    let rewardDelta = 0;
    if (stamps >= cfg.stamps_required) {
      stamps -= cfg.stamps_required;
      rewardDelta = 1;
    }
    db.prepare('UPDATE loyalty_accounts SET stamps_balance = ?, rewards_available = rewards_available + ?, lifetime_stamps = lifetime_stamps + 1, updated_at = ? WHERE id = ?')
      .run(stamps, rewardDelta, now, acc.id);

    return { awarded: true, passCode: acc.pass_code, stampsBalance: stamps, rewardEarned: rewardDelta > 0 };
  }

  function reverseLoyaltyForOrder(orderId, reason, actorUserId = null) {
    const earned = db.prepare("SELECT * FROM loyalty_transactions WHERE order_id = ? AND tx_type = 'earn_order'").get(orderId);
    if (!earned) return false;
    const already = db.prepare("SELECT id FROM loyalty_transactions WHERE order_id = ? AND tx_type = 'reverse_refund'").get(orderId);
    if (already) return false;
    const acc = db.prepare('SELECT * FROM loyalty_accounts WHERE id = ?').get(earned.account_id);
    if (!acc) return false;
    const now = Date.now();
    db.prepare(`
      INSERT INTO loyalty_transactions (id, restaurant_id, account_id, order_id, tx_type, stamp_delta, reward_delta, note, created_by, created_at)
      VALUES (?, ?, ?, ?, 'reverse_refund', -1, 0, ?, ?, ?)
    `).run(genId(), earned.restaurant_id, acc.id, orderId, safeStr(reason || 'Refund reversal', 200), actorUserId, now);
    db.prepare('UPDATE loyalty_accounts SET stamps_balance = MAX(0, stamps_balance - 1), updated_at = ? WHERE id = ?').run(now, acc.id);
    return true;
  }

  function updateOrderStatus(actor, orderId, nextStatus) {
    const order = db.prepare('SELECT * FROM saas_orders WHERE id = ?').get(orderId);
    if (!order) return { error: 'Order not found.' };
    if (!actor.isPlatformAdmin && !saasDb.hasPermission(actor.id, order.restaurant_id, 'orders.manage', order.branch_id) && !saasDb.hasPermission(actor.id, order.restaurant_id, 'kds.use', order.branch_id)) {
      return { error: 'Insufficient permissions.' };
    }
    const target = nextStatus || NEXT_STATUS[order.status];
    if (!target || !VALID_ORDER_STATUS.has(target)) return { error: 'Invalid target order status.' };

    const now = Date.now();
    const completedAt = target === 'completed' ? now : order.completed_at;
    db.prepare('UPDATE saas_orders SET status = ?, completed_at = ?, updated_at = ? WHERE id = ?').run(target, completedAt, now, orderId);

    if (target === 'served' || target === 'completed' || target === 'dispatched') {
      deductInventoryForOrder(orderId, actor.id);
    }
    let loyaltyResult = null;
    if (target === 'completed') {
      loyaltyResult = awardLoyaltyForOrder(orderId);
    }
    logAudit({ scope: 'restaurant', restaurantId: order.restaurant_id, actor, action: `order.${target}`, entityType: 'order', entityId: orderId });
    return { order: mapOrderRow(db.prepare('SELECT * FROM saas_orders WHERE id = ?').get(orderId)), loyalty: loyaltyResult };
  }

  function updateOrderPayment(actor, orderId, paymentStatus) {
    const order = db.prepare('SELECT * FROM saas_orders WHERE id = ?').get(orderId);
    if (!order) return { error: 'Order not found.' };
    if (!actor.isPlatformAdmin && !saasDb.hasPermission(actor.id, order.restaurant_id, 'payments.view', order.branch_id)) {
      return { error: 'Insufficient permissions.' };
    }
    if (!['unpaid', 'pending_verification', 'paid', 'failed', 'refunded'].includes(paymentStatus)) {
      return { error: 'Invalid payment status.' };
    }
    db.prepare('UPDATE saas_orders SET payment_status = ?, updated_at = ? WHERE id = ?').run(paymentStatus, Date.now(), orderId);
    let loyaltyResult = null;
    if (paymentStatus === 'paid' && order.status === 'completed') {
      loyaltyResult = awardLoyaltyForOrder(orderId);
    }
    return { order: mapOrderRow(db.prepare('SELECT * FROM saas_orders WHERE id = ?').get(orderId)), loyalty: loyaltyResult };
  }

  function createRefund(actor, orderId, { amount, reason }) {
    const order = db.prepare('SELECT * FROM saas_orders WHERE id = ?').get(orderId);
    if (!order) return { error: 'Order not found.' };
    if (!actor.isPlatformAdmin && !saasDb.hasPermission(actor.id, order.restaurant_id, 'finance.manage', order.branch_id)) {
      return { error: 'Insufficient permissions to issue refunds.' };
    }
    const amt = safeNum(amount, order.total_amount, 0.01, order.total_amount);
    const cleanReason = safeStr(reason, 300);
    if (!cleanReason) return { error: 'Refund reason is required.' };
    const id = genId();
    const now = Date.now();
    runTx(() => {
      db.prepare('INSERT INTO saas_refunds (id, restaurant_id, branch_id, order_id, amount, reason, status, processed_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, order.restaurant_id, order.branch_id, orderId, amt, cleanReason, 'completed', actor.id, now);
      db.prepare("UPDATE saas_orders SET payment_status = 'refunded', updated_at = ? WHERE id = ?").run(now, orderId);
      reverseLoyaltyForOrder(orderId, cleanReason, actor.id);
    });
    logAudit({ scope: 'restaurant', restaurantId: order.restaurant_id, actor, action: 'refund.created', entityType: 'refund', entityId: id, details: { orderId, amount: amt } });
    return { refund: db.prepare('SELECT * FROM saas_refunds WHERE id = ?').get(id), order: mapOrderRow(db.prepare('SELECT * FROM saas_orders WHERE id = ?').get(orderId)) };
  }

  // ---- Delivery ----
  function assignDeliveryDriver(actor, orderId, { driverName, driverPhone = '', status = 'assigned' }) {
    const order = db.prepare('SELECT * FROM saas_orders WHERE id = ?').get(orderId);
    if (!order) return { error: 'Order not found.' };
    if (!actor.isPlatformAdmin && !saasDb.hasPermission(actor.id, order.restaurant_id, 'orders.manage', order.branch_id)) {
      return { error: 'Insufficient permissions.' };
    }
    const name = safeStr(driverName, 100);
    if (!name) return { error: 'Driver name is required.' };
    const now = Date.now();
    const existing = db.prepare('SELECT * FROM delivery_assignments WHERE order_id = ?').get(orderId);
    if (existing) {
      db.prepare('UPDATE delivery_assignments SET driver_name = ?, driver_phone = ?, status = ?, delivered_at = ? WHERE order_id = ?')
        .run(name, safeStr(driverPhone, 40), status, status === 'delivered' ? now : existing.delivered_at, orderId);
    } else {
      db.prepare('INSERT INTO delivery_assignments (id, restaurant_id, branch_id, order_id, driver_name, driver_phone, status, assigned_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(genId(), order.restaurant_id, order.branch_id, orderId, name, safeStr(driverPhone, 40), status, now);
    }
    if (status === 'picked_up' || status === 'in_transit') {
      db.prepare("UPDATE saas_orders SET status = 'dispatched', updated_at = ? WHERE id = ?").run(now, orderId);
    } else if (status === 'delivered') {
      db.prepare("UPDATE saas_orders SET status = 'completed', completed_at = ?, updated_at = ? WHERE id = ?").run(now, now, orderId);
      awardLoyaltyForOrder(orderId);
    }
    return { order: mapOrderRow(db.prepare('SELECT * FROM saas_orders WHERE id = ?').get(orderId)) };
  }

  // ---- Inventory Ledger & Transfers ----
  function recordStockMovement(actor, restaurantId, branchId, { inventoryItemId, movementType, quantityDelta, note = '', counterpartyBranchId = null }) {
    if (!actor.isPlatformAdmin && !saasDb.hasPermission(actor.id, restaurantId, 'inventory.manage', branchId)) {
      return { error: 'Insufficient permissions to manage inventory.' };
    }
    const allowed = ['purchase', 'wastage', 'manual_adjustment', 'transfer_out'];
    if (!allowed.includes(movementType)) return { error: 'Invalid movement type.' };
    const delta = safeNum(quantityDelta, 0, -100000, 100000);
    if (delta === 0) return { error: 'Quantity delta must be non-zero.' };
    const item = db.prepare('SELECT * FROM inventory_items WHERE id = ? AND restaurant_id = ?').get(inventoryItemId, restaurantId);
    if (!item) return { error: 'Inventory item not found.' };

    const signedDelta = (movementType === 'wastage' || movementType === 'transfer_out') ? -Math.abs(delta) : delta;
    const now = Date.now();
    const id = genId();
    const approvalStatus = movementType === 'transfer_out' ? 'pending' : 'approved';

    runTx(() => {
      db.prepare(`
        INSERT INTO stock_movements (id, restaurant_id, branch_id, inventory_item_id, movement_type, quantity_delta, counterparty_branch_id, approval_status, note, created_by, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(id, restaurantId, branchId, inventoryItemId, movementType, signedDelta, counterpartyBranchId, approvalStatus, safeStr(note, 250), actor.id, now);
      if (approvalStatus === 'approved') {
        db.prepare('INSERT OR IGNORE INTO branch_inventory (branch_id, inventory_item_id, quantity, min_stock, updated_at) VALUES (?, ?, 0, ?, ?)')
          .run(branchId, inventoryItemId, item.default_min_stock, now);
        db.prepare('UPDATE branch_inventory SET quantity = quantity + ?, updated_at = ? WHERE branch_id = ? AND inventory_item_id = ?')
          .run(signedDelta, now, branchId, inventoryItemId);
      }
    });
    return { movement: db.prepare('SELECT * FROM stock_movements WHERE id = ?').get(id) };
  }

  function approveStockTransfer(actor, movementId) {
    const mov = db.prepare('SELECT * FROM stock_movements WHERE id = ?').get(movementId);
    if (!mov || mov.movement_type !== 'transfer_out' || mov.approval_status !== 'pending') {
      return { error: 'Pending transfer not found.' };
    }
    if (!actor.isPlatformAdmin && !saasDb.hasPermission(actor.id, mov.restaurant_id, 'inventory.manage')) {
      return { error: 'Insufficient permissions to approve transfers.' };
    }
    const now = Date.now();
    runTx(() => {
      db.prepare("UPDATE stock_movements SET approval_status = 'approved' WHERE id = ?").run(movementId);
      db.prepare('UPDATE branch_inventory SET quantity = quantity + ?, updated_at = ? WHERE branch_id = ? AND inventory_item_id = ?')
        .run(mov.quantity_delta, now, mov.branch_id, mov.inventory_item_id);
      if (mov.counterparty_branch_id) {
        const qtyIn = Math.abs(mov.quantity_delta);
        db.prepare('INSERT OR IGNORE INTO branch_inventory (branch_id, inventory_item_id, quantity, min_stock, updated_at) VALUES (?, ?, 0, 5, ?)')
          .run(mov.counterparty_branch_id, mov.inventory_item_id, now);
        db.prepare('UPDATE branch_inventory SET quantity = quantity + ?, updated_at = ? WHERE branch_id = ? AND inventory_item_id = ?')
          .run(qtyIn, now, mov.counterparty_branch_id, mov.inventory_item_id);
        db.prepare(`
          INSERT INTO stock_movements (id, restaurant_id, branch_id, inventory_item_id, movement_type, quantity_delta, counterparty_branch_id, approval_status, note, created_by, created_at)
          VALUES (?, ?, ?, ?, 'transfer_in', ?, ?, 'approved', ?, ?, ?)
        `).run(genId(), mov.restaurant_id, mov.counterparty_branch_id, mov.inventory_item_id, qtyIn, mov.branch_id, `Transfer from approved ${movementId.slice(0, 8)}`, actor.id, now);
      }
    });
    return { ok: true };
  }

  // ---- Finance, Consolidated & Branch Reports ----
  function getFinanceReport(restaurantId, branchId = null) {
    const orders = branchId
      ? db.prepare("SELECT * FROM saas_orders WHERE restaurant_id = ? AND branch_id = ? AND status NOT IN ('cancelled','voided')").all(restaurantId, branchId)
      : db.prepare("SELECT * FROM saas_orders WHERE restaurant_id = ? AND status NOT IN ('cancelled','voided')").all(restaurantId);
    const expenses = branchId
      ? db.prepare('SELECT * FROM saas_expenses WHERE restaurant_id = ? AND branch_id = ? ORDER BY occurred_at DESC').all(restaurantId, branchId)
      : db.prepare('SELECT * FROM saas_expenses WHERE restaurant_id = ? ORDER BY occurred_at DESC').all(restaurantId);
    const refunds = branchId
      ? db.prepare('SELECT * FROM saas_refunds WHERE restaurant_id = ? AND branch_id = ? ORDER BY created_at DESC').all(restaurantId, branchId)
      : db.prepare('SELECT * FROM saas_refunds WHERE restaurant_id = ? ORDER BY created_at DESC').all(restaurantId);

    const grossSales = orders.reduce((s, o) => s + Number(o.total_amount || 0), 0);
    const totalExpenses = expenses.reduce((s, e) => s + Number(e.amount || 0), 0);
    const totalRefunds = refunds.reduce((s, r) => s + Number(r.amount || 0), 0);
    const byPaymentMethod = {};
    const byChannel = {};
    const byBranch = {};
    const productStats = {};

    for (const o of orders) {
      byPaymentMethod[o.pay_method] = (byPaymentMethod[o.pay_method] || 0) + Number(o.total_amount || 0);
      byChannel[o.channel] = (byChannel[o.channel] || 0) + Number(o.total_amount || 0);
      byBranch[o.branch_id] = (byBranch[o.branch_id] || 0) + Number(o.total_amount || 0);
      for (const it of db.prepare('SELECT product_name, quantity, line_total FROM saas_order_items WHERE order_id = ?').all(o.id)) {
        if (!productStats[it.product_name]) productStats[it.product_name] = { name: it.product_name, qty: 0, revenue: 0 };
        productStats[it.product_name].qty += it.quantity;
        productStats[it.product_name].revenue += it.line_total;
      }
    }

    return {
      orderCount: orders.length,
      grossSales: Math.round(grossSales * 100) / 100,
      totalExpenses: Math.round(totalExpenses * 100) / 100,
      totalRefunds: Math.round(totalRefunds * 100) / 100,
      netRevenue: Math.round((grossSales - totalRefunds - totalExpenses) * 100) / 100,
      byPaymentMethod,
      byChannel,
      byBranch,
      topProducts: Object.values(productStats).sort((a, b) => b.revenue - a.revenue).slice(0, 10),
      expenses,
      refunds
    };
  }

  function exportFinanceCsv(restaurantId, branchId = null) {
    const orders = branchId
      ? db.prepare('SELECT * FROM saas_orders WHERE restaurant_id = ? AND branch_id = ? ORDER BY created_at DESC').all(restaurantId, branchId)
      : db.prepare('SELECT * FROM saas_orders WHERE restaurant_id = ? ORDER BY created_at DESC').all(restaurantId);
    const lines = [['OrderNumber', 'Channel', 'Fulfillment', 'Status', 'PaymentStatus', 'PayMethod', 'Subtotal', 'Discount', 'DeliveryFee', 'Tax', 'Tip', 'Total', 'Date'].map(csvCell).join(',')];
    for (const o of orders) {
      lines.push([o.order_number, o.channel, o.fulfillment_type, o.status, o.payment_status, o.pay_method, o.subtotal, o.discount_amount, o.delivery_fee, o.tax_amount, o.tip_amount, o.total_amount, new Date(o.created_at).toISOString()].map(csvCell).join(','));
    }
    return lines.join('\n');
  }

  // ---- Subscription Lifecycle (Phase 3) ----
  function changeSubscriptionPlan(actor, restaurantId, { planId, billingCycle }) {
    const sub = db.prepare('SELECT * FROM subscriptions WHERE restaurant_id = ?').get(restaurantId);
    if (!sub) return { error: 'Subscription not found.' };
    const plan = db.prepare('SELECT * FROM subscription_plans WHERE id = ? AND is_active = 1').get(planId);
    if (!plan) return { error: 'Plan not found.' };
    const cycle = billingCycle === 'annual' ? 'annual' : 'monthly';
    const price = cycle === 'annual' ? plan.annual_price : plan.monthly_price;
    const now = Date.now();
    const periodMs = (cycle === 'annual' ? 365 : 30) * 86400000;
    runTx(() => {
      db.prepare('UPDATE subscriptions SET plan_id = ?, billing_cycle = ?, price_locked = ?, status = ?, current_period_start = ?, current_period_end = ?, grace_ends_at = NULL, updated_at = ? WHERE id = ?')
        .run(plan.id, cycle, price, 'active', now, now + periodMs, now, sub.id);
      db.prepare(`
        INSERT INTO subscription_invoices (id, invoice_number, restaurant_id, subscription_id, billing_cycle, amount, currency, status, due_at, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, 'open', ?, ?)
      `).run(genId(), `INV-${new Date().getFullYear()}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`, restaurantId, sub.id, cycle, price, plan.currency, now + 7 * 86400000, now);
      db.prepare('INSERT INTO subscription_events (id, restaurant_id, subscription_id, event_type, details_json, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(genId(), restaurantId, sub.id, 'plan_changed', JSON.stringify({ toPlan: plan.code, cycle, price }), now);
    });
    logAudit({ scope: 'platform', restaurantId, actor, action: 'subscription.plan_changed', entityType: 'subscription', entityId: sub.id, details: { plan: plan.code, cycle } });
    return { subscription: db.prepare('SELECT * FROM subscriptions WHERE id = ?').get(sub.id) };
  }

  function recordInvoicePaymentResult(actor, invoiceId, { status, provider = 'manual', reference = '', failureReason = '' }) {
    const inv = db.prepare('SELECT * FROM subscription_invoices WHERE id = ?').get(invoiceId);
    if (!inv) return { error: 'Invoice not found.' };
    const sub = db.prepare('SELECT * FROM subscriptions WHERE id = ?').get(inv.subscription_id);
    const plan = sub ? db.prepare('SELECT * FROM subscription_plans WHERE id = ?').get(sub.plan_id) : null;
    const now = Date.now();
    const graceDays = plan?.grace_period_days ?? 7;

    runTx(() => {
      if (status === 'paid') {
        db.prepare("UPDATE subscription_invoices SET status = 'paid', provider = ?, provider_reference = ?, paid_at = ?, failure_reason = '' WHERE id = ?")
          .run(provider, reference, now, invoiceId);
        if (sub) {
          db.prepare("UPDATE subscriptions SET status = 'active', grace_ends_at = NULL, updated_at = ? WHERE id = ?").run(now, sub.id);
          db.prepare("UPDATE restaurants SET status = 'active', suspended_reason = '', updated_at = ? WHERE id = ? AND status = 'suspended'").run(now, inv.restaurant_id);
          db.prepare('INSERT INTO subscription_events (id, restaurant_id, subscription_id, event_type, details_json, created_at) VALUES (?, ?, ?, ?, ?, ?)')
            .run(genId(), inv.restaurant_id, sub.id, 'invoice_paid', JSON.stringify({ invoiceId, provider }), now);
        }
      } else if (status === 'failed') {
        db.prepare("UPDATE subscription_invoices SET status = 'failed', provider = ?, failure_reason = ? WHERE id = ?")
          .run(provider, safeStr(failureReason || 'Payment declined', 200), invoiceId);
        if (sub) {
          const graceEnd = now + graceDays * 86400000;
          db.prepare("UPDATE subscriptions SET status = 'grace_period', grace_ends_at = ?, updated_at = ? WHERE id = ?").run(graceEnd, now, sub.id);
          db.prepare('INSERT INTO subscription_events (id, restaurant_id, subscription_id, event_type, details_json, created_at) VALUES (?, ?, ?, ?, ?, ?)')
            .run(genId(), inv.restaurant_id, sub.id, 'payment_failed_grace_started', JSON.stringify({ invoiceId, graceEnd }), now);
        }
      }
    });
    logAudit({ scope: 'platform', restaurantId: inv.restaurant_id, actor, action: `invoice.${status}`, entityType: 'subscription_invoice', entityId: invoiceId });
    return { invoice: db.prepare('SELECT * FROM subscription_invoices WHERE id = ?').get(invoiceId) };
  }

  return {
    ensureTenantDefaults,
    getPublicStorefront,
    createOrder,
    createQrOrder,
    listSessionOrders,
    trackOrderByToken,
    updateOrderStatus,
    updateOrderPayment,
    createRefund,
    assignDeliveryDriver,
    recordStockMovement,
    approveStockTransfer,
    getFinanceReport,
    exportFinanceCsv,
    changeSubscriptionPlan,
    recordInvoicePaymentResult,
    awardLoyaltyForOrder,
    reverseLoyaltyForOrder,
    // Direct helpers for ops portal
    listBranchOrders: (restaurantId, branchId = null) => {
      const rows = branchId
        ? db.prepare('SELECT * FROM saas_orders WHERE restaurant_id = ? AND branch_id = ? ORDER BY created_at DESC LIMIT 200').all(restaurantId, branchId)
        : db.prepare('SELECT * FROM saas_orders WHERE restaurant_id = ? ORDER BY created_at DESC LIMIT 200').all(restaurantId);
      return rows.map(mapOrderRow);
    },
    listInventorySnapshot: (restaurantId, branchId) => {
      const items = db.prepare('SELECT * FROM inventory_items WHERE restaurant_id = ? ORDER BY name ASC').all(restaurantId);
      const stock = Object.fromEntries(db.prepare('SELECT * FROM branch_inventory WHERE branch_id = ?').all(branchId).map(s => [s.inventory_item_id, s]));
      const movements = db.prepare('SELECT * FROM stock_movements WHERE restaurant_id = ? ORDER BY created_at DESC LIMIT 50').all(restaurantId);
      return {
        items: items.map(it => ({
          ...it,
          quantity: stock[it.id]?.quantity ?? 0,
          minStock: stock[it.id]?.min_stock ?? it.default_min_stock,
          lowStock: (stock[it.id]?.quantity ?? 0) <= (stock[it.id]?.min_stock ?? it.default_min_stock)
        })),
        movements
      };
    },
    addInventoryItem: (restaurantId, body) => {
      const name = safeStr(body.name, 100);
      if (!name) return { error: 'Item name required.' };
      const id = genId();
      const now = Date.now();
      db.prepare('INSERT INTO inventory_items (id, restaurant_id, sku, name, unit, default_min_stock, unit_cost, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, restaurantId, safeStr(body.sku, 32), name, safeStr(body.unit || 'pcs', 20), safeNum(body.minStock, 5, 0), safeNum(body.unitCost, 0, 0), now);
      if (body.branchId) {
        db.prepare('INSERT OR REPLACE INTO branch_inventory (branch_id, inventory_item_id, quantity, min_stock, updated_at) VALUES (?, ?, ?, ?, ?)')
          .run(body.branchId, id, safeNum(body.initialQty, 0, 0), safeNum(body.minStock, 5, 0), now);
      }
      return { item: db.prepare('SELECT * FROM inventory_items WHERE id = ?').get(id) };
    },
    addCategory: (restaurantId, body) => {
      const name = safeStr(body.name, 80);
      if (!name) return { error: 'Category name required.' };
      const id = genId();
      db.prepare('INSERT INTO categories (id, restaurant_id, name, name_am, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .run(id, restaurantId, name, safeStr(body.nameAm, 80), Math.round(safeNum(body.sortOrder, 10, 0)), Date.now());
      return { category: db.prepare('SELECT * FROM categories WHERE id = ?').get(id) };
    },
    addProduct: (restaurantId, body) => {
      const name = safeStr(body.name, 120);
      if (!name) return { error: 'Product name required.' };
      const id = genId();
      const now = Date.now();
      db.prepare(`
        INSERT INTO saas_products (id, restaurant_id, category_id, name, description, price, cost, station, is_fasting_friendly, is_available, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
      `).run(id, restaurantId, body.categoryId || null, name, safeStr(body.description, 300), safeNum(body.price, 0, 0), safeNum(body.cost, 0, 0), body.station === 'bar' ? 'bar' : 'food', body.isFastingFriendly ? 1 : 0, now, now);
      return { product: db.prepare('SELECT * FROM saas_products WHERE id = ?').get(id) };
    },
    setBranchProductOverride: (branchId, productId, { isAvailable = true, overridePrice = null }) => {
      db.prepare(`
        INSERT INTO branch_product_overrides (branch_id, product_id, is_available, override_price, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(branch_id, product_id) DO UPDATE SET is_available=excluded.is_available, override_price=excluded.override_price, updated_at=excluded.updated_at
      `).run(branchId, productId, isAvailable ? 1 : 0, overridePrice === null || overridePrice === '' ? null : safeNum(overridePrice, 0, 0), Date.now());
      return { ok: true };
    },
    listReservations: (restaurantId, branchId = null) => branchId
      ? db.prepare('SELECT * FROM saas_reservations WHERE restaurant_id = ? AND branch_id = ? ORDER BY reserved_for ASC').all(restaurantId, branchId)
      : db.prepare('SELECT * FROM saas_reservations WHERE restaurant_id = ? ORDER BY reserved_for ASC').all(restaurantId),
    createReservation: (restaurantId, branchId, body) => {
      const name = safeStr(body.customerName, 120);
      const phone = safeStr(body.customerPhone, 40);
      const reservedFor = safeStr(body.reservedFor, 40);
      if (!name || !phone || !reservedFor) return { error: 'Name, phone, and reservation time are required.' };
      const id = genId();
      const code = `RES-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
      const now = Date.now();
      db.prepare('INSERT INTO saas_reservations (id, code, restaurant_id, branch_id, table_id, customer_name, customer_phone, guests, reserved_for, status, notes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, code, restaurantId, branchId, body.tableId || null, name, phone, Math.round(safeNum(body.guests, 2, 1, 50)), reservedFor, 'pending', safeStr(body.notes, 200), now, now);
      return { reservation: db.prepare('SELECT * FROM saas_reservations WHERE id = ?').get(id) };
    },
    updateReservationStatus: (restaurantId, resId, status) => {
      if (!['pending', 'confirmed', 'seated', 'cancelled', 'no_show', 'completed'].includes(status)) return { error: 'Invalid status.' };
      db.prepare('UPDATE saas_reservations SET status = ?, updated_at = ? WHERE id = ? AND restaurant_id = ?').run(status, Date.now(), resId, restaurantId);
      return { reservation: db.prepare('SELECT * FROM saas_reservations WHERE id = ?').get(resId) };
    },
    addExpense: (actor, restaurantId, branchId, body) => {
      const label = safeStr(body.label, 160);
      if (!label) return { error: 'Expense label required.' };
      const id = genId();
      const now = Date.now();
      db.prepare('INSERT INTO saas_expenses (id, restaurant_id, branch_id, category, label, amount, recorded_by, occurred_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, restaurantId, branchId || null, safeStr(body.category || 'Operations', 60), label, safeNum(body.amount, 0, 0), actor.id, now, now);
      return { expense: db.prepare('SELECT * FROM saas_expenses WHERE id = ?').get(id) };
    },
    recordCashReconciliation: (actor, restaurantId, branchId, { expectedCash, countedCash, note = '' }) => {
      const exp = safeNum(expectedCash, 0, 0);
      const cnt = safeNum(countedCash, 0, 0);
      const id = genId();
      db.prepare('INSERT INTO cash_reconciliations (id, restaurant_id, branch_id, expected_cash, counted_cash, variance, note, closed_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, restaurantId, branchId, exp, cnt, Math.round((cnt - exp) * 100) / 100, safeStr(note, 250), actor.id, Date.now());
      return { reconciliation: db.prepare('SELECT * FROM cash_reconciliations WHERE id = ?').get(id) };
    },
    getLoyaltySummary: (restaurantId) => {
      ensureTenantDefaults(restaurantId);
      return {
        settings: db.prepare('SELECT * FROM loyalty_settings WHERE restaurant_id = ?').get(restaurantId),
        accounts: db.prepare(`
          SELECT a.*, c.full_name, c.phone FROM loyalty_accounts a JOIN customers c ON c.id = a.customer_id
          WHERE a.restaurant_id = ? ORDER BY a.updated_at DESC
        `).all(restaurantId),
        transactions: db.prepare('SELECT * FROM loyalty_transactions WHERE restaurant_id = ? ORDER BY created_at DESC LIMIT 60').all(restaurantId)
      };
    },
    updateLoyaltySettings: (restaurantId, body) => {
      ensureTenantDefaults(restaurantId);
      db.prepare('UPDATE loyalty_settings SET is_enabled = ?, stamps_required = ?, min_qualifying_order = ?, reward_description = ?, updated_at = ? WHERE restaurant_id = ?')
        .run(body.isEnabled === false ? 0 : 1, Math.round(safeNum(body.stampsRequired, 10, 1, 50)), safeNum(body.minQualifyingOrder, 0, 0), safeStr(body.rewardDescription || 'Free reward', 160), Date.now(), restaurantId);
      return { settings: db.prepare('SELECT * FROM loyalty_settings WHERE restaurant_id = ?').get(restaurantId) };
    },
    redeemLoyaltyReward: (actor, restaurantId, passCode) => {
      const acc = db.prepare('SELECT * FROM loyalty_accounts WHERE restaurant_id = ? AND pass_code = ?').get(restaurantId, safeStr(passCode, 40).toUpperCase());
      if (!acc) return { error: 'Loyalty pass not found.' };
      if (acc.rewards_available < 1) return { error: 'No rewards available to redeem.' };
      const now = Date.now();
      runTx(() => {
        db.prepare('UPDATE loyalty_accounts SET rewards_available = rewards_available - 1, updated_at = ? WHERE id = ?').run(now, acc.id);
        db.prepare("INSERT INTO loyalty_transactions (id, restaurant_id, account_id, tx_type, stamp_delta, reward_delta, note, created_by, created_at) VALUES (?, ?, ?, 'redeem_reward', 0, -1, 'Reward redeemed', ?, ?)")
          .run(genId(), restaurantId, acc.id, actor.id, now);
      });
      return { account: db.prepare('SELECT * FROM loyalty_accounts WHERE id = ?').get(acc.id) };
    },
    lookupPublicLoyaltyPass: (slug, passCode) => {
      const rest = db.prepare("SELECT id, name FROM restaurants WHERE slug = ? AND status = 'active'").get(safeStr(slug, 80).toLowerCase());
      if (!rest) return null;
      const cfg = db.prepare('SELECT * FROM loyalty_settings WHERE restaurant_id = ?').get(rest.id);
      const acc = db.prepare('SELECT pass_code, stamps_balance, rewards_available, lifetime_stamps FROM loyalty_accounts WHERE restaurant_id = ? AND pass_code = ?').get(rest.id, safeStr(passCode, 40).toUpperCase());
      if (!acc) return null;
      return { restaurantName: rest.name, stampsRequired: cfg?.stamps_required || 10, rewardDescription: cfg?.reward_description || '', ...acc };
    },
    getDeliverySettings: (branchId) => db.prepare('SELECT * FROM delivery_settings WHERE branch_id = ?').get(branchId),
    updateDeliverySettings: (restaurantId, branchId, body) => {
      const areas = Array.isArray(body.serviceAreas) ? body.serviceAreas : [];
      db.prepare(`
        INSERT INTO delivery_settings (branch_id, restaurant_id, is_enabled, base_fee, service_areas_json, estimated_mins, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(branch_id) DO UPDATE SET is_enabled=excluded.is_enabled, base_fee=excluded.base_fee, service_areas_json=excluded.service_areas_json, estimated_mins=excluded.estimated_mins, updated_at=excluded.updated_at
      `).run(branchId, restaurantId, body.isEnabled === false ? 0 : 1, safeNum(body.baseFee, 0, 0), JSON.stringify(areas), Math.round(safeNum(body.estimatedMins, 30, 5, 180)), Date.now());
      return { delivery: db.prepare('SELECT * FROM delivery_settings WHERE branch_id = ?').get(branchId) };
    },
    closeTableSession: (actor, restaurantId, branchId, tableId) => {
      if (!actor.isPlatformAdmin && !saasDb.hasPermission(actor.id, restaurantId, 'tables.manage', branchId)) {
        return { error: 'Insufficient permissions.' };
      }
      db.prepare("UPDATE table_sessions SET status = 'closed', closed_at = ? WHERE table_id = ? AND status IN ('open','bill_requested')").run(Date.now(), tableId);
      return { ok: true };
    }
  };
}
