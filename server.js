require("dotenv").config();

const session = require("express-session");
const MySQLStore = require("express-mysql-session")(session);
const db = require("./src/config/db");
const { checkDatabaseReadiness } = require("./src/config/db");
const { createApp } = require("./src/app");

const PORT = Number(process.env.PORT || 3000);
const secret = process.env.SESSION_SECRET;

if (!secret || secret.length < 32 || secret === "replace_with_a_64_char_random_hex_secret") {
    throw new Error("SESSION_SECRET must be set to a strong random string of at least 32 characters.");
}

let sessionStore;
if (process.env.SESSION_STORE !== "memory") {
    sessionStore = new MySQLStore(
        {
            clearExpired: true,
            checkExpirationInterval: 15 * 60 * 1000,
            expiration: Number(process.env.SESSION_MAX_AGE_MS || 2 * 60 * 60 * 1000),
            createDatabaseTable: true,
            schema: {
                tableName: "sessions",
                columnNames: {
                    session_id: "session_id",
                    expires: "expires",
                    data: "data"
                }
            }
        },
        db
    );
    sessionStore.on("error", (err) => {
        console.error("MySQL session store error:", err.message);
    });
}

const app = createApp({
    db,
    sessionStore,
    sessionSecret: secret,
    enableRateLimit: process.env.DISABLE_RATE_LIMIT !== "true"
});

const server = app.listen(PORT, async () => {
    console.log(`HTTP server listening on http://localhost:${PORT} (checking MySQL connectivity...)`);

    const status = await checkDatabaseReadiness(db);
    if (!status.connected) {
        console.error(
            `[DB ERROR] Express started, but MySQL is NOT connected (${process.env.DB_HOST}:${process.env.DB_PORT || 3306}/${process.env.DB_NAME}): ${status.error}. Database-backed endpoints will return 503 until MySQL is reachable.`
        );
        return;
    }

    if (!status.ready) {
        console.warn(
            `[DB WARN] Connected to MySQL database '${status.database}', but readiness checks failed: ${status.message}`
        );
        return;
    }

    console.log(
        `[DB READY] Connected to MySQL database '${status.database}' (session time_zone=${status.sessionTimeZone}). Schema & migration ${status.latestMigration} verified.`
    );
});

let shuttingDown = false;
async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Received ${signal}. Closing server gracefully...`);

    const forceTimer = setTimeout(() => {
        console.error("Forced shutdown after timeout.");
        process.exit(1);
    }, 10000);
    forceTimer.unref();

    try {
        await new Promise((resolve) => server.close(resolve));
        if (sessionStore && typeof sessionStore.close === "function") {
            await sessionStore.close();
        }
        await db.end();
        console.log("Shutdown complete.");
        process.exit(0);
    } catch (err) {
        console.error("Error during shutdown:", err.message);
        process.exit(1);
    }
}

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
