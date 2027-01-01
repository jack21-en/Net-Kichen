-- =============================================================================
-- NET Kitchen — Migration 0002: Row Level Security (RLS) & Security Functions
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Helper Authorization Functions (SECURITY DEFINER with fixed search_path)
-- -----------------------------------------------------------------------------
create or replace function public.is_platform_admin(p_user_id uuid default auth.uid())
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.platform_admins where user_id = p_user_id
  );
$$;

create or replace function public.is_restaurant_owner(p_restaurant_id uuid, p_user_id uuid default auth.uid())
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.restaurants
    where id = p_restaurant_id and owner_id = p_user_id
  );
$$;

create or replace function public.is_restaurant_member(
  p_restaurant_id uuid,
  p_branch_id uuid default null,
  p_user_id uuid default auth.uid()
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.is_platform_admin(p_user_id)
    or public.is_restaurant_owner(p_restaurant_id, p_user_id)
    or exists (
      select 1
      from public.restaurant_members m
      where m.restaurant_id = p_restaurant_id
        and m.user_id = p_user_id
        and m.is_active = true
        and (m.branch_id is null or p_branch_id is null or m.branch_id = p_branch_id)
    );
$$;

create or replace function public.has_permission(
  p_restaurant_id uuid,
  p_permission text,
  p_branch_id uuid default null,
  p_user_id uuid default auth.uid()
)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.is_platform_admin(p_user_id)
    or public.is_restaurant_owner(p_restaurant_id, p_user_id)
    or exists (
      select 1
      from public.restaurant_members m
      left join public.role_permissions rp
        on rp.role_code = m.role_code and rp.permission_code = p_permission
      where m.restaurant_id = p_restaurant_id
        and m.user_id = p_user_id
        and m.is_active = true
        and (m.branch_id is null or p_branch_id is null or m.branch_id = p_branch_id)
        and (
          (m.custom_permissions->'grant') ? p_permission
          or (rp.permission_code is not null and not ((m.custom_permissions->'revoke') ? p_permission))
        )
    );
$$;

-- Safe public resolver for QR dine-in tokens (does NOT leak other tables or orders)
create or replace function public.resolve_table_qr(p_qr_token text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_table record;
  v_session record;
begin
  select t.id, t.restaurant_id, t.branch_id, t.label, t.table_number, t.qr_enabled,
         r.slug, r.name as restaurant_name, r.status as restaurant_status,
         b.name as branch_name
  into v_table
  from public.tables t
  join public.restaurants r on r.id = t.restaurant_id
  join public.branches b on b.id = t.branch_id
  where t.qr_token = p_qr_token;

  if not found or not v_table.qr_enabled or v_table.restaurant_status <> 'active' then
    return null;
  end if;

  select * into v_session
  from public.table_sessions
  where table_id = v_table.id and status in ('open', 'bill_requested')
  order by opened_at desc
  limit 1;

  if not found then
    insert into public.table_sessions (restaurant_id, branch_id, table_id)
    values (v_table.restaurant_id, v_table.branch_id, v_table.id)
    returning * into v_session;
  end if;

  return jsonb_build_object(
    'restaurant_slug', v_table.slug,
    'restaurant_name', v_table.restaurant_name,
    'branch_name', v_table.branch_name,
    'table_label', coalesce(v_table.label, 'Table ' || v_table.table_number),
    'session_token', v_session.session_token,
    'session_status', v_session.status
  );
end;
$$;

-- Safe atomic loyalty stamp award (enforces idempotency, completed+paid check)
create or replace function public.award_loyalty_stamp_for_order(p_order_id uuid)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_order record;
  v_cfg record;
  v_acc record;
  v_new_stamps int;
  v_reward_delta int := 0;
begin
  select * into v_order from public.orders where id = p_order_id;
  if not found or v_order.customer_id is null then return false; end if;
  if v_order.status <> 'completed' or v_order.payment_status <> 'paid' then return false; end if;

  select * into v_cfg from public.loyalty_settings where restaurant_id = v_order.restaurant_id;
  if not found or not v_cfg.is_enabled then return false; end if;
  if v_order.total_amount < v_cfg.min_qualifying_order then return false; end if;

  insert into public.loyalty_accounts (restaurant_id, customer_id, pass_code)
  values (v_order.restaurant_id, v_order.customer_id, 'NK-' || upper(encode(gen_random_bytes(4), 'hex')))
  on conflict (restaurant_id, customer_id) do nothing;

  select * into v_acc
  from public.loyalty_accounts
  where restaurant_id = v_order.restaurant_id and customer_id = v_order.customer_id
  for update;

  -- Unique partial index guarantees no duplicate stamp per order
  insert into public.loyalty_transactions (restaurant_id, account_id, order_id, tx_type, stamp_delta, reward_delta, note)
  values (v_order.restaurant_id, v_acc.id, v_order.id, 'earn_order', 1, 0, 'Qualifying completed order')
  on conflict do nothing;

  if not found then return false; end if;

  v_new_stamps := v_acc.stamps_balance + 1;
  if v_new_stamps >= v_cfg.stamps_required then
    v_new_stamps := v_new_stamps - v_cfg.stamps_required;
    v_reward_delta := 1;
  end if;

  update public.loyalty_accounts
  set stamps_balance = v_new_stamps,
      rewards_available = rewards_available + v_reward_delta,
      lifetime_stamps = lifetime_stamps + 1,
      updated_at = now()
  where id = v_acc.id;

  return true;
end;
$$;

-- -----------------------------------------------------------------------------
-- Enable Row Level Security on ALL Multi-Tenant Tables
-- -----------------------------------------------------------------------------
alter table public.profiles enable row level security;
alter table public.platform_admins enable row level security;
alter table public.platform_settings enable row level security;
alter table public.subscription_plans enable row level security;
alter table public.restaurants enable row level security;
alter table public.restaurant_applications enable row level security;
alter table public.branches enable row level security;
alter table public.subscriptions enable row level security;
alter table public.subscription_invoices enable row level security;
alter table public.restaurant_members enable row level security;
alter table public.categories enable row level security;
alter table public.products enable row level security;
alter table public.branch_product_overrides enable row level security;
alter table public.modifier_groups enable row level security;
alter table public.modifier_options enable row level security;
alter table public.tables enable row level security;
alter table public.table_sessions enable row level security;
alter table public.customers enable row level security;
alter table public.orders enable row level security;
alter table public.order_items enable row level security;
alter table public.payments enable row level security;
alter table public.payment_webhooks enable row level security;
alter table public.refunds enable row level security;
alter table public.inventory_items enable row level security;
alter table public.branch_inventory enable row level security;
alter table public.recipe_ingredients enable row level security;
alter table public.stock_movements enable row level security;
alter table public.delivery_settings enable row level security;
alter table public.delivery_assignments enable row level security;
alter table public.reservations enable row level security;
alter table public.expenses enable row level security;
alter table public.loyalty_settings enable row level security;
alter table public.loyalty_accounts enable row level security;
alter table public.loyalty_transactions enable row level security;
alter table public.promos enable row level security;
alter table public.feedback enable row level security;
alter table public.notifications enable row level security;
alter table public.audit_logs enable row level security;

-- Profiles: user owns own profile; Super Admin reads all
create policy "profiles_select_own_or_admin" on public.profiles
  for select using (id = auth.uid() or public.is_platform_admin());
create policy "profiles_update_own" on public.profiles
  for update using (id = auth.uid());

-- Platform admins & settings: Super Admin only
create policy "platform_admins_select_admin" on public.platform_admins
  for select using (public.is_platform_admin() or user_id = auth.uid());
create policy "platform_settings_admin_all" on public.platform_settings
  for all using (public.is_platform_admin()) with check (public.is_platform_admin());

-- Subscription plans: public read of active plans; Super Admin manages
create policy "plans_public_read" on public.subscription_plans
  for select using (is_active = true or public.is_platform_admin());
create policy "plans_admin_write" on public.subscription_plans
  for all using (public.is_platform_admin()) with check (public.is_platform_admin());

-- Restaurants: public reads active; owner/member reads own; Super Admin all
create policy "restaurants_read" on public.restaurants
  for select using (status = 'active' or public.is_restaurant_member(id));
create policy "restaurants_owner_update" on public.restaurants
  for update using (public.is_restaurant_owner(id) or public.is_platform_admin());
create policy "restaurants_admin_all" on public.restaurants
  for all using (public.is_platform_admin()) with check (public.is_platform_admin());

-- Applications: owner sees/submits/resubmits own; Super Admin reviews all
create policy "applications_select" on public.restaurant_applications
  for select using (owner_id = auth.uid() or public.is_platform_admin());
create policy "applications_insert_owner" on public.restaurant_applications
  for insert with check (owner_id = auth.uid());
create policy "applications_update_owner_or_admin" on public.restaurant_applications
  for update using (public.is_platform_admin() or (owner_id = auth.uid() and status = 'rejected'));

-- Branches: public reads active branches of active restaurants; tenant manages
create policy "branches_read" on public.branches
  for select using (
    public.is_restaurant_member(restaurant_id, id)
    or exists (select 1 from public.restaurants r where r.id = restaurant_id and r.status = 'active' and branches.is_active = true)
  );
create policy "branches_manage" on public.branches
  for all using (public.has_permission(restaurant_id, 'branches.manage', id))
  with check (public.has_permission(restaurant_id, 'branches.manage', id));

-- Subscriptions & invoices: owner & Super Admin only
create policy "subscriptions_read" on public.subscriptions
  for select using (public.is_restaurant_owner(restaurant_id) or public.is_platform_admin());
create policy "subscriptions_admin_write" on public.subscriptions
  for all using (public.is_platform_admin()) with check (public.is_platform_admin());
create policy "invoices_read" on public.subscription_invoices
  for select using (public.is_restaurant_owner(restaurant_id) or public.is_platform_admin());
create policy "invoices_admin_write" on public.subscription_invoices
  for all using (public.is_platform_admin()) with check (public.is_platform_admin());

-- Restaurant members: tenant members view; owners/authorized managers write
create policy "members_read" on public.restaurant_members
  for select using (public.is_restaurant_member(restaurant_id) or user_id = auth.uid());
create policy "members_manage" on public.restaurant_members
  for all using (public.has_permission(restaurant_id, 'employees.manage'))
  with check (public.has_permission(restaurant_id, 'employees.manage'));

-- Public catalog (categories, products, overrides, modifiers)
create policy "categories_read" on public.categories
  for select using (
    public.is_restaurant_member(restaurant_id)
    or exists (select 1 from public.restaurants r where r.id = restaurant_id and r.status = 'active')
  );
create policy "categories_write" on public.categories
  for all using (public.has_permission(restaurant_id, 'menu.manage'))
  with check (public.has_permission(restaurant_id, 'menu.manage'));

create policy "products_read" on public.products
  for select using (
    public.is_restaurant_member(restaurant_id)
    or exists (select 1 from public.restaurants r where r.id = restaurant_id and r.status = 'active')
  );
create policy "products_write" on public.products
  for all using (public.has_permission(restaurant_id, 'menu.manage'))
  with check (public.has_permission(restaurant_id, 'menu.manage'));

create policy "branch_overrides_read" on public.branch_product_overrides
  for select using (true);
create policy "branch_overrides_write" on public.branch_product_overrides
  for all using (
    exists (select 1 from public.branches b where b.id = branch_id and public.has_permission(b.restaurant_id, 'menu.manage', b.id))
  );

-- Tables & sessions: strictly tenant-scoped (public uses resolve_table_qr RPC only)
create policy "tables_tenant_all" on public.tables
  for all using (public.is_restaurant_member(restaurant_id, branch_id))
  with check (public.has_permission(restaurant_id, 'tables.manage', branch_id));
create policy "sessions_tenant_all" on public.table_sessions
  for all using (public.is_restaurant_member(restaurant_id, branch_id))
  with check (public.is_restaurant_member(restaurant_id, branch_id));

-- Orders, items, payments: strictly tenant/branch-scoped; public tracks via backend tracking_token
create policy "orders_tenant_read" on public.orders
  for select using (public.is_restaurant_member(restaurant_id, branch_id));
create policy "orders_tenant_write" on public.orders
  for all using (public.has_permission(restaurant_id, 'orders.manage', branch_id))
  with check (public.has_permission(restaurant_id, 'orders.manage', branch_id));

create policy "order_items_tenant_read" on public.order_items
  for select using (
    exists (select 1 from public.orders o where o.id = order_id and public.is_restaurant_member(o.restaurant_id, o.branch_id))
  );

create policy "payments_tenant_read" on public.payments
  for select using (public.has_permission(restaurant_id, 'payments.view', branch_id) or public.is_platform_admin());
create policy "payments_webhooks_admin_only" on public.payment_webhooks
  for all using (public.is_platform_admin()) with check (public.is_platform_admin());
create policy "refunds_tenant_manage" on public.refunds
  for all using (public.has_permission(restaurant_id, 'finance.manage'))
  with check (public.has_permission(restaurant_id, 'finance.manage'));

-- Inventory & stock ledger
create policy "inventory_items_tenant" on public.inventory_items
  for all using (public.has_permission(restaurant_id, 'inventory.view'))
  with check (public.has_permission(restaurant_id, 'inventory.manage'));
create policy "branch_inventory_tenant" on public.branch_inventory
  for all using (
    exists (select 1 from public.branches b where b.id = branch_id and public.has_permission(b.restaurant_id, 'inventory.view', b.id))
  );
create policy "stock_movements_tenant" on public.stock_movements
  for all using (public.has_permission(restaurant_id, 'inventory.view', branch_id))
  with check (public.has_permission(restaurant_id, 'inventory.manage', branch_id));

-- Customers, loyalty, reservations, delivery, expenses, promos, feedback
create policy "customers_tenant" on public.customers
  for all using (public.is_restaurant_member(restaurant_id) or user_id = auth.uid());
create policy "loyalty_settings_tenant" on public.loyalty_settings
  for all using (public.is_restaurant_member(restaurant_id))
  with check (public.has_permission(restaurant_id, 'loyalty.manage'));
create policy "loyalty_accounts_read" on public.loyalty_accounts
  for select using (
    public.is_restaurant_member(restaurant_id)
    or exists (select 1 from public.customers c where c.id = customer_id and c.user_id = auth.uid())
  );
create policy "loyalty_tx_read" on public.loyalty_transactions
  for select using (
    public.is_restaurant_member(restaurant_id)
    or exists (
      select 1 from public.loyalty_accounts a
      join public.customers c on c.id = a.customer_id
      where a.id = account_id and c.user_id = auth.uid()
    )
  );
create policy "reservations_tenant" on public.reservations
  for all using (public.is_restaurant_member(restaurant_id, branch_id));
create policy "delivery_settings_tenant" on public.delivery_settings
  for all using (public.is_restaurant_member(restaurant_id, branch_id));
create policy "delivery_assignments_tenant" on public.delivery_assignments
  for all using (public.is_restaurant_member(restaurant_id, branch_id));
create policy "expenses_tenant" on public.expenses
  for all using (public.has_permission(restaurant_id, 'finance.manage', branch_id))
  with check (public.has_permission(restaurant_id, 'finance.manage', branch_id));
create policy "promos_tenant" on public.promos
  for all using (public.is_restaurant_member(restaurant_id))
  with check (public.has_permission(restaurant_id, 'menu.manage'));
create policy "feedback_tenant" on public.feedback
  for all using (public.is_restaurant_member(restaurant_id, branch_id));

-- Notifications & audit logs
create policy "notifications_own_or_admin" on public.notifications
  for select using (recipient_user_id = auth.uid() or public.is_platform_admin());
create policy "audit_logs_read" on public.audit_logs
  for select using (
    public.is_platform_admin()
    or (scope = 'restaurant' and public.has_permission(restaurant_id, 'audit.view', branch_id))
  );
