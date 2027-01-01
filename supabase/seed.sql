-- =============================================================================
-- NET Kitchen — Initial Seed Data (Roles, Permissions, Editable Default Plans)
-- NOTE: Plan names, pricing, trials & limits are SAMPLE DEFAULTS pending
--       final approval (Blueprint Section 26). Edit in Super Admin anytime.
-- =============================================================================

insert into public.platform_settings (id) values (1) on conflict (id) do nothing;

insert into public.roles (code, label, description) values
  ('owner', 'Restaurant Owner', 'Full control of organization, all branches, staff, and billing'),
  ('manager', 'Manager', 'Manages daily restaurant/branch operations, menu, inventory, staff, and reports'),
  ('cashier', 'Cashier', 'Handles POS orders, payments, receipts, table settlement, and cash reconciliation'),
  ('waiter', 'Waiter', 'Manages tables, QR sessions, orders, reservations, and guest requests'),
  ('chef', 'Chef', 'Kitchen Display System (KDS) access and preparation status tracking'),
  ('inventory_manager', 'Inventory Manager', 'Manages stock, purchases, wastage, and branch inventory transfers')
on conflict (code) do nothing;

insert into public.permissions (code, module, description) values
  ('overview.view', 'overview', 'View dashboard overview and KPIs'),
  ('orders.view', 'orders', 'View orders'),
  ('orders.manage', 'orders', 'Create, update, and fulfill orders'),
  ('pos.use', 'pos', 'Use POS to place manual counter orders'),
  ('kds.use', 'kds', 'Access Kitchen Display System'),
  ('menu.manage', 'menu', 'Manage categories, products, prices, modifiers, and promos'),
  ('tables.manage', 'tables', 'Manage tables, QR codes, and sessions'),
  ('inventory.view', 'inventory', 'View inventory and stock levels'),
  ('inventory.manage', 'inventory', 'Record stock movements, purchases, wastage, and transfers'),
  ('finance.view', 'finance', 'View sales and financial summaries'),
  ('finance.manage', 'finance', 'Manage expenses, refunds, and cash reconciliation'),
  ('payments.view', 'payments', 'View and verify payments'),
  ('reservations.manage', 'reservations', 'Manage customer table reservations'),
  ('customers.view', 'customers', 'View customer directory and order history'),
  ('loyalty.manage', 'loyalty', 'Manage loyalty rules, stamps, and reward redemptions'),
  ('employees.manage', 'employees', 'Invite and configure employee roles and permissions'),
  ('branches.manage', 'branches', 'Create and configure restaurant branches'),
  ('reports.view', 'reports', 'View branch and consolidated reports'),
  ('settings.manage', 'settings', 'Update restaurant and branch settings'),
  ('subscription.manage', 'subscription', 'Manage SaaS subscription and invoices'),
  ('audit.view', 'audit', 'View restaurant audit logs')
on conflict (code) do nothing;

insert into public.role_permissions (role_code, permission_code)
select 'owner', code from public.permissions
on conflict do nothing;

insert into public.role_permissions (role_code, permission_code) values
  ('manager', 'overview.view'), ('manager', 'orders.view'), ('manager', 'orders.manage'),
  ('manager', 'pos.use'), ('manager', 'kds.use'), ('manager', 'menu.manage'),
  ('manager', 'tables.manage'), ('manager', 'inventory.view'), ('manager', 'inventory.manage'),
  ('manager', 'finance.view'), ('manager', 'finance.manage'), ('manager', 'payments.view'),
  ('manager', 'reservations.manage'), ('manager', 'customers.view'), ('manager', 'loyalty.manage'),
  ('manager', 'employees.manage'), ('manager', 'reports.view'), ('manager', 'settings.manage'),
  ('manager', 'audit.view'),
  ('cashier', 'orders.view'), ('cashier', 'orders.manage'), ('cashier', 'pos.use'),
  ('cashier', 'payments.view'), ('cashier', 'finance.view'), ('cashier', 'customers.view'),
  ('cashier', 'loyalty.manage'),
  ('waiter', 'orders.view'), ('waiter', 'orders.manage'), ('waiter', 'pos.use'),
  ('waiter', 'tables.manage'), ('waiter', 'reservations.manage'), ('waiter', 'payments.view'),
  ('chef', 'orders.view'), ('chef', 'kds.use'),
  ('inventory_manager', 'inventory.view'), ('inventory_manager', 'inventory.manage'),
  ('inventory_manager', 'reports.view')
on conflict do nothing;

-- Editable SAMPLE plans (flagged is_sample_default = true — NOT finalized pricing)
insert into public.subscription_plans
  (code, name, description, currency, monthly_price, annual_price, trial_days, max_branches, max_employees, max_tables_per_branch, features, is_sample_default, sort_order)
values
  ('starter-sample', 'Starter (Draft)', 'Draft single-branch plan — pricing & limits pending confirmation.', 'ETB', 1500, 15000, 14, 1, 8, 15,
    '{"qr_ordering":true,"pos":true,"kds":true,"loyalty":true,"delivery_management":true,"inventory":false}'::jsonb, true, 1),
  ('growth-sample', 'Growth (Draft)', 'Draft multi-branch plan — pricing & limits pending confirmation.', 'ETB', 3500, 35000, 14, 3, 25, 40,
    '{"qr_ordering":true,"pos":true,"kds":true,"loyalty":true,"delivery_management":true,"inventory":true,"consolidated_reports":true}'::jsonb, true, 2),
  ('enterprise-sample', 'Enterprise (Draft)', 'Draft large chain plan — pricing & limits pending confirmation.', 'ETB', 7500, 75000, 14, 15, 100, 100,
    '{"qr_ordering":true,"pos":true,"kds":true,"loyalty":true,"delivery_management":true,"inventory":true,"consolidated_reports":true,"priority_support":true}'::jsonb, true, 3)
on conflict (code) do nothing;
