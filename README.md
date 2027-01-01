# NET Kitchen — Full-Stack Web App

Production backend built for the **NET Kitchen** QR Hub, Ethiopian Menu Ordering, Live Kitchen Display (KDS), POS, Finance, Inventory, Loyalty, and Reservations platform.

Zero external npm dependencies — runs natively on **Node.js 22.5+** using built-in `node:http`, `node:sqlite`, and `node:crypto`.

## Multi-Tenant SaaS Foundation (Added on `feat/saas-foundation`)

This branch preserves the existing single-restaurant app at `/` and adds the NET Kitchen SaaS blueprint foundation:

- **Docs:** [`docs/AUDIT.md`](docs/AUDIT.md) (project audit & open decisions) and [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) (multi-tenant architecture & API contract).
- **Supabase PostgreSQL Schema & RLS:** `supabase/migrations/0001_initial_schema.sql`, `supabase/migrations/0002_rls_and_functions.sql`, and editable draft `supabase/seed.sql`.
- **SaaS Portals:**
  - `/super-admin` — Platform Super Admin dashboard (KPIs, applications manual approval/rejection, restaurants suspend/reactivate, subscription plans CRUD, invoice Mark Paid / Mark Failed grace period controls, settings, audit logs)
  - `/register` & `/owner` — Owner registration, email verification, application & resubmission workflow, multi-branch management, cryptographic QR table tokens (rotate/disable), and branch-scoped employee RBAC (`manager`, `cashier`, `waiter`, `chef`, `inventory_manager`)
  - `/r/:slug` & `/track/:token` — Multi-tenant public restaurant ordering website (branch switcher, dietary filters, modifiers, promos, pickup/delivery, reservations, loyalty card lookup) and live opaque-token order tracking
  - `/qr/:token` — Full secure table QR dine-in ordering (session-isolated orders, call waiter, request bill)
  - `/ops` — Multi-branch Operations Console (Overview, KDS, Orders & Delivery, POS, Inventory Ledger & Transfers, Reservations, Finance & CSV Export, Loyalty Stamp Ledger)
- **Backend Modules (Phases 1–4):** `server/saas-ops-db.js`, `server/saas-ops-routes.js`, `server/saas-sse.js` (scoped real-time SSE), `server/notifications.js` (in-app + Resend email outbox), `server/supabase-client.js` (env-gated Supabase adapter), `server/rate-limit.js` (persistent SQLite rate limiter), `server/payments/index.js` (Cash/Chapa/Telebirr/ArifPay + HMAC webhooks).
- **Ops & CI:** `npm test` (both `test-saas.mjs` & `test-phases.mjs`), `npm run backup` (`scripts/backup.mjs` WAL-safe SQLite backup + integrity check), `/api/ready`, and `.github/workflows/ci.yml`.

## Features Added by the Backend

- **Persistent SQLite database** (`data/net-kitchen.sqlite`) storing menu items, recipes, pantry stock, orders, expenses, audit log, promos, alerts, reservations, loyalty passes/points/stamps, feedback, and brand settings.
- **Real-time live updates (SSE `/api/events`)** across all connected devices (guest phones, kitchen display, waiter tablets, manager dashboards) with automatic reconnect.
- **Server-side pricing & promo validation** — order totals, tax, delivery fee, promo discounts, and tips are always recomputed from database values on the server.
- **Role-based staff authentication** (`chef`, `waiter`, `manager`) using `scrypt`-hashed PINs, SQLite-backed `HttpOnly` session cookies, brute-force rate limiting, and PIN-change session revocation.
- **PIN protection** — staff PINs are never exposed to guests or returned from public APIs.
- **Safe image uploads** — Telebirr/CBE Birr payment screenshots, dish photos, and loyalty covers are validated (MIME + magic bytes, max 5 MB) and stored on disk in `data/uploads/`.
- **Recipe-based inventory deduction & undo** — advancing an order to `Served` deducts pantry stock per station (`food`/`bar`), alerts on low stock, and restores stock on undo or void.
- **Formula-safe CSV & JSON backup/restore** — export finance reports (`net-finance.csv`) or full JSON backups (`net-kitchen-backup.json`).
- **Optimized static assets** — embedded base64 photos extracted to `public/assets/` with cache headers, reducing `index.html` from 1.84 MB to ~380 KB.

## Default Staff PINs (Change Before Going Live!)

On first start (when the database is empty), initial PINs come from environment variables or default to:

| Role | Env Var | Default PIN | Access |
|------|---------|-------------|--------|
| Chef / Barista | `CHEF_PIN` | `1111` | Kitchen Display (KDS) |
| Waiter / Cashier | `WAITER_PIN` | `2222` | Tables, POS, Payments, Alerts, Loyalty |
| Manager / Owner | `MANAGER_PIN` | `3333` | Full access (Finance, Inventory, Menu, Settings, Backups) |

Change them anytime via **Settings → Staff PINs & Roles** or by setting `CHEF_PIN`, `WAITER_PIN`, and `MANAGER_PIN` before first deploy.

## Run Locally

```bash
node --version   # Must be >= 22.5.0
npm start
```

Open `http://localhost:3000`.

Useful URL shortcuts:
- `http://localhost:3000/?table=4#hub` — Table 4 QR Hub
- `http://localhost:3000/?mode=delivery#menu` — Delivery ordering mode
- `http://localhost:3000/#kitchen` — Staff login / KDS
- `http://localhost:3000/#finance` — Manager Finance tab (requires sign-in)

## Deploy

### Option 1: Render (included `render.yaml`)
1. Push this `net-kitchen/` folder to a GitHub repository.
2. On Render, click **New → Blueprint** and select the repo.
3. Render reads `render.yaml`, builds the Docker container, attaches a persistent `/data` disk, and prompts you for `CHEF_PIN`, `WAITER_PIN`, and `MANAGER_PIN`.

### Option 2: Railway
1. Push to GitHub and create a new project from the repo (Dockerfile is detected automatically).
2. Add a **Volume** mounted at `/data`.
3. Set environment variables: `DATA_DIR=/data`, `CHEF_PIN`, `WAITER_PIN`, `MANAGER_PIN`.

### Option 3: Docker / VPS
```bash
docker build -t net-kitchen .
docker run -d \
  --name net-kitchen \
  -p 3000:3000 \
  -v net-kitchen-data:/data \
  -e CHEF_PIN=YOUR_PIN \
  -e WAITER_PIN=YOUR_PIN \
  -e MANAGER_PIN=YOUR_PIN \
  net-kitchen
```

Put Caddy, Nginx, or Cloudflare in front for HTTPS.

## Key API Endpoints

**Public**
- `GET /api/health` — Health check
- `GET /api/bootstrap?orderIds=1048&passCode=NET-1234` — Public menu, config, guest orders, loyalty pass
- `GET /api/events?orderIds=...` — Real-time Server-Sent Events stream
- `POST /api/promos/validate` — Validate promo code
- `POST /api/orders` — Place guest order (server recomputes totals)
- `POST /api/alerts` — Call waiter / request bill
- `POST /api/reservations` / `GET /api/reservations/:code` — Book & look up table reservations
- `POST /api/feedback` — Submit dish rating or suggestion
- `POST /api/loyalty/join` / `GET /api/loyalty/pass/:code` — Create & view loyalty pass

**Auth**
- `POST /api/auth/login` / `POST /api/auth/logout` / `GET /api/auth/me`

**Staff (role-protected)**
- `GET /api/staff/snapshot`
- `POST /api/staff/orders` (POS order — waiter/manager)
- `PATCH /api/staff/orders/:id/status` | `POST .../undo` | `POST .../void` | `PATCH .../payment` | `PATCH .../hold` | `PATCH .../extend` | `PATCH .../check`
- `POST /api/staff/tables/:table/settle`
- `DELETE /api/staff/alerts/:id` | `DELETE /api/staff/alerts`
- `PATCH /api/staff/reservations/:id`
- `POST /api/staff/products` | `PUT/DELETE /api/staff/products/:id` | `PATCH /api/staff/products/:id/toggle`
- `POST /api/staff/inventory` | `PATCH /api/staff/inventory/:id/adjust`
- `POST /api/staff/expenses` | `DELETE /api/staff/expenses/:id`
- `POST /api/staff/promos` | `PATCH /api/staff/promos/:code/toggle` | `DELETE /api/staff/promos/:code`
- `POST /api/staff/ingredients` | `PATCH/DELETE /api/staff/ingredients/:id`
- `POST /api/staff/loyalty/stamp` | `POST .../redeem-reward` | `POST .../redeem-points`
- `PATCH /api/staff/settings` | `PUT /api/staff/settings/staff` | `POST /api/staff/settings/reset`
- `GET /api/staff/finance/export.csv` | `GET /api/staff/export` | `POST /api/staff/import` | `POST /api/staff/reset`
