# Smart Parking Management System

A full-stack, role-based Smart Parking Management System built with **Node.js**, **Express 5**, **MySQL 8.0.16+**, and **Bootstrap 5**. It supports **Customers**, **Lot Operators**, and **Administrators** with live database availability, transactional double-booking prevention, historical booking snapshots, strict booking lifecycle transitions, analytics dashboards, notifications, audit logs, and CSV exports.

---

## 1. Key Features

### Authentication & Security
- Customer self-registration with password strength enforcement (8–72 UTF-8 bytes, uppercase, lowercase, digit) and `bcryptjs` hashing (12 rounds).
- Role-based login redirects (`customer` → `/dashboard.html`, `operator` → `/operator-dashboard.html`, `admin` → `/admin-dashboard.html`).
- `express-session` with MySQL persistent storage (`express-mysql-session`), `httpOnly` + `sameSite: "lax"` cookies, `secure` cookies enabled automatically in `NODE_ENV=production` (with `trust proxy`), session regeneration on login, and immediate session revocation when an account is deactivated.
- Strict Content Security Policy via `helmet` (`script-src 'self'`, `style-src 'self' https://cdn.jsdelivr.net`, zero `'unsafe-inline'`, zero inline scripts or HTML `style=` attributes).
- Synchronizer-token CSRF protection (`X-CSRF-Token` + same-origin check), `express-rate-limit`, parameterized MySQL queries, and centralized error handling.
- Health & readiness endpoints: `GET /health` (database connectivity) and `GET /ready` (verifies all required tables and numbered migrations).
- Graceful `SIGINT`/`SIGTERM` shutdown closing the HTTP server, MySQL session store, and connection pool cleanly.

### Customer Module
- **Dashboard (`dashboard.html`)**: Live database counts (active lots, spaces open right now, upcoming & completed bookings), upcoming/recent bookings, notifications panel, profile/password management, and lot discovery with search, vehicle-type-specific capacity/availability counts, max price filter, and sorting.
- **Reservation Wizard (`booking.html`)**: Same-day, overnight, and multi-day availability lookup against MySQL bookings, slot selection (`car`, `bike`, `ev`), server-side hourly billing (rounded up per started hour, min. 1 hour), transactional `FOR UPDATE` double-booking lock, snapshot capture (`hourly_rate_at_booking`, `charged_hours`, `booked_slot_type`), and reservation receipt.
- **My Bookings (`my-bookings.html`)**: Server-backed search, status/timeframe/date-range filters, sorting, pagination, full receipt view (showing historical rate/hours snapshot or `"Not recorded (legacy booking)"` for pre-snapshot rows), and cancellation of eligible future `confirmed` bookings.

### Operator Module (`operator-dashboard.html`)
- Strictly scoped to parking lots assigned to the operator (`parking_lots.operator_id`), returning `403` on cross-operator IDOR attempts.
- Live occupancy stats, slot management gated by Admin's `operator_can_manage_slots` flag, and slot deactivation protection against active bookings.
- Booking operations: Check In (opens 30 min prior to start), Complete (explicit confirmation modal required for early checkout before scheduled end time), Mark No-Show (enforces 15-minute grace period after start), and Cancel (blocked after check-in).
- Date-range utilization reports and CSV export.

### Admin Module (`admin-dashboard.html`)
- Real KPIs clearly distinguishing **Completed Booking Value** and **Confirmed Booking Value** (no payment gateway is integrated or simulated).
- Date-range analytics (`daily`/`weekly`/`monthly` trends, booking status distribution, vehicle-type distribution using `COALESCE(booked_slot_type, slot_type)`, lot utilization) + CSV export.
- Parking lot CRUD, operator assignment, operator slot-permission toggle, slot management (including inactive lots & safe deletion guard), user/operator creation & role promotion/demotion, booking overrides with early-checkout confirmation, and an **Audit Log** viewer.

---

## 2. Technology Stack

- **Backend:** Node.js, Express `^5.3.0`, `express-session`, `express-mysql-session`, `helmet`, `express-rate-limit`, `bcryptjs`, `dotenv`
- **Database:** **MySQL 8.0.16+** (`mysql2` `^3.24.6` promise pool; minimum version required for enforced `CHECK` constraints)
- **Frontend:** HTML5, shared CSS (`public/css/app.css`), Bootstrap `5.3.3`, vanilla ES6+ JavaScript, pure-SVG charts
- **Testing:** Node.js built-in test runner (`node:test`), `supertest`

---

## 3. Timezone & Booking Lifecycle Policy

- **Timezone Policy:** All date/time parsing, MySQL connection session timezones (`SET time_zone = '+05:30'` executed on every newly opened pooled connection), availability windows, booking timestamps, and report date defaults operate consistently in **`Asia/Kolkata` (`+05:30`)** by default, independent of host OS or MySQL server global timezone.
  - To change timezone, set **both** `APP_TIMEZONE` (a fixed-offset IANA zone) and `DB_TIMEZONE_OFFSET` (matching `±HH:MM` offset) to aligned values—for example, `APP_TIMEZONE=UTC` with `DB_TIMEZONE_OFFSET=+00:00`. Startup and `/ready` fail loudly if `APP_TIMEZONE` and `DB_TIMEZONE_OFFSET` conflict, if a DST timezone is configured, or if MySQL's actual `@@session.time_zone` does not match `DB_TIMEZONE_OFFSET`.
  - Report endpoints reject invalid (`YYYY-MM-DD`) or reversed (`dateFrom > dateTo`) date ranges with `400 Bad Request`.
- **Booking Lifecycle:**
  - `confirmed` → `cancelled`: Allowed for customers before `start_time`; allowed for operators/admins **only before check-in**. Once `checked_in_at` is recorded, cancellation is blocked.
  - `confirmed` → `completed`: Allowed once `start_time` has arrived. Completing before `end_time` requires explicit boolean `early_checkout: true` (confirmed via modal in the UI).
  - `confirmed` → `no_show`: Allowed only when not checked in and at least **15 minutes** have elapsed after `start_time`.
  - Terminal states (`cancelled`, `completed`, `no_show`) never occupy slots and cannot transition further.

---

## 4. Prerequisites, Installation & Database Setup (Windows PowerShell)

1. **Prerequisites:** Node.js 18+ (tested with `v24.21.0`) and MySQL `8.0.16+`.
2. **Install dependencies:**
   ```powershell
   npm.cmd install
   ```
3. **Configure environment:**
   Copy `.env.example` to `.env`, set your MySQL credentials (`DB_HOST`, `DB_USER`, `DB_PASSWORD`, `DB_NAME`), and set a strong `SESSION_SECRET` (at least 32 characters).
4. **Verify database connection:**
   ```powershell
   node test-db.js
   ```
5. **Back up your database (required before running migrations on an existing DB):**

   #### Option A: Windows PowerShell (`mysqldump.exe` & `mysql.exe`)
   On Windows, `mysql.exe` and `mysqldump.exe` are often not added to `PATH` automatically. Locate them under `Program Files` (typically `C:\Program Files\MySQL\MySQL Server 8.0\bin\` or `8.4\bin\`):
   ```powershell
   Get-ChildItem "C:\Program Files\MySQL" -Recurse -Include mysql.exe,mysqldump.exe -ErrorAction SilentlyContinue | Select-Object FullName
   ```
   *(If you use XAMPP or Laragon, check `C:\xampp\mysql\bin\` or `C:\laragon\bin\mysql\...\bin\`.)*

   Run `mysqldump.exe` using its full path (or add that `bin` directory to your Windows `PATH` and open a new terminal):
   ```powershell
   & "C:\Program Files\MySQL\MySQL Server 8.0\bin\mysqldump.exe" -u root -p smart_parking_db > smart_parking_backup.sql
   ```

   #### Option B: MySQL Workbench (GUI Alternative)
   1. Open **MySQL Workbench** and connect to your local MySQL server.
   2. Select **Server** → **Data Export** from the top menu.
   3. Check **smart_parking_db** and make sure all tables are selected.
   4. Choose **Export to Self-Contained File** (e.g., `smart_parking_backup.sql`) with **Dump Structure and Data** selected.
   5. Click **Start Export** and verify the backup file is non-empty before proceeding.

6. **Apply schema or safe migrations:**
   - Fresh install: run [database/schema.sql](database/schema.sql) in MySQL Workbench or via `mysql.exe`:
     ```powershell
     Get-Content database\schema.sql -Raw | & "C:\Program Files\MySQL\MySQL Server 8.0\bin\mysql.exe" -u root -p
     ```
   - Existing database upgrade (**only after confirming your backup exists and `node test-db.js` connects cleanly**):
     ```powershell
     npm.cmd run migrate
     ```
     See [database/migrations/README.md](database/migrations/README.md) for backup and SQL migration order (`001` → `002` → `003` → `004`).

7. **Seed accounts (safe mode):**
   - Outside `NODE_ENV=development`, `seed.js` requires explicit strong passwords in `SEED_ADMIN_PASSWORD`, `SEED_OPERATOR_PASSWORD`, and `SEED_CUSTOMER_PASSWORD`, rejects known demo passwords, and refuses to modify existing users with mismatched roles or inactive status.
   ```powershell
   $env:SEED_ADMIN_PASSWORD = "StrongAdminPassword1!"
   $env:SEED_OPERATOR_PASSWORD = "StrongOperatorPassword1!"
   $env:SEED_CUSTOMER_PASSWORD = "StrongCustomerPassword1!"
   npm.cmd run seed
   ```
   *(Or in local development only: `$env:NODE_ENV="development"; $env:ALLOW_DEV_DEMO_PASSWORDS="true"; npm.cmd run seed`.)*

---

## 5. Production Configuration Notes

- Set `NODE_ENV=production` and run behind an HTTPS reverse proxy (Nginx, Caddy, cloud load balancer).
- With `NODE_ENV=production` (or `COOKIE_SECURE=true`), session cookies are marked `Secure` and `trust proxy` is enabled automatically.
- Ensure `SESSION_SECRET` is a unique 64-character random hex string and `SESSION_STORE` uses the default MySQL store (`express-mysql-session`).

---

## 6. Running the Application, Tests & Distribution Packaging

### Start the Server
```powershell
npm.cmd start
```
Open `http://localhost:3000`. Health & readiness probes: `GET /health`, `GET /ready`.
Notice that Express listening on port 3000 logs MySQL connectivity diagnostics separately (`[DB READY]` vs `[DB ERROR]` / `[DB WARN]`).

### Unit & Mocked API Integration Tests
```powershell
npm.cmd test
```

### Dedicated Disposable MySQL Integration Tests
Configure a **separate, disposable** test database ending in `_test` in `TEST_DB_NAME` (must differ from `DB_NAME` and must never be `smart_parking_db`) AND explicitly authorize resetting it with `CONFIRM_TEST_DB_RESET=true`:
```powershell
$env:TEST_DB_NAME = "smart_parking_test"
$env:CONFIRM_TEST_DB_RESET = "true"
npm.cmd run test:db
```

### Creating a Clean Distribution Archive (Excluding `.env`, `.git`, Backups & `node_modules`)
Never include `.env`, `.git/`, or `*backup*.sql` files in shared ZIPs. Use the included PowerShell packaging script:
```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\create-release-zip.ps1
```
