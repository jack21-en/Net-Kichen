import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { hashPin, verifyPin, hashToken, createSessionToken, SESSION_TTL_MS } from './auth.js';
import { persistImageInput } from './uploads.js';

const NEXT_STATUS = { Received: 'Preparing', Preparing: 'Ready', Ready: 'Served' };
const VALID_MODES = new Set(['dine-in', 'takeaway', 'delivery']);
const VALID_PAY = new Set(['Cash', 'Telebirr', 'CBE Birr', 'Card']);
const VALID_CATS = new Set(['Starters', 'Main course', 'Desserts', 'Drinks']);

const LOCAL_IMG_MAP = {
  doro: '/assets/c1.jpg',
  kitfo: '/assets/c3.jpg',
  bey: '/assets/c4.jpg',
  tibs: '/assets/c5.jpg',
  burger: '/assets/burger.jpg',
  spris: '/assets/smoothie.jpg',
  pizza: '/assets/pizza.jpg',
  iced: '/assets/icedLatte.jpg',
  buna: '/assets/hubLatte.jpg'
};

export const DEFAULT_ROLE_LABELS = {
  chef: 'Chef / Barista',
  waiter: 'Waiter / Cashier',
  manager: 'Manager / Owner'
};

export function defaultCfg() {
  return {
    name: 'NET Kitchen',
    logoText: 'NET',
    logoSub: 'KITCHEN',
    logoShape: 'circle',
    tag: 'Ethiopian Food · Buna · Smoothies',
    tagAm: 'የኢትዮጵያ ምግብ · ቡና · ስሙዚ',
    addr: 'Bole Road, near Edna Mall, Addis Ababa',
    phone: '+251 11 000 0000',
    openStatus: true,
    openText: 'Open now',
    openTextAm: 'ክፍት ነው',
    currency: 'ETB',
    primaryColor: '#e8590c',
    secondaryColor: '#12633f',
    bgColor: '#faf7f2',
    defaultLang: 'en',
    heroTheme: 'classic',
    showHeroFx: true,
    showHeroCaption: true,
    showModeSwitch: true,
    showTsom: true,
    showLang: true,
    showLoyalty: true,
    showLiveStatus: true,
    showBookTable: true,
    showWifi: true,
    showSudoku: true,
    showFeedback: true,
    showFooterInfo: true,
    showBottomBar: true,
    showMenuPopular: true,
    sceneCaptionDine: 'Live Buna & Table Service',
    sceneCaptionTake: 'Freshly Sealed · ~15 min',
    sceneCaptionDel: 'Express Rider · Bole',
    tables: 8,
    defaultTable: 4,
    defaultOrderMode: 'dine-in',
    enableDineIn: true,
    enableTakeaway: true,
    enableDelivery: true,
    taxPct: 10,
    deliveryFee: 120,
    prepDineIn: 18,
    prepTakeaway: 18,
    prepDelivery: 28,
    tipOptions: '0, 5, 10, 15',
    pickupSlots: 'ASAP (~15–20 min), In 30 min, In 45 min, In 1 hour',
    sizeOptions: 'Small, Regular, Large',
    spiceOptions: 'Mild, Medium, Hot, Extra hot',
    oilVegLabel: 'Vegetable oil (ጾም)',
    oilButterLabel: 'Niter kibbeh (Butter)',
    resPrefix: 'NK-',
    maxGuests: 8,
    tsomAuto: true,
    soundDefault: true,
    payCashEnabled: true,
    payTelebirrEnabled: true,
    payCbeEnabled: true,
    payCardEnabled: true,
    telebirrPhone: '0911 22 33 44',
    telebirrName: 'NET Kitchen PLC',
    cbeBirrPhone: '1000 4455 66778',
    cbeBirrName: 'NET Kitchen PLC',
    payNote: 'Send amount & paste your Transaction ID below. Staff will verify it immediately.',
    wifiName: 'NET_Guest_WiFi',
    wifiPass: 'buna2026',
    stampGoal: 8,
    rewardName: 'Free Buna',
    rewardNameAm: 'ነፃ ቡና',
    loyaltyPrefix: 'NET-',
    pointsRate: 10,
    redeemPtsThreshold: 500,
    loyaltyTitle: 'Earn Rewards',
    loyaltyPhoto: '',
    roleLabels: { ...DEFAULT_ROLE_LABELS },
    textOverrides: { en: {}, am: {} }
  };
}

const DEFAULT_COSTS = { 1: 65, 2: 55, 3: 220, 4: 280, 5: 250, 6: 150, 7: 110, 8: 210, 9: 110, 10: 25, 11: 75, 12: 45, 13: 240, 14: 65 };
const DEFAULT_RECIPES = {
  1: [{ invId: 'lentils', qty: 1 }, { invId: 'dough', qty: 1 }],
  2: [{ invId: 'lemon', qty: 1 }],
  3: [{ invId: 'chicken', qty: 1 }, { invId: 'egg', qty: 1 }, { invId: 'injera', qty: 1 }],
  4: [{ invId: 'beef', qty: 1 }, { invId: 'cheese', qty: 1 }, { invId: 'injera', qty: 1 }],
  5: [{ invId: 'beef', qty: 1 }, { invId: 'injera', qty: 1 }],
  6: [{ invId: 'lentils', qty: 1 }, { invId: 'shiro', qty: 1 }, { invId: 'injera', qty: 1 }],
  7: [{ invId: 'shiro', qty: 1 }, { invId: 'injera', qty: 1 }],
  8: [{ invId: 'beef', qty: 1 }, { invId: 'dough', qty: 1 }, { invId: 'cheese', qty: 1 }],
  9: [{ invId: 'chocolate', qty: 1 }],
  10: [{ invId: 'coffee', qty: 1 }],
  11: [{ invId: 'fruit', qty: 1 }, { invId: 'lemon', qty: 1 }],
  12: [{ invId: 'lemon', qty: 1 }],
  13: [{ invId: 'dough', qty: 1 }, { invId: 'cheese', qty: 1 }],
  14: [{ invId: 'coffee', qty: 1 }, { invId: 'milk', qty: 1 }]
};

const minAgo = m => Date.now() - m * 60000;
const daysAgo = d => Date.now() - d * 86400000;
const futIso = h => new Date(Date.now() + h * 3600e3).toISOString().slice(0, 16);

export function buildSeedData() {
  const products = [
    [1, 'Sambusa (3 pcs)', 'Starters', 'Crisp pastry triangles filled with spiced lentils and green chili.', 180, '🥟', 1, 'sambusa', 0, 1],
    [2, 'Timatim Salad', 'Starters', 'Tomato, onion and jalapeño with lemon and olive oil.', 150, '🍅', 1, 'timatim', 0, 1],
    [3, 'Doro Wat', 'Main course', 'Slow-simmered chicken stew in berbere with boiled egg on injera.', 520, '🍗', 1, 'doro', 1, 0],
    [4, 'Kitfo', 'Main course', 'Hand-minced lean beef with mitmita and niter kibbeh, ayib and gomen.', 640, '🥩', 1, 'kitfo', 1, 0],
    [5, 'Special Tibs', 'Main course', 'Sizzling beef cubes sautéed with onion, rosemary and green chili.', 580, '🍖', 1, 'tibs', 1, 0],
    [6, 'Beyaynetu Platter', 'Main course', 'Fasting-day sampler of lentils, split peas, greens and veggies on injera.', 420, '🥗', 1, 'bey', 1, 1],
    [7, 'Shiro Wat', 'Main course', 'Silky chickpea stew simmered with garlic, onion and berbere.', 340, '🫘', 1, 'shiro', 0, 1],
    [8, 'Classic Burger', 'Main course', 'Double smashed beef, cheddar, bacon, red onion and house sauce.', 480, '🍔', 1, 'burger', 1, 0],
    [13, 'Diavola Pizza M', 'Main course', 'Wood-fired sourdough crust, tomato, mozzarella and spicy salami.', 590, '🍕', 1, 'pizza', 1, 0],
    [9, 'Chocolate Lava Cake', 'Desserts', 'Warm chocolate cake with molten centre and fresh raspberries.', 280, '🍫', 1, 'lava', 0, 0],
    [10, 'Buna (Coffee Ceremony)', 'Drinks', 'Fresh-roasted Ethiopian coffee, served with popcorn.', 90, '☕', 1, 'buna', 1, 1],
    [14, 'Iced Caramel Latte', 'Drinks', 'Chilled espresso poured over milk, ice and caramel drizzle.', 190, '🧋', 1, 'iced', 1, 0],
    [11, 'Spris Smoothie', 'Drinks', 'Layered avocado, mango and berry smoothie with fresh lime.', 200, '🥭', 1, 'spris', 1, 1],
    [12, 'Fresh Lemonade', 'Drinks', 'Lemon, mint and a little sparkle.', 160, '🍋', 1, 'lemon', 0, 1]
  ].map((p, idx) => ({
    id: p[0],
    name: p[1],
    cat: p[2],
    desc: p[3],
    price: p[4],
    em: p[5],
    avail: !!p[6],
    k: p[7],
    feat: !!p[8],
    tsom: !!p[9],
    img: LOCAL_IMG_MAP[p[7]] || '',
    cost: DEFAULT_COSTS[p[0]] ?? Math.round(p[4] * 0.4),
    station: p[2] === 'Drinks' ? 'bar' : 'food',
    recipe: DEFAULT_RECIPES[p[0]] ? DEFAULT_RECIPES[p[0]].map(r => ({ ...r })) : [],
    sortOrder: idx
  }));

  const inventory = [
    { id: 'chicken', name: 'Chicken (portions)', unit: 'pcs', stock: 24, min: 6 },
    { id: 'egg', name: 'Eggs', unit: 'pcs', stock: 36, min: 10 },
    { id: 'injera', name: 'Injera', unit: 'pcs', stock: 50, min: 15 },
    { id: 'beef', name: 'Beef (portions)', unit: 'pcs', stock: 22, min: 6 },
    { id: 'lentils', name: 'Red Lentils / Split Peas', unit: 'portions', stock: 30, min: 8 },
    { id: 'shiro', name: 'Shiro Flour', unit: 'portions', stock: 28, min: 8 },
    { id: 'coffee', name: 'Coffee Beans (Buna)', unit: 'shots', stock: 45, min: 12 },
    { id: 'milk', name: 'Fresh Milk', unit: 'cups', stock: 25, min: 8 },
    { id: 'fruit', name: 'Mango / Avocado / Berry', unit: 'portions', stock: 20, min: 6 },
    { id: 'lemon', name: 'Lemons & Mint', unit: 'portions', stock: 24, min: 6 },
    { id: 'dough', name: 'Pizza Dough / Buns', unit: 'pcs', stock: 18, min: 5 },
    { id: 'cheese', name: 'Cheese / Ayib / Mozzarella', unit: 'portions', stock: 20, min: 6 },
    { id: 'chocolate', name: 'Chocolate / Pastry', unit: 'portions', stock: 15, min: 4 }
  ];

  const ingredientOptions = [
    ['🧅', 'Onion'], ['🧄', 'Garlic'], ['🌶️', 'Chilli'], ['🍅', 'Tomato'],
    ['🧈', 'Butter'], ['🧀', 'Cheese'], ['🥚', 'Egg'], ['🥜', 'Peanuts']
  ].map(([icon, name], i) => ({ id: 'ing-' + (i + 1), icon, name, active: true }));

  const orders = [
    { id: 1048, mode: 'dine-in', table: 4, name: 'Maya Bekele', phone: '+251911223344', items: [{ p: 3, q: 1, pr: 520, nm: 'Doro Wat' }, { p: 13, q: 1, pr: 590, nm: 'Diavola Pizza M' }], status: 'Preparing', foodStatus: 'Preparing', barStatus: null, t: minAgo(7), paid: false, payMethod: 'Cash', paymentStatus: 'Unpaid', prepMins: 18, tip: 0, discount: 0, deliveryFee: 0, tax: 111, customization: { size: 'Regular', spice: 'Medium', oil: 'Niter kibbeh', remove: ['Onion'], allergy: '' }, checkedItems: [] },
    { id: 1047, mode: 'takeaway', pickupTime: 'In 20 min', table: 0, name: 'Daniel Tadesse', phone: '+251911556677', items: [{ p: 8, q: 1, pr: 480, nm: 'Classic Burger' }, { p: 10, q: 1, pr: 90, nm: 'Buna (Coffee Ceremony)' }], status: 'Ready', foodStatus: 'Ready', barStatus: 'Served', t: minAgo(14), readyAt: minAgo(1), paid: true, payMethod: 'Telebirr', paymentStatus: 'Verified', txId: 'BL29948K71', prepMins: 16, tip: 50, discount: 57, promoCode: 'WELCOME10', deliveryFee: 0, tax: 51, customization: { size: 'Large', spice: 'Mild', oil: 'Niter kibbeh', remove: [], allergy: '' }, checkedItems: [0, 1] },
    { id: 1046, mode: 'delivery', address: 'Bole Medhanialem, near Edna Mall', table: 0, name: 'Sara Alemu', phone: '+251922334455', items: [{ p: 6, q: 1, pr: 420, nm: 'Beyaynetu Platter' }, { p: 11, q: 1, pr: 200, nm: 'Spris Smoothie' }], status: 'Received', foodStatus: 'Received', barStatus: 'Received', holdFood: true, t: minAgo(2), paid: false, payMethod: 'Telebirr', paymentStatus: 'Pending Verification', txId: 'CE88421M90', prepMins: 22, tip: 60, discount: 0, deliveryFee: 120, tax: 62, customization: { size: 'Regular', spice: 'Hot', oil: 'Vegetable oil (ጾም)', remove: [], allergy: 'Peanut-free check' }, checkedItems: [] },
    { id: 1045, mode: 'dine-in', table: 1, name: 'Yonas Girma', phone: '+251933445566', items: [{ p: 5, q: 2, pr: 580, nm: 'Special Tibs' }, { p: 9, q: 1, pr: 280, nm: 'Chocolate Lava Cake' }], status: 'Served', foodStatus: 'Served', t: minAgo(90), paid: true, payMethod: 'Card', paymentStatus: 'Verified', tip: 100, discount: 0, deliveryFee: 0, tax: 144, checkedItems: [0, 1], inventoryDeducted: true, barDeducted: true, foodDeducted: true },
    { id: 1044, mode: 'dine-in', table: 3, name: 'Hanna K.', phone: '+251911665544', items: [{ p: 4, q: 2, pr: 640, nm: 'Kitfo' }, { p: 14, q: 2, pr: 190, nm: 'Iced Caramel Latte' }], status: 'Served', foodStatus: 'Served', barStatus: 'Served', t: daysAgo(1), paid: true, payMethod: 'CBE Birr', paymentStatus: 'Verified', txId: 'CBE77412', tip: 80, discount: 0, deliveryFee: 0, tax: 166, inventoryDeducted: true, barDeducted: true, foodDeducted: true },
    { id: 1043, mode: 'delivery', address: 'Kazanchis', table: 0, name: 'Bereket A.', phone: '+251912334400', items: [{ p: 13, q: 2, pr: 590, nm: 'Diavola Pizza M' }, { p: 11, q: 2, pr: 200, nm: 'Spris Smoothie' }], status: 'Served', foodStatus: 'Served', barStatus: 'Served', t: daysAgo(2), paid: true, payMethod: 'Telebirr', paymentStatus: 'Verified', txId: 'TB55129', tip: 50, discount: 158, promoCode: 'WELCOME10', deliveryFee: 120, tax: 142, inventoryDeducted: true, barDeducted: true, foodDeducted: true },
    { id: 1042, mode: 'dine-in', table: 6, name: 'Tigist M.', phone: '+251911889900', items: [{ p: 3, q: 2, pr: 520, nm: 'Doro Wat' }, { p: 10, q: 3, pr: 90, nm: 'Buna (Coffee Ceremony)' }], status: 'Served', foodStatus: 'Served', barStatus: 'Served', t: daysAgo(3), paid: true, payMethod: 'Cash', paymentStatus: 'Verified', tip: 0, discount: 0, deliveryFee: 0, tax: 131, inventoryDeducted: true, barDeducted: true, foodDeducted: true },
    { id: 1041, mode: 'takeaway', pickupTime: 'ASAP', table: 0, name: 'Abel D.', phone: '+251913224466', items: [{ p: 6, q: 3, pr: 420, nm: 'Beyaynetu Platter' }, { p: 12, q: 2, pr: 160, nm: 'Fresh Lemonade' }], status: 'Served', foodStatus: 'Served', barStatus: 'Served', t: daysAgo(4), paid: true, payMethod: 'Telebirr', paymentStatus: 'Verified', txId: 'TB33018', tip: 100, discount: 0, deliveryFee: 0, tax: 158, inventoryDeducted: true, barDeducted: true, foodDeducted: true },
    { id: 1040, mode: 'dine-in', table: 2, name: 'Selam T.', phone: '+251914776655', items: [{ p: 5, q: 2, pr: 580, nm: 'Special Tibs' }, { p: 8, q: 1, pr: 480, nm: 'Classic Burger' }, { p: 14, q: 2, pr: 190, nm: 'Iced Caramel Latte' }], status: 'Served', foodStatus: 'Served', barStatus: 'Served', t: daysAgo(5), paid: true, payMethod: 'Cash', paymentStatus: 'Verified', tip: 90, discount: 0, deliveryFee: 0, tax: 202, inventoryDeducted: true, barDeducted: true, foodDeducted: true },
    { id: 1039, mode: 'dine-in', table: 5, name: 'Natnael B.', phone: '+251915332211', items: [{ p: 4, q: 1, pr: 640, nm: 'Kitfo' }, { p: 7, q: 2, pr: 340, nm: 'Shiro Wat' }, { p: 10, q: 2, pr: 90, nm: 'Buna (Coffee Ceremony)' }], status: 'Served', foodStatus: 'Served', barStatus: 'Served', t: daysAgo(6), paid: true, payMethod: 'CBE Birr', paymentStatus: 'Verified', txId: 'CBE21094', tip: 50, discount: 0, deliveryFee: 0, tax: 150, inventoryDeducted: true, barDeducted: true, foodDeducted: true }
  ];

  const expenses = [
    { id: 1, label: 'Teff & fresh injera batch', cat: 'Ingredients', amount: 1850, t: daysAgo(0) },
    { id: 2, label: 'Organic coffee beans (2kg)', cat: 'Ingredients', amount: 1100, t: daysAgo(1) },
    { id: 3, label: 'Meat & chicken supply', cat: 'Ingredients', amount: 2600, t: daysAgo(2) },
    { id: 4, label: 'Kitchen gas & utilities', cat: 'Utilities', amount: 950, t: daysAgo(4) }
  ];

  const auditLog = [
    { id: 1, t: minAgo(65), actorRole: 'waiter', action: 'discount', orderId: 1047, amount: 57, reason: 'Promo WELCOME10', details: '' },
    { id: 2, t: daysAgo(1), actorRole: 'manager', action: 'void', orderId: 1038, amount: 420, reason: 'Guest changed mind before firing', details: '' }
  ];

  const promos = [
    { code: 'WELCOME10', type: 'pct', value: 10, minOrder: 0, active: true, uses: 2, totalDiscount: 215 },
    { code: 'HAPPY20', type: 'pct', value: 20, minOrder: 600, active: true, uses: 0, totalDiscount: 0 },
    { code: 'FREEBUNA', type: 'flat', value: 90, minOrder: 400, active: true, uses: 0, totalDiscount: 0 }
  ];

  const res = [
    { id: 1, code: 'NK-412098', name: 'Hana Mulugeta', phone: '+251911001122', guests: 4, when: futIso(5), status: 'Pending', t: minAgo(30) }
  ];

  const loyalty = { '+251933445566': 144, '+251911556677': 57 };
  const feedback = [
    { id: 1, product: 3, orderId: null, name: 'Maya B.', rating: 5, comment: 'Rich berbere sauce — best Doro Wat in Bole!', t: minAgo(120) }
  ];

  return { cfg: defaultCfg(), products, inventory, ingredientOptions, orders, expenses, auditLog, promos, alerts: [], res, loyalty, stamps: {}, pass: null, feedback };
}

function parseJson(raw, fallback) {
  try {
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function safeNum(v, fallback = 0, min = -Infinity, max = Infinity) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function safeStr(v, maxLen = 500) {
  if (v === null || v === undefined) return '';
  return String(v).trim().slice(0, maxLen);
}

function normalizePhoneKey(phone, fallbackName = 'Guest') {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits) return phone.trim().startsWith('+') ? `+${digits}` : digits;
  return safeStr(fallbackName, 60) || 'Guest';
}

function customerDigits(val) {
  return String(val || '').replace(/\D/g, '');
}

export function createDatabase({ dbPath, uploadsDir, seedDemo = true }) {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  fs.mkdirSync(uploadsDir, { recursive: true });

  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');

  db.exec(`
    CREATE TABLE IF NOT EXISTS config (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      data_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS staff_auth (
      role TEXT PRIMARY KEY,
      pin_hash TEXT NOT NULL,
      role_label TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions (
      token_hash TEXT PRIMARY KEY,
      role TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS products (
      id INTEGER PRIMARY KEY,
      name TEXT NOT NULL,
      cat TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      price REAL NOT NULL,
      cost REAL NOT NULL DEFAULT 0,
      em TEXT NOT NULL DEFAULT '🍽️',
      avail INTEGER NOT NULL DEFAULT 1,
      k TEXT NOT NULL DEFAULT '',
      feat INTEGER NOT NULL DEFAULT 0,
      tsom INTEGER NOT NULL DEFAULT 0,
      img TEXT NOT NULL DEFAULT '',
      station TEXT NOT NULL DEFAULT 'food',
      recipe_json TEXT NOT NULL DEFAULT '[]',
      sort_order INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS inventory (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      unit TEXT NOT NULL DEFAULT 'pcs',
      stock REAL NOT NULL DEFAULT 0,
      min_stock REAL NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS ingredient_options (
      id TEXT PRIMARY KEY,
      icon TEXT NOT NULL DEFAULT '🧂',
      name TEXT NOT NULL,
      active INTEGER NOT NULL DEFAULT 1,
      sort_order INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS orders (
      id INTEGER PRIMARY KEY,
      mode TEXT NOT NULL DEFAULT 'dine-in',
      table_num INTEGER NOT NULL DEFAULT 0,
      pickup_time TEXT NOT NULL DEFAULT '',
      address TEXT NOT NULL DEFAULT '',
      name TEXT NOT NULL DEFAULT 'Guest',
      phone TEXT NOT NULL DEFAULT '',
      items_json TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Received',
      food_status TEXT,
      bar_status TEXT,
      hold_food INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL,
      ready_at INTEGER,
      paid INTEGER NOT NULL DEFAULT 0,
      pay_method TEXT NOT NULL DEFAULT 'Cash',
      payment_status TEXT NOT NULL DEFAULT 'Unpaid',
      tx_id TEXT NOT NULL DEFAULT '',
      pay_shot TEXT NOT NULL DEFAULT '',
      discount REAL NOT NULL DEFAULT 0,
      promo_code TEXT NOT NULL DEFAULT '',
      delivery_fee REAL NOT NULL DEFAULT 0,
      tax REAL NOT NULL DEFAULT 0,
      tip REAL NOT NULL DEFAULT 0,
      prep_mins INTEGER NOT NULL DEFAULT 18,
      customization_json TEXT NOT NULL DEFAULT '{}',
      points INTEGER NOT NULL DEFAULT 0,
      points_credited INTEGER NOT NULL DEFAULT 0,
      stamped INTEGER NOT NULL DEFAULT 0,
      checked_items_json TEXT NOT NULL DEFAULT '[]',
      inventory_deducted INTEGER NOT NULL DEFAULT 0,
      bar_deducted INTEGER NOT NULL DEFAULT 0,
      food_deducted INTEGER NOT NULL DEFAULT 0,
      undo_json TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_orders_created_at ON orders(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_orders_status ON orders(status);
    CREATE TABLE IF NOT EXISTS expenses (
      id INTEGER PRIMARY KEY,
      label TEXT NOT NULL,
      cat TEXT NOT NULL DEFAULT 'Ingredients',
      amount REAL NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS audit_log (
      id INTEGER PRIMARY KEY,
      created_at INTEGER NOT NULL,
      actor_role TEXT NOT NULL,
      action TEXT NOT NULL,
      order_id INTEGER,
      amount REAL NOT NULL DEFAULT 0,
      reason TEXT NOT NULL DEFAULT '',
      details TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS promos (
      code TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      value REAL NOT NULL,
      min_order REAL NOT NULL DEFAULT 0,
      active INTEGER NOT NULL DEFAULT 1,
      uses INTEGER NOT NULL DEFAULT 0,
      total_discount REAL NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS alerts (
      id INTEGER PRIMARY KEY,
      table_num INTEGER NOT NULL,
      type TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS reservations (
      id INTEGER PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      name TEXT NOT NULL,
      phone TEXT NOT NULL,
      guests INTEGER NOT NULL DEFAULT 2,
      when_at TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'Pending',
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS loyalty_points (
      customer_key TEXT PRIMARY KEY,
      points INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS loyalty_stamps (
      customer_key TEXT PRIMARY KEY,
      stamps INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS loyalty_passes (
      code TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      email TEXT NOT NULL DEFAULT '',
      phone TEXT NOT NULL DEFAULT '',
      stamps INTEGER NOT NULL DEFAULT 0,
      rewards_ready INTEGER NOT NULL DEFAULT 0,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS feedback (
      id INTEGER PRIMARY KEY,
      product_id INTEGER NOT NULL DEFAULT 0,
      order_id INTEGER,
      name TEXT NOT NULL DEFAULT '',
      rating INTEGER NOT NULL DEFAULT 5,
      comment TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
  `);

  function runInTx(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      db.exec('COMMIT');
      return result;
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }

  function ensureStaffPins(customPins = null) {
    const defaults = {
      chef: customPins?.chef || process.env.CHEF_PIN || '1111',
      waiter: customPins?.waiter || process.env.WAITER_PIN || '2222',
      manager: customPins?.manager || process.env.MANAGER_PIN || '3333'
    };
    const now = Date.now();
    const ins = db.prepare(
      'INSERT OR IGNORE INTO staff_auth (role, pin_hash, role_label, updated_at) VALUES (?, ?, ?, ?)'
    );
    for (const role of ['chef', 'waiter', 'manager']) {
      ins.run(role, hashPin(defaults[role]), DEFAULT_ROLE_LABELS[role], now);
    }
  }

  function seedAll(data, resetPins = false) {
    runInTx(() => {
      const tables = [
        'products', 'inventory', 'ingredient_options', 'orders', 'expenses',
        'audit_log', 'promos', 'alerts', 'reservations', 'loyalty_points',
        'loyalty_stamps', 'loyalty_passes', 'feedback'
      ];
      for (const tbl of tables) db.exec(`DELETE FROM ${tbl}`);
      db.exec('DELETE FROM config');

      const cfg = { ...defaultCfg(), ...(data.cfg || {}) };
      delete cfg.pins;
      cfg.roleLabels = { ...DEFAULT_ROLE_LABELS, ...(cfg.roleLabels || {}) };
      cfg.textOverrides = {
        en: { ...(cfg.textOverrides?.en || {}) },
        am: { ...(cfg.textOverrides?.am || {}) }
      };
      db.prepare('INSERT INTO config (id, data_json, updated_at) VALUES (1, ?, ?)').run(
        JSON.stringify(cfg),
        Date.now()
      );

      if (resetPins && data.cfg?.pins) {
        const up = db.prepare(
          'INSERT INTO staff_auth (role, pin_hash, role_label, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(role) DO UPDATE SET pin_hash=excluded.pin_hash, role_label=excluded.role_label, updated_at=excluded.updated_at'
        );
        for (const role of ['chef', 'waiter', 'manager']) {
          const pin = data.cfg.pins[role] || process.env[`${role.toUpperCase()}_PIN`] || { chef: '1111', waiter: '2222', manager: '3333' }[role];
          up.run(role, hashPin(pin), cfg.roleLabels[role] || DEFAULT_ROLE_LABELS[role], Date.now());
        }
      } else {
        ensureStaffPins();
      }

      const insInv = db.prepare('INSERT INTO inventory (id, name, unit, stock, min_stock, sort_order) VALUES (?, ?, ?, ?, ?, ?)');
      (data.inventory || []).forEach((inv, i) => {
        insInv.run(String(inv.id), safeStr(inv.name, 120), safeStr(inv.unit || 'pcs', 30), safeNum(inv.stock, 0, 0), safeNum(inv.min ?? inv.min_stock, 0, 0), i);
      });

      const insIng = db.prepare('INSERT INTO ingredient_options (id, icon, name, active, sort_order) VALUES (?, ?, ?, ?, ?)');
      (data.ingredientOptions || []).forEach((ing, i) => {
        insIng.run(String(ing.id), safeStr(ing.icon || '🧂', 16), safeStr(ing.name, 60), ing.active === false ? 0 : 1, i);
      });

      const insProd = db.prepare(
        'INSERT INTO products (id, name, cat, description, price, cost, em, avail, k, feat, tsom, img, station, recipe_json, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
      );
      (data.products || []).forEach((p, i) => {
        const imgUrl = persistImageInput(p.img || LOCAL_IMG_MAP[p.k] || '', uploadsDir, `dish-${p.id}`);
        insProd.run(
          Math.trunc(safeNum(p.id, Date.now() + i)),
          safeStr(p.name, 120),
          VALID_CATS.has(p.cat) ? p.cat : 'Main course',
          safeStr(p.desc ?? p.description, 400),
          safeNum(p.price, 0, 0),
          safeNum(p.cost, 0, 0),
          safeStr(p.em || '🍽️', 16),
          p.avail === false ? 0 : 1,
          safeStr(p.k || '', 40),
          p.feat ? 1 : 0,
          p.tsom ? 1 : 0,
          imgUrl,
          p.station === 'bar' || (!p.station && p.cat === 'Drinks') ? 'bar' : 'food',
          JSON.stringify(Array.isArray(p.recipe) ? p.recipe : []),
          i
        );
      });

      const insOrd = db.prepare(
        `INSERT INTO orders (
          id, mode, table_num, pickup_time, address, name, phone, items_json,
          status, food_status, bar_status, hold_food, created_at, ready_at,
          paid, pay_method, payment_status, tx_id, pay_shot, discount, promo_code,
          delivery_fee, tax, tip, prep_mins, customization_json, points,
          points_credited, stamped, checked_items_json, inventory_deducted,
          bar_deducted, food_deducted, undo_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      );
      (data.orders || []).forEach(o => {
        const shotUrl = persistImageInput(o.payShot || '', uploadsDir, `pay-${o.id}`);
        insOrd.run(
          Math.trunc(safeNum(o.id)),
          VALID_MODES.has(o.mode) ? o.mode : 'dine-in',
          Math.trunc(safeNum(o.table, 0, 0, 100)),
          safeStr(o.pickupTime, 80),
          safeStr(o.address, 250),
          safeStr(o.name || 'Guest', 80),
          safeStr(o.phone, 40),
          JSON.stringify(Array.isArray(o.items) ? o.items : []),
          safeStr(o.status || 'Received', 40),
          o.foodStatus || null,
          o.barStatus || null,
          o.holdFood ? 1 : 0,
          Math.trunc(safeNum(o.t, Date.now())),
          o.readyAt ? Math.trunc(safeNum(o.readyAt)) : null,
          o.paid ? 1 : 0,
          VALID_PAY.has(o.payMethod) ? o.payMethod : 'Cash',
          safeStr(o.paymentStatus || (o.paid ? 'Verified' : 'Unpaid'), 60),
          safeStr(o.txId, 100),
          shotUrl,
          safeNum(o.discount, 0, 0),
          safeStr(o.promoCode, 40),
          safeNum(o.deliveryFee, 0, 0),
          safeNum(o.tax, 0, 0),
          safeNum(o.tip, 0, 0),
          Math.trunc(safeNum(o.prepMins, 18, 1, 240)),
          JSON.stringify(o.customization || {}),
          Math.trunc(safeNum(o.points, 0, 0)),
          o.pointsCredited ? 1 : 0,
          o.stamped ? 1 : 0,
          JSON.stringify(Array.isArray(o.checkedItems) ? o.checkedItems : []),
          o.inventoryDeducted ? 1 : 0,
          o.barDeducted ? 1 : 0,
          o.foodDeducted ? 1 : 0,
          null
        );
      });

      const insExp = db.prepare('INSERT INTO expenses (id, label, cat, amount, created_at) VALUES (?, ?, ?, ?, ?)');
      (data.expenses || []).forEach((e, i) => {
        insExp.run(Math.trunc(safeNum(e.id, Date.now() + i)), safeStr(e.label, 140), safeStr(e.cat || 'Ingredients', 60), safeNum(e.amount, 0, 0), Math.trunc(safeNum(e.t, Date.now())));
      });

      const insAud = db.prepare('INSERT INTO audit_log (id, created_at, actor_role, action, order_id, amount, reason, details) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
      (data.auditLog || []).forEach((a, i) => {
        insAud.run(Math.trunc(safeNum(a.id, Date.now() + i)), Math.trunc(safeNum(a.t, Date.now())), safeStr(a.actorRole || 'system', 40), safeStr(a.action, 40), a.orderId ? Math.trunc(safeNum(a.orderId)) : null, safeNum(a.amount, 0), safeStr(a.reason, 200), safeStr(a.details, 300));
      });

      const insPromo = db.prepare('INSERT INTO promos (code, type, value, min_order, active, uses, total_discount) VALUES (?, ?, ?, ?, ?, ?, ?)');
      (data.promos || []).forEach(pr => {
        const code = safeStr(pr.code, 40).toUpperCase();
        if (!code) return;
        insPromo.run(code, pr.type === 'flat' ? 'flat' : 'pct', safeNum(pr.value, 0, 0), safeNum(pr.minOrder, 0, 0), pr.active === false ? 0 : 1, Math.trunc(safeNum(pr.uses, 0, 0)), safeNum(pr.totalDiscount, 0, 0));
      });

      const insAlert = db.prepare('INSERT INTO alerts (id, table_num, type, created_at) VALUES (?, ?, ?, ?)');
      (data.alerts || []).forEach((a, i) => {
        insAlert.run(Math.trunc(safeNum(a.id, Date.now() + i)), Math.trunc(safeNum(a.table, 1, 0, 100)), a.type === 'bill' ? 'bill' : 'waiter', Math.trunc(safeNum(a.t, Date.now())));
      });

      const insRes = db.prepare('INSERT INTO reservations (id, code, name, phone, guests, when_at, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
      (data.res || []).forEach((r, i) => {
        insRes.run(Math.trunc(safeNum(r.id, Date.now() + i)), safeStr(r.code, 40).toUpperCase(), safeStr(r.name, 80), safeStr(r.phone, 40), Math.trunc(safeNum(r.guests, 2, 1, 50)), safeStr(r.when, 60), safeStr(r.status || 'Pending', 30), Math.trunc(safeNum(r.t, Date.now())));
      });

      const insPts = db.prepare('INSERT INTO loyalty_points (customer_key, points) VALUES (?, ?)');
      Object.entries(data.loyalty || {}).forEach(([k, v]) => {
        insPts.run(safeStr(k, 80), Math.trunc(safeNum(v, 0, 0)));
      });

      const insSt = db.prepare('INSERT INTO loyalty_stamps (customer_key, stamps) VALUES (?, ?)');
      Object.entries(data.stamps || {}).forEach(([k, v]) => {
        insSt.run(safeStr(k, 80), Math.trunc(safeNum(v, 0, 0)));
      });

      if (data.pass?.code) {
        db.prepare('INSERT OR REPLACE INTO loyalty_passes (code, name, email, phone, stamps, rewards_ready, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
          safeStr(data.pass.code, 40).toUpperCase(),
          safeStr(data.pass.name, 80),
          safeStr(data.pass.email, 120),
          safeStr(data.pass.phone, 40),
          Math.trunc(safeNum(data.pass.stamps, 0, 0)),
          Math.trunc(safeNum(data.pass.rewardsReady, 0, 0)),
          Math.trunc(safeNum(data.pass.created, Date.now()))
        );
      }

      const insFb = db.prepare('INSERT INTO feedback (id, product_id, order_id, name, rating, comment, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)');
      (data.feedback || []).forEach((fb, i) => {
        insFb.run(Math.trunc(safeNum(fb.id, Date.now() + i)), Math.trunc(safeNum(fb.product, 0, 0)), fb.orderId ? Math.trunc(safeNum(fb.orderId)) : null, safeStr(fb.name, 80), Math.trunc(safeNum(fb.rating, 5, 1, 5)), safeStr(fb.comment, 1000), Math.trunc(safeNum(fb.t, Date.now())));
      });
    });
  }

  // Initial seed if DB is empty
  const cfgRow = db.prepare('SELECT id FROM config WHERE id = 1').get();
  if (!cfgRow) {
    if (seedDemo) {
      seedAll(buildSeedData(), false);
    } else {
      const empty = buildSeedData();
      empty.orders = [];
      empty.expenses = [];
      empty.auditLog = [];
      empty.res = [];
      empty.loyalty = {};
      empty.feedback = [];
      seedAll(empty, false);
    }
  } else {
    ensureStaffPins();
  }

  // Purge expired sessions periodically
  function purgeExpiredSessions() {
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(Date.now());
  }
  purgeExpiredSessions();

  // ---- Row mappers ----
  function mapCfg() {
    const row = db.prepare('SELECT data_json FROM config WHERE id = 1').get();
    const base = defaultCfg();
    const stored = parseJson(row?.data_json, {});
    const cfg = { ...base, ...stored };
    delete cfg.pins;
    cfg.roleLabels = { ...DEFAULT_ROLE_LABELS };
    for (const r of db.prepare('SELECT role, role_label FROM staff_auth').all()) {
      cfg.roleLabels[r.role] = r.role_label;
    }
    cfg.textOverrides = {
      en: { ...(stored?.textOverrides?.en || {}) },
      am: { ...(stored?.textOverrides?.am || {}) }
    };
    return cfg;
  }

  function saveCfg(nextCfg) {
    const clean = { ...defaultCfg(), ...nextCfg };
    delete clean.pins;
    db.prepare('UPDATE config SET data_json = ?, updated_at = ? WHERE id = 1').run(
      JSON.stringify(clean),
      Date.now()
    );
    return mapCfg();
  }

  function mapProduct(r, includeCost = true) {
    const obj = {
      id: r.id,
      name: r.name,
      cat: r.cat,
      desc: r.description,
      price: r.price,
      em: r.em,
      avail: !!r.avail,
      k: r.k,
      feat: !!r.feat,
      tsom: !!r.tsom,
      img: r.img,
      station: r.station
    };
    if (includeCost) {
      obj.cost = r.cost;
      obj.recipe = parseJson(r.recipe_json, []);
    }
    return obj;
  }

  function mapInventory(r) {
    return { id: r.id, name: r.name, unit: r.unit, stock: r.stock, min: r.min_stock };
  }

  function mapOrder(r, includeStaffFields = true) {
    const obj = {
      id: r.id,
      mode: r.mode,
      table: r.table_num,
      pickupTime: r.pickup_time,
      address: r.address,
      name: r.name,
      phone: r.phone,
      items: parseJson(r.items_json, []),
      status: r.status,
      foodStatus: r.food_status || undefined,
      barStatus: r.bar_status || undefined,
      holdFood: !!r.hold_food,
      t: r.created_at,
      readyAt: r.ready_at || undefined,
      paid: !!r.paid,
      payMethod: r.pay_method,
      paymentStatus: r.payment_status,
      txId: r.tx_id,
      discount: r.discount,
      promoCode: r.promo_code,
      deliveryFee: r.delivery_fee,
      tax: r.tax,
      tip: r.tip,
      prepMins: r.prep_mins,
      customization: parseJson(r.customization_json, {}),
      points: r.points,
      pointsCredited: !!r.points_credited,
      stamped: !!r.stamped,
      checkedItems: parseJson(r.checked_items_json, [])
    };
    if (includeStaffFields) {
      obj.payShot = r.pay_shot;
      obj.inventoryDeducted = !!r.inventory_deducted;
      obj.barDeducted = !!r.bar_deducted;
      obj.foodDeducted = !!r.food_deducted;
      obj.hasUndo = !!r.undo_json;
    }
    return obj;
  }

  function mapPromo(r) {
    return {
      code: r.code,
      type: r.type,
      value: r.value,
      minOrder: r.min_order,
      active: !!r.active,
      uses: r.uses,
      totalDiscount: r.total_discount
    };
  }

  function mapReservation(r) {
    return {
      id: r.id,
      code: r.code,
      name: r.name,
      phone: r.phone,
      guests: r.guests,
      when: r.when_at,
      status: r.status,
      t: r.created_at
    };
  }

  function mapPass(r) {
    if (!r) return null;
    return {
      code: r.code,
      name: r.name,
      email: r.email,
      phone: r.phone,
      stamps: r.stamps,
      rewardsReady: r.rewards_ready,
      created: r.created_at
    };
  }

  function getProductById(id) {
    const r = db.prepare('SELECT * FROM products WHERE id = ?').get(Number(id));
    return r ? mapProduct(r, true) : null;
  }

  function getOrderRow(id) {
    return db.prepare('SELECT * FROM orders WHERE id = ?').get(Number(id));
  }

  function itemStation(it, productMap) {
    const p = productMap.get(Number(it.p));
    return p?.station || (p?.cat === 'Drinks' ? 'bar' : 'food');
  }

  function loadProductMap() {
    const map = new Map();
    for (const r of db.prepare('SELECT * FROM products').all()) {
      map.set(r.id, mapProduct(r, true));
    }
    return map;
  }

  function orderSubtotal(items) {
    return items.reduce((s, it) => s + safeNum(it.pr, 0, 0) * safeNum(it.q, 1, 0), 0);
  }

  function orderTotalFromRow(o) {
    const items = parseJson(o.items_json, []);
    const sub = orderSubtotal(items);
    return Math.max(0, sub - (o.discount || 0) + (o.delivery_fee || 0) + (o.tax || 0) + (o.tip || 0));
  }

  function logAudit(actorRole, action, orderId, amount, reason, details = '') {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    db.prepare(
      'INSERT INTO audit_log (id, created_at, actor_role, action, order_id, amount, reason, details) VALUES (?, ?, ?, ?, ?, ?, ?, ?)'
    ).run(id, Date.now(), safeStr(actorRole || 'guest', 40), safeStr(action, 40), orderId ?? null, Math.round(safeNum(amount, 0)), safeStr(reason || '—', 250), safeStr(details, 300));
  }

  function calcPromoDiscount(promoRow, sub) {
    if (!promoRow || !promoRow.active || sub < (promoRow.min_order || 0)) return 0;
    return promoRow.type === 'pct'
      ? Math.round((sub * promoRow.value) / 100)
      : Math.min(sub, promoRow.value);
  }

  function deductInventory(orderRow, stationFilter = null) {
    if (!orderRow) return [];
    if (stationFilter === 'bar' && (orderRow.bar_deducted || orderRow.inventory_deducted)) return [];
    if (stationFilter === 'food' && (orderRow.food_deducted || orderRow.inventory_deducted)) return [];
    if (!stationFilter && orderRow.inventory_deducted) return [];

    const pMap = loadProductMap();
    const items = parseJson(orderRow.items_json, []);
    const alerts = [];
    const getInv = db.prepare('SELECT * FROM inventory WHERE id = ?');
    const updInv = db.prepare('UPDATE inventory SET stock = ? WHERE id = ?');

    for (const it of items) {
      const st = itemStation(it, pMap);
      if (stationFilter && st !== stationFilter) continue;
      if (!stationFilter && ((st === 'bar' && orderRow.bar_deducted) || (st === 'food' && orderRow.food_deducted))) continue;
      const pr = pMap.get(Number(it.p));
      if (!pr?.recipe?.length) continue;
      for (const r of pr.recipe) {
        const inv = getInv.get(String(r.invId));
        if (!inv) continue;
        const wasLow = inv.stock <= inv.min_stock;
        const nextStock = Math.max(0, inv.stock - safeNum(r.qty, 1, 0) * safeNum(it.q, 1, 0));
        updInv.run(nextStock, inv.id);
        if (!wasLow && nextStock <= inv.min_stock) alerts.push(`${inv.name} (${nextStock} ${inv.unit})`);
      }
    }

    if (stationFilter === 'bar') {
      db.prepare('UPDATE orders SET bar_deducted = 1 WHERE id = ?').run(orderRow.id);
    } else if (stationFilter === 'food') {
      db.prepare('UPDATE orders SET food_deducted = 1 WHERE id = ?').run(orderRow.id);
    } else {
      db.prepare('UPDATE orders SET inventory_deducted = 1, bar_deducted = 1, food_deducted = 1 WHERE id = ?').run(orderRow.id);
    }
    return alerts;
  }

  function restoreInventory(orderRow, stationFilter = null) {
    if (!orderRow) return;
    const pMap = loadProductMap();
    const items = parseJson(orderRow.items_json, []);
    const getInv = db.prepare('SELECT * FROM inventory WHERE id = ?');
    const updInv = db.prepare('UPDATE inventory SET stock = ? WHERE id = ?');

    for (const it of items) {
      const st = itemStation(it, pMap);
      if (stationFilter && st !== stationFilter) continue;
      if (st === 'bar' && !orderRow.bar_deducted && !orderRow.inventory_deducted) continue;
      if (st === 'food' && !orderRow.food_deducted && !orderRow.inventory_deducted) continue;
      const pr = pMap.get(Number(it.p));
      if (!pr?.recipe?.length) continue;
      for (const r of pr.recipe) {
        const inv = getInv.get(String(r.invId));
        if (inv) updInv.run(inv.stock + safeNum(r.qty, 1, 0) * safeNum(it.q, 1, 0), inv.id);
      }
    }

    if (stationFilter === 'bar') {
      db.prepare('UPDATE orders SET bar_deducted = 0, inventory_deducted = 0 WHERE id = ?').run(orderRow.id);
    } else if (stationFilter === 'food') {
      db.prepare('UPDATE orders SET food_deducted = 0, inventory_deducted = 0 WHERE id = ?').run(orderRow.id);
    } else {
      db.prepare('UPDATE orders SET inventory_deducted = 0, bar_deducted = 0, food_deducted = 0 WHERE id = ?').run(orderRow.id);
    }
  }

  function awardRewards(orderRow, forceStamp = false) {
    if (!orderRow) return { pts: 0, stamped: false };
    const cfg = mapCfg();
    const goal = Math.max(1, Math.min(20, Number(cfg.stampGoal) || 8));
    const key = normalizePhoneKey(orderRow.phone, orderRow.name);
    const digits = customerDigits(orderRow.phone);
    let pts = 0;
    let stamped = false;

    if ((orderRow.paid || orderRow.status === 'Served') && !orderRow.points_credited) {
      const rate = Math.max(1, Number(cfg.pointsRate) || 10);
      pts = Math.floor(orderTotalFromRow(orderRow) / rate);
      db.prepare(
        'INSERT INTO loyalty_points (customer_key, points) VALUES (?, ?) ON CONFLICT(customer_key) DO UPDATE SET points = points + excluded.points'
      ).run(key, pts);
      db.prepare('UPDATE orders SET points = ?, points_credited = 1 WHERE id = ?').run(pts, orderRow.id);
    }

    if ((orderRow.status === 'Served' || orderRow.paid || forceStamp) && !orderRow.stamped) {
      db.prepare(
        'INSERT INTO loyalty_stamps (customer_key, stamps) VALUES (?, 1) ON CONFLICT(customer_key) DO UPDATE SET stamps = stamps + 1'
      ).run(key);
      db.prepare('UPDATE orders SET stamped = 1 WHERE id = ?').run(orderRow.id);
      stamped = true;

      if (digits) {
        const passes = db.prepare('SELECT * FROM loyalty_passes').all();
        for (const pass of passes) {
          if (customerDigits(pass.phone) && customerDigits(pass.phone) === digits) {
            let nextStamps = pass.stamps + 1;
            let nextRewards = pass.rewards_ready;
            if (nextStamps >= goal) {
              nextRewards += 1;
              nextStamps = 0;
            }
            db.prepare('UPDATE loyalty_passes SET stamps = ?, rewards_ready = ? WHERE code = ?').run(nextStamps, nextRewards, pass.code);
          }
        }
      }
    }
    return { pts, stamped };
  }

  function nextOrderId() {
    const row = db.prepare('SELECT COALESCE(MAX(id), 1048) AS maxId FROM orders').get();
    return Number(row.maxId) + 1;
  }

  // ---- Auth API ----
  function authenticatePin(pin) {
    const rows = db.prepare('SELECT * FROM staff_auth').all();
    for (const row of rows) {
      if (verifyPin(String(pin || '').trim(), row.pin_hash)) {
        const token = createSessionToken();
        const now = Date.now();
        db.prepare('INSERT INTO sessions (token_hash, role, created_at, expires_at) VALUES (?, ?, ?, ?)').run(
          hashToken(token),
          row.role,
          now,
          now + SESSION_TTL_MS
        );
        return { token, role: row.role, roleLabel: row.role_label };
      }
    }
    return null;
  }

  function getSession(token) {
    if (!token) return null;
    const row = db.prepare('SELECT * FROM sessions WHERE token_hash = ?').get(hashToken(token));
    if (!row) return null;
    if (row.expires_at <= Date.now()) {
      db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(row.token_hash);
      return null;
    }
    return { role: row.role };
  }

  function revokeSession(token) {
    if (!token) return;
    db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(hashToken(token));
  }

  // ---- Snapshots ----
  function getPublicBootstrap({ orderIds = [], passCode = '' } = {}) {
    const cfg = mapCfg();
    const products = db.prepare('SELECT * FROM products ORDER BY sort_order ASC, id ASC').all().map(r => mapProduct(r, false));
    const ingredientOptions = db.prepare('SELECT * FROM ingredient_options ORDER BY sort_order ASC, id ASC').all().map(r => ({
      id: r.id, icon: r.icon, name: r.name, active: !!r.active
    }));

    const cleanIds = [...new Set(orderIds.map(x => Number(x)).filter(n => Number.isInteger(n) && n > 0))].slice(0, 50);
    let myOrders = [];
    if (cleanIds.length) {
      const ph = cleanIds.map(() => '?').join(',');
      myOrders = db.prepare(`SELECT * FROM orders WHERE id IN (${ph}) ORDER BY id ASC`).all(...cleanIds).map(r => mapOrder(r, false));
    }

    let pass = null;
    if (passCode) {
      const pRow = db.prepare('SELECT * FROM loyalty_passes WHERE code = ?').get(safeStr(passCode, 40).toUpperCase());
      pass = mapPass(pRow);
    }

    return {
      cfg,
      products,
      ingredientOptions,
      orders: myOrders,
      pass,
      demoMode: process.env.SHOW_DEMO_PINS === 'true'
    };
  }

  function getStaffSnapshot(role) {
    const cfg = mapCfg();
    const isManager = role === 'manager';
    const products = db.prepare('SELECT * FROM products ORDER BY sort_order ASC, id ASC').all().map(r => mapProduct(r, isManager || role === 'waiter'));
    const inventory = db.prepare('SELECT * FROM inventory ORDER BY sort_order ASC, id ASC').all().map(mapInventory);
    const ingredientOptions = db.prepare('SELECT * FROM ingredient_options ORDER BY sort_order ASC, id ASC').all().map(r => ({
      id: r.id, icon: r.icon, name: r.name, active: !!r.active
    }));
    const orders = db.prepare('SELECT * FROM orders ORDER BY id ASC').all().map(r => mapOrder(r, true));
    const alerts = db.prepare('SELECT * FROM alerts ORDER BY created_at ASC').all().map(r => ({
      id: r.id, table: r.table_num, type: r.type, t: r.created_at
    }));
    const promos = isManager
      ? db.prepare('SELECT * FROM promos ORDER BY code ASC').all().map(mapPromo)
      : [];
    const expenses = isManager
      ? db.prepare('SELECT * FROM expenses ORDER BY created_at DESC').all().map(r => ({
          id: r.id, label: r.label, cat: r.cat, amount: r.amount, t: r.created_at
        }))
      : [];
    const auditLog = isManager
      ? db.prepare('SELECT * FROM audit_log ORDER BY created_at DESC LIMIT 200').all().map(r => ({
          id: r.id, t: r.created_at, actorRole: r.actor_role, action: r.action, orderId: r.order_id, amount: r.amount, reason: r.reason, details: r.details
        }))
      : [];
    const res = isManager || role === 'waiter'
      ? db.prepare('SELECT * FROM reservations ORDER BY created_at DESC').all().map(mapReservation)
      : [];
    const feedback = isManager
      ? db.prepare('SELECT * FROM feedback ORDER BY created_at ASC').all().map(r => ({
          id: r.id, product: r.product_id, orderId: r.order_id, name: r.name, rating: r.rating, comment: r.comment, t: r.created_at
        }))
      : [];
    const loyalty = {};
    if (isManager || role === 'waiter') {
      for (const r of db.prepare('SELECT customer_key, points FROM loyalty_points').all()) loyalty[r.customer_key] = r.points;
    }
    const stamps = {};
    if (isManager || role === 'waiter') {
      for (const r of db.prepare('SELECT customer_key, stamps FROM loyalty_stamps').all()) stamps[r.customer_key] = r.stamps;
    }
    const passes = isManager || role === 'waiter'
      ? db.prepare('SELECT * FROM loyalty_passes ORDER BY created_at DESC').all().map(mapPass)
      : [];

    return {
      cfg,
      products,
      inventory,
      ingredientOptions,
      orders,
      alerts,
      promos,
      expenses,
      auditLog,
      res,
      feedback,
      loyalty,
      stamps,
      pass: passes[0] || null,
      passes
    };
  }

  // ---- Operations ----
  function validatePromo(code, subtotal) {
    const cleanCode = safeStr(code, 40).toUpperCase();
    if (!cleanCode) return { ok: false, error: 'Enter a promo code.' };
    const row = db.prepare('SELECT * FROM promos WHERE code = ?').get(cleanCode);
    if (!row || !row.active) return { ok: false, error: 'Invalid or inactive promo code.' };
    const sub = safeNum(subtotal, 0, 0);
    if (sub < (row.min_order || 0)) {
      return { ok: false, error: `Minimum order ${mapCfg().currency || 'ETB'} ${Math.round(row.min_order)} required.`, minOrder: row.min_order };
    }
    return { ok: true, promo: mapPromo(row), discount: calcPromoDiscount(row, sub) };
  }

  function createGuestOrder(payload) {
    return runInTx(() => {
      const cfg = mapCfg();
      const mode = VALID_MODES.has(payload.mode) ? payload.mode : 'dine-in';
      const rawItems = Array.isArray(payload.items) ? payload.items : [];
      if (!rawItems.length) return { error: 'Your order is empty.' };

      const pMap = loadProductMap();
      const items = [];
      let sub = 0;
      for (const ri of rawItems.slice(0, 60)) {
        const prod = pMap.get(Number(ri.p));
        const qty = Math.trunc(safeNum(ri.q, 0, 0, 50));
        if (!prod || qty <= 0) continue;
        if (!prod.avail) return { error: `${prod.name} is sold out today.` };
        items.push({ p: prod.id, q: qty, pr: prod.price, nm: prod.name, customName: '', details: '' });
        sub += prod.price * qty;
      }
      if (!items.length) return { error: 'Your order is empty.' };

      const name = safeStr(payload.name, 80);
      const phone = safeStr(payload.phone, 40);
      if (!name) return { error: 'Please enter your name.' };
      if (!phone) return { error: 'Please enter your phone number.' };
      if (mode === 'delivery' && !safeStr(payload.address, 250)) {
        return { error: 'Please enter a delivery location.' };
      }

      const payMethod = VALID_PAY.has(payload.payMethod) ? payload.payMethod : 'Cash';
      const needsVerify = payMethod === 'Telebirr' || payMethod === 'CBE Birr';
      const txId = safeStr(payload.txId, 100);
      if (needsVerify && !txId) {
        return { error: 'Transaction ID is required for mobile payment.' };
      }

      let promoCode = '';
      let discount = 0;
      if (payload.promoCode) {
        const pRow = db.prepare('SELECT * FROM promos WHERE code = ?').get(safeStr(payload.promoCode, 40).toUpperCase());
        if (pRow && pRow.active && sub >= (pRow.min_order || 0)) {
          promoCode = pRow.code;
          discount = calcPromoDiscount(pRow, sub);
          db.prepare('UPDATE promos SET uses = uses + 1, total_discount = total_discount + ? WHERE code = ?').run(discount, pRow.code);
        }
      }

      const deliveryFee = mode === 'delivery' ? safeNum(cfg.deliveryFee, 0, 0) : 0;
      const tax = Math.round(Math.max(0, sub - discount) * (safeNum(cfg.taxPct, 0, 0, 50) / 100));
      const tipPct = safeNum(payload.tipPct, 0, 0, 50);
      const tip = Math.round(sub * (tipPct / 100));
      const hasFood = items.some(it => itemStation(it, pMap) === 'food');
      const hasBar = items.some(it => itemStation(it, pMap) === 'bar');
      const id = nextOrderId();
      const shotUrl = needsVerify ? persistImageInput(payload.payShot, uploadsDir, `pay-${id}`) : '';
      const prepMins = mode === 'delivery'
        ? Math.trunc(safeNum(cfg.prepDelivery, 28, 1, 240))
        : mode === 'takeaway'
          ? Math.trunc(safeNum(cfg.prepTakeaway, 18, 1, 240))
          : Math.trunc(safeNum(cfg.prepDineIn, 18, 1, 240));

      const cust = {
        size: safeStr(payload.customization?.size || 'Regular', 40),
        spice: safeStr(payload.customization?.spice || 'Medium', 40),
        oil: safeStr(payload.customization?.oil || '', 80),
        allergy: safeStr(payload.customization?.allergy || '', 160),
        remove: Array.isArray(payload.customization?.remove)
          ? payload.customization.remove.map(x => safeStr(x, 40)).filter(Boolean).slice(0, 20)
          : []
      };

      const tableNum = mode === 'dine-in' ? Math.trunc(safeNum(payload.table, 1, 1, safeNum(cfg.tables, 8, 1, 50))) : 0;
      const now = Date.now();

      db.prepare(
        `INSERT INTO orders (
          id, mode, table_num, pickup_time, address, name, phone, items_json,
          status, food_status, bar_status, hold_food, created_at, paid, pay_method,
          payment_status, tx_id, pay_shot, discount, promo_code, delivery_fee,
          tax, tip, prep_mins, customization_json, checked_items_json
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Received', ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '[]')`
      ).run(
        id, mode, tableNum, safeStr(payload.pickupTime, 80), safeStr(payload.address, 250),
        name, phone, JSON.stringify(items),
        hasFood ? 'Received' : null, hasBar ? 'Received' : null,
        payload.holdFood ? 1 : 0, now, payMethod,
        needsVerify ? 'Pending Verification' : 'Unpaid',
        txId, shotUrl, discount, promoCode, deliveryFee, tax, tip, prepMins, JSON.stringify(cust)
      );

      if (discount > 0) logAudit('guest', 'discount', id, discount, `Promo ${promoCode}`);
      return { order: mapOrder(getOrderRow(id), false), staffOrder: mapOrder(getOrderRow(id), true) };
    });
  }

  function createPosOrder(payload, actorRole) {
    return runInTx(() => {
      const cfg = mapCfg();
      const mode = VALID_MODES.has(payload.mode) ? payload.mode : 'dine-in';
      const rawItems = Array.isArray(payload.items) ? payload.items : [];
      const pMap = loadProductMap();
      const items = [];
      let sub = 0;
      for (const ri of rawItems.slice(0, 60)) {
        const prod = pMap.get(Number(ri.p));
        const qty = Math.trunc(safeNum(ri.q, 0, 0, 50));
        if (!prod || qty <= 0) continue;
        items.push({ p: prod.id, q: qty, pr: prod.price, nm: prod.name });
        sub += prod.price * qty;
      }
      if (!items.length) return { error: 'Select at least 1 dish.' };

      const disc = Math.min(sub, Math.max(0, safeNum(payload.discount, 0, 0)));
      const tax = Math.round(Math.max(0, sub - disc) * (safeNum(cfg.taxPct, 0, 0, 50) / 100));
      const paidNow = !!payload.paidNow;
      const hasFood = items.some(it => itemStation(it, pMap) === 'food');
      const hasBar = items.some(it => itemStation(it, pMap) === 'bar');
      const id = nextOrderId();
      const tableNum = mode === 'dine-in' ? Math.trunc(safeNum(payload.table, 1, 1, safeNum(cfg.tables, 8, 1, 50))) : 0;

      db.prepare(
        `INSERT INTO orders (
          id, mode, table_num, pickup_time, address, name, phone, items_json,
          status, food_status, bar_status, hold_food, created_at, paid, pay_method,
          payment_status, discount, promo_code, delivery_fee, tax, tip, prep_mins,
          customization_json, checked_items_json
        ) VALUES (?, ?, ?, ?, '', ?, ?, ?, 'Received', ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, 0, ?, '{}', '[]')`
      ).run(
        id, mode, tableNum, mode === 'takeaway' ? 'ASAP' : '',
        safeStr(payload.name || 'Walk-in Guest', 80), safeStr(payload.phone, 40),
        JSON.stringify(items),
        hasFood ? 'Received' : null, hasBar ? 'Received' : null,
        payload.holdFood ? 1 : 0, Date.now(), paidNow ? 1 : 0,
        VALID_PAY.has(payload.payMethod) ? payload.payMethod : 'Cash',
        paidNow ? 'Verified' : 'Unpaid',
        disc, disc > 0 ? 'POS-DISC' : '', tax, Math.trunc(safeNum(cfg.prepDineIn, 18, 1, 240))
      );

      if (disc > 0) logAudit(actorRole, 'discount', id, disc, safeStr(payload.discReason || 'POS manual discount', 200));
      const row = getOrderRow(id);
      if (paidNow) awardRewards(row);
      return { order: mapOrder(getOrderRow(id), true) };
    });
  }

  function advanceOrder(orderId, scope = 'all') {
    return runInTx(() => {
      const row = getOrderRow(orderId);
      if (!row) return { error: 'Order not found.' };
      const pMap = loadProductMap();
      const items = parseJson(row.items_json, []);
      const hasFood = items.some(it => itemStation(it, pMap) === 'food');
      const hasBar = items.some(it => itemStation(it, pMap) === 'bar');

      let foodStatus = hasFood ? (row.food_status || row.status || 'Received') : null;
      let barStatus = hasBar ? (row.bar_status || row.status || 'Received') : null;
      let status = row.status;
      let readyAt = row.ready_at;

      const undoSnapshot = JSON.stringify({
        scope,
        prevStatus: row.status,
        prevFood: foodStatus,
        prevBar: barStatus,
        prevReadyAt: row.ready_at
      });

      let lowAlerts = [];
      let rewardInfo = { pts: 0, stamped: false };

      if (scope === 'bar') {
        if (!hasBar || !NEXT_STATUS[barStatus]) return { error: 'Cannot advance bar station.' };
        barStatus = NEXT_STATUS[barStatus];
        db.prepare('UPDATE orders SET bar_status = ?, undo_json = ? WHERE id = ?').run(barStatus, undoSnapshot, row.id);
        if (barStatus === 'Served') {
          lowAlerts = deductInventory(getOrderRow(row.id), 'bar');
          if (!hasFood || foodStatus === 'Served') {
            status = 'Served';
            db.prepare('UPDATE orders SET status = ? WHERE id = ?').run(status, row.id);
            rewardInfo = awardRewards(getOrderRow(row.id), true);
          }
        }
      } else if (scope === 'food') {
        if (!hasFood || !NEXT_STATUS[foodStatus]) return { error: 'Cannot advance food station.' };
        foodStatus = NEXT_STATUS[foodStatus];
        if (foodStatus === 'Ready') readyAt = Date.now();
        db.prepare('UPDATE orders SET food_status = ?, ready_at = ?, undo_json = ? WHERE id = ?').run(foodStatus, readyAt, undoSnapshot, row.id);
        if (foodStatus === 'Served') {
          lowAlerts = deductInventory(getOrderRow(row.id), 'food');
          if (!hasBar || barStatus === 'Served') {
            status = 'Served';
            db.prepare('UPDATE orders SET status = ? WHERE id = ?').run(status, row.id);
            rewardInfo = awardRewards(getOrderRow(row.id), true);
          }
        }
      } else {
        if (!NEXT_STATUS[status]) return { error: 'Order already finished.' };
        status = NEXT_STATUS[status];
        if (hasFood) foodStatus = status;
        if (hasBar) barStatus = status;
        if (status === 'Ready') readyAt = Date.now();
        db.prepare('UPDATE orders SET status = ?, food_status = ?, bar_status = ?, ready_at = ?, undo_json = ? WHERE id = ?').run(
          status, foodStatus, barStatus, readyAt, undoSnapshot, row.id
        );
        if (status === 'Served') {
          lowAlerts = deductInventory(getOrderRow(row.id));
          rewardInfo = awardRewards(getOrderRow(row.id), true);
        }
      }

      const updated = getOrderRow(row.id);
      return { order: mapOrder(updated, true), publicOrder: mapOrder(updated, false), lowAlerts, rewardInfo };
    });
  }

  function undoOrder(orderId) {
    return runInTx(() => {
      const row = getOrderRow(orderId);
      if (!row || !row.undo_json) return { error: 'Nothing to undo for this order.' };
      const u = parseJson(row.undo_json, null);
      if (!u) return { error: 'Invalid undo state.' };
      if (u.scope === 'bar' && row.bar_status === 'Served') restoreInventory(row, 'bar');
      else if (u.scope === 'food' && row.food_status === 'Served') restoreInventory(row, 'food');
      else if (row.status === 'Served') restoreInventory(row);

      db.prepare('UPDATE orders SET status = ?, food_status = ?, bar_status = ?, ready_at = ?, undo_json = NULL WHERE id = ?').run(
        u.prevStatus, u.prevFood || null, u.prevBar || null, u.prevReadyAt || null, row.id
      );
      const updated = getOrderRow(row.id);
      return { order: mapOrder(updated, true), publicOrder: mapOrder(updated, false) };
    });
  }

  function voidOrder(orderId, actorRole, reasonPreset, reasonNote) {
    return runInTx(() => {
      const row = getOrderRow(orderId);
      if (!row) return { error: 'Order not found.' };
      const reason = [safeStr(reasonPreset, 100), safeStr(reasonNote, 180)].filter(Boolean).join(' — ') || 'Voided by staff';
      restoreInventory(row);
      db.prepare("UPDATE orders SET status = 'Cancelled', undo_json = NULL WHERE id = ?").run(row.id);
      logAudit(actorRole, 'void', row.id, orderTotalFromRow(row), reason);
      const updated = getOrderRow(row.id);
      return { order: mapOrder(updated, true), publicOrder: mapOrder(updated, false) };
    });
  }

  function settleTable(tableNum) {
    return runInTx(() => {
      const tbl = Math.trunc(safeNum(tableNum, 0, 1, 100));
      const rows = db.prepare("SELECT * FROM orders WHERE mode = 'dine-in' AND table_num = ? AND status != 'Cancelled'").all(tbl);
      const touched = [];
      for (const row of rows) {
        db.prepare("UPDATE orders SET paid = 1, payment_status = 'Verified' WHERE id = ?").run(row.id);
        if (row.status === 'Ready') {
          const pMap = loadProductMap();
          const items = parseJson(row.items_json, []);
          const hasFood = items.some(it => itemStation(it, pMap) === 'food');
          const hasBar = items.some(it => itemStation(it, pMap) === 'bar');
          db.prepare("UPDATE orders SET status = 'Served', food_status = ?, bar_status = ? WHERE id = ?").run(
            hasFood ? 'Served' : row.food_status,
            hasBar ? 'Served' : row.bar_status,
            row.id
          );
          deductInventory(getOrderRow(row.id));
        }
        awardRewards(getOrderRow(row.id));
        touched.push(row.id);
      }
      return { table: tbl, settledIds: touched };
    });
  }

  function updateOrderPayment(orderId, action) {
    return runInTx(() => {
      const row = getOrderRow(orderId);
      if (!row) return { error: 'Order not found.' };
      if (action === 'verify' || action === 'paid') {
        db.prepare("UPDATE orders SET paid = 1, payment_status = 'Verified' WHERE id = ?").run(row.id);
        const r = awardRewards(getOrderRow(row.id));
        const updated = getOrderRow(row.id);
        return { order: mapOrder(updated, true), publicOrder: mapOrder(updated, false), rewardInfo: r };
      }
      db.prepare("UPDATE orders SET paid = 0, payment_status = 'Issue — Check with guest' WHERE id = ?").run(row.id);
      const updated = getOrderRow(row.id);
      return { order: mapOrder(updated, true), publicOrder: mapOrder(updated, false) };
    });
  }

  function toggleHold(orderId) {
    const row = getOrderRow(orderId);
    if (!row) return { error: 'Order not found.' };
    const next = row.hold_food ? 0 : 1;
    db.prepare('UPDATE orders SET hold_food = ? WHERE id = ?').run(next, row.id);
    const updated = getOrderRow(row.id);
    return { order: mapOrder(updated, true), publicOrder: mapOrder(updated, false) };
  }

  function extendOrder(orderId, mins = 5) {
    const row = getOrderRow(orderId);
    if (!row) return { error: 'Order not found.' };
    const next = Math.min(240, (row.prep_mins || 20) + Math.trunc(safeNum(mins, 5, 1, 60)));
    db.prepare('UPDATE orders SET prep_mins = ? WHERE id = ?').run(next, row.id);
    const updated = getOrderRow(row.id);
    return { order: mapOrder(updated, true), publicOrder: mapOrder(updated, false) };
  }

  function toggleCheckItem(orderId, idx) {
    const row = getOrderRow(orderId);
    if (!row) return { error: 'Order not found.' };
    const checked = parseJson(row.checked_items_json, []);
    const i = Math.trunc(safeNum(idx, -1, 0, 100));
    if (i < 0) return { error: 'Invalid item index.' };
    const pos = checked.indexOf(i);
    if (pos >= 0) checked.splice(pos, 1);
    else checked.push(i);
    db.prepare('UPDATE orders SET checked_items_json = ? WHERE id = ?').run(JSON.stringify(checked), row.id);
    const updated = getOrderRow(row.id);
    return { order: mapOrder(updated, true) };
  }

  // ---- Alerts ----
  function createAlert(tableNum, type) {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    const tbl = Math.trunc(safeNum(tableNum, 1, 1, 100));
    const kind = type === 'bill' ? 'bill' : 'waiter';
    const now = Date.now();
    db.prepare('INSERT INTO alerts (id, table_num, type, created_at) VALUES (?, ?, ?, ?)').run(id, tbl, kind, now);
    return { id, table: tbl, type: kind, t: now };
  }

  function deleteAlert(id) {
    db.prepare('DELETE FROM alerts WHERE id = ?').run(Number(id));
  }

  function clearAlerts() {
    db.exec('DELETE FROM alerts');
  }

  // ---- Reservations ----
  function createReservation(payload) {
    const cfg = mapCfg();
    const prefix = safeStr(cfg.resPrefix || 'NK-', 16);
    const name = safeStr(payload.name, 80);
    const phone = safeStr(payload.phone, 40);
    const when = safeStr(payload.when, 60);
    if (!name || !phone || !when) return { error: 'Name, phone, and date/time are required.' };
    const guests = Math.trunc(safeNum(payload.guests, 2, 1, Math.trunc(safeNum(cfg.maxGuests, 8, 1, 40))));
    let code = '';
    for (let i = 0; i < 6; i++) {
      const candidate = (prefix + String(Date.now() + Math.floor(Math.random() * 999)).slice(-6)).toUpperCase();
      if (!db.prepare('SELECT id FROM reservations WHERE code = ?').get(candidate)) {
        code = candidate;
        break;
      }
    }
    const id = Date.now() + Math.floor(Math.random() * 1000);
    const now = Date.now();
    db.prepare('INSERT INTO reservations (id, code, name, phone, guests, when_at, status, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
      id, code, name, phone, guests, when, 'Pending', now
    );
    return { reservation: mapReservation(db.prepare('SELECT * FROM reservations WHERE id = ?').get(id)) };
  }

  function findReservationByCode(code) {
    const row = db.prepare('SELECT * FROM reservations WHERE code = ?').get(safeStr(code, 40).toUpperCase());
    if (!row) return null;
    // Public lookup masks phone number for privacy
    const mapped = mapReservation(row);
    delete mapped.phone;
    return mapped;
  }

  function updateReservationStatus(id, status) {
    const allowed = new Set(['Pending', 'Confirmed', 'Declined', 'Seated']);
    if (!allowed.has(status)) return { error: 'Invalid status.' };
    db.prepare('UPDATE reservations SET status = ? WHERE id = ?').run(status, Number(id));
    const row = db.prepare('SELECT * FROM reservations WHERE id = ?').get(Number(id));
    return row ? { reservation: mapReservation(row) } : { error: 'Reservation not found.' };
  }

  // ---- Loyalty ----
  function createLoyaltyPass(payload) {
    const cfg = mapCfg();
    const name = safeStr(payload.name, 80);
    const email = safeStr(payload.email, 120);
    const phone = safeStr(payload.phone, 40);
    if (!name || !email) return { error: 'Name and email are required.' };
    const pref = safeStr(cfg.loyaltyPrefix || 'NET-', 16).toUpperCase();
    let code = '';
    for (let i = 0; i < 10; i++) {
      const candidate = `${pref}${Math.floor(1000 + Math.random() * 9000)}`;
      if (!db.prepare('SELECT code FROM loyalty_passes WHERE code = ?').get(candidate)) {
        code = candidate;
        break;
      }
    }
    const now = Date.now();
    db.prepare('INSERT INTO loyalty_passes (code, name, email, phone, stamps, rewards_ready, created_at) VALUES (?, ?, ?, ?, 0, 0, ?)').run(
      code, name, email, phone, now
    );
    return { pass: mapPass(db.prepare('SELECT * FROM loyalty_passes WHERE code = ?').get(code)) };
  }

  function getLoyaltyPass(code) {
    const row = db.prepare('SELECT * FROM loyalty_passes WHERE code = ?').get(safeStr(code, 40).toUpperCase());
    return mapPass(row);
  }

  function addStampToPass(code) {
    const goal = Math.max(1, Math.min(20, Number(mapCfg().stampGoal) || 8));
    const target = code
      ? db.prepare('SELECT * FROM loyalty_passes WHERE code = ?').get(safeStr(code, 40).toUpperCase())
      : db.prepare('SELECT * FROM loyalty_passes ORDER BY created_at DESC LIMIT 1').get();
    if (!target) return { error: 'No loyalty pass found.' };
    let stamps = target.stamps + 1;
    let rewardsReady = target.rewards_ready;
    let unlocked = false;
    if (stamps >= goal) {
      rewardsReady += 1;
      stamps = 0;
      unlocked = true;
    }
    db.prepare('UPDATE loyalty_passes SET stamps = ?, rewards_ready = ? WHERE code = ?').run(stamps, rewardsReady, target.code);
    return { pass: mapPass(db.prepare('SELECT * FROM loyalty_passes WHERE code = ?').get(target.code)), unlocked };
  }

  function redeemPassReward(code) {
    const target = code
      ? db.prepare('SELECT * FROM loyalty_passes WHERE code = ?').get(safeStr(code, 40).toUpperCase())
      : db.prepare('SELECT * FROM loyalty_passes ORDER BY created_at DESC LIMIT 1').get();
    if (!target || target.rewards_ready <= 0) return { error: 'No rewards ready to redeem.' };
    db.prepare('UPDATE loyalty_passes SET rewards_ready = rewards_ready - 1 WHERE code = ?').run(target.code);
    return { pass: mapPass(db.prepare('SELECT * FROM loyalty_passes WHERE code = ?').get(target.code)) };
  }

  function redeemLoyaltyPoints(key) {
    const cfg = mapCfg();
    const thr = Math.max(10, Number(cfg.redeemPtsThreshold) || 500);
    const cleanKey = safeStr(key, 80);
    const row = db.prepare('SELECT * FROM loyalty_points WHERE customer_key = ?').get(cleanKey);
    if (!row || row.points < thr) return { error: `At least ${thr} points required.` };
    db.prepare('UPDATE loyalty_points SET points = points - ? WHERE customer_key = ?').run(thr, cleanKey);
    return { customerKey: cleanKey, points: row.points - thr, redeemed: thr };
  }

  // ---- Products ----
  function upsertProduct(id, payload) {
    const isNew = !id || id === 'new';
    const existing = isNew ? null : getProductById(id);
    if (!isNew && !existing) return { error: 'Dish not found.' };
    const name = safeStr(payload.name, 120);
    if (!name) return { error: 'Dish name is required.' };
    const cat = VALID_CATS.has(payload.cat) ? payload.cat : 'Main course';
    const price = safeNum(payload.price, 0, 1);
    const cost = safeNum(payload.cost, 0, 0);
    const station = payload.station === 'bar' || (!payload.station && cat === 'Drinks') ? 'bar' : 'food';
    const desc = safeStr(payload.desc, 400);
    const tsom = payload.tsom ? 1 : 0;
    const recipe = Array.isArray(payload.recipe)
      ? payload.recipe.map(r => ({ invId: safeStr(r.invId, 60), qty: Math.max(1, Math.trunc(safeNum(r.qty, 1, 1, 100))) })).filter(r => r.invId)
      : [];
    const prodId = isNew ? Math.max(100, Number(db.prepare('SELECT COALESCE(MAX(id), 0) AS m FROM products').get().m) + 1) : existing.id;
    let img = existing?.img || '';
    if (payload.img !== undefined && payload.img !== '') {
      const saved = persistImageInput(payload.img, uploadsDir, `dish-${prodId}`);
      if (saved) img = saved;
    }

    if (isNew) {
      const maxSort = Number(db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM products').get().m);
      db.prepare(
        'INSERT INTO products (id, name, cat, description, price, cost, em, avail, k, feat, tsom, img, station, recipe_json, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, 0, ?, ?, ?, ?, ?)'
      ).run(prodId, name, cat, desc, price, cost, '🍽️', '', tsom, img, station, JSON.stringify(recipe), maxSort + 1);
    } else {
      db.prepare(
        'UPDATE products SET name = ?, cat = ?, description = ?, price = ?, cost = ?, tsom = ?, img = ?, station = ?, recipe_json = ? WHERE id = ?'
      ).run(name, cat, desc, price, cost, tsom, img, station, JSON.stringify(recipe), prodId);
    }
    return { product: getProductById(prodId) };
  }

  function patchProductFlag(id, field) {
    if (!['avail', 'feat', 'tsom'].includes(field)) return { error: 'Invalid field.' };
    const existing = db.prepare('SELECT * FROM products WHERE id = ?').get(Number(id));
    if (!existing) return { error: 'Dish not found.' };
    const next = existing[field] ? 0 : 1;
    db.prepare(`UPDATE products SET ${field} = ? WHERE id = ?`).run(next, existing.id);
    return { product: getProductById(existing.id) };
  }

  function deleteProduct(id) {
    db.prepare('DELETE FROM products WHERE id = ?').run(Number(id));
  }

  // ---- Inventory ----
  function addInventory(payload) {
    const name = safeStr(payload.name, 120);
    if (!name) return { error: 'Item name is required.' };
    const id = 'inv-' + Date.now() + '-' + Math.floor(Math.random() * 100);
    const maxSort = Number(db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM inventory').get().m);
    db.prepare('INSERT INTO inventory (id, name, unit, stock, min_stock, sort_order) VALUES (?, ?, ?, ?, ?, ?)').run(
      id, name, safeStr(payload.unit || 'pcs', 30), safeNum(payload.stock, 0, 0), safeNum(payload.min, 0, 0), maxSort + 1
    );
    return { item: mapInventory(db.prepare('SELECT * FROM inventory WHERE id = ?').get(id)) };
  }

  function adjustInventory(id, delta) {
    const existing = db.prepare('SELECT * FROM inventory WHERE id = ?').get(String(id));
    if (!existing) return { error: 'Inventory item not found.' };
    const next = Math.max(0, existing.stock + safeNum(delta, 0, -10000, 10000));
    db.prepare('UPDATE inventory SET stock = ? WHERE id = ?').run(next, existing.id);
    return { item: mapInventory(db.prepare('SELECT * FROM inventory WHERE id = ?').get(existing.id)) };
  }

  // ---- Expenses ----
  function addExpense(payload) {
    const label = safeStr(payload.label, 140);
    const amount = safeNum(payload.amount, 0, 0.01);
    if (!label || amount <= 0) return { error: 'Label and valid amount are required.' };
    const id = Date.now() + Math.floor(Math.random() * 1000);
    const now = Date.now();
    const cat = safeStr(payload.cat || 'Ingredients', 60);
    db.prepare('INSERT INTO expenses (id, label, cat, amount, created_at) VALUES (?, ?, ?, ?, ?)').run(id, label, cat, amount, now);
    return { expense: { id, label, cat, amount, t: now } };
  }

  function deleteExpense(id) {
    db.prepare('DELETE FROM expenses WHERE id = ?').run(Number(id));
  }

  // ---- Promos ----
  function addPromo(payload) {
    const code = safeStr(payload.code, 40).toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    if (!code) return { error: 'Valid promo code required.' };
    if (db.prepare('SELECT code FROM promos WHERE code = ?').get(code)) return { error: 'Code already exists.' };
    const type = payload.type === 'flat' ? 'flat' : 'pct';
    const value = safeNum(payload.value, 0, 1, type === 'pct' ? 100 : 1000000);
    const minOrder = safeNum(payload.minOrder, 0, 0);
    db.prepare('INSERT INTO promos (code, type, value, min_order, active, uses, total_discount) VALUES (?, ?, ?, ?, 1, 0, 0)').run(code, type, value, minOrder);
    return { promo: mapPromo(db.prepare('SELECT * FROM promos WHERE code = ?').get(code)) };
  }

  function togglePromo(code) {
    const row = db.prepare('SELECT * FROM promos WHERE code = ?').get(safeStr(code, 40).toUpperCase());
    if (!row) return { error: 'Promo not found.' };
    db.prepare('UPDATE promos SET active = ? WHERE code = ?').run(row.active ? 0 : 1, row.code);
    return { promo: mapPromo(db.prepare('SELECT * FROM promos WHERE code = ?').get(row.code)) };
  }

  function deletePromo(code) {
    db.prepare('DELETE FROM promos WHERE code = ?').run(safeStr(code, 40).toUpperCase());
  }

  // ---- Ingredient Options ----
  function addIngredient(payload) {
    const name = safeStr(payload.name, 60);
    if (!name) return { error: 'Ingredient name is required.' };
    const id = 'ing-' + Date.now();
    const icon = safeStr(payload.icon || '🧂', 16);
    const maxSort = Number(db.prepare('SELECT COALESCE(MAX(sort_order), 0) AS m FROM ingredient_options').get().m);
    db.prepare('INSERT INTO ingredient_options (id, icon, name, active, sort_order) VALUES (?, ?, ?, 1, ?)').run(id, icon, name, maxSort + 1);
    return { ingredient: { id, icon, name, active: true } };
  }

  function updateIngredient(id, patch) {
    const row = db.prepare('SELECT * FROM ingredient_options WHERE id = ?').get(String(id));
    if (!row) return { error: 'Ingredient not found.' };
    const icon = patch.icon !== undefined ? safeStr(patch.icon, 16) : row.icon;
    const name = patch.name !== undefined ? safeStr(patch.name, 60) : row.name;
    const active = patch.toggle ? (row.active ? 0 : 1) : patch.active !== undefined ? (patch.active ? 1 : 0) : row.active;
    db.prepare('UPDATE ingredient_options SET icon = ?, name = ?, active = ? WHERE id = ?').run(icon, name, active, row.id);
    return { ingredient: { id: row.id, icon, name, active: !!active } };
  }

  function deleteIngredient(id) {
    db.prepare('DELETE FROM ingredient_options WHERE id = ?').run(String(id));
  }

  // ---- Feedback ----
  function addFeedback(payload) {
    const comment = safeStr(payload.comment, 1000);
    if (!comment) return { error: 'Please write a message.' };
    const id = Date.now() + Math.floor(Math.random() * 1000);
    const productId = Math.trunc(safeNum(payload.product, 0, 0));
    const orderId = payload.orderId ? Math.trunc(safeNum(payload.orderId)) : null;
    const name = safeStr(payload.name, 80);
    const rating = Math.trunc(safeNum(payload.rating, 5, 1, 5));
    const now = Date.now();
    db.prepare('INSERT INTO feedback (id, product_id, order_id, name, rating, comment, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
      id, productId, orderId, name, rating, comment, now
    );
    return { feedback: { id, product: productId, orderId, name, rating, comment, t: now } };
  }

  function clearFeedback() {
    db.exec('DELETE FROM feedback');
  }

  function clearServedOrders() {
    db.exec("DELETE FROM orders WHERE status = 'Served'");
  }

  // ---- Config / Settings ----
  function patchConfig(patch) {
    const current = mapCfg();
    const next = { ...current };
    const allowedKeys = Object.keys(defaultCfg()).filter(k => k !== 'roleLabels' && k !== 'textOverrides');
    for (const key of allowedKeys) {
      if (patch[key] === undefined) continue;
      if (key === 'loyaltyPhoto') {
        next[key] = patch[key] ? persistImageInput(patch[key], uploadsDir, 'loyalty') : '';
      } else {
        next[key] = patch[key];
      }
    }
    if (patch.textOverrides) {
      next.textOverrides = {
        en: typeof patch.textOverrides.en === 'object' ? patch.textOverrides.en : {},
        am: typeof patch.textOverrides.am === 'object' ? patch.textOverrides.am : {}
      };
    }
    return saveCfg(next);
  }

  function updateStaffAuth(payload) {
    return runInTx(() => {
      const now = Date.now();
      const map = {
        chef: { pin: payload.pinChef, label: payload.roleChef },
        waiter: { pin: payload.pinWaiter, label: payload.roleWaiter },
        manager: { pin: payload.pinManager, label: payload.roleManager }
      };
      // Check for duplicate PINs among newly provided ones
      const provided = Object.entries(map).filter(([, v]) => safeStr(v.pin, 12));
      for (let i = 0; i < provided.length; i++) {
        for (let j = i + 1; j < provided.length; j++) {
          if (safeStr(provided[i][1].pin, 12) === safeStr(provided[j][1].pin, 12)) {
            return { error: 'Each staff role must have a unique PIN.' };
          }
        }
      }
      for (const [role, entry] of Object.entries(map)) {
        const current = db.prepare('SELECT * FROM staff_auth WHERE role = ?').get(role);
        const label = safeStr(entry.label || current?.role_label || DEFAULT_ROLE_LABELS[role], 60);
        const newPin = safeStr(entry.pin, 12);
        if (newPin) {
          if (newPin.length < 4) return { error: 'PINs must be at least 4 characters.' };
          db.prepare('UPDATE staff_auth SET pin_hash = ?, role_label = ?, updated_at = ? WHERE role = ?').run(hashPin(newPin), label, now, role);
          // Revoke old sessions for that role when PIN changes
          db.prepare('DELETE FROM sessions WHERE role = ?').run(role);
        } else {
          db.prepare('UPDATE staff_auth SET role_label = ?, updated_at = ? WHERE role = ?').run(label, now, role);
        }
      }
      return { cfg: mapCfg() };
    });
  }

  function exportCsv() {
    const csvCell = v => {
      let s = String(v ?? '');
      // Prevent CSV formula injection
      if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
      if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
      return s;
    };
    const rows = [['ID', 'Date', 'Mode', 'Guest', 'Method', 'Paid', 'Subtotal', 'Discount', 'Delivery', 'Tax', 'Tip', 'Total']];
    const orders = db.prepare("SELECT * FROM orders WHERE status != 'Cancelled' ORDER BY id ASC").all();
    for (const o of orders) {
      const items = parseJson(o.items_json, []);
      const sub = orderSubtotal(items);
      const tot = Math.max(0, sub - (o.discount || 0) + (o.delivery_fee || 0) + (o.tax || 0) + (o.tip || 0));
      rows.push([
        o.id, new Date(o.created_at).toISOString(), o.mode || 'dine-in',
        o.name || '', o.pay_method || 'Cash', o.paid ? 'Yes' : 'No',
        sub, o.discount || 0, o.delivery_fee || 0, o.tax || 0, o.tip || 0, tot
      ]);
    }
    return rows.map(r => r.map(csvCell).join(',')).join('\n');
  }

  function exportBackup() {
    return getStaffSnapshot('manager');
  }

  function importBackup(data) {
    if (!data || typeof data !== 'object' || !data.cfg) return { error: 'Invalid backup JSON file.' };
    seedAll(data, false);
    return { ok: true };
  }

  function resetSettingsOnly() {
    const cfg = defaultCfg();
    saveCfg(cfg);
    return { cfg: mapCfg() };
  }

  function resetAllData() {
    seedAll(buildSeedData(), false);
    return { ok: true };
  }

  function close() {
    db.close();
  }

  return {
    authenticatePin,
    getSession,
    revokeSession,
    purgeExpiredSessions,
    getPublicBootstrap,
    getStaffSnapshot,
    validatePromo,
    createGuestOrder,
    createPosOrder,
    advanceOrder,
    undoOrder,
    voidOrder,
    settleTable,
    updateOrderPayment,
    toggleHold,
    extendOrder,
    toggleCheckItem,
    createAlert,
    deleteAlert,
    clearAlerts,
    createReservation,
    findReservationByCode,
    updateReservationStatus,
    createLoyaltyPass,
    getLoyaltyPass,
    addStampToPass,
    redeemPassReward,
    redeemLoyaltyPoints,
    upsertProduct,
    patchProductFlag,
    deleteProduct,
    addInventory,
    adjustInventory,
    addExpense,
    deleteExpense,
    addPromo,
    togglePromo,
    deletePromo,
    addIngredient,
    updateIngredient,
    deleteIngredient,
    addFeedback,
    clearFeedback,
    clearServedOrders,
    patchConfig,
    updateStaffAuth,
    exportCsv,
    exportBackup,
    importBackup,
    resetSettingsOnly,
    resetAllData,
    close
  };
}
