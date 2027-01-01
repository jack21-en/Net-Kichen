-- =============================================================================
-- NET Kitchen — Multi-Tenant Restaurant Management & Ordering SaaS
-- Migration 0001: Core PostgreSQL Schema (Supabase-compatible)
-- =============================================================================

create extension if not exists pgcrypto;

-- -----------------------------------------------------------------------------
-- 1. Platform Users, Profiles & Super Admins
-- -----------------------------------------------------------------------------
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null unique,
  full_name text not null,
  phone text,
  avatar_url text,
  email_verified_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Dedicated authorization table (never modifiable by normal users)
create table if not exists public.platform_admins (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  admin_level text not null default 'super_admin' check (admin_level in ('super_admin', 'support', 'billing')),
  notes text,
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now()
);

create table if not exists public.platform_settings (
  id int primary key default 1 check (id = 1),
  brand_name text not null default 'NET Kitchen',
  brand_tagline text not null default 'Multi-Restaurant Ordering & Operations SaaS',
  registration_mode text not null default 'manual_approval' check (registration_mode in ('manual_approval', 'invite_only', 'closed')),
  maintenance_mode boolean not null default false,
  maintenance_message text,
  support_email text,
  default_currency text not null default 'ETB',
  payment_providers jsonb not null default '{"chapa":{"enabled":false,"configured":false},"telebirr":{"enabled":false,"configured":false},"arifpay":{"enabled":false,"configured":false},"cash":{"enabled":true,"configured":true}}'::jsonb,
  notification_config jsonb not null default '{"in_app":true,"email":true,"sms":false,"whatsapp":false}'::jsonb,
  updated_by uuid references public.profiles(id),
  updated_at timestamptz not null default now()
);

-- -----------------------------------------------------------------------------
-- 2. Subscription Plans, Subscriptions & SaaS Billing
--    NOTE: Plan names, pricing, limits & trial duration are configurable
--    pending final business sign-off (Blueprint Section 26).
-- -----------------------------------------------------------------------------
create table if not exists public.subscription_plans (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null,
  description text,
  currency text not null default 'ETB',
  monthly_price numeric(12,2) not null check (monthly_price >= 0),
  annual_price numeric(12,2) not null check (annual_price >= 0),
  trial_days int not null default 0 check (trial_days >= 0),
  grace_period_days int not null default 7 check (grace_period_days >= 0),
  max_branches int not null default 1 check (max_branches >= 1),
  max_employees int not null default 10 check (max_employees >= 1),
  max_tables_per_branch int not null default 20 check (max_tables_per_branch >= 1),
  features jsonb not null default '{}'::jsonb,
  is_active boolean not null default true,
  is_sample_default boolean not null default false,
  sort_order int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- -----------------------------------------------------------------------------
-- 3. Restaurants (Tenants), Applications & Branches
-- -----------------------------------------------------------------------------
create table if not exists public.restaurants (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles(id),
  slug text not null unique,
  name text not null,
  description text,
  logo_url text,
  cover_url text,
  primary_color text not null default '#e8590c',
  secondary_color text not null default '#12633f',
  bg_color text not null default '#faf7f2',
  currency text not null default 'ETB',
  default_lang text not null default 'en',
  phone text,
  email text,
  address text,
  city text,
  country text not null default 'ET',
  operating_hours jsonb not null default '{}'::jsonb,
  custom_domain text unique,
  status text not null default 'pending_review'
    check (status in ('draft', 'pending_review', 'active', 'rejected', 'suspended')),
  suspended_reason text,
  verified_at timestamptz,
  verified_by uuid references public.profiles(id),
  published_at timestamptz,
  tax_pct numeric(5,2) not null default 10.00 check (tax_pct >= 0 and tax_pct <= 100),
  bill_split_enabled boolean, -- Section 26: unfinalized default (null = disabled/pending)
  bill_combine_enabled boolean, -- Section 26: unfinalized default
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_restaurants_owner on public.restaurants(owner_id);
create index if not exists idx_restaurants_status on public.restaurants(status);

create table if not exists public.restaurant_applications (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles(id),
  restaurant_id uuid references public.restaurants(id) on delete set null,
  plan_id uuid references public.subscription_plans(id),
  billing_cycle text not null default 'monthly' check (billing_cycle in ('monthly', 'annual')),
  restaurant_name text not null,
  requested_slug text not null,
  description text,
  logo_url text,
  cover_url text,
  phone text not null,
  address text not null,
  city text not null,
  operating_hours jsonb not null default '{}'::jsonb,
  business_license_ref text,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  rejection_reason text,
  submission_number int not null default 1,
  reviewed_by uuid references public.profiles(id),
  reviewed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_applications_status on public.restaurant_applications(status, created_at desc);
create index if not exists idx_applications_owner on public.restaurant_applications(owner_id);

create table if not exists public.branches (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  name text not null,
  code text not null,
  address text,
  city text,
  phone text,
  operating_hours jsonb not null default '{}'::jsonb,
  is_primary boolean not null default false,
  is_active boolean not null default true,
  delivery_enabled boolean not null default true,
  pickup_enabled boolean not null default true,
  dine_in_enabled boolean not null default true,
  transfer_requires_approval boolean not null default true, -- Section 26 configurable
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (restaurant_id, code)
);
create index if not exists idx_branches_restaurant on public.branches(restaurant_id);

create table if not exists public.subscriptions (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null unique references public.restaurants(id) on delete cascade,
  plan_id uuid not null references public.subscription_plans(id),
  billing_cycle text not null default 'monthly' check (billing_cycle in ('monthly', 'annual')),
  status text not null default 'trialing'
    check (status in ('trialing', 'active', 'past_due', 'grace_period', 'cancelled', 'suspended')),
  price_locked numeric(12,2) not null,
  currency text not null default 'ETB',
  trial_ends_at timestamptz,
  current_period_start timestamptz not null default now(),
  current_period_end timestamptz not null,
  grace_ends_at timestamptz,
  cancel_at_period_end boolean not null default false,
  cancelled_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.subscription_invoices (
  id uuid primary key default gen_random_uuid(),
  invoice_number text not null unique,
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  subscription_id uuid not null references public.subscriptions(id) on delete cascade,
  plan_id uuid references public.subscription_plans(id),
  billing_cycle text not null check (billing_cycle in ('monthly', 'annual')),
  amount numeric(12,2) not null check (amount >= 0),
  currency text not null default 'ETB',
  status text not null default 'open' check (status in ('draft', 'open', 'paid', 'failed', 'void', 'refunded')),
  provider text,
  provider_reference text,
  due_at timestamptz not null,
  paid_at timestamptz,
  failure_reason text,
  created_at timestamptz not null default now()
);
create index if not exists idx_sub_invoices_restaurant on public.subscription_invoices(restaurant_id, created_at desc);

-- -----------------------------------------------------------------------------
-- 4. Roles, Permissions & Restaurant Members (Branch-Scoped RBAC)
-- -----------------------------------------------------------------------------
create table if not exists public.permissions (
  code text primary key,
  module text not null,
  description text not null
);

create table if not exists public.roles (
  code text primary key,
  label text not null,
  description text not null
);

create table if not exists public.role_permissions (
  role_code text not null references public.roles(code) on delete cascade,
  permission_code text not null references public.permissions(code) on delete cascade,
  primary key (role_code, permission_code)
);

create table if not exists public.restaurant_members (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  branch_id uuid references public.branches(id) on delete set null, -- NULL = all branches
  user_id uuid not null references public.profiles(id) on delete cascade,
  role_code text not null references public.roles(code),
  custom_permissions jsonb not null default '{"grant":[],"revoke":[]}'::jsonb,
  is_active boolean not null default true,
  invited_by uuid references public.profiles(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (restaurant_id, user_id, branch_id)
);
create index if not exists idx_members_user on public.restaurant_members(user_id);
create index if not exists idx_members_restaurant on public.restaurant_members(restaurant_id);

-- -----------------------------------------------------------------------------
-- 5. Menu, Categories, Modifiers & Branch Overrides
-- -----------------------------------------------------------------------------
create table if not exists public.categories (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  name text not null,
  name_am text,
  sort_order int not null default 0,
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

create table if not exists public.products (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  category_id uuid references public.categories(id) on delete set null,
  name text not null,
  name_am text,
  description text not null default '',
  price numeric(12,2) not null check (price >= 0),
  cost numeric(12,2) not null default 0 check (cost >= 0),
  image_url text,
  station text not null default 'food' check (station in ('food', 'bar', 'dessert', 'other')),
  is_featured boolean not null default false,
  is_fasting_friendly boolean not null default false,
  is_available boolean not null default true,
  sort_order int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_products_restaurant on public.products(restaurant_id);

create table if not exists public.branch_product_overrides (
  branch_id uuid not null references public.branches(id) on delete cascade,
  product_id uuid not null references public.products(id) on delete cascade,
  is_available boolean not null default true,
  override_price numeric(12,2) check (override_price is null or override_price >= 0),
  updated_at timestamptz not null default now(),
  primary key (branch_id, product_id)
);

create table if not exists public.modifier_groups (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  product_id uuid references public.products(id) on delete cascade,
  name text not null,
  selection_type text not null default 'single' check (selection_type in ('single', 'multiple')),
  is_required boolean not null default false,
  min_select int not null default 0,
  max_select int not null default 1,
  sort_order int not null default 0
);

create table if not exists public.modifier_options (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.modifier_groups(id) on delete cascade,
  name text not null,
  price_delta numeric(12,2) not null default 0,
  is_available boolean not null default true,
  sort_order int not null default 0
);

-- -----------------------------------------------------------------------------
-- 6. Tables (Cryptographic QR Tokens) & Table Sessions
-- -----------------------------------------------------------------------------
create table if not exists public.tables (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  table_number text not null,
  label text,
  capacity int not null default 4 check (capacity >= 1),
  -- Unguessable QR identifier (never expose sequential IDs or raw table numbers in URLs)
  qr_token text not null unique default encode(gen_random_bytes(18), 'base64url'),
  qr_enabled boolean not null default true,
  status text not null default 'available' check (status in ('available', 'occupied', 'reserved', 'disabled')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (branch_id, table_number)
);
create index if not exists idx_tables_branch on public.tables(branch_id);

create table if not exists public.table_sessions (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  table_id uuid not null references public.tables(id) on delete cascade,
  session_token text not null unique default encode(gen_random_bytes(24), 'base64url'),
  status text not null default 'open' check (status in ('open', 'bill_requested', 'closed')),
  waiter_requested_at timestamptz,
  bill_requested_at timestamptz,
  opened_at timestamptz not null default now(),
  closed_at timestamptz,
  closed_by uuid references public.profiles(id)
);
create index if not exists idx_table_sessions_table on public.table_sessions(table_id, status);

-- -----------------------------------------------------------------------------
-- 7. Customers, Orders, Order Items & Payments
-- -----------------------------------------------------------------------------
create table if not exists public.customers (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  user_id uuid references public.profiles(id) on delete set null,
  full_name text not null,
  phone text,
  phone_verified boolean not null default false,
  email text,
  preferences jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (restaurant_id, phone)
);

create table if not exists public.orders (
  id uuid primary key default gen_random_uuid(),
  order_number text not null,
  -- Unguessable token used by customers to track their own order safely
  tracking_token text not null unique default encode(gen_random_bytes(20), 'base64url'),
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  channel text not null check (channel in ('website', 'qr_dine_in', 'pos')),
  fulfillment_type text not null check (fulfillment_type in ('dine_in', 'pickup', 'delivery')),
  table_id uuid references public.tables(id) on delete set null,
  table_session_id uuid references public.table_sessions(id) on delete set null,
  customer_id uuid references public.customers(id) on delete set null,
  customer_name text not null default 'Guest',
  customer_phone text,
  delivery_address text,
  pickup_time text,
  status text not null default 'new'
    check (status in ('new', 'accepted', 'preparing', 'ready', 'served', 'dispatched', 'completed', 'cancelled', 'voided')),
  food_status text,
  bar_status text,
  hold_food boolean not null default false,
  currency text not null default 'ETB',
  subtotal numeric(12,2) not null default 0,
  discount_amount numeric(12,2) not null default 0,
  promo_code text,
  delivery_fee numeric(12,2) not null default 0,
  tax_amount numeric(12,2) not null default 0,
  tip_amount numeric(12,2) not null default 0,
  total_amount numeric(12,2) not null default 0,
  payment_status text not null default 'unpaid'
    check (payment_status in ('unpaid', 'pending_verification', 'paid', 'failed', 'refunded', 'partially_refunded')),
  notes text,
  prep_mins int not null default 18,
  created_by uuid references public.profiles(id),
  completed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (branch_id, order_number)
);
create index if not exists idx_orders_branch_status on public.orders(branch_id, status, created_at desc);
create index if not exists idx_orders_session on public.orders(table_session_id);

create table if not exists public.order_items (
  id uuid primary key default gen_random_uuid(),
  order_id uuid not null references public.orders(id) on delete cascade,
  product_id uuid references public.products(id) on delete set null,
  product_name text not null,
  station text not null default 'food',
  quantity int not null check (quantity > 0),
  unit_price numeric(12,2) not null check (unit_price >= 0),
  modifiers_json jsonb not null default '[]'::jsonb,
  notes text,
  is_checked boolean not null default false,
  line_total numeric(12,2) not null check (line_total >= 0)
);

create table if not exists public.payments (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  branch_id uuid references public.branches(id) on delete set null,
  order_id uuid references public.orders(id) on delete set null,
  subscription_invoice_id uuid references public.subscription_invoices(id) on delete set null,
  idempotency_key text not null unique,
  provider text not null check (provider in ('cash', 'card_pos', 'chapa', 'telebirr', 'arifpay', 'cbe_birr', 'other')),
  method text not null,
  amount numeric(12,2) not null check (amount >= 0),
  currency text not null default 'ETB',
  status text not null default 'pending' check (status in ('pending', 'verified', 'succeeded', 'failed', 'refunded')),
  provider_reference text,
  proof_url text,
  verified_by uuid references public.profiles(id),
  verified_at timestamptz,
  raw_meta jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists idx_payments_order on public.payments(order_id);
create index if not exists idx_payments_restaurant on public.payments(restaurant_id, created_at desc);

create table if not exists public.payment_webhooks (
  id uuid primary key default gen_random_uuid(),
  provider text not null,
  external_event_id text not null,
  signature_valid boolean not null default false,
  payload jsonb not null,
  processed_at timestamptz,
  processing_error text,
  created_at timestamptz not null default now(),
  unique (provider, external_event_id)
);

create table if not exists public.refunds (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  payment_id uuid not null references public.payments(id) on delete cascade,
  amount numeric(12,2) not null check (amount > 0),
  reason text not null,
  status text not null default 'requested' check (status in ('requested', 'approved', 'completed', 'rejected')),
  processed_by uuid references public.profiles(id),
  created_at timestamptz not null default now()
);

-- -----------------------------------------------------------------------------
-- 8. Inventory & Immutable Stock Movement Ledger (Branch-Specific)
-- -----------------------------------------------------------------------------
create table if not exists public.inventory_items (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  sku text,
  name text not null,
  unit text not null default 'pcs',
  default_min_stock numeric(12,3) not null default 0,
  unit_cost numeric(12,2) not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists public.branch_inventory (
  branch_id uuid not null references public.branches(id) on delete cascade,
  inventory_item_id uuid not null references public.inventory_items(id) on delete cascade,
  quantity numeric(12,3) not null default 0,
  min_stock numeric(12,3) not null default 0,
  updated_at timestamptz not null default now(),
  primary key (branch_id, inventory_item_id)
);

create table if not exists public.recipe_ingredients (
  product_id uuid not null references public.products(id) on delete cascade,
  inventory_item_id uuid not null references public.inventory_items(id) on delete cascade,
  quantity_per_unit numeric(12,3) not null check (quantity_per_unit > 0),
  primary key (product_id, inventory_item_id)
);

create table if not exists public.stock_movements (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  inventory_item_id uuid not null references public.inventory_items(id) on delete cascade,
  movement_type text not null
    check (movement_type in ('purchase', 'order_consumption', 'order_reversal', 'wastage', 'manual_adjustment', 'transfer_out', 'transfer_in')),
  quantity_delta numeric(12,3) not null,
  reference_order_id uuid references public.orders(id) on delete set null,
  counterparty_branch_id uuid references public.branches(id) on delete set null,
  approval_status text not null default 'approved' check (approval_status in ('pending', 'approved', 'rejected')),
  note text,
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now()
);
create index if not exists idx_stock_movements_branch on public.stock_movements(branch_id, created_at desc);

-- -----------------------------------------------------------------------------
-- 9. Delivery (Restaurant-Managed), Reservations & Finance
-- -----------------------------------------------------------------------------
create table if not exists public.delivery_settings (
  branch_id uuid primary key references public.branches(id) on delete cascade,
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  is_enabled boolean not null default true,
  base_fee numeric(12,2) not null default 0,
  service_areas jsonb not null default '[]'::jsonb,
  estimated_mins int not null default 30,
  updated_at timestamptz not null default now()
);

create table if not exists public.delivery_assignments (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  order_id uuid not null unique references public.orders(id) on delete cascade,
  driver_name text not null,
  driver_phone text,
  status text not null default 'assigned' check (status in ('assigned', 'picked_up', 'in_transit', 'delivered', 'failed')),
  assigned_at timestamptz not null default now(),
  delivered_at timestamptz
);

create table if not exists public.reservations (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  branch_id uuid not null references public.branches(id) on delete cascade,
  table_id uuid references public.tables(id) on delete set null,
  customer_name text not null,
  customer_phone text not null,
  guests int not null check (guests >= 1),
  reserved_for timestamptz not null,
  status text not null default 'pending' check (status in ('pending', 'confirmed', 'seated', 'cancelled', 'no_show', 'completed')),
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.expenses (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  branch_id uuid references public.branches(id) on delete set null,
  category text not null,
  label text not null,
  amount numeric(12,2) not null check (amount >= 0),
  currency text not null default 'ETB',
  recorded_by uuid references public.profiles(id),
  occurred_at timestamptz not null default now(),
  created_at timestamptz not null default now()
);

-- -----------------------------------------------------------------------------
-- 10. Digital Loyalty Stamp System (Transaction Ledger)
-- -----------------------------------------------------------------------------
create table if not exists public.loyalty_settings (
  restaurant_id uuid primary key references public.restaurants(id) on delete cascade,
  is_enabled boolean not null default true,
  -- Suggested default is 10 stamps; editable per restaurant (Section 18 & 26)
  stamps_required int not null default 10 check (stamps_required >= 1),
  min_qualifying_order numeric(12,2) not null default 0 check (min_qualifying_order >= 0),
  reward_type text not null default 'free_item',
  reward_description text not null default 'Free Buna or selected reward',
  reward_expiry_days int,
  restrictions text,
  updated_at timestamptz not null default now()
);

create table if not exists public.loyalty_accounts (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  customer_id uuid not null references public.customers(id) on delete cascade,
  pass_code text not null unique,
  stamps_balance int not null default 0 check (stamps_balance >= 0),
  rewards_available int not null default 0 check (rewards_available >= 0),
  lifetime_stamps int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (restaurant_id, customer_id)
);

-- Immutable ledger: prevents duplicate stamps per order & supports refund reversal
create table if not exists public.loyalty_transactions (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  account_id uuid not null references public.loyalty_accounts(id) on delete cascade,
  order_id uuid references public.orders(id) on delete set null,
  tx_type text not null check (tx_type in ('earn_order', 'reverse_refund', 'redeem_reward', 'manual_adjust', 'expire')),
  stamp_delta int not null,
  reward_delta int not null default 0,
  note text,
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now()
);
-- Enforce at most ONE earn_order stamp per order
create unique index if not exists idx_loyalty_unique_order_earn
  on public.loyalty_transactions(order_id)
  where tx_type = 'earn_order' and order_id is not null;

-- -----------------------------------------------------------------------------
-- 11. Notifications, Promos, Feedback & Immutable Audit Logs
-- -----------------------------------------------------------------------------
create table if not exists public.promos (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  code text not null,
  discount_type text not null check (discount_type in ('pct', 'flat')),
  value numeric(12,2) not null check (value > 0),
  min_order numeric(12,2) not null default 0,
  is_active boolean not null default true,
  uses int not null default 0,
  total_discount numeric(12,2) not null default 0,
  expires_at timestamptz,
  created_at timestamptz not null default now(),
  unique (restaurant_id, code)
);

create table if not exists public.feedback (
  id uuid primary key default gen_random_uuid(),
  restaurant_id uuid not null references public.restaurants(id) on delete cascade,
  branch_id uuid references public.branches(id) on delete set null,
  order_id uuid references public.orders(id) on delete set null,
  product_id uuid references public.products(id) on delete set null,
  customer_name text,
  rating int not null check (rating between 1 and 5),
  comment text not null,
  created_at timestamptz not null default now()
);

create table if not exists public.notifications (
  id uuid primary key default gen_random_uuid(),
  recipient_user_id uuid references public.profiles(id) on delete cascade,
  restaurant_id uuid references public.restaurants(id) on delete cascade,
  branch_id uuid references public.branches(id) on delete set null,
  channel text not null default 'in_app' check (channel in ('in_app', 'email', 'sms', 'whatsapp')),
  category text not null,
  title text not null,
  body text not null,
  data jsonb not null default '{}'::jsonb,
  read_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists idx_notifications_recipient on public.notifications(recipient_user_id, read_at, created_at desc);

create table if not exists public.audit_logs (
  id uuid primary key default gen_random_uuid(),
  scope text not null check (scope in ('platform', 'restaurant')),
  restaurant_id uuid references public.restaurants(id) on delete set null,
  branch_id uuid references public.branches(id) on delete set null,
  actor_user_id uuid references public.profiles(id) on delete set null,
  actor_role text,
  action text not null,
  entity_type text not null,
  entity_id text,
  details jsonb not null default '{}'::jsonb,
  ip_address text,
  created_at timestamptz not null default now()
);
create index if not exists idx_audit_logs_restaurant on public.audit_logs(restaurant_id, created_at desc);
create index if not exists idx_audit_logs_platform on public.audit_logs(scope, created_at desc);
