# NET Kitchen — Project Audit

**Repository:** `jack21-en/Net-Kichen`  
**Branch:** `feat/saas-foundation`  
**Starting Artifact:** `net-kitchen.zip` (23 files, ~1.6 MB uncompressed; kept archived in repo root)  
**Runtime Verified:** Node.js `v22.23.5` (zero external npm dependencies; built-in `node:http`, `node:sqlite`, `node:crypto`)

---

## 1. Existing Inventory

| Path | Size | Purpose |
|------|------|---------|
| `package.json` | 331 B | Zero-dep ESM package (`npm start`, `npm run dev`) |
| `server/index.js` | ~29.7 KB (745 lines) | HTTP server, static file server, SSE real-time hub, public/auth/staff API routes |
| `server/db.js` | ~82.3 KB (1,851 lines) | SQLite schema (`node:sqlite`), demo seed data, pricing/promo/inventory/loyalty/finance logic |
| `server/auth.js` | ~3.3 KB (112 lines) | `scrypt` PIN hashing, `HttpOnly` session cookies, bearer tokens, in-memory login limiter |
| `server/uploads.js` | ~3.0 KB (82 lines) | Safe MIME + magic-byte image validation (max 5 MB) and path-traversal protection |
| `public/index.html` | ~380 KB (6,363 lines) | Single-file SPA with warm-light Ethiopian hospitality design system (`en` + `am`) |
| `public/assets/*.jpg` | 11 images | Extracted dish, hero, latte, smoothie, pizza, and burger assets |
| `Dockerfile`, `render.yaml`, `.env.example` | — | Production container and Render Blueprint deployment configs |

---

## 2. Working Features Preserved

All existing single-restaurant functionality remains intact at `/` and existing `/api/*` endpoints:

- **Design system & localization:** Warm-light hospitality palette (`#e8590c` ember, `#12633f` forest, `#faf7f2` cream), `Instrument Sans` / `Newsreader` / `Noto Sans Ethiopic` / `Noto Serif Ethiopic`, English & Amharic switching, Tsom/fasting filters, hero themes.
- **QR Hub & Public Ordering:** Dine-in / Takeaway / Delivery modes, dish customization (size, spice, oil, ingredient removals, allergies), promo validation, server-side total/tax/fee recalculation, Telebirr/CBE Birr screenshot upload, Cash/Card options.
- **Real-time Updates:** Server-Sent Events (`/api/events`) with heartbeat and role/order scoping.
- **Kitchen Display (KDS):** `food` and `bar` station split, `holdFood`, prep-time extension, item checklist, undo.
- **POS & Tables:** Manual counter order entry, table settlement, Telebirr/CBE Birr payment verification/rejection, waiter/bill alerts.
- **Operations:** Recipe-based pantry inventory deduction & undo, expenses, audit log, reservations, customer feedback, loyalty passes/points/stamps, CSV export, JSON backup/restore.

---

## 3. Security & Architecture Gaps vs. Blueprint

| Severity | Finding | Current State | Remediation |
|----------|---------|---------------|-------------|
| **Critical** | Single-tenant data model | One SQLite DB for one restaurant; no `restaurant_id` or `branch_id` | Multi-tenant PostgreSQL schema (`supabase/migrations/`) with strict RLS + tenant-scoped SaaS layer |
| **Critical** | Predictable QR & order lookup | `?table=4`, `GET /api/bootstrap?orderIds=1048`, `GET /api/events?orderIds=...` allow guessing other customers' orders | Cryptographically random `qr_token` per table, opaque `session_token` per table session, and unguessable `tracking_token` per order |
| **High** | Shared role PINs only | `chef`/`waiter`/`manager` share 1 PIN each; no individual accounts, no `cashier` or `inventory_manager`, no email verification | Individual email+password accounts (`scrypt` locally, Supabase Auth in production) with RBAC + branch-level permissions |
| **High** | No Super Admin or onboarding | Anyone with the URL sees the demo restaurant; no manual approval workflow | Dedicated Super Admin console (`/super-admin`), registration/email verification/application review/rejection+resubmission (`/register`) |
| **High** | No SaaS billing or plan enforcement | No subscription plans, invoices, grace periods, or suspension checks | `subscription_plans`, `subscriptions`, `subscription_invoices`, monthly/annual billing & plan limits |
| **Medium** | No payment gateway webhooks | Telebirr/CBE Birr rely on manual TxID + screenshot check | Provider-agnostic payment adapter (`server/payments/`) with signed webhook verification & idempotency ledger (Chapa, Telebirr, ArifPay ready) |
| **Medium** | Counter-based loyalty & stock | No immutable transaction ledger for loyalty stamps or stock movements | `loyalty_transactions` and `stock_movements` ledgers preventing duplicates & enabling refund reversals |
| **Medium** | In-memory rate limiter | `createLoginLimiter` resets on restart and is single-process | Use Redis/Supabase Edge/DB-backed rate limiting in multi-instance production |
| **Low** | Single 6,363-line HTML file | Harder to split customer/POS/KDS/admin bundles | Keep intact for zero-regression preservation; add modular SaaS portals (`/super-admin`, `/register`, `/owner`) alongside it and incrementally decompose |

---

## 4. Open Decisions (Blueprint Section 26 — Not Hardcoded as Final)

The following items remain **explicitly configurable / unfinalized** pending owner sign-off:

1. Exact subscription plan names, pricing (ETB/USD), and feature/branch limits.
2. Trial duration and grace period length.
3. Final payment provider selection among **Chapa**, **Telebirr**, and **ArifPay** (plus API credentials & settlement terms).
4. Platform commission or per-transaction fees (if any).
5. Loyalty defaults (10 stamps for a reward is seeded as an editable default suggestion).
6. Whether diners can **split** or **combine** table bills.
7. Email/SMS/WhatsApp notification providers.
8. Restaurant subdomain vs. custom domain policy.
9. Inventory inter-branch transfer approval rules.
