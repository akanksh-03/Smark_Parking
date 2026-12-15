const express = require("express");
const session = require("express-session");
const helmet = require("helmet");
const { rateLimit } = require("express-rate-limit");
const path = require("path");

const createAuthRoutes = require("./routes/auth.routes");
const notificationRoutes = require("./routes/notification.routes");
const parkingRoutes = require("./routes/parking.routes");
const bookingRoutes = require("./routes/booking.routes");
const operatorRoutes = require("./routes/operator.routes");
const adminRoutes = require("./routes/admin.routes");

const { csrfProtection } = require("./middleware/csrf.middleware");
const { notFoundApiHandler, errorHandler } = require("./middleware/error.middleware");
const { checkDatabaseReadiness, REQUIRED_TABLES } = require("./utils/readiness");
const { validateTimezoneConfig } = require("./utils/timezone");

function createApp({
    db,
    sessionStore = undefined,
    sessionSecret = process.env.SESSION_SECRET || "dev-test-session-secret-change-in-production",
    enableRateLimit = true,
    cookieSecure = process.env.COOKIE_SECURE !== undefined
        ? process.env.COOKIE_SECURE === "true"
        : process.env.NODE_ENV === "production",
    sessionMaxAgeMs = Number(process.env.SESSION_MAX_AGE_MS || 2 * 60 * 60 * 1000)
} = {}) {
    if (!db) {
        throw new Error("A database pool or adapter must be provided to createApp.");
    }

    const { appTimezone, dbTimezoneOffset } = validateTimezoneConfig();

    const app = express();
    app.set("db", db);

    if (cookieSecure || process.env.TRUST_PROXY === "1" || process.env.TRUST_PROXY === "true") {
        app.set("trust proxy", 1);
    }

    app.use(helmet({
        contentSecurityPolicy: {
            directives: {
                defaultSrc: ["'self'"],
                scriptSrc: ["'self'"],
                styleSrc: ["'self'", "https://cdn.jsdelivr.net"],
                fontSrc: ["'self'", "https://cdn.jsdelivr.net", "data:"],
                imgSrc: ["'self'", "data:"],
                connectSrc: ["'self'"],
                frameAncestors: ["'none'"],
                objectSrc: ["'none'"]
            }
        }
    }));

    app.use(express.json({ limit: "100kb" }));
    app.use(express.urlencoded({ extended: false }));

    const sessionConfig = {
        name: "smartparking.sid",
        secret: sessionSecret,
        resave: false,
        saveUninitialized: false,
        rolling: true,
        cookie: {
            httpOnly: true,
            sameSite: "lax",
            secure: Boolean(cookieSecure),
            maxAge: Number.isFinite(sessionMaxAgeMs) && sessionMaxAgeMs > 0 ? sessionMaxAgeMs : 2 * 60 * 60 * 1000
        }
    };
    if (sessionStore) {
        sessionConfig.store = sessionStore;
    }

    app.use(session(sessionConfig));

    const authLimiter = enableRateLimit
        ? rateLimit({
            windowMs: 15 * 60 * 1000,
            max: 25,
            standardHeaders: true,
            legacyHeaders: false,
            message: {
                success: false,
                message: "Too many authentication attempts. Please try again in 15 minutes."
            }
        })
        : (req, res, next) => next();

    const generalApiLimiter = enableRateLimit
        ? rateLimit({
            windowMs: 15 * 60 * 1000,
            max: 500,
            standardHeaders: true,
            legacyHeaders: false,
            message: {
                success: false,
                message: "Too many requests. Please slow down and try again shortly."
            }
        })
        : (req, res, next) => next();

    app.use("/api", generalApiLimiter);
    app.use("/api", csrfProtection);

    // API Routes
    app.use("/api/auth", createAuthRoutes({ authLimiter }));
    app.use("/api/notifications", notificationRoutes);
    app.use("/api/parking-lots", parkingRoutes);
    app.use("/api/bookings", bookingRoutes);
    app.use("/api/operator", operatorRoutes);
    app.use("/api/admin", adminRoutes);

    app.use("/api", notFoundApiHandler);

    app.get("/health", async (req, res) => {
        try {
            await db.query("SELECT 1");
            res.json({
                success: true,
                status: "ok",
                database: "connected",
                configuredTimezone: appTimezone,
                expectedDbOffset: dbTimezoneOffset
            });
        } catch {
            res.status(503).json({
                success: false,
                status: "error",
                database: "unavailable",
                message: "Cannot reach MySQL database."
            });
        }
    });

    app.get("/ready", async (req, res) => {
        const status = await checkDatabaseReadiness(db, {
            appTimezone,
            expectedOffset: dbTimezoneOffset
        });
        if (!status.ready) {
            return res.status(503).json({
                success: false,
                status: "not_ready",
                message: status.message,
                database: status.database,
                sessionTimeZone: status.sessionTimeZone,
                expectedTimeZone: status.expectedTimeZone,
                timezoneMatches: status.timezoneMatches,
                missingTables: status.missingTables,
                missingMigrations: status.missingMigrations
            });
        }

        return res.json({
            success: true,
            status: "ready",
            database: status.database,
            sessionTimeZone: status.sessionTimeZone,
            expectedTimeZone: status.expectedTimeZone,
            appliedMigrations: status.appliedMigrations,
            latestMigration: status.latestMigration
        });
    });

    // Frontend static files
    app.use(express.static(path.join(__dirname, "../public")));

    app.get("/", (req, res) => {
        res.redirect("/login.html");
    });

    app.use(errorHandler);

    return app;
}

module.exports = { createApp, REQUIRED_TABLES };
