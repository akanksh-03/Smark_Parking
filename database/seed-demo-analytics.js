require("dotenv").config();
const crypto = require("node:crypto");
const bcrypt = require("bcryptjs");
const {
    validatePasswordStrength,
    isValidVehicleNumber,
    parseDateTime,
    formatSqlDateTime
} = require("../src/utils/validators");
const { calculateBookingAmount, NO_SHOW_GRACE_MINUTES } = require("../src/services/bookingLifecycle");

const DEMO_MARKER_PREFIX = "SYNTHETIC_DEMO_ANALYTICS_V1:";
const SURI_EMAIL = "suri.operator@example.test";

const KNOWN_WEAK_DEMO_PASSWORDS = new Set([
    "Admin@1234",
    "Operator@1234",
    "Customer@1234",
    "Driver@1234",
    "password",
    "12345678",
    "Admin123"
]);

const SYNTHETIC_CUSTOMERS = [
    { full_name: "Ananya", email: "ananya.customer@example.test" },
    { full_name: "Neha", email: "neha.customer@example.test" },
    { full_name: "Tejas", email: "tejas.customer@example.test" },
    { full_name: "Rohan", email: "rohan.customer@example.test" },
    { full_name: "Pooja", email: "pooja.customer@example.test" },
    { full_name: "Kiran", email: "kiran.customer@example.test" }
];

const DEMO_FACILITIES = [
    // Hubballi (5 facilities: Sourabh = 3, Suri = 2)
    {
        key: "bvb_campus",
        name: "BVB Campus Parking",
        address: "KLE Technological University / BVB Campus, Vidyanagar, Hubballi, Karnataka 580031",
        city: "Hubballi",
        description: "Simulated parking inventory near KLE Technological University / BVB Campus, Vidyanagar, Hubballi (sample facility data, not an officially operated lot).",
        hourly_rate: 25.00,
        operatorKey: "sourabh",
        slots: { car: 4, bike: 8, ev: 1 }
    },
    {
        key: "hubballi_junction",
        name: "Hubballi Junction Parking",
        address: "Railway Station area, Hubballi, Karnataka 580020",
        city: "Hubballi",
        description: "Simulated parking inventory in the Hubballi Junction Railway Station area (sample facility data, not an officially operated lot).",
        hourly_rate: 40.00,
        operatorKey: "suri",
        slots: { car: 5, bike: 8, ev: 1 }
    },
    {
        key: "durgadbail_circle",
        name: "Durgadbail Circle Parking",
        address: "Durgadbail Circle, Hubballi, Karnataka",
        city: "Hubballi",
        description: "Simulated parking inventory near Durgadbail Circle commercial area, Hubballi (sample facility data, not an officially operated lot).",
        hourly_rate: 30.00,
        operatorKey: "sourabh",
        slots: { car: 3, bike: 4, ev: 0 }
    },
    {
        key: "keshwapur_circle",
        name: "Keshwapur Circle Parking",
        address: "Keshwapur Circle, Hubballi, Karnataka",
        city: "Hubballi",
        description: "Simulated parking inventory near Keshwapur Circle, Hubballi (sample facility data, not an officially operated lot).",
        hourly_rate: 25.00,
        operatorKey: "suri",
        slots: { car: 3, bike: 4, ev: 0 }
    },
    {
        key: "unkal_lake",
        name: "Unkal Lake Parking",
        address: "Unkal Lake, Hubballi, Karnataka",
        city: "Hubballi",
        description: "Simulated parking inventory near Unkal Lake visitor zone, Hubballi (sample facility data, not an officially operated lot).",
        hourly_rate: 30.00,
        operatorKey: "sourabh",
        slots: { car: 3, bike: 3, ev: 1 }
    },

    // Dharwad (6 facilities: Sourabh = 3, Suri = 3)
    {
        key: "shivaji_circle",
        name: "Shivaji Circle Parking",
        address: "Near Shivaji Circle, Maratha Colony, Dharwad, Karnataka 580001",
        city: "Dharwad",
        description: "Simulated parking inventory near the Shivaji Circle landmark in Maratha Colony, Dharwad (sample facility data, not an officially operated lot).",
        hourly_rate: 30.00,
        operatorKey: "suri",
        slots: { car: 4, bike: 8, ev: 0 }
    },
    {
        key: "dharwad_station",
        name: "Dharwad Railway Station Parking",
        address: "Railway Station area, Malmaddi, Dharwad, Karnataka 580007",
        city: "Dharwad",
        description: "Simulated parking inventory near Dharwad Railway Station, Malmaddi (sample facility data, not an officially operated lot).",
        hourly_rate: 35.00,
        operatorKey: "sourabh",
        slots: { car: 5, bike: 8, ev: 1 }
    },
    {
        key: "khadda_bazaar",
        name: "Khadda Bazaar Parking",
        address: "Khadda Bazaar area, Dharwad, Karnataka 580001",
        city: "Dharwad",
        description: "Simulated parking inventory in the Khadda Bazaar market area, Dharwad (sample facility data, not an officially operated lot).",
        hourly_rate: 20.00,
        operatorKey: "suri",
        slots: { car: 3, bike: 7, ev: 0 }
    },
    {
        key: "court_circle",
        name: "Court Circle Parking",
        address: "Court Circle, Dharwad, Karnataka",
        city: "Dharwad",
        description: "Simulated parking inventory near Court Circle, Dharwad (sample facility data, not an officially operated lot).",
        hourly_rate: 30.00,
        operatorKey: "sourabh",
        slots: { car: 3, bike: 3, ev: 0 }
    },
    {
        key: "kcd_circle",
        name: "Karnataka College Circle Parking",
        address: "Karnataka College Circle, Dharwad, Karnataka",
        city: "Dharwad",
        description: "Simulated parking inventory near Karnataka College Circle, Dharwad (sample facility data, not an officially operated lot).",
        hourly_rate: 25.00,
        operatorKey: "suri",
        slots: { car: 3, bike: 3, ev: 0 }
    },
    {
        key: "saptapur_circle",
        name: "Saptapur Circle Parking",
        address: "Saptapur Circle, Dharwad, Karnataka",
        city: "Dharwad",
        description: "Simulated parking inventory near Saptapur Circle, Dharwad (sample facility data, not an officially operated lot).",
        hourly_rate: 25.00,
        operatorKey: "sourabh",
        slots: { car: 2, bike: 3, ev: 0 }
    }
];

function buildFacilitySlotDefinitions(slotCounts) {
    const slots = [];
    for (let i = 1; i <= slotCounts.car; i++) {
        slots.push({ slot_number: `C${String(i).padStart(2, "0")}`, slot_type: "car" });
    }
    for (let i = 1; i <= slotCounts.bike; i++) {
        slots.push({ slot_number: `B${String(i).padStart(2, "0")}`, slot_type: "bike" });
    }
    for (let i = 1; i <= slotCounts.ev; i++) {
        slots.push({ slot_number: `E${String(i).padStart(2, "0")}`, slot_type: "ev" });
    }
    return slots;
}

function validateDemoSeedConfig(env = process.env, { allowNonDefaultDbForTest = false } = {}) {
    const dbName = (env.DB_NAME || "").trim();
    if (!allowNonDefaultDbForTest && dbName !== "smart_parking_db") {
        throw new Error(
            `Refusing demo analytics insertion: DB_NAME must be 'smart_parking_db' (got '${dbName || "unset"}').`
        );
    }

    if (String(env.CONFIRM_DEMO_DATA_INSERTION || "").trim() !== "true") {
        throw new Error(
            "Explicit confirmation required: set CONFIRM_DEMO_DATA_INSERTION=true before running seed-demo-analytics."
        );
    }

    const nodeEnv = (env.NODE_ENV || "").trim().toLowerCase();
    if (nodeEnv === "production" && String(env.ALLOW_DEMO_DATA_IN_PRODUCTION || "").trim() !== "true") {
        throw new Error(
            "Refusing to insert demonstration data in production. Set ALLOW_DEMO_DATA_IN_PRODUCTION=true explicitly if intentional."
        );
    }

    const suriPassword = env.DEMO_OPERATOR_SURI_PASSWORD;
    if (!suriPassword || typeof suriPassword !== "string") {
        throw new Error(
            "Missing DEMO_OPERATOR_SURI_PASSWORD. Provide a strong password via environment configuration."
        );
    }
    if (KNOWN_WEAK_DEMO_PASSWORDS.has(suriPassword)) {
        throw new Error(
            "Refusing known weak demo password in DEMO_OPERATOR_SURI_PASSWORD. Choose a unique strong password."
        );
    }
    const strengthErr = validatePasswordStrength(suriPassword);
    if (strengthErr) {
        throw new Error(`Invalid DEMO_OPERATOR_SURI_PASSWORD: ${strengthErr}`);
    }

    return {
        dbName,
        suriPassword
    };
}

function createPrng(seed = 20261116) {
    let state = seed >>> 0;
    return () => {
        state = (state * 1664525 + 1013904223) >>> 0;
        return state / 4294967296;
    };
}

function addMinutes(date, minutes) {
    return new Date(date.getTime() + minutes * 60000);
}

function generateDayDateStr(dayOffset) {
    const baseUtc = Date.UTC(2026, 10, 16, 12, 0, 0); // 2026-11-16 noon UTC -> exact calendar date shift
    const target = new Date(baseUtc + dayOffset * 86400000);
    const y = target.getUTCFullYear();
    const m = String(target.getUTCMonth() + 1).padStart(2, "0");
    const d = String(target.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
}

/**
 * Deterministically builds exactly 150 historical synthetic bookings spanning
 * 2026-11-16 .. 2026-12-15 (30 days) across the 11 demo facilities and 7 customers:
 * - 120 completed, 18 cancelled, 12 no_show
 * - Varied morning/afternoon/evening windows, durations (1-4 hrs), car/bike/ev slots
 * - Zero overlapping windows on the same slot
 */
function buildSyntheticBookingsPlan({ facilitiesWithSlots, customers }) {
    if (facilitiesWithSlots.length !== 11) {
        throw new Error(`Expected 11 demo facilities, got ${facilitiesWithSlots.length}.`);
    }
    if (customers.length !== 7) {
        throw new Error(`Expected 7 customers (Akanksh + 6 synthetic), got ${customers.length}.`);
    }

    const totalSlots = facilitiesWithSlots.reduce((sum, f) => sum + f.slots.length, 0);
    if (totalSlots !== 101) {
        throw new Error(`Expected 101 demo slots across 11 facilities, got ${totalSlots}.`);
    }

    const rand = createPrng(20261116);

    // 30 calendar days (2026-11-16 Mon .. 2026-12-15 Tue): varied daily volumes summing to 150
    const balancedDailyVolumes = [
        4, 5, 4, 5, 5, 6, 6, // Days 0..6 (35)
        4, 5, 4, 5, 5, 7, 6, // Days 7..13 (36)
        4, 5, 5, 4, 5, 6, 6, // Days 14..20 (35)
        4, 4, 5, 4, 5, 7, 6, // Days 21..27 (35)
        4, 5                 // Days 28..29 (9) -> 35+36+35+35+9 = 150
    ];

    const daySchedule = [];
    for (let dayIdx = 0; dayIdx < 30; dayIdx++) {
        const count = balancedDailyVolumes[dayIdx];
        for (let k = 0; k < count; k++) {
            daySchedule.push(dayIdx);
        }
    }
    if (daySchedule.length !== 150) {
        throw new Error(`Internal schedule bug: expected 150 entries, got ${daySchedule.length}.`);
    }

    // Build exact status pool: 120 completed, 18 cancelled, 12 no_show, deterministically shuffled
    const statusPool = [
        ...Array(120).fill("completed"),
        ...Array(18).fill("cancelled"),
        ...Array(12).fill("no_show")
    ];
    for (let i = statusPool.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [statusPool[i], statusPool[j]] = [statusPool[j], statusPool[i]];
    }

    // Facility weight targets summing to 150 so all 11 lots contribute realistically
    const lotAllocation = [
        { key: "bvb_campus", count: 18 },
        { key: "hubballi_junction", count: 20 },
        { key: "durgadbail_circle", count: 11 },
        { key: "keshwapur_circle", count: 10 },
        { key: "unkal_lake", count: 11 },
        { key: "shivaji_circle", count: 16 },
        { key: "dharwad_station", count: 19 },
        { key: "khadda_bazaar", count: 14 },
        { key: "court_circle", count: 10 },
        { key: "kcd_circle", count: 11 },
        { key: "saptapur_circle", count: 10 }
    ]; // Sum = 18+20+11+10+11+16+19+14+10+11+10 = 150

    const facilityPool = [];
    for (const item of lotAllocation) {
        const fac = facilitiesWithSlots.find((f) => f.key === item.key);
        if (!fac) throw new Error(`Missing demo facility '${item.key}'.`);
        for (let c = 0; c < item.count; c++) {
            facilityPool.push(fac);
        }
    }
    for (let i = facilityPool.length - 1; i > 0; i--) {
        const j = Math.floor(rand() * (i + 1));
        [facilityPool[i], facilityPool[j]] = [facilityPool[j], facilityPool[i]];
    }

    // Ensure every facility receives completed bookings: swap if any lot ended up with 0 completed
    for (const fac of facilitiesWithSlots) {
        const hasCompleted = facilityPool.some((f, idx) => f.key === fac.key && statusPool[idx] === "completed");
        if (!hasCompleted) {
            const facIdx = facilityPool.findIndex((f) => f.key === fac.key);
            const swapIdx = statusPool.findIndex((st, idx) => st === "completed" && facilityPool[idx].key !== fac.key);
            if (facIdx >= 0 && swapIdx >= 0) {
                [statusPool[facIdx], statusPool[swapIdx]] = [statusPool[swapIdx], statusPool[facIdx]];
            }
        }
    }

    const durations = [1, 2, 3, 4];
    const windowBuckets = [
        [8, 9, 10, 11],     // Morning
        [12, 13, 14, 15],   // Afternoon
        [17, 18, 19]        // Evening (latest 4h end = 23:00 same day)
    ];

    const slotIntervals = new Map(); // slot_id -> [{ startMs, endMs }]
    const bookings = [];
    const seriesByCity = {
        Hubballi: ["KA25M", "KA25N", "KA25P", "KA25Q"],
        Dharwad: ["KA63D", "KA63E", "KA63F", "KA63G"]
    };

    for (let i = 0; i < 150; i++) {
        const dayIdx = daySchedule[i];
        const dateStr = generateDayDateStr(dayIdx);
        const facility = facilityPool[i];
        const status = statusPool[i];
        const customer = customers[(i + Math.floor(rand() * customers.length)) % customers.length];
        const durationHours = durations[i % durations.length];

        // Pick EV slot deliberately when facility has EV & every ~10th booking so EV analytics has rich data
        const evSlots = facility.slots.filter((s) => s.slot_type === "ev");
        let preferredPool = facility.slots;
        if (evSlots.length > 0 && i % 6 === 0) {
            preferredPool = evSlots;
        } else {
            const nonEvSlots = facility.slots.filter((s) => s.slot_type !== "ev");
            if (nonEvSlots.length > 0 && rand() < 0.7) {
                preferredPool = nonEvSlots;
            }
        }

        let chosen = null;
        const startSlotOffset = Math.floor(rand() * preferredPool.length);
        const startBucket = i % windowBuckets.length;

        // Try preferred pool first, then all facility slots, adjusting time window so zero overlaps occur
        const candidateSlots = [
            ...preferredPool.slice(startSlotOffset),
            ...preferredPool.slice(0, startSlotOffset),
            ...facility.slots.filter((s) => !preferredPool.includes(s))
        ];

        outer: for (const slot of candidateSlots) {
            for (let bOff = 0; bOff < windowBuckets.length; bOff++) {
                const hours = windowBuckets[(startBucket + bOff) % windowBuckets.length];
                for (let hOff = 0; hOff < hours.length; hOff++) {
                    const startHour = hours[(i + hOff) % hours.length];
                    const minute = (i * 15) % 60;
                    const startStr = `${dateStr}T${String(startHour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
                    const parsedStart = parseDateTime(startStr);
                    const startDate = parsedStart.date;
                    const endDate = addMinutes(startDate, durationHours * 60);

                    const intervals = slotIntervals.get(slot.slot_id) || [];
                    const overlaps = intervals.some(
                        (iv) => iv.startMs < endDate.getTime() && iv.endMs > startDate.getTime()
                    );
                    if (!overlaps) {
                        chosen = { slot, startDate, endDate };
                        intervals.push({ startMs: startDate.getTime(), endMs: endDate.getTime() });
                        slotIntervals.set(slot.slot_id, intervals);
                        break outer;
                    }
                }
            }
        }

        if (!chosen) {
            throw new Error(`Could not find non-overlapping slot in '${facility.name}' on ${dateStr}.`);
        }

        const hourlyRate = Number(facility.hourly_rate).toFixed(2);
        const { chargedHours, totalAmount } = calculateBookingAmount(
            chosen.startDate,
            chosen.endDate,
            hourlyRate
        );

        const createdDate = addMinutes(chosen.startDate, -(120 + (i % 8) * 45));
        let checkedInAt = null;
        let completedAt = null;
        let cancelledAt = null;
        let cancelledBy = null;
        let statusUpdatedBy = facility.operator_id;
        let updatedAtDate = chosen.startDate;

        if (status === "completed") {
            checkedInAt = formatSqlDateTime(addMinutes(chosen.startDate, i % 9));
            const compDate = addMinutes(chosen.endDate, i % 4);
            completedAt = formatSqlDateTime(compDate);
            updatedAtDate = compDate;
        } else if (status === "cancelled") {
            const cancelDate = addMinutes(chosen.startDate, -(45 + (i % 4) * 30));
            cancelledAt = formatSqlDateTime(cancelDate);
            const byCustomer = i % 3 !== 0;
            cancelledBy = byCustomer ? customer.user_id : facility.operator_id;
            statusUpdatedBy = cancelledBy;
            updatedAtDate = cancelDate;
        } else if (status === "no_show") {
            const noShowDate = addMinutes(chosen.startDate, NO_SHOW_GRACE_MINUTES + 5 + (i % 15));
            updatedAtDate = noShowDate;
        }

        const seriesList = seriesByCity[facility.city] || ["KA25M"];
        const prefix = seriesList[i % seriesList.length];
        const vehicleNumber = `${prefix}${String(4101 + i)}`;
        if (!isValidVehicleNumber(vehicleNumber)) {
            throw new Error(`Generated invalid vehicle number '${vehicleNumber}'.`);
        }

        const marker = `${DEMO_MARKER_PREFIX}B${String(i + 1).padStart(3, "0")}`;

        bookings.push({
            marker,
            facility_key: facility.key,
            facility_name: facility.name,
            city: facility.city,
            customer_id: customer.user_id,
            customer_name: customer.full_name,
            slot_id: chosen.slot.slot_id,
            slot_number: chosen.slot.slot_number,
            vehicle_number: vehicleNumber,
            start_time: formatSqlDateTime(chosen.startDate),
            end_time: formatSqlDateTime(chosen.endDate),
            startMs: chosen.startDate.getTime(),
            endMs: chosen.endDate.getTime(),
            total_amount: Number(totalAmount),
            hourly_rate_at_booking: Number(hourlyRate),
            charged_hours: chargedHours,
            booked_slot_type: chosen.slot.slot_type,
            status,
            checked_in_at: checkedInAt,
            completed_at: completedAt,
            cancelled_at: cancelledAt,
            cancelled_by: cancelledBy,
            status_updated_by: statusUpdatedBy,
            status_note: marker,
            created_at: formatSqlDateTime(createdDate),
            updated_at: formatSqlDateTime(updatedAtDate)
        });
    }

    return bookings;
}

async function resolveAndUpdateOperatorsAndAdmin(conn, suriPassword) {
    // 1. Existing Admin -> rename display name only to Kittu
    const [admins] = await conn.execute(
        "SELECT user_id, full_name, email, role, is_active FROM users WHERE role = 'admin' AND is_active = TRUE ORDER BY user_id ASC"
    );
    if (admins.length === 0) {
        throw new Error("No active Admin account found. Run the initial setup/seed before demonstration seeding.");
    }
    const admin = admins[0];
    if (admin.full_name !== "Kittu") {
        await conn.execute("UPDATE users SET full_name = 'Kittu' WHERE user_id = ?", [admin.user_id]);
    }

    // 2. Existing Operator (excluding Suri) -> rename display name only to Sourabh
    const [existingOps] = await conn.execute(
        "SELECT user_id, full_name, email, role, is_active FROM users WHERE role = 'operator' AND email != ? ORDER BY user_id ASC",
        [SURI_EMAIL]
    );
    if (existingOps.length === 0) {
        throw new Error("Existing Operator account (to name 'Sourabh') was not found.");
    }
    const sourabh = existingOps[0];
    if (!sourabh.is_active) {
        throw new Error(`Existing Operator account '${sourabh.email}' is inactive.`);
    }
    if (sourabh.full_name !== "Sourabh") {
        await conn.execute("UPDATE users SET full_name = 'Sourabh' WHERE user_id = ?", [sourabh.user_id]);
    }

    // 3. Create or verify second Operator: Suri
    const [suriRows] = await conn.execute(
        "SELECT user_id, full_name, email, role, is_active FROM users WHERE email = ?",
        [SURI_EMAIL]
    );
    let suriId;
    if (suriRows.length > 0) {
        const existingSuri = suriRows[0];
        if (existingSuri.role !== "operator") {
            throw new Error(`Existing user '${SURI_EMAIL}' has role '${existingSuri.role}', expected 'operator'.`);
        }
        if (!existingSuri.is_active) {
            throw new Error(`Existing operator '${SURI_EMAIL}' is inactive.`);
        }
        if (existingSuri.full_name !== "Suri") {
            await conn.execute("UPDATE users SET full_name = 'Suri' WHERE user_id = ?", [existingSuri.user_id]);
        }
        suriId = existingSuri.user_id;
    } else {
        const suriHash = await bcrypt.hash(suriPassword, 12);
        const [ins] = await conn.execute(
            "INSERT INTO users (full_name, email, password_hash, phone, role, is_active) VALUES ('Suri', ?, ?, NULL, 'operator', TRUE)",
            [SURI_EMAIL, suriHash]
        );
        suriId = ins.insertId;
    }

    // 4. Existing main Customer -> rename display name only to Akanksh
    const syntheticEmails = new Set(SYNTHETIC_CUSTOMERS.map((c) => c.email));
    const [allCustomers] = await conn.execute(
        "SELECT user_id, full_name, email, role, is_active FROM users WHERE role = 'customer' ORDER BY user_id ASC"
    );
    const mainCustomers = allCustomers.filter((u) => !syntheticEmails.has(u.email));
    if (mainCustomers.length === 0) {
        throw new Error("No existing main Customer account (to name 'Akanksh') found.");
    }
    const akanksh = mainCustomers[0];
    if (!akanksh.is_active) {
        throw new Error(`Existing Customer account '${akanksh.email}' is inactive.`);
    }
    if (akanksh.full_name !== "Akanksh") {
        await conn.execute("UPDATE users SET full_name = 'Akanksh' WHERE user_id = ?", [akanksh.user_id]);
    }

    // 5. Ensure all 6 synthetic historical Customer accounts exist idempotently
    const customersList = [{ user_id: Number(akanksh.user_id), full_name: "Akanksh", email: akanksh.email }];
    for (const spec of SYNTHETIC_CUSTOMERS) {
        const [found] = await conn.execute(
            "SELECT user_id, full_name, role FROM users WHERE email = ?",
            [spec.email]
        );
        if (found.length > 0) {
            if (found[0].role !== "customer") {
                throw new Error(`Existing account '${spec.email}' has role '${found[0].role}', expected 'customer'.`);
            }
            if (found[0].full_name !== spec.full_name) {
                await conn.execute("UPDATE users SET full_name = ? WHERE user_id = ?", [spec.full_name, found[0].user_id]);
            }
            customersList.push({
                user_id: Number(found[0].user_id),
                full_name: spec.full_name,
                email: spec.email
            });
        } else {
            const randomSecret = crypto.randomBytes(32).toString("hex");
            const hash = await bcrypt.hash(randomSecret, 12);
            const [ins] = await conn.execute(
                "INSERT INTO users (full_name, email, password_hash, phone, role, is_active) VALUES (?, ?, ?, NULL, 'customer', TRUE)",
                [spec.full_name, spec.email, hash]
            );
            customersList.push({
                user_id: Number(ins.insertId),
                full_name: spec.full_name,
                email: spec.email
            });
        }
    }

    return {
        adminId: Number(admin.user_id),
        operators: {
            sourabh: Number(sourabh.user_id),
            suri: Number(suriId)
        },
        customers: customersList
    };
}

async function ensureDemoFacilitiesAndSlots(conn, operatorIds) {
    const facilitiesWithSlots = [];
    let lotsInserted = 0;
    let slotsInserted = 0;

    for (const fac of DEMO_FACILITIES) {
        const operatorId = operatorIds[fac.operatorKey];
        const [existingLots] = await conn.execute(
            "SELECT lot_id, operator_id FROM parking_lots WHERE name = ?",
            [fac.name]
        );

        let lotId;
        if (existingLots.length > 0) {
            lotId = Number(existingLots[0].lot_id);
        } else {
            const [res] = await conn.execute(
                `INSERT INTO parking_lots
                 (name, address, city, description, hourly_rate, operator_id, operator_can_manage_slots, is_active)
                 VALUES (?, ?, ?, ?, ?, ?, TRUE, TRUE)`,
                [fac.name, fac.address, fac.city, fac.description, fac.hourly_rate.toFixed(2), operatorId]
            );
            lotId = Number(res.insertId);
            lotsInserted++;
        }

        const desiredSlots = buildFacilitySlotDefinitions(fac.slots);
        for (const s of desiredSlots) {
            const [slotRes] = await conn.execute(
                `INSERT IGNORE INTO parking_slots (lot_id, slot_number, slot_type, is_active)
                 VALUES (?, ?, ?, TRUE)`,
                [lotId, s.slot_number, s.slot_type]
            );
            if (slotRes.affectedRows > 0) {
                slotsInserted++;
            }
        }

        const [storedSlots] = await conn.execute(
            `SELECT slot_id, slot_number, slot_type
             FROM parking_slots
             WHERE lot_id = ? AND is_active = TRUE
             ORDER BY slot_id ASC`,
            [lotId]
        );

        facilitiesWithSlots.push({
            ...fac,
            lot_id: lotId,
            operator_id: operatorId,
            slots: storedSlots.map((s) => ({
                slot_id: Number(s.slot_id),
                slot_number: s.slot_number,
                slot_type: s.slot_type
            }))
        });
    }

    return { facilitiesWithSlots, lotsInserted, slotsInserted };
}

async function seedDemoAnalytics(
    targetDb = null,
    env = process.env,
    { allowNonDefaultDbForTest = false, closePool = null } = {}
) {
    const config = validateDemoSeedConfig(env, { allowNonDefaultDbForTest });
    const ownPool = targetDb === null;
    const dbPool = ownPool ? require("../src/config/db") : targetDb;
    const shouldClose = closePool !== null ? closePool : ownPool;

    const conn = await dbPool.getConnection();
    let transactionStarted = false;

    try {
        // Verify schema has Customer migration 004 applied
        const [[dbMeta]] = await conn.query("SELECT DATABASE() AS db_name");
        const connectedDb = (dbMeta?.db_name || "").trim();
        if (!allowNonDefaultDbForTest && connectedDb !== "smart_parking_db") {
            throw new Error(
                `Connected MySQL database is '${connectedDb || "none"}', expected 'smart_parking_db'. Refusing demo insertion.`
            );
        }

        const [cols] = await conn.query(
            `SELECT COLUMN_NAME AS column_name
             FROM INFORMATION_SCHEMA.COLUMNS
             WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'bookings' AND COLUMN_NAME = 'customer_id'`
        );
        if (cols.length === 0) {
            throw new Error(
                "Target database does not have bookings.customer_id. Ensure migration 004_rename_driver_to_customer.sql is already applied before seeding demo analytics."
            );
        }

        await conn.beginTransaction();
        transactionStarted = true;

        const { adminId, operators, customers } = await resolveAndUpdateOperatorsAndAdmin(
            conn,
            config.suriPassword
        );

        const { facilitiesWithSlots, lotsInserted, slotsInserted } = await ensureDemoFacilitiesAndSlots(
            conn,
            operators
        );

        const plan = buildSyntheticBookingsPlan({ facilitiesWithSlots, customers });

        const [existingMarkers] = await conn.execute(
            "SELECT status_note FROM bookings WHERE status_note LIKE ?",
            [`${DEMO_MARKER_PREFIX}%`]
        );
        const presentMarkers = new Set(existingMarkers.map((r) => r.status_note));

        let bookingsInserted = 0;
        for (const b of plan) {
            if (presentMarkers.has(b.marker)) {
                continue;
            }
            await conn.execute(
                `INSERT INTO bookings (
                    customer_id, slot_id, vehicle_number, start_time, end_time,
                    total_amount, hourly_rate_at_booking, charged_hours, booked_slot_type,
                    status, checked_in_at, completed_at, cancelled_at, cancelled_by,
                    status_updated_by, status_note, created_at, updated_at
                 ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    b.customer_id,
                    b.slot_id,
                    b.vehicle_number,
                    b.start_time,
                    b.end_time,
                    b.total_amount.toFixed(2),
                    b.hourly_rate_at_booking.toFixed(2),
                    b.charged_hours,
                    b.booked_slot_type,
                    b.status,
                    b.checked_in_at,
                    b.completed_at,
                    b.cancelled_at,
                    b.cancelled_by,
                    b.status_updated_by,
                    b.status_note,
                    b.created_at,
                    b.updated_at
                ]
            );
            presentMarkers.add(b.marker);
            bookingsInserted++;
        }

        await conn.commit();
        transactionStarted = false;

        return {
            database: connectedDb,
            adminId,
            operators,
            customersCount: customers.length,
            lotsInserted,
            slotsInserted,
            bookingsInserted,
            totalDemoFacilities: facilitiesWithSlots.length,
            totalDemoBookingsPlanned: plan.length
        };
    } catch (err) {
        if (transactionStarted) {
            await conn.rollback();
        }
        throw err;
    } finally {
        conn.release();
        if (shouldClose) {
            await dbPool.end();
        }
    }
}

if (require.main === module) {
    seedDemoAnalytics()
        .then((summary) => {
            console.log(
                `Sample analytics dataset completed on '${summary.database}': ` +
                `${summary.lotsInserted} new locations added (${summary.totalDemoFacilities} sample locations total), ` +
                `${summary.slotsInserted} new slots added, ` +
                `${summary.bookingsInserted} new sample historical bookings inserted (${summary.totalDemoBookingsPlanned} total markers).`
            );
        })
        .catch((err) => {
            console.error("Demonstration analytics seed aborted:", err.message);
            process.exitCode = 1;
        });
}

module.exports = {
    DEMO_MARKER_PREFIX,
    SURI_EMAIL,
    SYNTHETIC_CUSTOMERS,
    DEMO_FACILITIES,
    buildFacilitySlotDefinitions,
    validateDemoSeedConfig,
    buildSyntheticBookingsPlan,
    seedDemoAnalytics
};
