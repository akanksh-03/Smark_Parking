# Database Migrations Guide

## Source of Truth
- The numbered scripts in `database/migrations/` (`001` → `002` → `003` → `004`) are the **authoritative source of truth** for schema changes.
- `database/schema.sql` is the consolidated fresh-install snapshot generated/validated against these migrations (`npm.cmd run schema:verify`). Always add new schema changes as a numbered migration first and keep `schema.sql` synchronized.

## Minimum Database Version
- **MySQL 8.0.16 or later** is required because `database/schema.sql` and `001_initial_schema.sql` enforce `CHECK` constraints (`hourly_rate > 0`, `end_time > start_time`, `total_amount >= 0`). Older MySQL 5.7 releases parse `CHECK` clauses without enforcing them.

## Safety Rules
- Always back up your existing database before running any migration:
  ```powershell
  mysqldump -u root -p smart_parking_db > smart_parking_backup.sql
  ```
- Migrations are **non-destructive** and **idempotent**: they never drop tables or delete existing users, lots, slots, or bookings.
- Existing legacy rows in `bookings` preserve `NULL` for historical snapshot columns (`hourly_rate_at_booking`, `charged_hours`, `booked_slot_type`) rather than fabricating values.

## Execution Order

### Option A: Fresh Installation
1. Run `database/schema.sql` (includes migrations `001`–`004`).
2. (Optional) Run `database/sample-data.sql` or `npm.cmd run seed`.

### Option B: Upgrading an Existing Database
Run migrations in strict numeric order:
1. `database/migrations/001_initial_schema.sql` (baseline tables, if not already created)
2. `database/migrations/002_upgrade_lifecycle_operator_audit.sql` (booking lifecycle columns, operator permissions, notifications, activity logs)
3. `database/migrations/003_booking_snapshots.sql` (booking snapshot fields: `hourly_rate_at_booking`, `charged_hours`, `booked_slot_type`)
4. `database/migrations/004_rename_driver_to_customer.sql` (converts `driver` role and `driver_id` references cleanly to `customer` and `customer_id` while preserving all existing records)

Or run the idempotent Node.js migration runner (recommended on Windows):
```powershell
npm.cmd run migrate
```

## Archived Files
- `database/archived/project.sql` contains an unrelated `ecommerce_db.products` table found in the original repository and is excluded from Smart Parking setup.
