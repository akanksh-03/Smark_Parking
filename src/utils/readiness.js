const {
    DEFAULT_APP_TIMEZONE,
    DEFAULT_DB_TIMEZONE_OFFSET,
    validateTimezoneConfig
} = require("./timezone");
const { listMigrationFiles } = require("../../database/migrate");

const REQUIRED_TABLES = [
    "users",
    "parking_lots",
    "parking_slots",
    "bookings",
    "notifications",
    "activity_logs",
    "schema_migrations"
];

function getRequiredMigrations(migrationsDir = undefined) {
    return listMigrationFiles(migrationsDir).map((m) => m.version);
}

async function checkDatabaseReadiness(targetDb, options = {}) {
    let appTimezone = options.appTimezone || process.env.APP_TIMEZONE || DEFAULT_APP_TIMEZONE;
    let expectedOffset = options.expectedOffset || process.env.DB_TIMEZONE_OFFSET || DEFAULT_DB_TIMEZONE_OFFSET;
    const requiredMigrations = Array.isArray(options.requiredMigrations)
        ? options.requiredMigrations
        : getRequiredMigrations(options.migrationsDir);
    const latestRequiredVersion = requiredMigrations.length > 0
        ? requiredMigrations[requiredMigrations.length - 1]
        : null;

    try {
        const validated = validateTimezoneConfig(appTimezone, expectedOffset);
        appTimezone = validated.appTimezone;
        expectedOffset = validated.dbTimezoneOffset;
    } catch (err) {
        return {
            connected: false,
            ready: false,
            database: null,
            sessionTimeZone: null,
            expectedTimeZone: expectedOffset,
            appTimezone,
            timezoneMatches: false,
            missingTables: REQUIRED_TABLES,
            appliedMigrations: [],
            missingMigrations: requiredMigrations,
            hasLatestMigration: false,
            latestMigration: null,
            message: err.message,
            error: err.message
        };
    }

    try {
        const [[meta]] = await targetDb.query(
            "SELECT DATABASE() AS database_name, @@session.time_zone AS session_time_zone"
        );

        const database = meta?.database_name || null;
        const sessionTimeZone = meta?.session_time_zone || null;
        const timezoneMatches = sessionTimeZone === expectedOffset;

        const [tableRows] = await targetDb.query(
            `SELECT TABLE_NAME AS table_name
             FROM INFORMATION_SCHEMA.TABLES
             WHERE TABLE_SCHEMA = DATABASE()`
        );
        const present = new Set(tableRows.map((r) => r.table_name));
        const missingTables = REQUIRED_TABLES.filter((t) => !present.has(t));

        let appliedMigrations = [];
        let missingMigrations = [...requiredMigrations];

        if (present.has("schema_migrations")) {
            const [migrations] = await targetDb.query(
                "SELECT version FROM schema_migrations"
            );
            const appliedSet = new Set(migrations.map((m) => String(m.version)));
            appliedMigrations = requiredMigrations.filter((v) => appliedSet.has(v));
            missingMigrations = requiredMigrations.filter((v) => !appliedSet.has(v));
        }

        const hasAllMigrations = missingMigrations.length === 0;
        const issues = [];
        if (!timezoneMatches) {
            issues.push(
                `MySQL session timezone mismatch: expected '${expectedOffset}' (${appTimezone}), got '${sessionTimeZone || "unknown"}'.`
            );
        }
        if (missingTables.length > 0) {
            issues.push(`Missing required database tables: ${missingTables.join(", ")}.`);
        }
        if (present.has("schema_migrations") && !hasAllMigrations) {
            issues.push(`Missing required database migration(s): ${missingMigrations.join(", ")}.`);
        } else if (!present.has("schema_migrations")) {
            issues.push(`Missing schema_migrations tracking for migration(s): ${requiredMigrations.join(", ")}.`);
        }

        const ready = issues.length === 0;
        return {
            connected: true,
            ready,
            database,
            sessionTimeZone,
            expectedTimeZone: expectedOffset,
            appTimezone,
            timezoneMatches,
            missingTables,
            appliedMigrations,
            missingMigrations,
            hasLatestMigration: hasAllMigrations,
            latestMigration: hasAllMigrations ? latestRequiredVersion : null,
            message: ready ? "Database connected, all migrations verified, and session timezone aligned." : issues.join(" "),
            error: null
        };
    } catch (err) {
        return {
            connected: false,
            ready: false,
            database: null,
            sessionTimeZone: null,
            expectedTimeZone: expectedOffset,
            appTimezone,
            timezoneMatches: false,
            missingTables: REQUIRED_TABLES,
            appliedMigrations: [],
            missingMigrations: requiredMigrations,
            hasLatestMigration: false,
            latestMigration: null,
            message: `Database unavailable: ${err.message || err.code || "connection failed"}`,
            error: err.message || err.code || "Database unavailable"
        };
    }
}

module.exports = {
    REQUIRED_TABLES,
    getRequiredMigrations,
    checkDatabaseReadiness
};
