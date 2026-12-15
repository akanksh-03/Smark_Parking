const test = require("node:test");
const assert = require("node:assert/strict");

const {
    parseDateTime,
    validatePasswordStrength,
    isValidVehicleNumber,
    normalizeVehicleNumber,
    escapeCsvCell
} = require("../src/utils/validators");
const {
    calculateBookingAmount,
    validateStatusTransition
} = require("../src/services/bookingLifecycle");

test("calculateBookingAmount rounds up started hours with 1-hour minimum", () => {
    const start = new Date("2026-12-20T10:00:00+05:30");
    const end30m = new Date("2026-12-20T10:30:00+05:30");
    const end61m = new Date("2026-12-20T11:01:00+05:30");
    const endOvernight = new Date("2026-12-21T08:00:00+05:30");

    assert.deepEqual(calculateBookingAmount(start, end30m, 40), {
        durationMinutes: 30,
        chargedHours: 1,
        totalAmount: "40.00"
    });
    assert.deepEqual(calculateBookingAmount(start, end61m, 40), {
        durationMinutes: 61,
        chargedHours: 2,
        totalAmount: "80.00"
    });
    assert.deepEqual(calculateBookingAmount(start, endOvernight, 30), {
        durationMinutes: 1320,
        chargedHours: 22,
        totalAmount: "660.00"
    });
});

test("validatePasswordStrength enforces length, case, and digit", () => {
    assert.ok(validatePasswordStrength("short1A"));
    assert.ok(validatePasswordStrength("alllowercase1"));
    assert.ok(validatePasswordStrength("ALLUPPERCASE1"));
    assert.ok(validatePasswordStrength("NoNumbersHere"));
    assert.equal(validatePasswordStrength("StrongPass1"), null);
});

test("parseDateTime rejects invalid calendar dates and accepts valid ISO local datetime", () => {
    assert.equal(parseDateTime("2026-02-30T10:00"), null);
    assert.equal(parseDateTime("invalid"), null);
    const valid = parseDateTime("2026-12-25T23:30");
    assert.ok(valid);
    assert.equal(valid.sql, "2026-12-25 23:30:00");
});

test("vehicle normalization & CSV formula-injection escaping", () => {
    assert.equal(normalizeVehicleNumber("  ka25 ab 1234 "), "KA25 AB 1234");
    assert.equal(isValidVehicleNumber("KA25AB1234"), true);
    assert.equal(isValidVehicleNumber("A1"), false);
    assert.equal(escapeCsvCell("=CMD()"), "'=CMD()");
    assert.equal(escapeCsvCell('Lot "A", City'), '"Lot ""A"", City"');
});

test("validateStatusTransition enforces booking lifecycle policies", () => {
    const baseBooking = {
        status: "confirmed",
        start_time: "2026-12-20 10:00:00",
        end_time: "2026-12-20 12:00:00",
        checked_in_at: null
    };

    // Customer cannot cancel after start_time
    assert.throws(() => validateStatusTransition(baseBooking, "cancelled", {
        actorRole: "customer",
        now: new Date("2026-12-20T10:05:00+05:30")
    }), /cannot be cancelled/i);

    // Customer can cancel before start_time
    const cancelled = validateStatusTransition(baseBooking, "cancelled", {
        actorRole: "customer",
        now: new Date("2026-12-20T09:00:00+05:30")
    });
    assert.equal(cancelled.status, "cancelled");

    // No-show blocked before 15-minute grace period
    assert.throws(() => validateStatusTransition(baseBooking, "no_show", {
        actorRole: "operator",
        now: new Date("2026-12-20T10:10:00+05:30")
    }), /15 minutes/);

    // No-show allowed after 15-minute grace period if not checked in
    const noShow = validateStatusTransition(baseBooking, "no_show", {
        actorRole: "operator",
        now: new Date("2026-12-20T10:16:00+05:30")
    });
    assert.equal(noShow.status, "no_show");

    // Complete blocked before end_time unless earlyCheckout = true
    assert.throws(() => validateStatusTransition(baseBooking, "completed", {
        actorRole: "operator",
        now: new Date("2026-12-20T11:00:00+05:30"),
        earlyCheckout: false
    }), /early checkout/i);

    const earlyDone = validateStatusTransition(baseBooking, "completed", {
        actorRole: "operator",
        now: new Date("2026-12-20T11:00:00+05:30"),
        earlyCheckout: true
    });
    assert.equal(earlyDone.status, "completed");

    // Terminal state cannot transition
    assert.throws(() => validateStatusTransition({ ...baseBooking, status: "completed" }, "cancelled", {
        actorRole: "admin"
    }), /Cannot transition/);
});

const {
    getDateStringInTimezone,
    formatSqlDateTime,
    resolveReportDateRange
} = require("../src/utils/validators");
const { resolveSeedAccounts, ensureUser } = require("../database/seed");

test("validateStatusTransition blocks cancellation after check-in and non-boolean earlyCheckout", () => {
    const checkedInBooking = {
        status: "confirmed",
        start_time: "2026-12-20 10:00:00",
        end_time: "2026-12-20 12:00:00",
        checked_in_at: "2026-12-20 09:55:00"
    };

    assert.throws(() => validateStatusTransition(checkedInBooking, "cancelled", {
        actorRole: "operator",
        now: new Date("2026-12-20T10:05:00+05:30")
    }), /checked in/i);

    assert.throws(() => validateStatusTransition(checkedInBooking, "cancelled", {
        actorRole: "admin",
        now: new Date("2026-12-20T10:05:00+05:30")
    }), /checked in/i);

    assert.throws(() => validateStatusTransition(checkedInBooking, "completed", {
        actorRole: "operator",
        now: new Date("2026-12-20T10:30:00+05:30"),
        earlyCheckout: "true"
    }), /boolean/i);
});

test("Asia/Kolkata timezone calendar-date boundary around midnight", () => {
    // 2026-12-19 19:00:00 UTC === 2026-12-20 00:30:00 IST (+05:30)
    const utcInstant = new Date("2026-12-19T19:00:00.000Z");
    assert.equal(getDateStringInTimezone(utcInstant, "Asia/Kolkata"), "2026-12-20");
    assert.equal(formatSqlDateTime(utcInstant, "Asia/Kolkata"), "2026-12-20 00:30:00");

    // 2026-12-19 18:29:59 UTC === 2026-12-19 23:59:59 IST
    const justBeforeIstMidnight = new Date("2026-12-19T18:29:59.000Z");
    assert.equal(getDateStringInTimezone(justBeforeIstMidnight, "Asia/Kolkata"), "2026-12-19");

    const range = resolveReportDateRange({}, utcInstant, "Asia/Kolkata");
    assert.equal(range.dateTo, "2026-12-20");
    assert.equal(range.dateFrom, "2026-11-21");
});

test("resolveReportDateRange rejects invalid or reversed dates strictly", () => {
    assert.throws(() => resolveReportDateRange({ dateFrom: "2026-02-30" }), /Invalid dateFrom/);
    assert.throws(() => resolveReportDateRange({ dateTo: "not-a-date" }), /Invalid dateTo/);
    assert.throws(
        () => resolveReportDateRange({ dateFrom: "2026-12-20", dateTo: "2026-12-10" }),
        /cannot be after dateTo/
    );
});

test("seed safety enforces explicit strong passwords outside development and protects existing users", async () => {
    assert.throws(
        () => resolveSeedAccounts({ NODE_ENV: "production" }),
        /Explicit seed passwords are required/
    );

    assert.throws(
        () => resolveSeedAccounts({
            NODE_ENV: "production",
            SEED_ADMIN_PASSWORD: "Admin@1234",
            SEED_OPERATOR_PASSWORD: "UniqueOpPassword1!",
            SEED_CUSTOMER_PASSWORD: "UniqueCustomerPassword1!"
        }),
        /Refusing to seed known demo password/
    );

    const validProd = resolveSeedAccounts({
        NODE_ENV: "production",
        SEED_ADMIN_PASSWORD: "UniqueAdminPassword9!",
        SEED_OPERATOR_PASSWORD: "UniqueOpPassword9!",
        SEED_CUSTOMER_PASSWORD: "UniqueCustomerPassword9!"
    });
    assert.equal(validProd.length, 3);

    // ensureUser refuses mismatched role or inactive user
    const fakeConnWrongRole = {
        async execute() {
            return [[{ user_id: 5, role: "customer", is_active: 1 }]];
        }
    };
    await assert.rejects(
        () => ensureUser(fakeConnWrongRole, {
            full_name: "Op",
            email: "customer@example.com",
            password: "UniqueOpPassword9!",
            phone: "9000000002",
            role: "operator"
        }),
        /has role 'customer', expected 'operator'/
    );

    const fakeConnInactive = {
        async execute() {
            return [[{ user_id: 6, role: "admin", is_active: 0 }]];
        }
    };
    await assert.rejects(
        () => ensureUser(fakeConnInactive, {
            full_name: "Adm",
            email: "admin@example.com",
            password: "UniqueAdminPassword9!",
            phone: "9000000001",
            role: "admin"
        }),
        /is inactive/
    );
});

const { assertSafeTestDbConfig, cleanupTestResources } = require("./helpers/testDbGuard");
const {
    verifyBaselineTables,
    runMigrations,
    parseSqlStatements,
    listMigrationFiles,
    BASELINE_COLUMNS,
    BASELINE_CONSTRAINTS,
    BASELINE_SCHEMA
} = require("../database/migrate");
const { checkDatabaseReadiness, REQUIRED_TABLES } = require("../src/utils/readiness");
const { validateTimezoneConfig } = require("../src/utils/timezone");
const { verifySchemaSync, parseColumnDefinition } = require("../database/verify-schema-sync");

test("assertSafeTestDbConfig enforces explicit confirmation and _test suffix", () => {
    assert.equal(assertSafeTestDbConfig({ DB_NAME: "smart_parking_db" }).ok, false);
    assert.equal(
        assertSafeTestDbConfig({ DB_NAME: "smart_parking_db", TEST_DB_NAME: "smart_parking_test" }).ok,
        false
    );
    assert.equal(
        assertSafeTestDbConfig({
            DB_NAME: "smart_parking_db",
            TEST_DB_NAME: "smart_parking_db",
            CONFIRM_TEST_DB_RESET: "true"
        }).ok,
        false
    );
    assert.equal(
        assertSafeTestDbConfig({
            DB_NAME: "smart_parking_db",
            TEST_DB_NAME: "other_db",
            CONFIRM_TEST_DB_RESET: "true"
        }).ok,
        false
    );
    const valid = assertSafeTestDbConfig({
        DB_NAME: "smart_parking_db",
        TEST_DB_NAME: "smart_parking_test",
        CONFIRM_TEST_DB_RESET: "true"
    });
    assert.equal(valid.ok, true);
    assert.equal(valid.testDbName, "smart_parking_test");
});

function buildBaselineMockRows() {
    const columnRows = [];
    const keyRows = [];
    const constraintRows = [];

    for (const [table, cols] of Object.entries(BASELINE_COLUMNS)) {
        for (const [colName, spec] of Object.entries(cols)) {
            columnRows.push({
                table_name: table,
                column_name: colName,
                column_type: spec.types[0] === "BOOLEAN" ? "tinyint(1)" : spec.types[0].toLowerCase(),
                is_nullable: spec.nullable ? "YES" : "NO",
                column_default: spec.defaultValues
                    ? spec.defaultValues[0]
                    : (spec.defaultValue !== undefined ? spec.defaultValue : null),
                column_key: spec.primaryKey ? "PRI" : "",
                extra: spec.autoIncrement ? "auto_increment" : ""
            });
            if (spec.primaryKey) {
                keyRows.push({
                    table_name: table,
                    constraint_name: "PRIMARY",
                    column_name: colName,
                    ordinal_position: 1,
                    referenced_table_name: null,
                    referenced_column_name: null
                });
                constraintRows.push({
                    table_name: table,
                    constraint_name: "PRIMARY",
                    constraint_type: "PRIMARY KEY"
                });
            }
        }
    }

    BASELINE_CONSTRAINTS.foreignKeys.forEach((fk, idx) => {
        const name = `fk_${fk.table}_${idx}`;
        keyRows.push({
            table_name: fk.table,
            constraint_name: name,
            column_name: fk.column,
            ordinal_position: 1,
            referenced_table_name: fk.refTable,
            referenced_column_name: fk.refColumn
        });
        constraintRows.push({
            table_name: fk.table,
            constraint_name: name,
            constraint_type: "FOREIGN KEY"
        });
    });

    BASELINE_CONSTRAINTS.uniqueKeys.forEach((uq, idx) => {
        const name = `uq_${uq.table}_${idx}`;
        constraintRows.push({
            table_name: uq.table,
            constraint_name: name,
            constraint_type: "UNIQUE"
        });
        uq.columns.forEach((col, pos) => {
            keyRows.push({
                table_name: uq.table,
                constraint_name: name,
                column_name: col,
                ordinal_position: pos + 1,
                referenced_table_name: null,
                referenced_column_name: null
            });
        });
    });

    BASELINE_CONSTRAINTS.checks.forEach((chk) => {
        constraintRows.push({
            table_name: chk.table,
            constraint_name: chk.name,
            constraint_type: "CHECK"
        });
    });

    return { columnRows, keyRows, constraintRows };
}

function createBaselineMockConn({ columnRows, keyRows, constraintRows }) {
    const executedQueries = [];
    return {
        executedQueries,
        async query(sql) {
            executedQueries.push(sql);
            if (sql.includes("SELECT DATABASE()")) {
                return [[{ db_name: "smart_parking_test" }], []];
            }
            if (sql.includes("INFORMATION_SCHEMA.TABLES")) {
                return [[
                    { table_name: "users" },
                    { table_name: "parking_lots" },
                    { table_name: "parking_slots" },
                    { table_name: "bookings" }
                ], []];
            }
            if (sql.includes("INFORMATION_SCHEMA.COLUMNS")) {
                return [columnRows, []];
            }
            if (sql.includes("INFORMATION_SCHEMA.KEY_COLUMN_USAGE")) {
                return [keyRows, []];
            }
            if (sql.includes("INFORMATION_SCHEMA.TABLE_CONSTRAINTS")) {
                return [constraintRows, []];
            }
            return [[], []];
        },
        async execute(sql) {
            executedQueries.push(sql);
            return [[], []];
        },
        release() {}
    };
}

test("verifyBaselineTables gives understandable error when baseline tables or columns are missing", async () => {
    const emptyConn = {
        async query() {
            return [[{ table_name: "users" }], []];
        }
    };
    await assert.rejects(
        () => verifyBaselineTables(emptyConn),
        /Missing baseline table\(s\): parking_lots, parking_slots, bookings\. Run database\/migrations\/001_initial_schema\.sql/
    );

    const missingColData = buildBaselineMockRows();
    missingColData.columnRows = missingColData.columnRows.filter(
        (r) => !(r.table_name === "bookings" && r.column_name === "total_amount")
    );
    await assert.rejects(
        () => verifyBaselineTables(createBaselineMockConn(missingColData)),
        /Incompatible baseline schema detected[\s\S]*bookings\.total_amount: missing required baseline column/
    );

    await verifyBaselineTables(createBaselineMockConn(buildBaselineMockRows()));
});

test("checkDatabaseReadiness reports missing migration or connection error accurately", async () => {
    const downDb = {
        async query() {
            throw new Error("Connection refused");
        }
    };
    const downStatus = await checkDatabaseReadiness(downDb);
    assert.equal(downStatus.connected, false);
    assert.equal(downStatus.ready, false);

    const incompleteDb = {
        async query(sql) {
            if (sql.toUpperCase().includes("SESSION.TIME_ZONE")) {
                return [[{ database_name: "smart_parking_db", session_time_zone: "+05:30" }]];
            }
            if (sql.includes("INFORMATION_SCHEMA.TABLES")) {
                return [[{ table_name: "users" }, { table_name: "schema_migrations" }]];
            }
            return [[]];
        }
    };
    const incompleteStatus = await checkDatabaseReadiness(incompleteDb);
    assert.equal(incompleteStatus.connected, true);
    assert.equal(incompleteStatus.ready, false);
    assert.equal(incompleteStatus.sessionTimeZone, "+05:30");
    assert.ok(incompleteStatus.missingTables.includes("bookings"));
});

test("validateTimezoneConfig accepts aligned fixed offsets and rejects mismatches or DST zones", () => {
    assert.deepEqual(validateTimezoneConfig("Asia/Kolkata", "+05:30"), {
        appTimezone: "Asia/Kolkata",
        dbTimezoneOffset: "+05:30"
    });
    assert.deepEqual(validateTimezoneConfig("UTC", "+00:00"), {
        appTimezone: "UTC",
        dbTimezoneOffset: "+00:00"
    });
    assert.throws(() => validateTimezoneConfig("Asia/Kolkata", "+00:00"), /mismatch/i);
    assert.throws(() => validateTimezoneConfig("America/New_York", "-05:00"), /daylight saving time/i);
    assert.throws(() => validateTimezoneConfig("Invalid/Zone", "+05:30"), /Invalid APP_TIMEZONE/i);
});

test("checkDatabaseReadiness rejects mismatched MySQL session timezone", async () => {
    const wrongTzDb = {
        async query(sql) {
            if (sql.toUpperCase().includes("SESSION.TIME_ZONE")) {
                return [[{ database_name: "smart_parking_db", session_time_zone: "+00:00" }]];
            }
            if (sql.includes("INFORMATION_SCHEMA.TABLES")) {
                return [REQUIRED_TABLES.map((t) => ({ table_name: t }))];
            }
            if (sql.includes("schema_migrations")) {
                return [[{ version: "003" }]];
            }
            return [[]];
        }
    };
    const status = await checkDatabaseReadiness(wrongTzDb);
    assert.equal(status.connected, true);
    assert.equal(status.timezoneMatches, false);
    assert.equal(status.ready, false);
    assert.match(status.message, /session timezone mismatch/i);
});

test("migrate.js parses authoritative SQL migration files cleanly without duplicating DDL", () => {
    const fs = require("node:fs");
    const files = listMigrationFiles();
    assert.deepEqual(files.map((f) => f.version), ["001", "002", "003", "004"]);

    for (const m of files.filter((f) => f.version !== "001")) {
        const stmts = parseSqlStatements(fs.readFileSync(m.fullPath, "utf8"));
        assert.ok(stmts.some((s) => /CREATE PROCEDURE/i.test(s)), `Expected procedure in ${m.filename}`);
        assert.ok(stmts.some((s) => /CALL\s+sp_smart_parking_migrate_/i.test(s)), `Expected CALL in ${m.filename}`);
        assert.ok(stmts.some((s) => /INSERT IGNORE INTO schema_migrations/i.test(s)), `Expected schema_migrations insert in ${m.filename}`);
        assert.ok(!stmts.some((s) => /^USE\s+/i.test(s)), `USE statement should be stripped in ${m.filename}`);
    }
});

test("checkDatabaseReadiness rejects readiness when 003 exists but 001 or 002 is missing", async () => {
    const partialMigrationDb = {
        async query(sql) {
            if (sql.toUpperCase().includes("SESSION.TIME_ZONE")) {
                return [[{ database_name: "smart_parking_db", session_time_zone: "+05:30" }]];
            }
            if (sql.includes("INFORMATION_SCHEMA.TABLES")) {
                return [REQUIRED_TABLES.map((t) => ({ table_name: t }))];
            }
            if (sql.includes("schema_migrations")) {
                return [[{ version: "001" }, { version: "003" }, { version: "004" }]];
            }
            return [[]];
        }
    };
    const status = await checkDatabaseReadiness(partialMigrationDb);
    assert.equal(status.connected, true);
    assert.equal(status.ready, false);
    assert.deepEqual(status.missingMigrations, ["002"]);
    assert.match(status.message, /Missing required database migration\(s\): 002/);
});

test("verifySchemaSync confirms database/schema.sql matches authoritative migrations 001-004", () => {
    const result = verifySchemaSync();
    assert.deepEqual(result.versions, ["001", "002", "003", "004"]);
    assert.ok(result.tablesCount >= 7);
});

test("verifySchemaSync detects column type, nullability, default, index, FK, and CHECK mismatches", () => {
    const fs = require("fs");
    const os = require("os");
    const path = require("path");
    const { verifySchemaSync } = require("../database/verify-schema-sync");

    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "spms-sync-"));
    try {
        const migrationsDir = path.join(tempRoot, "migrations");
        const schemaPath = path.join(tempRoot, "schema.sql");
        fs.mkdirSync(migrationsDir);

        const baseSql = [
            "CREATE TABLE IF NOT EXISTS parents (",
            "    parent_id INT AUTO_INCREMENT PRIMARY KEY,",
            "    code VARCHAR(20) NOT NULL UNIQUE",
            ") ENGINE=InnoDB;",
            "CREATE TABLE IF NOT EXISTS items (",
            "    item_id INT AUTO_INCREMENT PRIMARY KEY,",
            "    parent_id INT NOT NULL,",
            "    price DECIMAL(10, 2) NOT NULL DEFAULT 50.00,",
            "    status ENUM('active', 'inactive') NOT NULL DEFAULT 'active',",
            "    INDEX idx_items_status (status),",
            "    CONSTRAINT fk_items_parent FOREIGN KEY (parent_id) REFERENCES parents(parent_id) ON DELETE RESTRICT,",
            "    CONSTRAINT chk_items_price CHECK (price >= 0)",
            ") ENGINE=InnoDB;",
            "INSERT INTO schema_migrations (version) VALUES ('001');"
        ].join("\n");

        fs.writeFileSync(path.join(migrationsDir, "001_init.sql"), baseSql);

        const matchingSchema = `${baseSql}\n`;
        fs.writeFileSync(schemaPath, matchingSchema);
        const okResult = verifySchemaSync({ migrationsDir, schemaPath });
        assert.equal(okResult.tablesCount, 2);
        assert.deepEqual(okResult.versions, ["001"]);

        const mismatches = [
            ["column type", baseSql.replace("DECIMAL(10, 2)", "DECIMAL(8, 2)")],
            ["nullability", baseSql.replace("price DECIMAL(10, 2) NOT NULL", "price DECIMAL(10, 2) NULL")],
            ["default value", baseSql.replace("DEFAULT 50.00", "DEFAULT 25.00")],
            ["index columns", baseSql.replace("INDEX idx_items_status (status)", "INDEX idx_items_status (parent_id, status)")],
            ["foreign key action", baseSql.replace("ON DELETE RESTRICT", "ON DELETE CASCADE")],
            ["CHECK expression", baseSql.replace("CHECK (price >= 0)", "CHECK (price > 0)")]
        ];

        for (const [label, brokenSchema] of mismatches) {
            fs.writeFileSync(schemaPath, brokenSchema);
            assert.throws(
                () => verifySchemaSync({ migrationsDir, schemaPath }),
                (err) => err && /mismatch|Schema sync check failed/i.test(err.message),
                `Expected ${label} difference to fail schema sync`
            );
        }
    } finally {
        fs.rmSync(tempRoot, { recursive: true, force: true });
    }
});

test("checkDatabaseReadiness derives required migrations dynamically and detects pending new migrations", async () => {
    const fs = require("fs");
    const os = require("os");
    const path = require("path");
    const { checkDatabaseReadiness, getRequiredMigrations, REQUIRED_TABLES } = require("../src/utils/readiness");

    const tempMigrationsDir = fs.mkdtempSync(path.join(os.tmpdir(), "spms-mig-"));
    try {
        fs.writeFileSync(path.join(tempMigrationsDir, "001_init.sql"), "SELECT 1;");
        fs.writeFileSync(path.join(tempMigrationsDir, "002_next.sql"), "SELECT 1;");
        fs.writeFileSync(path.join(tempMigrationsDir, "003_snap.sql"), "SELECT 1;");
        assert.deepEqual(getRequiredMigrations(tempMigrationsDir), ["001", "002", "003"]);

        fs.writeFileSync(path.join(tempMigrationsDir, "004_new_feature.sql"), "SELECT 1;");
        assert.deepEqual(getRequiredMigrations(tempMigrationsDir), ["001", "002", "003", "004"]);

        const tableRows = REQUIRED_TABLES.map((name) => ({ table_name: name }));
        let appliedRows = [{ version: "001" }, { version: "002" }, { version: "003" }];

        const fakePool = {
            async query(sql) {
                if (sql.includes("@@session.time_zone")) {
                    return [[{ database_name: "smart_parking_db", session_time_zone: "+05:30" }]];
                }
                if (sql.includes("INFORMATION_SCHEMA.TABLES")) {
                    return [tableRows];
                }
                if (sql.includes("FROM schema_migrations")) {
                    return [appliedRows];
                }
                throw new Error(`Unexpected SQL: ${sql}`);
            }
        };

        const pendingStatus = await checkDatabaseReadiness(fakePool, {
            migrationsDir: tempMigrationsDir,
            appTimezone: "Asia/Kolkata",
            expectedOffset: "+05:30"
        });
        assert.equal(pendingStatus.ready, false);
        assert.deepEqual(pendingStatus.missingMigrations, ["004"]);
        assert.equal(pendingStatus.latestMigration, null);
        assert.equal(pendingStatus.hasLatestMigration, false);
        assert.match(pendingStatus.message, /004/);

        appliedRows = [...appliedRows, { version: "004" }];
        const readyStatus = await checkDatabaseReadiness(fakePool, {
            migrationsDir: tempMigrationsDir,
            appTimezone: "Asia/Kolkata",
            expectedOffset: "+05:30"
        });
        assert.equal(readyStatus.ready, true);
        assert.deepEqual(readyStatus.missingMigrations, []);
        assert.equal(readyStatus.hasLatestMigration, true);
        assert.equal(readyStatus.latestMigration, "004");
    } finally {
        fs.rmSync(tempMigrationsDir, { recursive: true, force: true });
    }
});

test("cleanupTestResources closes test pool even when DROP DATABASE fails", async () => {
    const { cleanupTestResources } = require("./helpers/testDbGuard");
    let bootstrapEnded = false;
    let poolEnded = false;

    const fakeBootstrap = {
        async end() {
            bootstrapEnded = true;
        }
    };
    const fakePool = {
        async query() {
            throw new Error("Simulated DROP DATABASE failure");
        },
        async end() {
            poolEnded = true;
        }
    };

    const errors = await cleanupTestResources({
        bootstrapConn: fakeBootstrap,
        pool: fakePool,
        testDbName: "smart_parking_test"
    });

    assert.equal(bootstrapEnded, true);
    assert.equal(poolEnded, true);
    assert.equal(errors.length, 1);
    assert.match(errors[0], /Simulated DROP DATABASE failure/);
});

test("parseColumnDefinition recognizes parenthesized MySQL types, preserves string literal case, and extracts constraints", () => {
    const v100 = parseColumnDefinition("VARCHAR(100) NOT NULL");
    const v150 = parseColumnDefinition("VARCHAR(150) NOT NULL");
    assert.equal(v100.type, "VARCHAR(100)");
    assert.equal(v100.nullable, false);
    assert.notEqual(v100.type, v150.type);

    const charCol = parseColumnDefinition("CHAR(6) NULL DEFAULT 'AbC'");
    assert.equal(charCol.type, "CHAR(6)");
    assert.equal(charCol.nullable, true);
    assert.equal(charCol.defaultValue, "'AbC'");

    const dec102 = parseColumnDefinition("DECIMAL(10, 2) NOT NULL DEFAULT 50.00");
    const dec82 = parseColumnDefinition("DECIMAL(8, 2) NOT NULL DEFAULT 50.00");
    const dec104 = parseColumnDefinition("DECIMAL(10, 4) NOT NULL DEFAULT 25.00");
    assert.equal(dec102.type, "DECIMAL(10,2)");
    assert.equal(dec102.nullable, false);
    assert.equal(dec102.defaultValue, "50.00");
    assert.notEqual(dec102.type, dec82.type);
    assert.notEqual(dec102.type, dec104.type);
    assert.notEqual(dec102.defaultValue, dec104.defaultValue);

    const enumMixed = parseColumnDefinition("ENUM('Car', 'Bike', 'EV') NOT NULL DEFAULT 'Car'");
    const enumLower = parseColumnDefinition("ENUM('car', 'bike', 'ev') NOT NULL DEFAULT 'car'");
    assert.equal(enumMixed.type, "ENUM('Car','Bike','EV')");
    assert.equal(enumMixed.defaultValue, "'Car'");
    assert.equal(enumLower.type, "ENUM('car','bike','ev')");
    assert.equal(enumLower.defaultValue, "'car'");
    assert.notEqual(enumMixed.type, enumLower.type);
    assert.notEqual(enumMixed.defaultValue, enumLower.defaultValue);

    const tiny4 = parseColumnDefinition("TINYINT(4) NOT NULL DEFAULT 0");
    const bigUnsigned = parseColumnDefinition("BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY");
    const intUnsigned = parseColumnDefinition("INT UNSIGNED NULL");
    const boolCol = parseColumnDefinition("BOOLEAN NOT NULL DEFAULT TRUE");
    const textCol = parseColumnDefinition("TEXT");
    const dtCol = parseColumnDefinition("DATETIME NOT NULL");
    const tsCreated = parseColumnDefinition("TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP");
    const tsUpdated = parseColumnDefinition("TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");

    assert.equal(tiny4.type, "TINYINT(4)");
    assert.equal(tiny4.defaultValue, "0");
    assert.equal(bigUnsigned.type, "BIGINT UNSIGNED");
    assert.equal(bigUnsigned.primaryKey, true);
    assert.equal(bigUnsigned.autoIncrement, true);
    assert.equal(bigUnsigned.nullable, false);
    assert.equal(intUnsigned.type, "INT UNSIGNED");
    assert.equal(intUnsigned.nullable, true);
    assert.equal(intUnsigned.primaryKey, false);
    assert.equal(intUnsigned.autoIncrement, false);
    assert.equal(boolCol.type, "BOOLEAN");
    assert.equal(boolCol.defaultValue, "TRUE");
    assert.equal(textCol.type, "TEXT");
    assert.equal(textCol.nullable, true);
    assert.equal(dtCol.type, "DATETIME");
    assert.equal(dtCol.nullable, false);
    assert.equal(tsCreated.type, "TIMESTAMP");
    assert.equal(tsCreated.defaultValue, "CURRENT_TIMESTAMP");
    assert.equal(tsUpdated.type, "TIMESTAMP");
    assert.equal(tsUpdated.defaultValue, "CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP");
    assert.notEqual(tsCreated.defaultValue, tsUpdated.defaultValue);
});

test("verifyBaselineTables stops non-destructively when baseline columns, defaults, keys, or constraints are incompatible", async () => {
    const cases = [
        {
            name: "incompatible data type",
            mutate(data) {
                const col = data.columnRows.find((r) => r.table_name === "bookings" && r.column_name === "total_amount");
                col.column_type = "int";
            },
            pattern: /bookings\.total_amount: data type mismatch \(expected DECIMAL\(10,2\), got INT\)/
        },
        {
            name: "incompatible nullability",
            mutate(data) {
                const col = data.columnRows.find((r) => r.table_name === "parking_lots" && r.column_name === "operator_id");
                col.is_nullable = "NO";
            },
            pattern: /parking_lots\.operator_id: nullability mismatch \(expected NULL, got NOT NULL\)/
        },
        {
            name: "incompatible default",
            mutate(data) {
                const col = data.columnRows.find((r) => r.table_name === "users" && r.column_name === "role");
                col.column_default = "admin";
            },
            pattern: /users\.role: default value mismatch \(expected 'customer' or 'driver', got 'admin'\)/
        },
        {
            name: "missing primary key",
            mutate(data) {
                const col = data.columnRows.find((r) => r.table_name === "users" && r.column_name === "user_id");
                col.column_key = "";
                data.keyRows = data.keyRows.filter((k) => !(k.table_name === "users" && k.constraint_name === "PRIMARY"));
            },
            pattern: /users\.user_id: missing PRIMARY KEY constraint/
        },
        {
            name: "missing foreign key",
            mutate(data) {
                data.keyRows = data.keyRows.filter(
                    (k) => !(k.table_name === "bookings" && k.column_name === "slot_id" && k.referenced_table_name === "parking_slots")
                );
            },
            pattern: /bookings\.customer_id: missing FOREIGN KEY constraint referencing users\(user_id\)|bookings\.slot_id: missing FOREIGN KEY constraint referencing parking_slots\(slot_id\)/
        },
        {
            name: "missing unique constraint",
            mutate(data) {
                data.constraintRows = data.constraintRows.filter(
                    (c) => !(c.table_name === "parking_slots" && c.constraint_type === "UNIQUE")
                );
            },
            pattern: /parking_slots \(lot_id, slot_number\): missing UNIQUE constraint/
        },
        {
            name: "missing check constraint",
            mutate(data) {
                data.constraintRows = data.constraintRows.filter(
                    (c) => !(c.table_name === "bookings" && c.constraint_name === "chk_booking_amount")
                );
            },
            pattern: /bookings: missing CHECK constraint 'chk_booking_amount'/
        }
    ];

    for (const scenario of cases) {
        const mockData = buildBaselineMockRows();
        scenario.mutate(mockData);
        const conn = createBaselineMockConn(mockData);
        const pool = {
            async getConnection() {
                return conn;
            },
            async end() {}
        };

        await assert.rejects(
            () => runMigrations(pool),
            scenario.pattern,
            `Expected ${scenario.name} to fail runMigrations`
        );

        const mutatingSql = conn.executedQueries.filter((sql) =>
            /^\s*(CREATE|ALTER|DROP|INSERT|UPDATE|DELETE)\b/i.test(sql)
        );
        assert.deepEqual(mutatingSql, [], `Expected no mutating SQL during failed ${scenario.name} validation`);
    }
});

test("seed-demo-analytics validates safety guards, 11 Hubballi-Dharwad facilities (101 slots), and 150 synthetic bookings", () => {
    const {
        DEMO_MARKER_PREFIX,
        SYNTHETIC_CUSTOMERS,
        DEMO_FACILITIES,
        buildFacilitySlotDefinitions,
        validateDemoSeedConfig,
        buildSyntheticBookingsPlan
    } = require("../database/seed-demo-analytics");

    // 1. Safety guards
    assert.throws(
        () => validateDemoSeedConfig({
            DB_NAME: "other_db",
            CONFIRM_DEMO_DATA_INSERTION: "true",
            DEMO_OPERATOR_SURI_PASSWORD: "UniqueSuriPassword9!"
        }),
        /must be 'smart_parking_db'/
    );
    assert.throws(
        () => validateDemoSeedConfig({
            DB_NAME: "smart_parking_db",
            CONFIRM_DEMO_DATA_INSERTION: "false",
            DEMO_OPERATOR_SURI_PASSWORD: "UniqueSuriPassword9!"
        }),
        /CONFIRM_DEMO_DATA_INSERTION=true/
    );
    assert.throws(
        () => validateDemoSeedConfig({
            NODE_ENV: "production",
            DB_NAME: "smart_parking_db",
            CONFIRM_DEMO_DATA_INSERTION: "true",
            DEMO_OPERATOR_SURI_PASSWORD: "UniqueSuriPassword9!"
        }),
        /production/
    );
    assert.throws(
        () => validateDemoSeedConfig({
            DB_NAME: "smart_parking_db",
            CONFIRM_DEMO_DATA_INSERTION: "true",
            DEMO_OPERATOR_SURI_PASSWORD: "Operator@1234"
        }),
        /weak demo password/i
    );
    const okCfg = validateDemoSeedConfig({
        DB_NAME: "smart_parking_db",
        CONFIRM_DEMO_DATA_INSERTION: "true",
        DEMO_OPERATOR_SURI_PASSWORD: "UniqueSuriPassword9!"
    });
    assert.equal(okCfg.dbName, "smart_parking_db");

    // 2. Facility counts, city split, operator balance, and 101 slots
    assert.equal(DEMO_FACILITIES.length, 11);
    assert.equal(DEMO_FACILITIES.filter((f) => f.city === "Hubballi").length, 5);
    assert.equal(DEMO_FACILITIES.filter((f) => f.city === "Dharwad").length, 6);
    assert.equal(DEMO_FACILITIES.filter((f) => f.operatorKey === "sourabh").length, 6);
    assert.equal(DEMO_FACILITIES.filter((f) => f.operatorKey === "suri").length, 5);

    let nextSlotId = 100;
    const facilitiesWithSlots = DEMO_FACILITIES.map((fac, idx) => {
        const defs = buildFacilitySlotDefinitions(fac.slots).map((s) => ({
            slot_id: nextSlotId++,
            slot_number: s.slot_number,
            slot_type: s.slot_type
        }));
        return {
            ...fac,
            lot_id: 10 + idx,
            operator_id: fac.operatorKey === "sourabh" ? 2 : 3,
            slots: defs
        };
    });
    const totalSlots = facilitiesWithSlots.reduce((acc, f) => acc + f.slots.length, 0);
    assert.equal(totalSlots, 101);

    const shivaji = DEMO_FACILITIES.find((f) => f.key === "shivaji_circle");
    assert.equal(shivaji.name, "Shivaji Circle Parking");
    assert.match(shivaji.description, /Simulated/i);
    assert.match(shivaji.description, /not an officially operated/i);
    for (const f of DEMO_FACILITIES) {
        assert.doesNotMatch(f.name, /\bdemo\b/i, `Lot name must not contain 'Demo': ${f.name}`);
    }

    // 3. Deterministic 150 bookings across 30 days, 7 customers, 11 lots, zero overlaps
    const customers = [
        { user_id: 3, full_name: "Akanksh", email: "akanksh@smartparking.local" },
        ...SYNTHETIC_CUSTOMERS.map((c, idx) => ({ user_id: 20 + idx, ...c }))
    ];
    assert.equal(customers.length, 7);

    const plan1 = buildSyntheticBookingsPlan({ facilitiesWithSlots, customers });
    const plan2 = buildSyntheticBookingsPlan({ facilitiesWithSlots, customers });
    assert.equal(plan1.length, 150);
    assert.deepEqual(plan1, plan2);

    const byStatus = { completed: 0, cancelled: 0, no_show: 0 };
    const days = new Set();
    const usedCustomers = new Set();
    const completedLots = new Set();
    const usedVehicleTypes = new Set();
    const usedDurations = new Set();
    const markers = new Set();
    const perSlot = new Map();

    for (const b of plan1) {
        byStatus[b.status]++;
        days.add(b.start_time.slice(0, 10));
        usedCustomers.add(b.customer_id);
        usedVehicleTypes.add(b.booked_slot_type);
        usedDurations.add(b.charged_hours);
        markers.add(b.marker);
        assert.ok(b.marker.startsWith(DEMO_MARKER_PREFIX));
        assert.equal(Number(b.total_amount), Number((b.hourly_rate_at_booking * b.charged_hours).toFixed(2)));
        assert.ok(b.start_time >= "2026-11-16 00:00:00" && b.start_time <= "2026-12-15 23:59:59");

        if (b.status === "completed") {
            completedLots.add(b.facility_key);
            assert.ok(b.checked_in_at && b.completed_at);
            assert.equal(b.cancelled_at, null);
        } else if (b.status === "cancelled") {
            assert.equal(b.checked_in_at, null);
            assert.ok(b.cancelled_at && b.cancelled_at < b.start_time);
        } else if (b.status === "no_show") {
            assert.equal(b.checked_in_at, null);
            assert.ok(b.updated_at > b.start_time);
        }

        const existing = perSlot.get(b.slot_id) || [];
        for (const iv of existing) {
            assert.ok(
                !(iv.startMs < b.endMs && iv.endMs > b.startMs),
                `Overlap detected on slot ${b.slot_id}: ${b.start_time}-${b.end_time}`
            );
        }
        existing.push({ startMs: b.startMs, endMs: b.endMs });
        perSlot.set(b.slot_id, existing);
    }

    assert.equal(byStatus.completed, 120);
    assert.equal(byStatus.cancelled, 18);
    assert.equal(byStatus.no_show, 12);
    assert.equal(days.size, 30);
    assert.equal(usedCustomers.size, 7);
    assert.equal(completedLots.size, 11);
    assert.equal(markers.size, 150);
    assert.deepEqual([...usedVehicleTypes].sort(), ["bike", "car", "ev"]);
    assert.deepEqual([...usedDurations].sort(), [1, 2, 3, 4]);
});
