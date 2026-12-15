require("dotenv").config();
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const assert = require("node:assert/strict");
const mysql = require("mysql2/promise");
const request = require("supertest");
const bcrypt = require("bcryptjs");

const { createApp } = require("../src/app");
const { runMigrations } = require("../database/migrate");
const { assertSafeTestDbConfig, cleanupTestResources } = require("./helpers/testDbGuard");

function futureIstInput(hoursFromNow) {
    const target = new Date(Date.now() + hoursFromNow * 3600000);
    const parts = {};
    for (const p of new Intl.DateTimeFormat("en-CA", {
        timeZone: "Asia/Kolkata",
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23"
    }).formatToParts(target)) {
        if (p.type !== "literal") parts[p.type] = p.value;
    }
    return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}`;
}

test("Dedicated MySQL test database integration suite (migrations, constraints, concurrency, snapshots)", async (t) => {
    const guard = assertSafeTestDbConfig(process.env);
    if (!guard.ok) {
        t.skip(`Skipping live MySQL integration test: ${guard.reason}`);
        return;
    }
    const { testDbName, devDbName } = guard;

    const host = process.env.TEST_DB_HOST || process.env.DB_HOST || "localhost";
    const user = process.env.TEST_DB_USER || process.env.DB_USER || "root";
    const password = process.env.TEST_DB_PASSWORD !== undefined ? process.env.TEST_DB_PASSWORD : process.env.DB_PASSWORD;
    const port = Number(process.env.TEST_DB_PORT || process.env.DB_PORT || 3306);

    let bootstrapConn;
    try {
        bootstrapConn = await mysql.createConnection({
            host,
            user,
            password,
            port,
            multipleStatements: true
        });
    } catch (err) {
        t.skip(`Skipping live MySQL integration test: cannot connect to MySQL (${err.message}).`);
        return;
    }

    let pool;
    try {
        // Double-check safeguard immediately before DROP DATABASE
        if (
            !testDbName ||
            testDbName.toLowerCase() === devDbName.toLowerCase() ||
            !/^[A-Za-z0-9_]+_test$/i.test(testDbName) ||
            process.env.CONFIRM_TEST_DB_RESET !== "true"
        ) {
            throw new Error(`Refusing destructive reset on unsafe target database '${testDbName}'.`);
        }

        // Recreate ONLY the isolated disposable test database
        await bootstrapConn.query(`DROP DATABASE IF EXISTS \`${testDbName}\``);
        await bootstrapConn.query(`CREATE DATABASE \`${testDbName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`);

        // Load baseline 001 tables into testDbName without touching smart_parking_db
        const baselineSql = fs
            .readFileSync(path.join(__dirname, "../database/migrations/001_initial_schema.sql"), "utf8")
            .replace(/CREATE DATABASE IF NOT EXISTS smart_parking_db[^;]*;/i, "")
            .replace(/USE smart_parking_db;/i, `USE \`${testDbName}\`;`);
        await bootstrapConn.query(baselineSql);
        await bootstrapConn.end();
        bootstrapConn = null;

        const expectedDbOffset = (process.env.DB_TIMEZONE_OFFSET || "+05:30").trim();
        pool = mysql.createPool({
            host,
            user,
            password,
            database: testDbName,
            port,
            waitForConnections: true,
            connectionLimit: 10,
            decimalNumbers: true,
            charset: "utf8mb4",
            timezone: expectedDbOffset
        });

        // Match src/config/db.js: initialize MySQL server-side session time_zone on every pooled connection
        pool.on("connection", (connection) => {
            connection.query("SET time_zone = ?", [expectedDbOffset], (err) => {
                if (err) {
                    console.error("Failed to set test MySQL session time_zone:", err.message);
                }
            });
        });

        // Verify test pool session timezone directly before running migrations/readiness checks
        const [[tzMeta]] = await pool.query("SELECT @@session.time_zone AS session_time_zone");
        assert.equal(
            tzMeta.session_time_zone,
            expectedDbOffset,
            `Test pool session time_zone must equal '${expectedDbOffset}'`
        );

        // Verify migrations run cleanly and are idempotent
        await runMigrations(pool, { closePool: false });
        await runMigrations(pool, { closePool: false });

        // 1. Verify tables & snapshot columns
        const [tables] = await pool.query(
            "SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = ?",
            [testDbName]
        );
        const tableSet = new Set(tables.map((r) => r.TABLE_NAME));
        for (const name of ["users", "parking_lots", "parking_slots", "bookings", "notifications", "activity_logs", "schema_migrations"]) {
            assert.ok(tableSet.has(name), `Missing table ${name}`);
        }

        const [bookingCols] = await pool.query(
            "SELECT COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = 'bookings'",
            [testDbName]
        );
        const colSet = new Set(bookingCols.map((c) => c.COLUMN_NAME));
        for (const col of ["hourly_rate_at_booking", "charged_hours", "booked_slot_type", "checked_in_at", "completed_at", "cancelled_at"]) {
            assert.ok(colSet.has(col), `Missing bookings column ${col}`);
        }

        // 2. Verify CHECK, UNIQUE, and FK constraints
        await assert.rejects(
            () => pool.execute(
                "INSERT INTO parking_lots (name, address, city, hourly_rate) VALUES ('Bad', 'Addr', 'City', 0)"
            ),
            /chk_parking_lot_rate|check constraint/i
        );

        const adminHash = await bcrypt.hash("AdminTestPass1!", 4);
        const opHash = await bcrypt.hash("OpTestPass1!", 4);
        await pool.execute(
            "INSERT INTO users (full_name, email, password_hash, role) VALUES ('Admin', 'adm@test.db', ?, 'admin'), ('Op', 'op@test.db', ?, 'operator')",
            [adminHash, opHash]
        );

        // Unique email constraint
        await assert.rejects(
            () => pool.execute("INSERT INTO users (full_name, email, password_hash) VALUES ('Dup', 'adm@test.db', ?)", [adminHash]),
            /ER_DUP_ENTRY|Duplicate/i
        );

        const app = createApp({ db: pool, enableRateLimit: false });

        // Check /ready endpoint against real migrated MySQL schema & verified session timezone
        const readyRes = await request(app).get("/ready").expect(200);
        assert.equal(readyRes.body.status, "ready");
        assert.equal(readyRes.body.sessionTimeZone, expectedDbOffset);
        assert.deepEqual(readyRes.body.appliedMigrations, ["001", "002", "003"]);

        // Login admin & operator, register two drivers
        const adminAgent = request.agent(app);
        const adminCsrf = (await adminAgent.get("/api/auth/csrf-token")).body.data.csrfToken;
        const adminLogin = await adminAgent.post("/api/auth/login").set("X-CSRF-Token", adminCsrf).send({ email: "adm@test.db", password: "AdminTestPass1!" }).expect(200);
        const aTok = adminLogin.body.data.csrfToken;

        const opAgent = request.agent(app);
        const opCsrf = (await opAgent.get("/api/auth/csrf-token")).body.data.csrfToken;
        const opLogin = await opAgent.post("/api/auth/login").set("X-CSRF-Token", opCsrf).send({ email: "op@test.db", password: "OpTestPass1!" }).expect(200);
        const oTok = opLogin.body.data.csrfToken;
        const opId = opLogin.body.data.user.user_id;

        await request(app).post("/api/auth/register").send({ full_name: "D1", email: "d1@test.db", password: "DriverPass1" }).expect(201);
        await request(app).post("/api/auth/register").send({ full_name: "D2", email: "d2@test.db", password: "DriverPass1" }).expect(201);

        const d1Agent = request.agent(app);
        const d1Tok = (await d1Agent.post("/api/auth/login").send({ email: "d1@test.db", password: "DriverPass1" }).expect(200)).body.data.csrfToken;
        const d2Agent = request.agent(app);
        const d2Tok = (await d2Agent.post("/api/auth/login").send({ email: "d2@test.db", password: "DriverPass1" }).expect(200)).body.data.csrfToken;

        // Create lot + slot
        const lotId = (await adminAgent.post("/api/admin/parking-lots").set("X-CSRF-Token", aTok).send({
            name: "Live DB Lot", address: "MG Rd", city: "Hubballi", hourly_rate: 50, operator_id: opId
        }).expect(201)).body.data.lot_id;
        const slotId = (await adminAgent.post(`/api/admin/parking-lots/${lotId}/slots`).set("X-CSRF-Token", aTok).send({
            slot_number: "S01", slot_type: "car"
        }).expect(201)).body.data.slot_id;

        // 3. Concurrent booking test via FOR UPDATE transaction
        const sTime = futureIstInput(2);
        const eTime = futureIstInput(4);
        const [r1, r2] = await Promise.all([
            d1Agent.post("/api/bookings").set("X-CSRF-Token", d1Tok).send({ slot_id: slotId, vehicle_number: "KA25AA1111", start_time: sTime, end_time: eTime }),
            d2Agent.post("/api/bookings").set("X-CSRF-Token", d2Tok).send({ slot_id: slotId, vehicle_number: "KA25BB2222", start_time: sTime, end_time: eTime })
        ]);

        const statuses = [r1.status, r2.status].sort();
        assert.deepEqual(statuses, [201, 409]);

        const winningRes = r1.status === 201 ? r1 : r2;
        const winningBookingId = winningRes.body.data.booking_id;

        // Cannot delete slot with booking history (FK protection + guard)
        await adminAgent.delete(`/api/admin/slots/${slotId}`).set("X-CSRF-Token", aTok).expect(409);

        // Snapshot preservation after modifying lot rate & slot type
        await adminAgent.patch(`/api/admin/parking-lots/${lotId}`).set("X-CSRF-Token", aTok).send({ hourly_rate: 99 }).expect(200);
        await adminAgent.patch(`/api/admin/slots/${slotId}`).set("X-CSRF-Token", aTok).send({ slot_type: "ev" }).expect(200);

        const winnerAgent = r1.status === 201 ? d1Agent : d2Agent;
        const detail = await winnerAgent.get(`/api/bookings/${winningBookingId}`).expect(200);
        assert.equal(detail.body.data.hourly_rate_at_booking, 50);
        assert.equal(detail.body.data.booked_slot_type, "car");
        assert.equal(detail.body.data.charged_hours, 2);

        // Cancel and verify availability released
        const winnerTok = r1.status === 201 ? d1Tok : d2Tok;
        await winnerAgent.patch(`/api/bookings/${winningBookingId}/cancel`).set("X-CSRF-Token", winnerTok).expect(200);

        const avail = await d2Agent.get(`/api/parking-lots/${lotId}/availability?start=${encodeURIComponent(sTime)}&end=${encodeURIComponent(eTime)}`).expect(200);
        assert.equal(avail.body.data.slots[0].is_available, true);

        // Operator report query compatibility against real MySQL
        await opAgent.get("/api/operator/reports").expect(200);
        await adminAgent.get("/api/admin/reports").expect(200);
    } finally {
        const cleanupErrors = await cleanupTestResources({ bootstrapConn, pool, testDbName });
        if (cleanupErrors.length > 0) {
            console.error("Test database cleanup warnings:", cleanupErrors.join(" | "));
        }
    }
});
