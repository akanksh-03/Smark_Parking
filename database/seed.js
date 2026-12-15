require("dotenv").config();
const bcrypt = require("bcryptjs");
const defaultDb = require("../src/config/db");
const { validatePasswordStrength } = require("../src/utils/validators");

const KNOWN_DEMO_PASSWORDS = new Set([
    "Admin@1234",
    "Operator@1234",
    "Customer@1234",
    "password",
    "12345678",
    "Admin123"
]);

function resolveSeedAccounts(env = process.env) {
    const nodeEnv = (env.NODE_ENV || "").trim().toLowerCase();
    const isDevelopment = nodeEnv === "development";

    const specs = [
        {
            role: "admin",
            full_name: "System Administrator",
            email: (env.SEED_ADMIN_EMAIL || "admin@smartparking.local").trim().toLowerCase(),
            password: env.SEED_ADMIN_PASSWORD,
            devFallback: "Admin@1234",
            envVar: "SEED_ADMIN_PASSWORD",
            phone: "9000000001"
        },
        {
            role: "operator",
            full_name: "Lot Operator",
            email: (env.SEED_OPERATOR_EMAIL || "operator@smartparking.local").trim().toLowerCase(),
            password: env.SEED_OPERATOR_PASSWORD,
            devFallback: "Operator@1234",
            envVar: "SEED_OPERATOR_PASSWORD",
            phone: "9000000002"
        },
        {
            role: "customer",
            full_name: "Demo Customer",
            email: (env.SEED_CUSTOMER_EMAIL || "customer@smartparking.local").trim().toLowerCase(),
            password: env.SEED_CUSTOMER_PASSWORD,
            devFallback: "Customer@1234",
            envVar: "SEED_CUSTOMER_PASSWORD",
            phone: "9000000003"
        }
    ];

    return specs.map((spec) => {
        let password = spec.password;

        if (!password) {
            if (!isDevelopment || env.ALLOW_DEV_DEMO_PASSWORDS !== "true") {
                throw new Error(
                    `Missing ${spec.envVar}. Explicit seed passwords are required unless NODE_ENV=development and ALLOW_DEV_DEMO_PASSWORDS=true.`
                );
            }
            password = spec.devFallback;
        }

        if (!isDevelopment && KNOWN_DEMO_PASSWORDS.has(password)) {
            throw new Error(
                `Refusing to seed known demo password for ${spec.role} outside development (NODE_ENV='${nodeEnv || "unset"}'). Set a strong unique ${spec.envVar}.`
            );
        }

        const strengthError = validatePasswordStrength(password);
        if (strengthError) {
            throw new Error(`Invalid ${spec.envVar}: ${strengthError}`);
        }

        return {
            full_name: spec.full_name,
            email: spec.email,
            password,
            phone: spec.phone,
            role: spec.role
        };
    });
}

async function ensureUser(conn, { full_name, email, password, phone, role }) {
    const [existing] = await conn.execute(
        "SELECT user_id, role, is_active FROM users WHERE email = ?",
        [email]
    );

    if (existing.length > 0) {
        const user = existing[0];
        if (user.role !== role) {
            throw new Error(
                `Existing account '${email}' has role '${user.role}', expected '${role}'. Refusing to modify existing role.`
            );
        }
        if (!user.is_active) {
            throw new Error(
                `Existing ${role} account '${email}' is inactive. Activate it explicitly instead of seeding over it.`
            );
        }
        return user.user_id;
    }

    const hash = await bcrypt.hash(password, 12);
    const [result] = await conn.execute(
        "INSERT INTO users (full_name, email, password_hash, phone, role, is_active) VALUES (?, ?, ?, ?, ?, TRUE)",
        [full_name, email, hash, phone, role]
    );
    return result.insertId;
}

async function seed(targetDb = defaultDb, env = process.env, { closePool = targetDb === defaultDb } = {}) {
    const accounts = resolveSeedAccounts(env);
    const conn = await targetDb.getConnection();
    try {
        await conn.beginTransaction();

        const userIds = {};
        for (const account of accounts) {
            userIds[account.role] = await ensureUser(conn, account);
        }

        const [lots] = await conn.execute("SELECT lot_id FROM parking_lots LIMIT 1");
        if (lots.length === 0) {
            const operatorId = userIds.operator;
            const [lot1] = await conn.execute(
                `INSERT INTO parking_lots (name, address, city, description, hourly_rate, operator_id, operator_can_manage_slots, is_active)
                 VALUES (?, ?, ?, ?, ?, ?, TRUE, TRUE)`,
                ["Central Hub Plaza", "MG Road, Sector 4", "Hubballi", "Covered multi-level parking with EV charging bays.", 40.00, operatorId]
            );
            const [lot2] = await conn.execute(
                `INSERT INTO parking_lots (name, address, city, description, hourly_rate, operator_id, operator_can_manage_slots, is_active)
                 VALUES (?, ?, ?, ?, ?, ?, TRUE, TRUE)`,
                ["Tech Park East", "IT Corridor Main Rd", "Bengaluru", "24/7 security monitored parking near business towers.", 60.00, operatorId]
            );

            const slots = [
                [lot1.insertId, "C01", "car"],
                [lot1.insertId, "C02", "car"],
                [lot1.insertId, "C03", "car"],
                [lot1.insertId, "B01", "bike"],
                [lot1.insertId, "E01", "ev"],
                [lot2.insertId, "A01", "car"],
                [lot2.insertId, "A02", "car"],
                [lot2.insertId, "M01", "bike"],
                [lot2.insertId, "EV01", "ev"]
            ];

            for (const [lotId, slotNum, slotType] of slots) {
                await conn.execute(
                    "INSERT IGNORE INTO parking_slots (lot_id, slot_number, slot_type, is_active) VALUES (?, ?, ?, TRUE)",
                    [lotId, slotNum, slotType]
                );
            }
        }

        await conn.commit();
        console.log("Seed completed successfully.");
        return userIds;
    } catch (err) {
        await conn.rollback();
        throw err;
    } finally {
        conn.release();
        if (closePool) {
            await targetDb.end();
        }
    }
}

if (require.main === module) {
    seed().catch((err) => {
        console.error("Seed failed:", err.message);
        process.exitCode = 1;
    });
}

module.exports = {
    KNOWN_DEMO_PASSWORDS,
    resolveSeedAccounts,
    ensureUser,
    seed
};
