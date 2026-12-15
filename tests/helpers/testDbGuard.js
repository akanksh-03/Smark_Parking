const PROTECTED_DATABASES = new Set([
    "smart_parking_db",
    "mysql",
    "information_schema",
    "performance_schema",
    "sys"
]);

function assertSafeTestDbConfig(env = process.env) {
    const testDbName = (env.TEST_DB_NAME || "").trim();
    const devDbName = (env.DB_NAME || "smart_parking_db").trim();
    const confirmReset = (env.CONFIRM_TEST_DB_RESET || "").trim().toLowerCase();

    if (!testDbName) {
        return {
            ok: false,
            reason: "TEST_DB_NAME is not configured (refusing to touch development database)."
        };
    }

    if (confirmReset !== "true") {
        return {
            ok: false,
            reason: "CONFIRM_TEST_DB_RESET=true is required to authorize resetting the disposable test database."
        };
    }

    if (!/^[A-Za-z0-9_]+_test$/i.test(testDbName)) {
        return {
            ok: false,
            reason: `TEST_DB_NAME ('${testDbName}') must be alphanumeric/underscores and end with '_test' (for example 'smart_parking_test').`
        };
    }

    if (
        testDbName.toLowerCase() === devDbName.toLowerCase() ||
        PROTECTED_DATABASES.has(testDbName.toLowerCase())
    ) {
        return {
            ok: false,
            reason: `TEST_DB_NAME ('${testDbName}') points to a protected or development database ('${devDbName}').`
        };
    }

    return { ok: true, testDbName, devDbName };
}

async function cleanupTestResources({ bootstrapConn = null, pool = null, testDbName = "" } = {}) {
    const errors = [];

    if (bootstrapConn) {
        try {
            await bootstrapConn.end();
        } catch (err) {
            errors.push(`Bootstrap connection close failed: ${err.message}`);
        }
    }

    if (pool) {
        try {
            if (testDbName) {
                await pool.query(`DROP DATABASE IF EXISTS \`${testDbName}\``);
            }
        } catch (err) {
            errors.push(`Test database drop failed: ${err.message}`);
        } finally {
            try {
                await pool.end();
            } catch (endErr) {
                errors.push(`Pool close failed: ${endErr.message}`);
            }
        }
    }

    return errors;
}

module.exports = {
    PROTECTED_DATABASES,
    assertSafeTestDbConfig,
    cleanupTestResources
};
