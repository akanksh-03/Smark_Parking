require("dotenv").config();

const mysql = require("mysql2/promise");
const { validateTimezoneConfig } = require("../utils/timezone");
const {
    REQUIRED_TABLES,
    getRequiredMigrations,
    checkDatabaseReadiness
} = require("../utils/readiness");

const requiredSettings = ["DB_HOST", "DB_USER", "DB_NAME"];
const missingSettings = requiredSettings.filter((name) => !process.env[name]);

if (missingSettings.length) {
    throw new Error(`Missing MySQL settings: ${missingSettings.join(", ")}`);
}

const { appTimezone: APP_TIMEZONE, dbTimezoneOffset: DB_TIMEZONE_OFFSET } = validateTimezoneConfig();

const db = mysql.createPool({
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    port: Number(process.env.DB_PORT || 3306),
    waitForConnections: true,
    connectionLimit: 10,
    queueLimit: 0,
    decimalNumbers: true,
    charset: "utf8mb4",
    timezone: DB_TIMEZONE_OFFSET
});

// Ensure every pooled MySQL connection sets the server-side session time_zone
// so MySQL functions and TIMESTAMP defaults align with APP_TIMEZONE (+05:30).
if (typeof db.on === "function") {
    db.on("connection", (connection) => {
        connection.query("SET time_zone = ?", [DB_TIMEZONE_OFFSET], (err) => {
            if (err) {
                console.error("Failed to set MySQL session time_zone:", err.message);
            }
        });
    });
}

module.exports = db;
module.exports.APP_TIMEZONE = APP_TIMEZONE;
module.exports.DB_TIMEZONE_OFFSET = DB_TIMEZONE_OFFSET;
module.exports.REQUIRED_TABLES = REQUIRED_TABLES;
module.exports.getRequiredMigrations = getRequiredMigrations;
module.exports.checkDatabaseReadiness = checkDatabaseReadiness;
