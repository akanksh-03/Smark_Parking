const test = require("node:test");
const assert = require("node:assert/strict");
const request = require("supertest");
const bcrypt = require("bcryptjs");

const { createApp } = require("../src/app");
const { createMockDb } = require("./helpers/mockDb");
const { getDateTimePartsInTimezone, formatSqlDateTime } = require("../src/utils/validators");

function futureInput(hoursFromNow) {
    const p = getDateTimePartsInTimezone(new Date(Date.now() + hoursFromNow * 3600000), "Asia/Kolkata");
    return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`;
}

async function setupSeededApp() {
    const db = createMockDb();
    const adminHash = await bcrypt.hash("AdminPass1", 4);
    const op1Hash = await bcrypt.hash("OperatorPass1", 4);
    const op2Hash = await bcrypt.hash("OperatorPass2", 4);

    db.state.users.push(
        {
            user_id: db.state.seq.users++,
            full_name: "Admin One",
            email: "admin@test.local",
            password_hash: adminHash,
            phone: "9000000001",
            role: "admin",
            is_active: true,
            created_at: "2026-12-01 00:00:00"
        },
        {
            user_id: db.state.seq.users++,
            full_name: "Operator One",
            email: "op1@test.local",
            password_hash: op1Hash,
            phone: "9000000002",
            role: "operator",
            is_active: true,
            created_at: "2026-12-01 00:00:00"
        },
        {
            user_id: db.state.seq.users++,
            full_name: "Operator Two",
            email: "op2@test.local",
            password_hash: op2Hash,
            phone: "9000000003",
            role: "operator",
            is_active: true,
            created_at: "2026-12-01 00:00:00"
        }
    );

    const app = createApp({ db, enableRateLimit: false });
    return { app, db };
}

async function loginAgent(app, email, password) {
    const agent = request.agent(app);
    const csrfRes = await agent.get("/api/auth/csrf-token").expect(200);
    const loginRes = await agent
        .post("/api/auth/login")
        .set("X-CSRF-Token", csrfRes.body.data.csrfToken)
        .send({ email, password })
        .expect(200);
    return {
        agent,
        csrfToken: loginRes.body.data.csrfToken,
        user: loginRes.body.data.user
    };
}

test("Authentication, RBAC, CSRF, and deactivated session revocation", async () => {
    const { app, db } = await setupSeededApp();

    // Unauthenticated access blocked
    await request(app).get("/api/bookings/my").expect(401);
    await request(app).get("/api/admin/stats").expect(401);
    await request(app).get("/api/operator/stats").expect(401);

    // Public registration creates driver only (even if role='admin' passed)
    const regRes = await request(app)
        .post("/api/auth/register")
        .send({
            full_name: "Driver One",
            email: "driver1@test.local",
            phone: "9876543210",
            password: "DriverPass1",
            role: "admin"
        })
        .expect(201);
    assert.equal(regRes.body.success, true);

    const driverInDb = db.state.users.find((u) => u.email === "driver1@test.local");
    assert.equal(driverInDb.role, "driver");

    // Duplicate email rejected
    await request(app)
        .post("/api/auth/register")
        .send({
            full_name: "Driver Dup",
            email: "driver1@test.local",
            password: "DriverPass1"
        })
        .expect(409);

    // Invalid login rejected
    await request(app)
        .post("/api/auth/login")
        .send({ email: "driver1@test.local", password: "WrongPassword1" })
        .expect(401);

    // Driver login succeeds & CSRF required on mutations
    const driver = await loginAgent(app, "driver1@test.local", "DriverPass1");
    assert.equal(driver.user.role, "driver");

    // Missing CSRF token blocked
    await driver.agent.patch("/api/auth/profile").send({ full_name: "Hacker" }).expect(403);

    // Driver cannot access Admin or Operator endpoints
    await driver.agent.get("/api/admin/stats").expect(403);
    await driver.agent.get("/api/operator/stats").expect(403);

    // Admin deactivates driver -> driver's existing session is immediately invalidated
    const admin = await loginAgent(app, "admin@test.local", "AdminPass1");
    await admin.agent
        .patch(`/api/admin/users/${driver.user.user_id}/status`)
        .set("X-CSRF-Token", admin.csrfToken)
        .send({ is_active: false })
        .expect(200);

    await driver.agent.get("/api/auth/me").expect(401);

    // Admin cannot deactivate self
    await admin.agent
        .patch(`/api/admin/users/${admin.user.user_id}/status`)
        .set("X-CSRF-Token", admin.csrfToken)
        .send({ is_active: false })
        .expect(409);

    // Logout clears session
    await admin.agent
        .post("/api/auth/logout")
        .set("X-CSRF-Token", admin.csrfToken)
        .expect(200);
    await admin.agent.get("/api/auth/me").expect(401);
});

test("End-to-end Admin, Operator (IDOR-safe), and Driver booking & lifecycle flow", async () => {
    const { app, db } = await setupSeededApp();

    // Register two drivers
    await request(app)
        .post("/api/auth/register")
        .send({ full_name: "Driver A", email: "driverA@test.local", password: "DriverPass1" })
        .expect(201);
    await request(app)
        .post("/api/auth/register")
        .send({ full_name: "Driver B", email: "driverB@test.local", password: "DriverPass1" })
        .expect(201);

    const admin = await loginAgent(app, "admin@test.local", "AdminPass1");
    const op1 = await loginAgent(app, "op1@test.local", "OperatorPass1");
    const op2 = await loginAgent(app, "op2@test.local", "OperatorPass2");
    const driverA = await loginAgent(app, "driverA@test.local", "DriverPass1");
    const driverB = await loginAgent(app, "driverB@test.local", "DriverPass1");

    // 1. Admin creates lot assigned to Operator One
    const lotRes = await admin.agent
        .post("/api/admin/parking-lots")
        .set("X-CSRF-Token", admin.csrfToken)
        .send({
            name: "Central Plaza",
            address: "100 Main St",
            city: "Hubballi",
            description: "Covered parking",
            hourly_rate: 50,
            operator_id: op1.user.user_id,
            operator_can_manage_slots: true
        })
        .expect(201);
    const lotId = lotRes.body.data.lot_id;

    // 2. Admin adds a slot & Operator 1 adds a slot; Operator 2 is denied (IDOR check)
    const slot1Res = await admin.agent
        .post(`/api/admin/parking-lots/${lotId}/slots`)
        .set("X-CSRF-Token", admin.csrfToken)
        .send({ slot_number: "A01", slot_type: "car" })
        .expect(201);
    const slot1Id = slot1Res.body.data.slot_id;

    // Duplicate slot rejected
    await admin.agent
        .post(`/api/admin/parking-lots/${lotId}/slots`)
        .set("X-CSRF-Token", admin.csrfToken)
        .send({ slot_number: "a01", slot_type: "car" })
        .expect(409);

    const slot2Res = await op1.agent
        .post(`/api/operator/parking-lots/${lotId}/slots`)
        .set("X-CSRF-Token", op1.csrfToken)
        .send({ slot_number: "E01", slot_type: "ev" })
        .expect(201);
    const slot2Id = slot2Res.body.data.slot_id;

    // Operator 2 cannot view or modify Operator 1's lot
    await op2.agent.get(`/api/operator/parking-lots/${lotId}/slots`).expect(403);
    await op2.agent
        .post(`/api/operator/parking-lots/${lotId}/slots`)
        .set("X-CSRF-Token", op2.csrfToken)
        .send({ slot_number: "HACK1", slot_type: "car" })
        .expect(403);

    // 3. Driver A checks availability and books slot1 for 2.5 hours (billed 3 hrs = INR 150)
    const start1 = futureInput(2);
    const end1 = futureInput(4.5);

    const availRes = await driverA.agent
        .get(`/api/parking-lots/${lotId}/availability?start=${encodeURIComponent(start1)}&end=${encodeURIComponent(end1)}`)
        .expect(200);
    assert.equal(availRes.body.data.slots.length, 2);

    const bookRes = await driverA.agent
        .post("/api/bookings")
        .set("X-CSRF-Token", driverA.csrfToken)
        .send({
            slot_id: slot1Id,
            vehicle_number: "ka25ab1234",
            start_time: start1,
            end_time: end1,
            total_amount: 1 // tampered price must be ignored by server
        })
        .expect(201);
    const bookingId = bookRes.body.data.booking_id;
    assert.equal(bookRes.body.data.charged_hours, 3);
    assert.equal(bookRes.body.data.total_amount, 150);
    assert.equal(bookRes.body.data.vehicle_number, "KA25AB1234");

    // 4. Overlapping booking on same slot rejected (409)
    await driverB.agent
        .post("/api/bookings")
        .set("X-CSRF-Token", driverB.csrfToken)
        .send({
            slot_id: slot1Id,
            vehicle_number: "KA01XY9999",
            start_time: futureInput(3),
            end_time: futureInput(5)
        })
        .expect(409);

    // 5. Driver B cannot cancel Driver A's booking (IDOR check)
    await driverB.agent
        .patch(`/api/bookings/${bookingId}/cancel`)
        .set("X-CSRF-Token", driverB.csrfToken)
        .expect(404);

    // 6. Admin cannot deactivate slot1 or delete slot1 while confirmed booking is active
    await admin.agent
        .patch(`/api/admin/slots/${slot1Id}`)
        .set("X-CSRF-Token", admin.csrfToken)
        .send({ is_active: false })
        .expect(409);
    await admin.agent
        .delete(`/api/admin/slots/${slot1Id}`)
        .set("X-CSRF-Token", admin.csrfToken)
        .expect(409);

    // Unused slot2 CAN be deleted permanently
    await admin.agent
        .delete(`/api/admin/slots/${slot2Id}`)
        .set("X-CSRF-Token", admin.csrfToken)
        .expect(200);

    // 7. Operator 2 cannot update booking belonging to Operator 1's lot
    await op2.agent
        .patch(`/api/operator/bookings/${bookingId}/status`)
        .set("X-CSRF-Token", op2.csrfToken)
        .send({ status: "cancelled" })
        .expect(403);

    // 8. Driver A cancels booking -> slot becomes available again for Driver B
    await driverA.agent
        .patch(`/api/bookings/${bookingId}/cancel`)
        .set("X-CSRF-Token", driverA.csrfToken)
        .expect(200);

    const bookBRes = await driverB.agent
        .post("/api/bookings")
        .set("X-CSRF-Token", driverB.csrfToken)
        .send({
            slot_id: slot1Id,
            vehicle_number: "KA01XY9999",
            start_time: start1,
            end_time: end1
        })
        .expect(201);
    const bookingBId = bookBRes.body.data.booking_id;

    // Simulate bookingB having started 2 hours ago and ended 30 minutes ago so Operator 1 can complete it
    const bRecord = db.state.bookings.find((b) => b.booking_id === bookingBId);
    const twoHrsAgo = new Date(Date.now() - 2 * 3600000);
    const thirtyMinsAgo = new Date(Date.now() - 30 * 60000);
    bRecord.start_time = formatSqlDateTime(twoHrsAgo, "Asia/Kolkata");
    bRecord.end_time = formatSqlDateTime(thirtyMinsAgo, "Asia/Kolkata");

    await op1.agent
        .patch(`/api/operator/bookings/${bookingBId}/status`)
        .set("X-CSRF-Token", op1.csrfToken)
        .send({ status: "completed" })
        .expect(200);

    // Stats & CSV Export verification
    const statsRes = await admin.agent.get("/api/admin/stats").expect(200);
    assert.equal(statsRes.body.data.completed_bookings, 1);
    assert.equal(statsRes.body.data.cancelled_bookings, 1);
    assert.equal(statsRes.body.data.completed_revenue, 150);

    const csvRes = await op1.agent.get("/api/operator/reports/export").expect(200);
    assert.match(csvRes.headers["content-type"], /text\/csv/);
    assert.match(csvRes.text, /KA01XY9999/);

    // Driver B received notifications
    const notifRes = await driverB.agent.get("/api/notifications").expect(200);
    assert.ok(notifRes.body.data.length >= 2);
});

test("Extended coverage: Driver filters, Operator slot permissions, Admin lot/role edits, Profile/Password, and Rate Limiter", async () => {
    const { app, db } = await setupSeededApp();

    await request(app)
        .post("/api/auth/register")
        .send({ full_name: "Driver Filter", email: "dfilter@test.local", password: "DriverPass1" })
        .expect(201);

    const admin = await loginAgent(app, "admin@test.local", "AdminPass1");
    const op1 = await loginAgent(app, "op1@test.local", "OperatorPass1");
    const driver = await loginAgent(app, "dfilter@test.local", "DriverPass1");

    // Admin creates two lots with different rates and permissions
    const lotARes = await admin.agent
        .post("/api/admin/parking-lots")
        .set("X-CSRF-Token", admin.csrfToken)
        .send({
            name: "Alpha Lot",
            address: "1st Cross",
            city: "Hubballi",
            hourly_rate: 30,
            operator_id: op1.user.user_id,
            operator_can_manage_slots: false
        })
        .expect(201);
    const lotAId = lotARes.body.data.lot_id;

    const lotBRes = await admin.agent
        .post("/api/admin/parking-lots")
        .set("X-CSRF-Token", admin.csrfToken)
        .send({
            name: "Beta EV Hub",
            address: "2nd Cross",
            city: "Bengaluru",
            hourly_rate: 80
        })
        .expect(201);
    const lotBId = lotBRes.body.data.lot_id;

    await admin.agent
        .post(`/api/admin/parking-lots/${lotAId}/slots`)
        .set("X-CSRF-Token", admin.csrfToken)
        .send({ slot_number: "C1", slot_type: "car" })
        .expect(201);
    await admin.agent
        .post(`/api/admin/parking-lots/${lotBId}/slots`)
        .set("X-CSRF-Token", admin.csrfToken)
        .send({ slot_number: "E1", slot_type: "ev" })
        .expect(201);

    // Operator cannot add slot when operator_can_manage_slots is false
    await op1.agent
        .post(`/api/operator/parking-lots/${lotAId}/slots`)
        .set("X-CSRF-Token", op1.csrfToken)
        .send({ slot_number: "C2", slot_type: "car" })
        .expect(403);

    // Admin edits lotA (rate + enables slot management)
    await admin.agent
        .patch(`/api/admin/parking-lots/${lotAId}`)
        .set("X-CSRF-Token", admin.csrfToken)
        .send({ hourly_rate: 45, operator_can_manage_slots: true })
        .expect(200);

    // Now operator CAN add a slot to lotA
    await op1.agent
        .post(`/api/operator/parking-lots/${lotAId}/slots`)
        .set("X-CSRF-Token", op1.csrfToken)
        .send({ slot_number: "C2", slot_type: "car" })
        .expect(201);

    // Driver discovery filtering by vehicleType and maxPrice
    const evLots = await driver.agent.get("/api/parking-lots?vehicleType=ev").expect(200);
    assert.equal(evLots.body.data.length, 1);
    assert.equal(evLots.body.data[0].name, "Beta EV Hub");

    const cheapLots = await driver.agent.get("/api/parking-lots?maxPrice=50").expect(200);
    assert.equal(cheapLots.body.data.length, 1);
    assert.equal(cheapLots.body.data[0].name, "Alpha Lot");

    // Driver profile update & password change
    await driver.agent
        .patch("/api/auth/profile")
        .set("X-CSRF-Token", driver.csrfToken)
        .send({ full_name: "Driver Renamed", phone: "9988776655" })
        .expect(200);

    await driver.agent
        .patch("/api/auth/password")
        .set("X-CSRF-Token", driver.csrfToken)
        .send({ current_password: "DriverPass1", new_password: "NewDriverPass2" })
        .expect(200);

    // Old password fails, new password succeeds
    await request(app)
        .post("/api/auth/login")
        .send({ email: "dfilter@test.local", password: "DriverPass1" })
        .expect(401);
    await loginAgent(app, "dfilter@test.local", "NewDriverPass2");

    // Admin creates a new operator and promotes/demotes safely
    const newOpRes = await admin.agent
        .post("/api/admin/users")
        .set("X-CSRF-Token", admin.csrfToken)
        .send({
            full_name: "Operator Three",
            email: "op3@test.local",
            password: "OperatorPass3",
            role: "operator"
        })
        .expect(201);
    const op3Id = newOpRes.body.data.user_id;

    // Assign lotB to op3, then demote op3 to driver -> lotB unassigned safely
    await admin.agent
        .patch(`/api/admin/parking-lots/${lotBId}`)
        .set("X-CSRF-Token", admin.csrfToken)
        .send({ operator_id: op3Id })
        .expect(200);

    await admin.agent
        .patch(`/api/admin/users/${op3Id}`)
        .set("X-CSRF-Token", admin.csrfToken)
        .send({ role: "driver" })
        .expect(200);

    const lotBAfter = db.state.parking_lots.find((l) => l.lot_id === lotBId);
    assert.equal(lotBAfter.operator_id, null);

    // Admin reports, CSV export, and audit logs
    const reportsRes = await admin.agent.get("/api/admin/reports").expect(200);
    assert.ok(Array.isArray(reportsRes.body.data.lotUtilization));

    const csvRes = await admin.agent.get("/api/admin/reports/export").expect(200);
    assert.match(csvRes.headers["content-type"], /text\/csv/);

    const logsRes = await admin.agent.get("/api/admin/activity-logs").expect(200);
    assert.ok(logsRes.body.data.length >= 5);

    // Rate limiting check when enabled
    const limitedApp = createApp({ db, enableRateLimit: true });
    for (let i = 0; i < 25; i++) {
        await request(limitedApp).post("/api/auth/login").send({ email: "x@y.com", password: "bad" });
    }
    await request(limitedApp).post("/api/auth/login").send({ email: "x@y.com", password: "bad" }).expect(429);
});

test("Static pages, JS/CSS assets, CSP compliance (no inline scripts), and /health endpoint", async () => {
    const fs = require("node:fs");
    const path = require("node:path");
    const { app, db } = await setupSeededApp();

    await request(app).get("/").expect(302).expect("Location", "/login.html");
    await request(app).get("/health").expect(200);
    await request(app).get("/api/does-not-exist").expect(404);

    const staticFiles = [
        "/login.html",
        "/register.html",
        "/dashboard.html",
        "/booking.html",
        "/my-bookings.html",
        "/operator-dashboard.html",
        "/admin-dashboard.html",
        "/css/app.css",
        "/js/api.js",
        "/js/auth.js",
        "/js/dashboard.js",
        "/js/availability.js",
        "/js/my-bookings.js",
        "/js/operator.js",
        "/js/admin.js"
    ];

    for (const filePath of staticFiles) {
        const res = await request(app).get(filePath).expect(200);
        if (filePath.endsWith(".html")) {
            assert.doesNotMatch(res.text, /<script(?![^>]*\bsrc=)[^>]*>/i, `Inline <script> not allowed in ${filePath}`);
            assert.doesNotMatch(res.text, /\son(?:click|submit|change|input|load)=/i, `Inline event handler not allowed in ${filePath}`);
            assert.doesNotMatch(res.text, /<style\b/i, `Inline <style> block not allowed in ${filePath}`);
            assert.doesNotMatch(res.text, /\sstyle=/i, `Inline style attribute not allowed in ${filePath}`);
            const csp = res.headers["content-security-policy"] || "";
            assert.ok(csp.includes("script-src 'self'"));
            assert.ok(!csp.includes("'unsafe-inline'"), `CSP must not include unsafe-inline on ${filePath}`);
        }
    }

    const readyRes = await request(app).get("/ready").expect(200);
    assert.equal(readyRes.body.status, "ready");
    assert.equal(readyRes.body.latestMigration, "003");
    assert.deepEqual(readyRes.body.appliedMigrations, ["001", "002", "003"]);
    assert.equal(readyRes.body.sessionTimeZone, "+05:30");

    // Verify /ready returns 503 if 003 exists while earlier migrations (001, 002) are missing
    const partialMigApp = createApp({
        db: {
            ...db,
            async query(sql, params) {
                if (sql.toUpperCase().includes("FROM SCHEMA_MIGRATIONS")) {
                    return [[{ version: "003" }], []];
                }
                return db.query(sql, params);
            }
        },
        enableRateLimit: false
    });
    const partialMigRes = await request(partialMigApp).get("/ready").expect(503);
    assert.equal(partialMigRes.body.status, "not_ready");
    assert.deepEqual(partialMigRes.body.missingMigrations, ["001", "002"]);
    assert.match(partialMigRes.body.message, /001, 002/);

    // Verify /ready returns 503 when MySQL session timezone mismatches DB_TIMEZONE_OFFSET
    const tzMismatchApp = createApp({
        db: {
            ...db,
            async query(sql, params) {
                if (sql.toUpperCase().includes("SESSION.TIME_ZONE")) {
                    return [[{ database_name: "smart_parking_db", session_time_zone: "+00:00" }], []];
                }
                return db.query(sql, params);
            }
        },
        enableRateLimit: false
    });
    const notReadyRes = await request(tzMismatchApp).get("/ready").expect(503);
    assert.equal(notReadyRes.body.status, "not_ready");
    assert.equal(notReadyRes.body.timezoneMatches, false);
    assert.match(notReadyRes.body.message, /timezone mismatch/i);

    // Verify /health returns 503 if DB query fails
    const failingApp = createApp({
        db: {
            ...db,
            async query() {
                throw new Error("DB down");
            }
        },
        enableRateLimit: false
    });
    await request(failingApp).get("/health").expect(503);

    // Ensure every HTML file's referenced js/*.js exists in public/
    const publicDir = path.join(__dirname, "../public");
    for (const file of fs.readdirSync(publicDir).filter((f) => f.endsWith(".html"))) {
        const content = fs.readFileSync(path.join(publicDir, file), "utf8");
        const matches = [...content.matchAll(/<script\s+src="([^"]+)"/g)];
        for (const [, src] of matches) {
            assert.ok(fs.existsSync(path.join(publicDir, src)), `Missing script ${src} referenced in ${file}`);
        }
    }
});

test("Vehicle-type availability counts, occupancy windows, snapshots, lifecycle, and strict report dates", async () => {
    const { app, db } = await setupSeededApp();

    await request(app)
        .post("/api/auth/register")
        .send({ full_name: "Driver Snap", email: "snap@test.local", password: "DriverPass1" })
        .expect(201);

    const admin = await loginAgent(app, "admin@test.local", "AdminPass1");
    const op1 = await loginAgent(app, "op1@test.local", "OperatorPass1");
    const driver = await loginAgent(app, "snap@test.local", "DriverPass1");

    // Create Lot 1 (mixed car/bike/ev) and Lot 2 (cars only)
    const lot1Res = await admin.agent
        .post("/api/admin/parking-lots")
        .set("X-CSRF-Token", admin.csrfToken)
        .send({ name: "Mixed Hub", address: "1 Main", city: "Hubballi", hourly_rate: 50, operator_id: op1.user.user_id })
        .expect(201);
    const lot1Id = lot1Res.body.data.lot_id;

    const lot2Res = await admin.agent
        .post("/api/admin/parking-lots")
        .set("X-CSRF-Token", admin.csrfToken)
        .send({ name: "Car Only Lot", address: "2 Main", city: "Hubballi", hourly_rate: 40 })
        .expect(201);
    const lot2Id = lot2Res.body.data.lot_id;

    const car1 = (await admin.agent.post(`/api/admin/parking-lots/${lot1Id}/slots`).set("X-CSRF-Token", admin.csrfToken).send({ slot_number: "C01", slot_type: "car" }).expect(201)).body.data.slot_id;
    const bike1 = (await admin.agent.post(`/api/admin/parking-lots/${lot1Id}/slots`).set("X-CSRF-Token", admin.csrfToken).send({ slot_number: "B01", slot_type: "bike" }).expect(201)).body.data.slot_id;
    const ev1 = (await admin.agent.post(`/api/admin/parking-lots/${lot1Id}/slots`).set("X-CSRF-Token", admin.csrfToken).send({ slot_number: "E01", slot_type: "ev" }).expect(201)).body.data.slot_id;
    const lot2Car = (await admin.agent.post(`/api/admin/parking-lots/${lot2Id}/slots`).set("X-CSRF-Token", admin.csrfToken).send({ slot_number: "C01", slot_type: "car" }).expect(201)).body.data.slot_id;

    // 1. Vehicle-type filter counts only matching slots (not all 3 slots)
    const evList = await driver.agent.get("/api/parking-lots?vehicleType=ev").expect(200);
    assert.equal(evList.body.data.length, 1);
    assert.equal(evList.body.data[0].total_slots, 1);
    assert.equal(evList.body.data[0].available_slots, 1);
    assert.deepEqual(evList.body.data[0].supported_types, ["bike", "car", "ev"]);

    // 2. Book EV slot and Car slot in future window; lot2Car active right now
    const winStart = futureInput(2);
    const winEnd = futureInput(4);
    const evBookingId = (await driver.agent
        .post("/api/bookings")
        .set("X-CSRF-Token", driver.csrfToken)
        .send({ slot_id: ev1, vehicle_number: "KA25EV1001", start_time: winStart, end_time: winEnd })
        .expect(201)).body.data.booking_id;

    // For that window: Mixed Hub has 0 EV slots available, 2 total non-EV slots still open
    const evInWindow = await driver.agent
        .get(`/api/parking-lots?vehicleType=ev&start=${encodeURIComponent(winStart)}&end=${encodeURIComponent(winEnd)}`)
        .expect(200);
    assert.equal(evInWindow.body.data[0].total_slots, 1);
    assert.equal(evInWindow.body.data[0].available_slots, 0);

    // Without time window ("Available Now"), ev1 is NOT occupied right now, so available_slots is 1
    const evNow = await driver.agent.get("/api/parking-lots?vehicleType=ev").expect(200);
    assert.equal(evNow.body.data[0].available_slots, 1);
    assert.equal(evNow.body.data[0].availability_mode, "now");

    // Partially vs completely occupied lot in a window
    await driver.agent
        .post("/api/bookings")
        .set("X-CSRF-Token", driver.csrfToken)
        .send({ slot_id: lot2Car, vehicle_number: "KA25CC2002", start_time: winStart, end_time: winEnd })
        .expect(201);

    const sortedAvail = await driver.agent
        .get(`/api/parking-lots?sort=availability_desc&start=${encodeURIComponent(winStart)}&end=${encodeURIComponent(winEnd)}`)
        .expect(200);
    // Mixed Hub has 2 of 3 open (car1, bike1); Car Only Lot is completely occupied (0 of 1 open)
    assert.equal(sortedAvail.body.data[0].lot_id, lot1Id);
    assert.equal(sortedAvail.body.data[0].available_slots, 2);
    assert.equal(sortedAvail.body.data[1].lot_id, lot2Id);
    assert.equal(sortedAvail.body.data[1].available_slots, 0);

    // Cancelling evBookingId releases EV availability for that window
    await driver.agent
        .patch(`/api/bookings/${evBookingId}/cancel`)
        .set("X-CSRF-Token", driver.csrfToken)
        .expect(200);
    const evAfterCancel = await driver.agent
        .get(`/api/parking-lots?vehicleType=ev&start=${encodeURIComponent(winStart)}&end=${encodeURIComponent(winEnd)}`)
        .expect(200);
    assert.equal(evAfterCancel.body.data[0].available_slots, 1);

    // 3. Snapshot preservation: book car1 at INR 50/hr, then mutate lot rate & slot type
    const snapBookingId = (await driver.agent
        .post("/api/bookings")
        .set("X-CSRF-Token", driver.csrfToken)
        .send({ slot_id: car1, vehicle_number: "KA25SN3003", start_time: winStart, end_time: winEnd })
        .expect(201)).body.data.booking_id;

    await admin.agent
        .patch(`/api/admin/parking-lots/${lot1Id}`)
        .set("X-CSRF-Token", admin.csrfToken)
        .send({ hourly_rate: 120 })
        .expect(200);
    await admin.agent
        .patch(`/api/admin/slots/${car1}`)
        .set("X-CSRF-Token", admin.csrfToken)
        .send({ slot_type: "ev" })
        .expect(200);

    const detailRes = await driver.agent.get(`/api/bookings/${snapBookingId}`).expect(200);
    assert.equal(detailRes.body.data.hourly_rate_at_booking, 50);
    assert.equal(detailRes.body.data.charged_hours, 2);
    assert.equal(detailRes.body.data.booked_slot_type, "car");
    assert.equal(detailRes.body.data.total_amount, 100);
    assert.equal(detailRes.body.data.has_historical_snapshot, true);

    // Legacy record with NULL snapshot fields must keep NULL (not fabricate)
    db.state.bookings.push({
        booking_id: db.state.seq.bookings++,
        driver_id: driver.user.user_id,
        slot_id: bike1,
        vehicle_number: "KA25OLD001",
        start_time: "2026-01-01 10:00:00",
        end_time: "2026-01-01 12:00:00",
        total_amount: 60,
        hourly_rate_at_booking: null,
        charged_hours: null,
        booked_slot_type: null,
        status: "completed",
        checked_in_at: null,
        completed_at: "2026-01-01 12:05:00",
        cancelled_at: null,
        cancelled_by: null,
        status_updated_by: null,
        status_note: null,
        created_at: "2026-01-01 09:00:00"
    });
    const legacyId = db.state.bookings[db.state.bookings.length - 1].booking_id;
    const legacyRes = await driver.agent.get(`/api/bookings/${legacyId}`).expect(200);
    assert.equal(legacyRes.body.data.hourly_rate_at_booking, null);
    assert.equal(legacyRes.body.data.charged_hours, null);
    assert.equal(legacyRes.body.data.booked_slot_type, null);
    assert.equal(legacyRes.body.data.has_historical_snapshot, false);

    // 4. Lifecycle: check-in prevents cancellation; early_checkout strictly validated as boolean
    const snapRecord = db.state.bookings.find((b) => b.booking_id === snapBookingId);
    snapRecord.start_time = formatSqlDateTime(new Date(Date.now() - 10 * 60000), "Asia/Kolkata");
    snapRecord.end_time = formatSqlDateTime(new Date(Date.now() + 90 * 60000), "Asia/Kolkata");

    await op1.agent
        .patch(`/api/operator/bookings/${snapBookingId}/status`)
        .set("X-CSRF-Token", op1.csrfToken)
        .send({ action: "check_in" })
        .expect(200);

    // Operator and Admin CANNOT cancel after check-in
    await op1.agent
        .patch(`/api/operator/bookings/${snapBookingId}/status`)
        .set("X-CSRF-Token", op1.csrfToken)
        .send({ status: "cancelled" })
        .expect(409);
    await admin.agent
        .patch(`/api/admin/bookings/${snapBookingId}/status`)
        .set("X-CSRF-Token", admin.csrfToken)
        .send({ status: "cancelled" })
        .expect(409);

    // Early checkout validation: string "true" rejected (400), false rejected (409), boolean true succeeds (200)
    await op1.agent
        .patch(`/api/operator/bookings/${snapBookingId}/status`)
        .set("X-CSRF-Token", op1.csrfToken)
        .send({ status: "completed", early_checkout: "true" })
        .expect(400);
    await op1.agent
        .patch(`/api/operator/bookings/${snapBookingId}/status`)
        .set("X-CSRF-Token", op1.csrfToken)
        .send({ status: "completed", early_checkout: false })
        .expect(409);
    await op1.agent
        .patch(`/api/operator/bookings/${snapBookingId}/status`)
        .set("X-CSRF-Token", op1.csrfToken)
        .send({ status: "completed", early_checkout: true })
        .expect(200);

    // 5. Report date validation rejects invalid and reversed ranges (no silent fallback/swap)
    await admin.agent.get("/api/admin/reports?dateFrom=2026-02-30").expect(400);
    await admin.agent.get("/api/admin/reports?dateFrom=2026-12-20&dateTo=2026-12-10").expect(400);
    await op1.agent.get("/api/operator/reports?dateFrom=2026-12-20&dateTo=2026-12-10").expect(400);
});
