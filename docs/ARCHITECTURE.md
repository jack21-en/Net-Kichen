# NET Kitchen — Multi-Tenant SaaS Architecture & API Contract

## 1. System Topology

```text
┌────────────────────────────────────────────────────────────────────┐
│                        NET Kitchen Web App                         │
│  /                 Existing QR Hub, Ordering, KDS, POS (preserved) │
│  /super-admin      Platform Super Admin Dashboard                  │
│  /register         Restaurant Owner Registration & Onboarding      │
│  /owner            Owner & Branch Management Portal                │
│  /r/:slug          Public Restaurant Ordering Website              │
│  /qr/:qrToken      Secure Table QR Dine-In Ordering Entry          │
└───────────────────────────────┬────────────────────────────────────┘
                                │ HTTPS (JSON + SSE / Realtime)
┌───────────────────────────────▼────────────────────────────────────┐
│                      Secure Application Backend                    │
│  - Individual Auth + Role/Branch Permission Enforcement            │
│  - Tenant Isolation & Subscription Status Gate                     │
│  - Server-Side Pricing, Promo, Loyalty & Inventory Ledgers         │
│  - Payment Adapter Layer (Chapa / Telebirr / ArifPay) + Webhooks   │
│  - Rate Limiting, Security Headers & Audit Logging                 │
└───────────────┬───────────────────────────────────┬────────────────┘
                │                                   │
┌───────────────▼────────────────┐   ┌──────────────▼────────────────┐
│ Local Dev / Single-Node Store  │   │   Production Target: Supabase │
│ SQLite (server/saas-db.js)     │   │   PostgreSQL + Auth + RLS     │
│ Mirrors Supabase schema 1:1    │   │   Realtime + Storage + Edge   │
└────────────────────────────────┘   └───────────────────────────────┘
```

> **Note:** `SUPABASE_SERVICE_ROLE_KEY` must remain strictly server-side and never be embedded in browser code or committed to Git.

---

## 2. Multi-Tenant & Branch Isolation Model

- **Platform Super Admin** (`platform_admins`): Global scope. Manages restaurant applications, status (`pending`, `approved`, `rejected`, `suspended`), subscription plans, invoices, platform settings, and audit logs.
- **Restaurant Organization** (`restaurants`): One owner, one active SaaS subscription, unique public `slug`, custom branding (logo/cover), status lifecycle (`draft` → `pending_review` → `active` | `rejected` | `suspended`).
- **Branches** (`branches`): Each restaurant can operate 1..N branches (subject to plan `max_branches` limit). Every branch owns:
  - Its own `tables` (with opaque cryptographic `qr_token`) and `table_sessions` (with `session_token`)
  - Its own `orders`, `alerts`, `reservations`, `delivery_settings`, and `branch_inventory`
  - Its own `branch_product_overrides` (branch-level availability/price overrides)
  - Its own branch-scoped employee assignments (`restaurant_members.branch_id`, where `NULL` = all branches)
- **Permissions (Backend-Enforced):**
  - `owner` — full organization & all-branch access
  - `manager` — operations, menu, inventory, staff, reports (branch or all-branch)
  - `cashier` — POS, orders, payments, receipts, cash reconciliation, table settle
  - `waiter` — tables, sessions, waiter/bill alerts, orders, POS, reservations
  - `chef` — KDS orders, preparation status updates, item checklist
  - `inventory_manager` — stock items, purchases, wastage, stock counts, transfers

---

## 3. Core SaaS API Endpoints

### Auth & Onboarding
- `POST /api/saas/auth/register` — Register restaurant owner account (creates unverified user + verification token)
- `POST /api/saas/auth/verify-email` — Verify owner email with token
- `POST /api/saas/auth/login` — Email + password login (`HttpOnly` cookie / Bearer token)
- `POST /api/saas/auth/logout` — Revoke session
- `GET  /api/saas/auth/me` — Current user profile, platform admin flag, restaurant memberships & effective permissions

### Public Catalog & Secure QR Dine-In
- `GET  /api/saas/plans` — Public active subscription plans (editable by Super Admin)
- `GET  /api/saas/restaurants/:slug` — Public storefront for an active restaurant (menu, branches, branding, hours)
- `GET  /api/saas/qr/:qrToken` — Resolve opaque table QR token (returns branch & table label + open session token without exposing table numbers or other tables' orders)
- `POST /api/saas/qr/:qrToken/request` — Request waiter or bill for the current table session
- `GET  /api/saas/orders/track/:trackingToken` — Customer order status via unguessable tracking token (never sequential order IDs)

### Restaurant Owner / Onboarding Applications
- `POST /api/saas/applications` — Submit restaurant application (requires verified email)
- `GET  /api/saas/applications/mine` — View current owner's application status & rejection reason
- `POST /api/saas/applications/:id/resubmit` — Resubmit a rejected application with updated details
- `GET  /api/saas/owner/restaurants` — List owner's restaurants, branches, employees, tables, subscription & invoices
- `POST /api/saas/owner/restaurants/:id/branches` — Create branch (enforces plan `max_branches`)
- `POST /api/saas/owner/restaurants/:id/branches/:branchId/tables` — Create table with random `qr_token`
- `POST /api/saas/owner/tables/:tableId/rotate-qr` — Disable old QR & generate a new `qr_token`
- `PATCH /api/saas/owner/tables/:tableId/toggle-qr` — Enable/disable QR ordering for a table
- `POST /api/saas/owner/restaurants/:id/members` — Add employee with role, branch scope & custom permissions
- `PATCH /api/saas/owner/restaurants/:id/members/:memberId` — Update employee role/permissions/active flag
- `GET  /api/saas/owner/restaurants/:id/subscription` — Subscription status, limits, invoices

### Platform Super Admin (Requires `platform_admins`)
- `GET  /api/super-admin/overview` — KPIs (restaurants by status, users, active subscriptions, MRR, ARR, payment activity, failed payments, recent activity)
- `GET  /api/super-admin/restaurants` — Filter/search all restaurants, owners, branches, subscription status
- `GET  /api/super-admin/applications` — List applications (`pending`, `approved`, `rejected`)
- `POST /api/super-admin/applications/:id/approve` — Approve application → activate restaurant, create initial branch & subscription
- `POST /api/super-admin/applications/:id/reject` — Reject application with mandatory reason (owner can resubmit)
- `POST /api/super-admin/restaurants/:id/suspend` — Suspend restaurant with reason
- `POST /api/super-admin/restaurants/:id/reactivate` — Reactivate suspended restaurant
- `GET  /api/super-admin/plans` / `POST` / `PATCH /api/super-admin/plans/:id` — Manage plans (monthly/annual pricing, trial days, limits)
- `GET  /api/super-admin/subscriptions` / `PATCH /api/super-admin/subscriptions/:id` — Manage tenant subscriptions
- `GET  /api/super-admin/invoices` — View SaaS invoices & payment history
- `GET  /api/super-admin/settings` / `PATCH` — Platform branding, registration policy, payment & notification config, maintenance mode
- `GET  /api/super-admin/audit-logs` — Immutable administrative audit trail
- `GET  /api/super-admin/notifications` — Platform admin alerts

### Payment Providers & Webhooks
- `GET  /api/payments/providers` — List configured adapters (`chapa`, `telebirr`, `arifpay`, `cash`) and readiness status
- `POST /api/payments/checkout` — Initialize payment session via selected adapter with idempotency key (server-side amount verification)
- `POST /api/payments/webhooks/:provider` — Signed webhook ingestion endpoint with HMAC verification & duplicate-event protection

---

## 4. Supabase Migration Path

1. Create a Supabase project and configure environment variables from `.env.example`.
2. Run `supabase/migrations/0001_initial_schema.sql` and `supabase/migrations/0002_rls_and_functions.sql`.
3. Optionally run `supabase/seed.sql` (editable sample subscription plans and permissions — **review before production**).
4. Provision the first Platform Super Admin securely via SQL/service-role script (never via public signup).
5. Replace the local SQLite `server/saas-db.js` adapter calls with Supabase PostgreSQL client queries using the exact same entity/column names and RPC contracts.
6. Set `Chapa` / `Telebirr` / `ArifPay` API keys and webhook secrets server-side once providers are finalized.
