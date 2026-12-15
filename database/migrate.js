require("dotenv").config();
const fs = require("node:fs");
const path = require("node:path");

const BASELINE_COLUMNS = {
    users: {
        user_id: { types: ["BIGINT UNSIGNED"], nullable: false, primaryKey: true, autoIncrement: true },
        full_name: { types: ["VARCHAR(100)"], nullable: false },
        email: { types: ["VARCHAR(150)"], nullable: false },
        password_hash: { types: ["VARCHAR(255)"], nullable: false },
        phone: { types: ["VARCHAR(20)"], nullable: true },
        role: {
            types: ["ENUM('customer','operator','admin')", "ENUM('driver','operator','admin')"],
            nullable: false,
            defaultValues: ["customer", "driver"]
        },
        is_active: { types: ["BOOLEAN", "TINYINT(1)"], nullable: false, defaultValue: "1", isBoolean: true },
        created_at: { types: ["TIMESTAMP"], nullable: false, defaultValue: "CURRENT_TIMESTAMP" }
    },
    parking_lots: {
        lot_id: { types: ["BIGINT UNSIGNED"], nullable: false, primaryKey: true, autoIncrement: true },
        name: { types: ["VARCHAR(120)"], nullable: false },
        address: { types: ["VARCHAR(255)"], nullable: false },
        city: { types: ["VARCHAR(100)"], nullable: false },
        description: { types: ["TEXT"], nullable: true },
        hourly_rate: { types: ["DECIMAL(10,2)"], nullable: false },
        operator_id: { types: ["BIGINT UNSIGNED"], nullable: true },
        is_active: { types: ["BOOLEAN", "TINYINT(1)"], nullable: false, defaultValue: "1", isBoolean: true },
        created_at: { types: ["TIMESTAMP"], nullable: false, defaultValue: "CURRENT_TIMESTAMP" }
    },
    parking_slots: {
        slot_id: { types: ["BIGINT UNSIGNED"], nullable: false, primaryKey: true, autoIncrement: true },
        lot_id: { types: ["BIGINT UNSIGNED"], nullable: false },
        slot_number: { types: ["VARCHAR(20)"], nullable: false },
        slot_type: { types: ["ENUM('car','bike','ev')"], nullable: false, defaultValue: "car" },
        is_active: { types: ["BOOLEAN", "TINYINT(1)"], nullable: false, defaultValue: "1", isBoolean: true }
    },
    bookings: {
        booking_id: { types: ["BIGINT UNSIGNED"], nullable: false, primaryKey: true, autoIncrement: true },
        customer_id: { types: ["BIGINT UNSIGNED"], nullable: false, aliasColumn: "driver_id" },
        slot_id: { types: ["BIGINT UNSIGNED"], nullable: false },
        vehicle_number: { types: ["VARCHAR(20)"], nullable: false },
        start_time: { types: ["DATETIME"], nullable: false },
        end_time: { types: ["DATETIME"], nullable: false },
        total_amount: { types: ["DECIMAL(10,2)"], nullable: false },
        status: { types: ["ENUM('confirmed','cancelled','completed','no_show')"], nullable: false, defaultValue: "confirmed" },
        created_at: { types: ["TIMESTAMP"], nullable: false, defaultValue: "CURRENT_TIMESTAMP" }
    }
};

const BASELINE_CONSTRAINTS = {
    foreignKeys: [
        { table: "parking_lots", column: "operator_id", refTable: "users", refColumn: "user_id" },
        { table: "parking_slots", column: "lot_id", refTable: "parking_lots", refColumn: "lot_id" },
        { table: "bookings", column: "customer_id", aliasColumns: ["customer_id", "driver_id"], refTable: "users", refColumn: "user_id" },
        { table: "bookings", column: "slot_id", refTable: "parking_slots", refColumn: "slot_id" }
    ],
    uniqueKeys: [
        { table: "users", columns: ["email"] },
        { table: "parking_slots", columns: ["lot_id", "slot_number"] }
    ],
    checks: [
        { table: "parking_lots", name: "chk_parking_lot_rate" },
        { table: "bookings", name: "chk_booking_time" },
        { table: "bookings", name: "chk_booking_amount" }
    ]
};

const BASELINE_SCHEMA = Object.fromEntries(
    Object.entries(BASELINE_COLUMNS).map(([table, cols]) => [table, Object.keys(cols)])
);
const BASELINE_TABLES = Object.keys(BASELINE_COLUMNS);
const MIGRATIONS_DIR = path.join(__dirname, "migrations");

/**
 * Parses a MySQL migration SQL file into executable statements,
 * supporting DELIMITER directives (e.g., DELIMITER $$ ... DELIMITER ;)
 * while ignoring CREATE DATABASE / USE statements so migrations apply
 * to the active pool database safely.
 */
function parseSqlStatements(sqlText) {
    const lines = sqlText.replace(/\r\n/g, "\n").split("\n");
    const statements = [];
    let delimiter = ";";
    let buffer = "";

    const flushBuffer = () => {
        const trimmed = buffer.trim();
        buffer = "";
        if (!trimmed) return;
        if (/^CREATE\s+DATABASE\b/i.test(trimmed)) return;
        if (/^USE\s+/i.test(trimmed)) return;
        statements.push(trimmed);
    };

    for (const rawLine of lines) {
        const trimmedLine = rawLine.trim();

        // Skip pure line comments when outside an active delimiter block or whole-line comments
        if (!buffer.trim() && (trimmedLine === "" || trimmedLine.startsWith("--"))) {
            continue;
        }

        const delimMatch = /^DELIMITER\s+(\S+)$/i.exec(trimmedLine);
        if (delimMatch) {
            flushBuffer();
            delimiter = delimMatch[1];
            continue;
        }

        buffer += (buffer ? "\n" : "") + rawLine;

        while (true) {
            const idx = buffer.indexOf(delimiter);
            if (idx === -1) break;
            const stmt = buffer.slice(0, idx).trim();
            buffer = buffer.slice(idx + delimiter.length);
            if (stmt && !/^CREATE\s+DATABASE\b/i.test(stmt) && !/^USE\s+/i.test(stmt)) {
                statements.push(stmt);
            }
        }
    }

    flushBuffer();
    return statements;
}

function listMigrationFiles(dir = MIGRATIONS_DIR) {
    return fs
        .readdirSync(dir)
        .map((file) => {
            const match = /^(\d{3})_(.+)\.sql$/.exec(file);
            if (!match) return null;
            return {
                version: match[1],
                description: match[2].replace(/_/g, " "),
                filename: file,
                fullPath: path.join(dir, file)
            };
        })
        .filter(Boolean)
        .sort((a, b) => a.version.localeCompare(b.version));
}

async function getExistingTables(conn) {
    const [rows] = await conn.query(
        `SELECT TABLE_NAME AS table_name
         FROM INFORMATION_SCHEMA.TABLES
         WHERE TABLE_SCHEMA = DATABASE()`
    );
    return new Set(rows.map((r) => r.table_name));
}

function normalizeMysqlColumnType(rawType) {
    if (!rawType) return "";
    let result = "";
    let current = "";
    let inSingleQuote = false;

    const flush = () => {
        if (!current) return;
        result += current.replace(/\s+/g, " ").replace(/\s*,\s*/g, ",").toUpperCase();
        current = "";
    };

    for (let i = 0; i < String(rawType).length; i++) {
        const ch = String(rawType)[i];
        const prev = i > 0 ? String(rawType)[i - 1] : "";
        if (ch === "'" && prev !== "\\") {
            if (!inSingleQuote) {
                flush();
                inSingleQuote = true;
                current = ch;
            } else if (String(rawType)[i + 1] === "'") {
                current += "''";
                i++;
            } else {
                result += current + ch;
                current = "";
                inSingleQuote = false;
            }
        } else {
            current += ch;
        }
    }
    if (inSingleQuote) result += current;
    else flush();

    return result
        .replace(/\(\s+/g, "(")
        .replace(/\s+\)/g, ")")
        .replace(/\bBIGINT\(\d+\)\s+UNSIGNED\b/g, "BIGINT UNSIGNED")
        .replace(/\bINT\(\d+\)\s+UNSIGNED\b/g, "INT UNSIGNED")
        .replace(/\bINT\(\d+\)\b/g, "INT")
        .replace(/^TINYINT\(1\)$/, "BOOLEAN")
        .trim();
}

function normalizeMysqlDefault(rawDefault, spec) {
    if (rawDefault === null || rawDefault === undefined) return null;
    let val = String(rawDefault).trim();
    if (/^'(.*)'$/.test(val)) {
        val = val.slice(1, -1);
    }
    if (spec.isBoolean) {
        if (/^(true|1)$/i.test(val)) return "1";
        if (/^(false|0)$/i.test(val)) return "0";
    }
    if (/^current_timestamp(?:\(\))?$/i.test(val)) {
        return "CURRENT_TIMESTAMP";
    }
    return val;
}

async function verifyBaselineTables(conn) {
    const existing = await getExistingTables(conn);
    const missing = BASELINE_TABLES.filter((t) => !existing.has(t));
    if (missing.length > 0) {
        throw new Error(
            `Missing baseline table(s): ${missing.join(", ")}. Run database/migrations/001_initial_schema.sql (or database/schema.sql for a fresh install) before running incremental migrations.`
        );
    }

    const placeholders = BASELINE_TABLES.map(() => "?").join(", ");
    const [columnRows] = await conn.query(
        `SELECT TABLE_NAME AS table_name,
                COLUMN_NAME AS column_name,
                COLUMN_TYPE AS column_type,
                IS_NULLABLE AS is_nullable,
                COLUMN_DEFAULT AS column_default,
                COLUMN_KEY AS column_key,
                EXTRA AS extra
         FROM INFORMATION_SCHEMA.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (${placeholders})`,
        BASELINE_TABLES
    );

    const [keyRows] = await conn.query(
        `SELECT TABLE_NAME AS table_name,
                CONSTRAINT_NAME AS constraint_name,
                COLUMN_NAME AS column_name,
                ORDINAL_POSITION AS ordinal_position,
                REFERENCED_TABLE_NAME AS referenced_table_name,
                REFERENCED_COLUMN_NAME AS referenced_column_name
         FROM INFORMATION_SCHEMA.KEY_COLUMN_USAGE
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (${placeholders})`,
        BASELINE_TABLES
    );

    const [constraintRows] = await conn.query(
        `SELECT TABLE_NAME AS table_name,
                CONSTRAINT_NAME AS constraint_name,
                CONSTRAINT_TYPE AS constraint_type
         FROM INFORMATION_SCHEMA.TABLE_CONSTRAINTS
         WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN (${placeholders})`,
        BASELINE_TABLES
    );

    const actualColumns = new Map(BASELINE_TABLES.map((t) => [t, new Map()]));
    for (const row of columnRows) {
        if (actualColumns.has(row.table_name)) {
            actualColumns.get(row.table_name).set(row.column_name, row);
        }
    }

    const primaryKeysByTable = new Map(BASELINE_TABLES.map((t) => [t, new Set()]));
    const foreignKeysByTable = new Map(BASELINE_TABLES.map((t) => [t, []]));
    const constraintTypes = new Map(); // `${table}.${constraintName}` -> constraint_type
    const uniqueKeyCols = new Map(); // `${table}.${constraintName}` -> [{ col, pos }]
    const checksByTable = new Map(BASELINE_TABLES.map((t) => [t, new Set()]));

    for (const row of constraintRows) {
        constraintTypes.set(`${row.table_name}.${row.constraint_name}`, String(row.constraint_type || "").toUpperCase());
        if (String(row.constraint_type || "").toUpperCase() === "CHECK" && checksByTable.has(row.table_name)) {
            checksByTable.get(row.table_name).add(row.constraint_name);
        }
    }

    for (const row of keyRows) {
        const keyId = `${row.table_name}.${row.constraint_name}`;
        const cType = constraintTypes.get(keyId);
        if (row.constraint_name === "PRIMARY" || cType === "PRIMARY KEY") {
            if (primaryKeysByTable.has(row.table_name)) {
                primaryKeysByTable.get(row.table_name).add(row.column_name);
            }
        }
        if (row.referenced_table_name) {
            if (foreignKeysByTable.has(row.table_name)) {
                foreignKeysByTable.get(row.table_name).push({
                    column: row.column_name,
                    refTable: row.referenced_table_name,
                    refColumn: row.referenced_column_name
                });
            }
        }
        if (cType === "UNIQUE") {
            if (!uniqueKeyCols.has(keyId)) uniqueKeyCols.set(keyId, []);
            uniqueKeyCols.get(keyId).push({
                table: row.table_name,
                col: row.column_name,
                pos: Number(row.ordinal_position || 0)
            });
        }
    }

    const issues = [];

    for (const [table, cols] of Object.entries(BASELINE_COLUMNS)) {
        const presentCols = actualColumns.get(table);
        const pkCols = primaryKeysByTable.get(table);

        for (const [colName, spec] of Object.entries(cols)) {
            const actual = presentCols.get(colName) || (spec.aliasColumn ? presentCols.get(spec.aliasColumn) : null);
            const activeColName = actual ? actual.column_name : colName;
            if (!actual) {
                issues.push(`${table}.${colName}: missing required baseline column`);
                continue;
            }

            const actualType = normalizeMysqlColumnType(actual.column_type);
            if (!spec.types.includes(actualType)) {
                issues.push(
                    `${table}.${activeColName}: data type mismatch (expected ${spec.types.join(" or ")}, got ${actualType || "unknown"})`
                );
            }

            const actualNullable = String(actual.is_nullable || "").toUpperCase() === "YES";
            if (actualNullable !== spec.nullable) {
                issues.push(
                    `${table}.${activeColName}: nullability mismatch (expected ${spec.nullable ? "NULL" : "NOT NULL"}, got ${actualNullable ? "NULL" : "NOT NULL"})`
                );
            }

            if (spec.defaultValues !== undefined || spec.defaultValue !== undefined) {
                const actualDefault = normalizeMysqlDefault(actual.column_default, spec);
                const allowedDefaults = spec.defaultValues || [spec.defaultValue];
                if (!allowedDefaults.includes(actualDefault)) {
                    issues.push(
                        `${table}.${activeColName}: default value mismatch (expected '${allowedDefaults.join("' or '")}', got ${actualDefault === null ? "NONE" : `'${actualDefault}'`})`
                    );
                }
            }

            if (spec.primaryKey) {
                const isPk = String(actual.column_key || "").toUpperCase() === "PRI" || pkCols.has(activeColName);
                if (!isPk) {
                    issues.push(`${table}.${activeColName}: missing PRIMARY KEY constraint`);
                }
            }

            if (spec.autoIncrement) {
                const hasAutoInc = String(actual.extra || "").toLowerCase().includes("auto_increment");
                if (!hasAutoInc) {
                    issues.push(`${table}.${activeColName}: missing AUTO_INCREMENT attribute`);
                }
            }
        }
    }

    for (const fk of BASELINE_CONSTRAINTS.foreignKeys) {
        const list = foreignKeysByTable.get(fk.table) || [];
        const allowedCols = fk.aliasColumns || [fk.column];
        const matched = list.some(
            (entry) =>
                allowedCols.includes(entry.column) &&
                entry.refTable === fk.refTable &&
                entry.refColumn === fk.refColumn
        );
        if (!matched) {
            issues.push(
                `${fk.table}.${fk.column}: missing FOREIGN KEY constraint referencing ${fk.refTable}(${fk.refColumn})`
            );
        }
    }

    for (const uq of BASELINE_CONSTRAINTS.uniqueKeys) {
        const targetSig = uq.columns.join(",");
        let matched = false;
        for (const entries of uniqueKeyCols.values()) {
            if (entries.length === 0 || entries[0].table !== uq.table) continue;
            const sortedCols = [...entries].sort((a, b) => a.pos - b.pos).map((e) => e.col);
            if (sortedCols.join(",") === targetSig) {
                matched = true;
                break;
            }
        }
        if (!matched && uq.columns.length === 1) {
            const singleCol = actualColumns.get(uq.table).get(uq.columns[0]);
            if (singleCol && String(singleCol.column_key || "").toUpperCase() === "UNI") {
                matched = true;
            }
        }
        if (!matched) {
            issues.push(`${uq.table} (${uq.columns.join(", ")}): missing UNIQUE constraint`);
        }
    }

    for (const chk of BASELINE_CONSTRAINTS.checks) {
        const tableChecks = checksByTable.get(chk.table);
        if (!tableChecks || !tableChecks.has(chk.name)) {
            issues.push(`${chk.table}: missing CHECK constraint '${chk.name}'`);
        }
    }

    if (issues.length > 0) {
        throw new Error(
            `Incompatible baseline schema detected; refusing to mark migration 001 or alter existing tables automatically:\n- ${issues.join("\n- ")}\nBack up your database, compare your tables against database/migrations/001_initial_schema.sql, and resolve these differences before re-running migrations.`
        );
    }
}

async function runMigrations(targetDb = null, { closePool = false } = {}) {
    const ownPool = targetDb === null;
    const dbPool = ownPool ? require("../src/config/db") : targetDb;
    const shouldClose = ownPool ? true : closePool;

    let conn;
    try {
        conn = await dbPool.getConnection();
    } catch (err) {
        throw new Error(`Unable to connect to MySQL before running migrations: ${err.message}`);
    }

    try {
        const [[dbMeta]] = await conn.query("SELECT DATABASE() AS db_name");
        console.log(`Connected to database '${dbMeta.db_name}'. Checking baseline schema...`);

        await verifyBaselineTables(conn);

        const [[counts]] = await conn.query(`
            SELECT
                (SELECT COUNT(*) FROM users) AS users_count,
                (SELECT COUNT(*) FROM parking_lots) AS lots_count,
                (SELECT COUNT(*) FROM parking_slots) AS slots_count,
                (SELECT COUNT(*) FROM bookings) AS bookings_count
        `);
        console.log(
            `Existing records preserved: ${counts.users_count} users, ${counts.lots_count} lots, ${counts.slots_count} slots, ${counts.bookings_count} bookings.`
        );

        await conn.query(`
            CREATE TABLE IF NOT EXISTS schema_migrations (
                version VARCHAR(50) PRIMARY KEY,
                description VARCHAR(255) NOT NULL,
                applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
            ) ENGINE=InnoDB
        `);

        const [appliedRows] = await conn.query("SELECT version FROM schema_migrations");
        const appliedVersions = new Set(appliedRows.map((r) => String(r.version)));

        // Baseline 001 is already verified present via verifyBaselineTables
        if (!appliedVersions.has("001")) {
            await conn.execute(
                "INSERT IGNORE INTO schema_migrations (version, description) VALUES (?, ?)",
                ["001", "Initial Smart Parking schema"]
            );
            appliedVersions.add("001");
        }

        const migrationFiles = listMigrationFiles().filter((m) => m.version !== "001");
        const executedVersions = [];

        for (const migration of migrationFiles) {
            if (appliedVersions.has(migration.version)) {
                continue;
            }

            console.log(`Applying migration ${migration.version} (${migration.filename})...`);
            const sqlText = fs.readFileSync(migration.fullPath, "utf8");
            const statements = parseSqlStatements(sqlText);

            for (const stmt of statements) {
                await conn.query(stmt);
            }

            // Record only after all statements in the migration file succeeded
            await conn.execute(
                "INSERT IGNORE INTO schema_migrations (version, description) VALUES (?, ?)",
                [migration.version, migration.description]
            );
            appliedVersions.add(migration.version);
            executedVersions.push(migration.version);
        }

        if (executedVersions.length === 0) {
            console.log("No pending migrations; database is already up to date.");
        } else {
            console.log(`Applied migration(s): ${executedVersions.join(", ")}.`);
        }

        return { executedVersions };
    } finally {
        if (conn) conn.release();
        if (shouldClose) {
            await dbPool.end();
        }
    }
}

if (require.main === module) {
    runMigrations().catch((err) => {
        console.error("Migration failed:", err.message);
        process.exitCode = 1;
    });
}

module.exports = {
    BASELINE_COLUMNS,
    BASELINE_CONSTRAINTS,
    BASELINE_SCHEMA,
    BASELINE_TABLES,
    parseSqlStatements,
    listMigrationFiles,
    verifyBaselineTables,
    runMigrations
};
