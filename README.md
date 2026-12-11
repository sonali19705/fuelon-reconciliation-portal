# FuelON Bharat — B2B Order & Payment Reconciliation Portal

An assessment project demonstrating a multi-tenant financial operations portal for fuel-credit customers. It uses sample data only and does not represent a production FuelON product.

## Features

- **Platform Admin:** creates organizations with Customer Admin accounts atomically; views all customer ledgers, status, and totals.
- **Customer Admin:** manages team accounts and individually grants place-order, approve-order, create-invoice, approve-invoice and record-payment permissions.
- **Team Member:** may read their own organization's records and act only within explicitly granted permissions. The API rechecks permissions for every request.
- **Order workflow:** itemized order with timestamp and creator → pending → approved → invoice draft → approved invoice (order becomes Invoiced).
- **Reconciliation:** manual UPI, NEFT, cheque or cash payments; receipt/UTR, date, amount, recorder; exact partial balances and fully settled status.
- **Filters and CSV:** search by order ID, organization, user or line description; filter by organization (platform only), user, date range (IST) and order status. The same filtered data powers the cards, ledger and CSV.
- **WhatsApp notifications:** simulated Cloud API request and webhook receipt on order placement, approval and payment; status and messages visible in notification history. No actual WhatsApp messages are sent.
- **Audit log:** records organization creation, user creation, permission changes, order placement/approval, invoice creation/approval and payment records.

## Architecture

React + Vite single-page UI → Express REST API (JWT, bcrypt) → PostgreSQL.

The project uses direct parameterized SQL through a small database adapter rather than an ORM. This keeps the reconciliation query, transaction boundaries and row locks explicit. It uses embedded PostgreSQL (PGlite) locally without requiring a separate PostgreSQL installation, and standard PostgreSQL via `pg` when `DATABASE_URL` is configured. Express serves the built React application, so a single public web service is sufficient.

### Core data model

```
organizations 1 ── N users
organizations 1 ── N orders 1 ── N order_items
orders        1 ── 0..1 invoices 1 ── N invoice_items
invoices      1 ── N payments
organizations 1 ── N notifications
organizations 1 ── N audit_logs
```

- Monetary amounts are stored as integer paise rather than floating-point rupees.
- One invoice per order; itemized invoice rows snapshot the order items.
- Each payment reference is unique within the organization and payment mode.
- A transaction locks the invoice row before validating the balance and inserting a payment. This prevents concurrent overpayments. The payment and associated audit/notification rows commit together.
- Balance due = approved invoice total − sum of recorded payments. Non-invoiced orders have zero balance due; a draft invoice is not yet a receivable.
- Each JWT identifies the user only (8-hour expiry); current role and permissions are fetched from the database.
- API queries use authenticated organization IDs instead of user-supplied tenant IDs. Platform access is read-only for customer transactions.
- Invalid workflow transitions, duplicate invoice/reference, overpayments, invalid input and cross-tenant writes are rejected. CSV fields are escaped and potential spreadsheet formulas are neutralized.

## Run locally

Requires Node.js 22 or newer and npm. No external database is needed for the local demo.

```bash
npm ci
npm run build
npm start
```

Open **http://localhost:4000**. Run frontend and backend with hot reload using `npm run dev` and open the Vite URL (usually http://localhost:5173). Local sample records persist in `data/fuelon` across restarts. For a fresh demo, stop the server first and move the local data directory aside.

## Demo accounts

All use password `FuelonDemo123!` on the default sample database.

| Role | Email |
|---|---|
| Platform Admin | admin@fuelon.demo |
| Horizon Customer Admin | horizon@fuelon.demo |
| Horizon Team Member | horizon.team@fuelon.demo |
| Meridian Customer Admin | meridian@fuelon.demo |
| Meridian Team Member | meridian.team@fuelon.demo |

Team members initially have permission to place orders only. Demo organizations and transactions are fictitious; never store real customer or banking details in a public demo.

## Deployment (GitHub + hosted Node service + hosted PostgreSQL)

1. Create a GitHub repository (e.g. `fuelon-reconciliation-portal`). Extract this ZIP, enter the project directory, and run:
   ```bash
   git init
   git add .
   git commit -m "Implement multi-tenant reconciliation portal"
   git branch -M main
   git remote add origin https://github.com/YOUR_USERNAME/fuelon-reconciliation-portal.git
   git push -u origin main
   ```
2. Provision a hosted PostgreSQL database (for example Neon), copy its PostgreSQL connection string, and keep it secret.
3. Create a Node.js web service on a hosting provider (for example Render) connected to the GitHub repository.
4. Build command: `npm ci && npm run build`; start command: `npm start`. Configure Node 22+.
5. Set environment variables: `DATABASE_URL` (database URI including required SSL parameters), `JWT_SECRET` (random 32+ characters), `SEED_DEMO=true` (only for this assessment's fictitious data). The host provides `PORT`. Do not commit any credentials or .env files.
6. Deploy. The database tables and demo users initialize automatically if the database is empty. Open the public URL, sign in as each role, and run the demo workflow; verify the same data remains after restart. Include both the real deployed URL and repository URL in the email.
7. For a private production deployment, disable demo seeding, set ADMIN_EMAIL and a strong ADMIN_PASSWORD before first startup, remove demo account autofill from the login page, and implement invitation/password reset flows, login throttling, backups, monitoring, data retention and a genuine WhatsApp integration. Do not reuse the assessment database.

Cloud accounts, public repository and the live service are not created by this ZIP. Deployment needs your account and authorization. Check hosting plan cost before provisioning.

## API catalog

Every endpoint except login needs a bearer token.

| Method & path | Access / purpose |
|---|---|
| POST /api/login | Public login; returns JWT |
| GET /api/me | Current role and permissions |
| GET /api/organizations | All organizations for platform; own for customer roles |
| POST /api/organizations | Platform only; create organization/admin |
| GET /api/users | Users in permitted organization scope |
| GET /api/team | Customer Admin; own team |
| POST /api/team | Customer Admin; create member |
| PATCH /api/team/:id | Customer Admin; update member permissions |
| GET /api/ledger | Tenant-scoped reconciliation & filters |
| GET /api/ledger.csv | Same filtered ledger as CSV |
| GET /api/orders/:id | Scoped order detail, items, invoice, payments |
| POST /api/orders | Place-order permission |
| POST /api/orders/:id/approve | Approve-order permission |
| POST /api/orders/:id/invoice | Create-invoice permission |
| POST /api/invoices/:id/approve | Approve-invoice permission |
| POST /api/invoices/:id/payments | Record-payment permission |
| GET /api/notifications | Tenant-scoped notification log |
| GET /api/audit | Tenant-scoped activity log |

Example order request:
```json
{"items":[{"description":"Diesel allocation","quantity":10,"unitPrice":"100.00"},{"description":"Service charge","quantity":1,"unitPrice":"100.00"}]}
```
Example payment:
```json
{"mode":"UPI","reference":"DEMO-UTR-001","amount":"600.00","date":"2026-12-11"}
```

## Tests

```bash
npm test
```

Uses an isolated embedded PostgreSQL database. Tests cover failed authentication, tenant isolation, platform organization creation, team permissions, exact amounts, status transitions, invoice snapshots, duplicate payment references, partial payments, concurrent overpayments, CSV/filter scope and audit/notification records.

Browser workflow script (after building the frontend): `node tests/browser-demo.mjs`. It requires compatible Chromium; optionally set CHROMIUM_PATH to a local executable. It creates temporary screenshot frames and a sample CSV, using a separate in-memory database.

## Repository structure

```
server/
  index.js       # server startup, database and seed
  db.js          # database adapter, schema, demo data
  app.js         # auth, validation, scoped REST endpoints
  whatsapp.js    # Cloud API request and webhook simulator
src/
  main.jsx       # login, dashboard, workflow forms and dialogs
  style.css      # responsive portal styling
tests/
  api.test.js    # automated integration tests
  browser-demo.mjs # browser walkthrough / demo capture
```

## Limitations / design choices

No payment gateway or true WhatsApp transmission: both are outside scope (the brief explicitly permits a simulator). For ease of demonstration, invoice totals do not include separate taxes or invoice numbering conventions. Demo accounts have shared passwords and are not intended for production. Audit and notification views show the latest 200 entries. Production-grade rate limiting, account recovery, pagination, async retryable notification delivery, and separate database migrations are future work. Deployment to a hosted PostgreSQL provider still needs an actual hosting account and credentials.
