const bcrypt = require("bcryptjs");
const { sendSuccess, sendError } = require("../utils/response");
const {
    VALID_SLOT_TYPES,
    VALID_ROLES,
    VALID_BOOKING_STATUSES,
    parsePositiveInt,
    parseDateOnly,
    formatSqlDateTime,
    resolveReportDateRange,
    normalizeEmail,
    isValidEmail,
    validatePasswordStrength,
    normalizeSlotNumber,
    isValidSlotNumber,
    parsePagination,
    escapeCsvCell
} = require("../utils/validators");
const { validateStatusTransition } = require("../services/bookingLifecycle");
const { logActivity, createNotification } = require("../services/audit.service");

exports.getDashboardStats = async (req, res, next) => {
    try {
        const db = req.app.get("db");
        const nowSql = formatSqlDateTime(new Date());
        const [[stats]] = await db.execute(`
            SELECT
                (SELECT COUNT(*) FROM users) AS total_users,
                (SELECT COUNT(*) FROM users WHERE is_active = TRUE) AS active_users,
                (SELECT COUNT(*) FROM users WHERE role = 'customer') AS total_customers,
                (SELECT COUNT(*) FROM users WHERE role = 'operator') AS total_operators,
                (SELECT COUNT(*) FROM users WHERE role = 'admin') AS total_admins,
                (SELECT COUNT(*) FROM parking_lots) AS total_lots,
                (SELECT COUNT(*) FROM parking_lots WHERE is_active = TRUE) AS active_lots,
                (SELECT COUNT(*) FROM parking_slots) AS total_slots,
                (SELECT COUNT(*) FROM parking_slots s JOIN parking_lots p ON p.lot_id = s.lot_id WHERE s.is_active = TRUE AND p.is_active = TRUE) AS active_slots,
                (SELECT COUNT(DISTINCT s.slot_id)
                 FROM parking_slots s
                 JOIN parking_lots p ON p.lot_id = s.lot_id
                 JOIN bookings b ON b.slot_id = s.slot_id
                 WHERE s.is_active = TRUE AND p.is_active = TRUE
                   AND b.status = 'confirmed'
                   AND b.start_time <= ?
                   AND b.end_time > ?) AS occupied_slots_now,
                (SELECT COUNT(*) FROM bookings) AS total_bookings,
                (SELECT COUNT(*) FROM bookings WHERE status = 'confirmed') AS confirmed_bookings,
                (SELECT COUNT(*) FROM bookings WHERE status = 'confirmed' AND end_time > ?) AS active_bookings,
                (SELECT COUNT(*) FROM bookings WHERE status = 'cancelled') AS cancelled_bookings,
                (SELECT COUNT(*) FROM bookings WHERE status = 'completed') AS completed_bookings,
                (SELECT COUNT(*) FROM bookings WHERE status = 'no_show') AS no_show_bookings,
                (SELECT COALESCE(SUM(total_amount), 0) FROM bookings WHERE status = 'completed') AS completed_revenue,
                (SELECT COALESCE(SUM(total_amount), 0) FROM bookings WHERE status = 'confirmed') AS projected_confirmed_revenue
        `, [nowSql, nowSql, nowSql]);

        const activeSlots = Number(stats.active_slots || 0);
        const occupiedNow = Number(stats.occupied_slots_now || 0);

        return sendSuccess(res, {
            message: "Admin dashboard statistics loaded.",
            data: {
                total_users: Number(stats.total_users || 0),
                active_users: Number(stats.active_users || 0),
                total_customers: Number(stats.total_customers || 0),
                total_operators: Number(stats.total_operators || 0),
                total_admins: Number(stats.total_admins || 0),
                total_lots: Number(stats.total_lots || 0),
                active_lots: Number(stats.active_lots || 0),
                total_slots: Number(stats.total_slots || 0),
                active_slots: activeSlots,
                occupied_slots_now: occupiedNow,
                available_slots_now: Math.max(0, activeSlots - occupiedNow),
                total_bookings: Number(stats.total_bookings || 0),
                confirmed_bookings: Number(stats.confirmed_bookings || 0),
                active_bookings: Number(stats.active_bookings || 0),
                cancelled_bookings: Number(stats.cancelled_bookings || 0),
                completed_bookings: Number(stats.completed_bookings || 0),
                no_show_bookings: Number(stats.no_show_bookings || 0),
                completed_revenue: Number(stats.completed_revenue || 0),
                projected_confirmed_revenue: Number(stats.projected_confirmed_revenue || 0)
            }
        });
    } catch (error) {
        next(error);
    }
};

exports.getAllParkingLots = async (req, res, next) => {
    try {
        const db = req.app.get("db");
        const { search = "", status = "", operatorId = "" } = req.query;

        const nowSql = formatSqlDateTime(new Date());
        const whereClauses = ["1=1"];
        const params = [nowSql, nowSql];

        if (status === "active") {
            whereClauses.push("p.is_active = TRUE");
        } else if (status === "inactive") {
            whereClauses.push("p.is_active = FALSE");
        }

        if (operatorId === "unassigned") {
            whereClauses.push("p.operator_id IS NULL");
        } else if (operatorId) {
            const parsedOp = parsePositiveInt(operatorId);
            if (!parsedOp) return sendError(res, 400, "Invalid operator filter.");
            whereClauses.push("p.operator_id = ?");
            params.push(parsedOp);
        }

        if (typeof search === "string" && search.trim()) {
            const term = `%${search.trim()}%`;
            whereClauses.push("(p.name LIKE ? OR p.city LIKE ? OR p.address LIKE ?)");
            params.push(term, term, term);
        }

        const [lots] = await db.execute(
            `SELECT
                p.lot_id,
                p.name,
                p.address,
                p.city,
                p.description,
                p.hourly_rate,
                p.operator_id,
                p.operator_can_manage_slots,
                p.is_active,
                u.full_name AS operator_name,
                u.email AS operator_email,
                COUNT(DISTINCT s.slot_id) AS total_slots,
                COUNT(DISTINCT CASE WHEN s.is_active = TRUE THEN s.slot_id END) AS active_slots,
                COUNT(DISTINCT CASE
                    WHEN s.is_active = TRUE AND EXISTS (
                        SELECT 1 FROM bookings b
                        WHERE b.slot_id = s.slot_id
                          AND b.status = 'confirmed'
                          AND b.start_time <= ?
                          AND b.end_time > ?
                    )
                    THEN s.slot_id
                END) AS occupied_slots_now
             FROM parking_lots p
             LEFT JOIN users u ON p.operator_id = u.user_id
             LEFT JOIN parking_slots s ON p.lot_id = s.lot_id
             WHERE ${whereClauses.join(" AND ")}
             GROUP BY p.lot_id, u.full_name, u.email
             ORDER BY p.lot_id DESC`,
            params
        );

        return sendSuccess(res, {
            message: "Parking lots loaded.",
            data: lots.map((l) => ({
                lot_id: Number(l.lot_id),
                name: l.name,
                address: l.address,
                city: l.city,
                description: l.description,
                hourly_rate: Number(l.hourly_rate),
                operator_id: l.operator_id ? Number(l.operator_id) : null,
                operator_name: l.operator_name || null,
                operator_email: l.operator_email || null,
                operator_can_manage_slots: Boolean(l.operator_can_manage_slots),
                is_active: Boolean(l.is_active),
                total_slots: Number(l.total_slots || 0),
                active_slots: Number(l.active_slots || 0),
                occupied_slots_now: Number(l.occupied_slots_now || 0)
            }))
        });
    } catch (error) {
        next(error);
    }
};

async function verifyOperatorAssignment(executor, operatorId) {
    if (operatorId === null || operatorId === undefined || operatorId === "") {
        return null;
    }
    const parsed = parsePositiveInt(operatorId);
    if (!parsed) {
        return { error: "Invalid operator ID." };
    }
    const [rows] = await executor.execute(
        "SELECT user_id, role, is_active FROM users WHERE user_id = ?",
        [parsed]
    );
    if (rows.length === 0) {
        return { error: "Selected operator account does not exist." };
    }
    if (rows[0].role !== "operator") {
        return { error: "Assigned user must have the 'operator' role." };
    }
    if (!rows[0].is_active) {
        return { error: "Cannot assign an inactive operator account." };
    }
    return { operatorId: parsed };
}

exports.addParkingLot = async (req, res, next) => {
    try {
        const db = req.app.get("db");
        const {
            name,
            address,
            city,
            description,
            hourly_rate,
            operator_id = null,
            operator_can_manage_slots = true
        } = req.body || {};

        if (
            typeof name !== "string" ||
            typeof address !== "string" ||
            typeof city !== "string" ||
            !name.trim() ||
            !address.trim() ||
            !city.trim()
        ) {
            return sendError(res, 400, "Name, address, and city are required.");
        }

        const trimmedName = name.trim();
        const trimmedAddress = address.trim();
        const trimmedCity = city.trim();

        if (trimmedName.length > 120 || trimmedAddress.length > 255 || trimmedCity.length > 100) {
            return sendError(res, 400, "Lot name, address, or city exceeds maximum allowed length.");
        }

        const rate = Number(hourly_rate);
        if (!Number.isFinite(rate) || rate <= 0 || rate > 99999999.99) {
            return sendError(res, 400, "Enter a valid hourly rate greater than 0.");
        }

        const opCheck = await verifyOperatorAssignment(db, operator_id);
        if (opCheck && opCheck.error) {
            return sendError(res, 400, opCheck.error);
        }
        const assignedOperatorId = opCheck ? opCheck.operatorId : null;
        const canManageSlots = Boolean(operator_can_manage_slots);

        const [result] = await db.execute(
            `INSERT INTO parking_lots
             (name, address, city, description, hourly_rate, operator_id, operator_can_manage_slots, is_active)
             VALUES (?, ?, ?, ?, ?, ?, ?, TRUE)`,
            [
                trimmedName,
                trimmedAddress,
                trimmedCity,
                typeof description === "string" && description.trim() ? description.trim() : null,
                rate.toFixed(2),
                assignedOperatorId,
                canManageSlots
            ]
        );

        await logActivity(db, {
            actorId: req.user.user_id,
            actorRole: "admin",
            action: "LOT_CREATED",
            entityType: "parking_lot",
            entityId: result.insertId,
            details: { name: trimmedName, city: trimmedCity, operator_id: assignedOperatorId }
        });

        return sendSuccess(res, {
            statusCode: 201,
            message: "Parking lot added successfully!",
            data: { lot_id: result.insertId }
        });
    } catch (error) {
        next(error);
    }
};

exports.updateParkingLot = async (req, res, next) => {
    try {
        const db = req.app.get("db");
        const lotId = parsePositiveInt(req.params.lotId);
        if (!lotId) return sendError(res, 400, "Invalid parking lot ID.");

        const {
            name,
            address,
            city,
            description,
            hourly_rate,
            operator_id,
            operator_can_manage_slots
        } = req.body || {};

        const updates = [];
        const values = [];

        if (name !== undefined) {
            if (typeof name !== "string" || !name.trim() || name.trim().length > 120) {
                return sendError(res, 400, "Lot name must be 1 to 120 characters.");
            }
            updates.push("name = ?");
            values.push(name.trim());
        }

        if (address !== undefined) {
            if (typeof address !== "string" || !address.trim() || address.trim().length > 255) {
                return sendError(res, 400, "Address must be 1 to 255 characters.");
            }
            updates.push("address = ?");
            values.push(address.trim());
        }

        if (city !== undefined) {
            if (typeof city !== "string" || !city.trim() || city.trim().length > 100) {
                return sendError(res, 400, "City must be 1 to 100 characters.");
            }
            updates.push("city = ?");
            values.push(city.trim());
        }

        if (description !== undefined) {
            updates.push("description = ?");
            values.push(typeof description === "string" && description.trim() ? description.trim() : null);
        }

        if (hourly_rate !== undefined) {
            const rate = Number(hourly_rate);
            if (!Number.isFinite(rate) || rate <= 0 || rate > 99999999.99) {
                return sendError(res, 400, "Enter a valid hourly rate greater than 0.");
            }
            updates.push("hourly_rate = ?");
            values.push(rate.toFixed(2));
        }

        if (operator_id !== undefined) {
            const opCheck = await verifyOperatorAssignment(db, operator_id);
            if (opCheck && opCheck.error) {
                return sendError(res, 400, opCheck.error);
            }
            updates.push("operator_id = ?");
            values.push(opCheck ? opCheck.operatorId : null);
        }

        if (operator_can_manage_slots !== undefined) {
            if (typeof operator_can_manage_slots !== "boolean") {
                return sendError(res, 400, "Invalid slot management permission flag.");
            }
            updates.push("operator_can_manage_slots = ?");
            values.push(operator_can_manage_slots);
        }

        if (updates.length === 0) {
            return sendError(res, 400, "No valid lot updates provided.");
        }

        values.push(lotId);
        const [result] = await db.execute(
            `UPDATE parking_lots SET ${updates.join(", ")} WHERE lot_id = ?`,
            values
        );

        if (result.affectedRows === 0) {
            return sendError(res, 404, "Parking lot not found.");
        }

        await logActivity(db, {
            actorId: req.user.user_id,
            actorRole: "admin",
            action: "LOT_UPDATED",
            entityType: "parking_lot",
            entityId: lotId,
            details: req.body
        });

        return sendSuccess(res, { message: "Parking lot updated successfully." });
    } catch (error) {
        next(error);
    }
};

exports.updateParkingLotStatus = async (req, res, next) => {
    try {
        const db = req.app.get("db");
        const lotId = parsePositiveInt(req.params.lotId);
        const { is_active } = req.body || {};

        if (!lotId || typeof is_active !== "boolean") {
            return sendError(res, 400, "Invalid parking lot or status.");
        }

        if (!is_active) {
            const nowSql = formatSqlDateTime(new Date());
            const [activeBookings] = await db.execute(
                `SELECT b.booking_id
                 FROM bookings b
                 JOIN parking_slots s ON s.slot_id = b.slot_id
                 WHERE s.lot_id = ? AND b.status = 'confirmed' AND b.end_time > ?
                 LIMIT 1`,
                [lotId, nowSql]
            );
            if (activeBookings.length > 0) {
                return sendError(res, 409, "This lot has an active or upcoming confirmed booking.");
            }
        }

        const [result] = await db.execute(
            "UPDATE parking_lots SET is_active = ? WHERE lot_id = ?",
            [is_active, lotId]
        );
        if (result.affectedRows === 0) {
            return sendError(res, 404, "Parking lot not found.");
        }

        await logActivity(db, {
            actorId: req.user.user_id,
            actorRole: "admin",
            action: is_active ? "LOT_ACTIVATED" : "LOT_DEACTIVATED",
            entityType: "parking_lot",
            entityId: lotId
        });

        return sendSuccess(res, {
            message: `Parking lot ${is_active ? "activated" : "deactivated"}.`
        });
    } catch (error) {
        next(error);
    }
};

exports.getParkingSlots = async (req, res, next) => {
    try {
        const db = req.app.get("db");
        const lotId = parsePositiveInt(req.params.lotId);
        if (!lotId) return sendError(res, 400, "Invalid parking lot ID.");

        const [lots] = await db.execute(
            "SELECT lot_id, name, is_active FROM parking_lots WHERE lot_id = ?",
            [lotId]
        );
        if (lots.length === 0) return sendError(res, 404, "Parking lot not found.");

        const nowSql = formatSqlDateTime(new Date());
        const [slots] = await db.execute(
            `SELECT
                s.slot_id,
                s.lot_id,
                s.slot_number,
                s.slot_type,
                s.is_active,
                EXISTS (
                    SELECT 1 FROM bookings b
                    WHERE b.slot_id = s.slot_id
                      AND b.status = 'confirmed'
                      AND b.start_time <= ?
                      AND b.end_time > ?
                ) AS is_currently_occupied,
                (SELECT COUNT(*) FROM bookings b WHERE b.slot_id = s.slot_id) AS total_bookings_count
             FROM parking_slots s
             WHERE s.lot_id = ?
             ORDER BY s.slot_number`,
            [nowSql, nowSql, lotId]
        );

        return sendSuccess(res, {
            message: "Parking slots loaded.",
            data: slots.map((s) => ({
                slot_id: Number(s.slot_id),
                lot_id: Number(s.lot_id),
                slot_number: s.slot_number,
                slot_type: s.slot_type,
                is_active: Boolean(s.is_active),
                is_currently_occupied: Boolean(s.is_currently_occupied),
                total_bookings_count: Number(s.total_bookings_count || 0)
            }))
        });
    } catch (error) {
        next(error);
    }
};

exports.addParkingSlot = async (req, res, next) => {
    try {
        const db = req.app.get("db");
        const lotId = parsePositiveInt(req.params.lotId);
        const { slot_number, slot_type } = req.body || {};

        if (!lotId) return sendError(res, 400, "Invalid parking lot ID.");

        const slotNumber = normalizeSlotNumber(slot_number);
        if (!isValidSlotNumber(slotNumber)) {
            return sendError(res, 400, "Enter a valid slot number.");
        }
        if (!VALID_SLOT_TYPES.includes(slot_type)) {
            return sendError(res, 400, "Select a valid slot type.");
        }

        const [lots] = await db.execute(
            "SELECT lot_id FROM parking_lots WHERE lot_id = ?",
            [lotId]
        );
        if (lots.length === 0) {
            return sendError(res, 404, "Parking lot not found.");
        }

        const [result] = await db.execute(
            "INSERT INTO parking_slots (lot_id, slot_number, slot_type, is_active) VALUES (?, ?, ?, TRUE)",
            [lotId, slotNumber, slot_type]
        );

        await logActivity(db, {
            actorId: req.user.user_id,
            actorRole: "admin",
            action: "SLOT_CREATED",
            entityType: "parking_slot",
            entityId: result.insertId,
            details: { lot_id: lotId, slot_number: slotNumber, slot_type }
        });

        return sendSuccess(res, {
            statusCode: 201,
            message: "Parking slot added successfully!",
            data: { slot_id: result.insertId }
        });
    } catch (error) {
        if (error.code === "ER_DUP_ENTRY") {
            return sendError(res, 409, "This slot number already exists in this parking lot.");
        }
        next(error);
    }
};

exports.updateParkingSlot = async (req, res, next) => {
    const db = req.app.get("db");
    let connection;
    let transactionStarted = false;

    try {
        const slotId = parsePositiveInt(req.params.slotId);
        if (!slotId) return sendError(res, 400, "Invalid slot ID.");

        const { slot_number, slot_type, is_active } = req.body || {};
        const updates = [];
        const values = [];

        if (slot_number !== undefined) {
            const number = normalizeSlotNumber(slot_number);
            if (!isValidSlotNumber(number)) return sendError(res, 400, "Invalid slot number.");
            updates.push("slot_number = ?");
            values.push(number);
        }
        if (slot_type !== undefined) {
            if (!VALID_SLOT_TYPES.includes(slot_type)) return sendError(res, 400, "Invalid slot type.");
            updates.push("slot_type = ?");
            values.push(slot_type);
        }
        if (is_active !== undefined) {
            if (typeof is_active !== "boolean") return sendError(res, 400, "Invalid active status.");
            updates.push("is_active = ?");
            values.push(is_active);
        }
        if (updates.length === 0) {
            return sendError(res, 400, "No valid changes provided.");
        }

        connection = await db.getConnection();
        await connection.beginTransaction();
        transactionStarted = true;

        const [slots] = await connection.execute(
            "SELECT slot_id FROM parking_slots WHERE slot_id = ? FOR UPDATE",
            [slotId]
        );
        if (slots.length === 0) {
            await connection.rollback();
            transactionStarted = false;
            return sendError(res, 404, "Parking slot not found.");
        }

        if (is_active === false) {
            const nowSql = formatSqlDateTime(new Date());
            const [bookings] = await connection.execute(
                `SELECT booking_id FROM bookings
                 WHERE slot_id = ? AND status = 'confirmed' AND end_time > ?
                 LIMIT 1`,
                [slotId, nowSql]
            );
            if (bookings.length > 0) {
                await connection.rollback();
                transactionStarted = false;
                return sendError(res, 409, "Cannot deactivate a slot with an active or upcoming booking.");
            }
        }

        values.push(slotId);
        await connection.execute(
            `UPDATE parking_slots SET ${updates.join(", ")} WHERE slot_id = ?`,
            values
        );

        await logActivity(connection, {
            actorId: req.user.user_id,
            actorRole: "admin",
            action: "SLOT_UPDATED",
            entityType: "parking_slot",
            entityId: slotId,
            details: req.body
        });

        await connection.commit();
        transactionStarted = false;

        return sendSuccess(res, { message: "Parking slot updated successfully!" });
    } catch (error) {
        if (connection && transactionStarted) await connection.rollback();
        if (error.code === "ER_DUP_ENTRY") {
            return sendError(res, 409, "That slot number already exists in this parking lot.");
        }
        next(error);
    } finally {
        if (connection) connection.release();
    }
};

exports.deleteParkingSlot = async (req, res, next) => {
    const db = req.app.get("db");
    let connection;
    let transactionStarted = false;

    try {
        const slotId = parsePositiveInt(req.params.slotId);
        if (!slotId) return sendError(res, 400, "Invalid slot ID.");

        connection = await db.getConnection();
        await connection.beginTransaction();
        transactionStarted = true;

        const [slots] = await connection.execute(
            "SELECT slot_id, lot_id, slot_number FROM parking_slots WHERE slot_id = ? FOR UPDATE",
            [slotId]
        );
        if (slots.length === 0) {
            await connection.rollback();
            transactionStarted = false;
            return sendError(res, 404, "Parking slot not found.");
        }

        const [[history]] = await connection.execute(
            "SELECT COUNT(*) AS total FROM bookings WHERE slot_id = ?",
            [slotId]
        );
        if (Number(history.total) > 0) {
            await connection.rollback();
            transactionStarted = false;
            return sendError(res, 409, "Cannot delete a slot with existing booking history. Deactivate it instead.");
        }

        await connection.execute("DELETE FROM parking_slots WHERE slot_id = ?", [slotId]);

        await logActivity(connection, {
            actorId: req.user.user_id,
            actorRole: "admin",
            action: "SLOT_DELETED",
            entityType: "parking_slot",
            entityId: slotId,
            details: { lot_id: slots[0].lot_id, slot_number: slots[0].slot_number }
        });

        await connection.commit();
        transactionStarted = false;

        return sendSuccess(res, { message: "Parking slot deleted permanently." });
    } catch (error) {
        if (connection && transactionStarted) await connection.rollback();
        next(error);
    } finally {
        if (connection) connection.release();
    }
};

exports.getSlotBookings = async (req, res, next) => {
    try {
        const db = req.app.get("db");
        const slotId = parsePositiveInt(req.params.slotId);
        if (!slotId) return sendError(res, 400, "Invalid slot ID.");

        const [rows] = await db.execute(
            `SELECT
                b.booking_id,
                u.full_name AS customer_name,
                b.vehicle_number,
                DATE_FORMAT(b.start_time, '%Y-%m-%d %H:%i:%s') AS start_time,
                DATE_FORMAT(b.end_time, '%Y-%m-%d %H:%i:%s') AS end_time,
                b.total_amount,
                b.hourly_rate_at_booking,
                b.charged_hours,
                b.booked_slot_type,
                b.status
             FROM bookings b
             JOIN users u ON b.customer_id = u.user_id
             WHERE b.slot_id = ?
             ORDER BY b.start_time DESC
             LIMIT 30`,
            [slotId]
        );

        return sendSuccess(res, {
            message: "Slot booking history loaded.",
            data: rows
        });
    } catch (error) {
        next(error);
    }
};

exports.getAllUsers = async (req, res, next) => {
    try {
        const db = req.app.get("db");
        const { search = "", role = "", status = "" } = req.query;
        const { page, limit, offset } = parsePagination(req.query, 50, 100);

        const nowSql = formatSqlDateTime(new Date());
        const whereClauses = ["1=1"];
        const params = [nowSql, nowSql];

        if (role && role !== "all") {
            if (!VALID_ROLES.includes(role)) return sendError(res, 400, "Invalid role filter.");
            whereClauses.push("u.role = ?");
            params.push(role);
        }

        if (status === "active") {
            whereClauses.push("u.is_active = TRUE");
        } else if (status === "inactive") {
            whereClauses.push("u.is_active = FALSE");
        }

        if (typeof search === "string" && search.trim()) {
            const term = `%${search.trim()}%`;
            whereClauses.push("(u.full_name LIKE ? OR u.email LIKE ? OR COALESCE(u.phone, '') LIKE ?)");
            params.push(term, term, term);
        }

        const whereSql = whereClauses.join(" AND ");

        const [[countRow]] = await db.execute(
            `SELECT COUNT(*) AS total FROM users u WHERE ${whereSql}`,
            params
        );

        const [users] = await db.execute(
            `SELECT
                u.user_id,
                u.full_name,
                u.email,
                u.phone,
                u.role,
                u.is_active,
                DATE_FORMAT(u.created_at, '%Y-%m-%d %H:%i:%s') AS created_at,
                (SELECT COUNT(*) FROM parking_lots p WHERE p.operator_id = u.user_id) AS assigned_lots_count,
                (SELECT COUNT(*) FROM bookings b WHERE b.customer_id = u.user_id) AS bookings_count
             FROM users u
             WHERE ${whereSql}
             ORDER BY u.user_id DESC
             LIMIT ${limit} OFFSET ${offset}`,
            params
        );

        const total = Number(countRow.total || 0);
        return sendSuccess(res, {
            message: "Users loaded.",
            data: users.map((u) => ({
                user_id: Number(u.user_id),
                full_name: u.full_name,
                email: u.email,
                phone: u.phone || null,
                role: u.role,
                is_active: Boolean(u.is_active),
                created_at: u.created_at,
                assigned_lots_count: Number(u.assigned_lots_count || 0),
                bookings_count: Number(u.bookings_count || 0)
            })),
            meta: {
                page,
                limit,
                total,
                totalPages: Math.max(1, Math.ceil(total / limit))
            }
        });
    } catch (error) {
        next(error);
    }
};

exports.createUser = async (req, res, next) => {
    try {
        const db = req.app.get("db");
        const { full_name, email, phone, password, role = "operator" } = req.body || {};

        if (typeof full_name !== "string" || typeof email !== "string" || typeof password !== "string" || !full_name.trim() || !email.trim()) {
            return sendError(res, 400, "Full name, email, and password are required.");
        }

        const trimmedName = full_name.trim();
        if (trimmedName.length < 2 || trimmedName.length > 100) {
            return sendError(res, 400, "Full name must be between 2 and 100 characters.");
        }

        const normalizedEmail = normalizeEmail(email);
        if (!isValidEmail(normalizedEmail)) {
            return sendError(res, 400, "Enter a valid email address.");
        }

        if (!VALID_ROLES.includes(role)) {
            return sendError(res, 400, "Select a valid role.");
        }

        const passwordErr = validatePasswordStrength(password);
        if (passwordErr) {
            return sendError(res, 400, passwordErr);
        }

        let normalizedPhone = null;
        if (phone !== undefined && phone !== null && phone !== "") {
            if (typeof phone !== "string" || phone.trim().length > 20 || !/^[0-9+\-() ]{6,20}$/.test(phone.trim())) {
                return sendError(res, 400, "Enter a valid phone number.");
            }
            normalizedPhone = phone.trim();
        }

        const hash = await bcrypt.hash(password, 12);
        const [result] = await db.execute(
            `INSERT INTO users (full_name, email, password_hash, phone, role, is_active)
             VALUES (?, ?, ?, ?, ?, TRUE)`,
            [trimmedName, normalizedEmail, hash, normalizedPhone, role]
        );

        await logActivity(db, {
            actorId: req.user.user_id,
            actorRole: "admin",
            action: "USER_CREATED",
            entityType: "user",
            entityId: result.insertId,
            details: { email: normalizedEmail, role }
        });

        return sendSuccess(res, {
            statusCode: 201,
            message: `${role.charAt(0).toUpperCase() + role.slice(1)} account created successfully.`,
            data: { user_id: result.insertId }
        });
    } catch (error) {
        if (error.code === "ER_DUP_ENTRY") {
            return sendError(res, 409, "Email is already registered.");
        }
        next(error);
    }
};

exports.updateUser = async (req, res, next) => {
    const db = req.app.get("db");
    let connection;
    let transactionStarted = false;

    try {
        const userId = parsePositiveInt(req.params.userId);
        if (!userId) return sendError(res, 400, "Invalid user ID.");

        const { full_name, phone, role } = req.body || {};
        const updates = [];
        const values = [];

        if (full_name !== undefined) {
            if (typeof full_name !== "string" || full_name.trim().length < 2 || full_name.trim().length > 100) {
                return sendError(res, 400, "Full name must be 2 to 100 characters.");
            }
            updates.push("full_name = ?");
            values.push(full_name.trim());
        }

        if (phone !== undefined) {
            if (phone === null || phone === "") {
                updates.push("phone = NULL");
            } else if (typeof phone !== "string" || phone.trim().length > 20 || !/^[0-9+\-() ]{6,20}$/.test(phone.trim())) {
                return sendError(res, 400, "Enter a valid phone number.");
            } else {
                updates.push("phone = ?");
                values.push(phone.trim());
            }
        }

        if (role !== undefined) {
            if (!VALID_ROLES.includes(role)) {
                return sendError(res, 400, "Invalid role.");
            }
            if (userId === req.user.user_id && role !== "admin") {
                return sendError(res, 409, "You cannot remove your own admin role.");
            }
            updates.push("role = ?");
            values.push(role);
        }

        if (updates.length === 0) {
            return sendError(res, 400, "No valid user fields provided.");
        }

        connection = await db.getConnection();
        await connection.beginTransaction();
        transactionStarted = true;

        const [users] = await connection.execute(
            "SELECT user_id, role, is_active FROM users WHERE user_id = ? FOR UPDATE",
            [userId]
        );
        if (users.length === 0) {
            await connection.rollback();
            transactionStarted = false;
            return sendError(res, 404, "User not found.");
        }

        const existing = users[0];
        if (existing.role === "admin" && role && role !== "admin") {
            const [[adminCount]] = await connection.execute(
                "SELECT COUNT(*) AS total FROM users WHERE role = 'admin' AND is_active = TRUE"
            );
            if (Number(adminCount.total) <= 1) {
                await connection.rollback();
                transactionStarted = false;
                return sendError(res, 409, "At least one active admin must remain.");
            }
        }

        values.push(userId);
        await connection.execute(
            `UPDATE users SET ${updates.join(", ")} WHERE user_id = ?`,
            values
        );

        // If user was an operator and is no longer an operator, unassign lots safely without disrupting bookings
        if (existing.role === "operator" && role && role !== "operator") {
            await connection.execute(
                "UPDATE parking_lots SET operator_id = NULL WHERE operator_id = ?",
                [userId]
            );
        }

        await logActivity(connection, {
            actorId: req.user.user_id,
            actorRole: "admin",
            action: "USER_UPDATED",
            entityType: "user",
            entityId: userId,
            details: { full_name, phone, role }
        });

        await connection.commit();
        transactionStarted = false;

        return sendSuccess(res, { message: "User updated successfully." });
    } catch (error) {
        if (connection && transactionStarted) await connection.rollback();
        next(error);
    } finally {
        if (connection) connection.release();
    }
};

exports.updateUserStatus = async (req, res, next) => {
    const db = req.app.get("db");
    let connection;
    let transactionStarted = false;

    try {
        const userId = parsePositiveInt(req.params.userId);
        const { is_active } = req.body || {};

        if (!userId || typeof is_active !== "boolean") {
            return sendError(res, 400, "Invalid user ID or status.");
        }

        if (userId === req.user.user_id && is_active === false) {
            return sendError(res, 409, "You cannot deactivate your own account.");
        }

        connection = await db.getConnection();
        await connection.beginTransaction();
        transactionStarted = true;

        const [users] = await connection.execute(
            "SELECT user_id, role, is_active FROM users WHERE user_id = ? FOR UPDATE",
            [userId]
        );
        if (users.length === 0) {
            await connection.rollback();
            transactionStarted = false;
            return sendError(res, 404, "User not found.");
        }

        if (users[0].role === "admin" && is_active === false) {
            const [[count]] = await connection.execute(
                "SELECT COUNT(*) AS total FROM users WHERE role = 'admin' AND is_active = TRUE"
            );
            if (Number(count.total) <= 1) {
                await connection.rollback();
                transactionStarted = false;
                return sendError(res, 409, "At least one active admin must remain.");
            }
        }

        await connection.execute(
            "UPDATE users SET is_active = ? WHERE user_id = ?",
            [is_active, userId]
        );

        let assignedLotNote = "";
        if (users[0].role === "operator" && is_active === false) {
            const [[lotCount]] = await connection.execute(
                "SELECT COUNT(*) AS total FROM parking_lots WHERE operator_id = ?",
                [userId]
            );
            if (Number(lotCount.total) > 0) {
                assignedLotNote = ` Note: ${lotCount.total} parking lot(s) remain linked for reassignment.`;
            }
        }

        await logActivity(connection, {
            actorId: req.user.user_id,
            actorRole: "admin",
            action: is_active ? "USER_ACTIVATED" : "USER_DEACTIVATED",
            entityType: "user",
            entityId: userId
        });

        await connection.commit();
        transactionStarted = false;

        return sendSuccess(res, {
            message: `${is_active ? "User activated" : "User deactivated"} successfully.${assignedLotNote}`
        });
    } catch (error) {
        if (connection && transactionStarted) await connection.rollback();
        next(error);
    } finally {
        if (connection) connection.release();
    }
};

exports.getOperators = async (req, res, next) => {
    try {
        const db = req.app.get("db");
        const [operators] = await db.query(`
            SELECT
                u.user_id,
                u.full_name,
                u.email,
                u.phone,
                u.is_active,
                DATE_FORMAT(u.created_at, '%Y-%m-%d %H:%i:%s') AS created_at,
                COUNT(DISTINCT p.lot_id) AS assigned_lots_count,
                GROUP_CONCAT(DISTINCT p.name ORDER BY p.name SEPARATOR ', ') AS assigned_lot_names,
                (SELECT COUNT(*) FROM activity_logs al WHERE al.actor_id = u.user_id) AS actions_count
            FROM users u
            LEFT JOIN parking_lots p ON p.operator_id = u.user_id
            WHERE u.role = 'operator'
            GROUP BY u.user_id
            ORDER BY u.user_id DESC
        `);

        return sendSuccess(res, {
            message: "Operators loaded.",
            data: operators.map((op) => ({
                user_id: Number(op.user_id),
                full_name: op.full_name,
                email: op.email,
                phone: op.phone || null,
                is_active: Boolean(op.is_active),
                created_at: op.created_at,
                assigned_lots_count: Number(op.assigned_lots_count || 0),
                assigned_lot_names: op.assigned_lot_names || "",
                actions_count: Number(op.actions_count || 0)
            }))
        });
    } catch (error) {
        next(error);
    }
};

exports.getAllBookings = async (req, res, next) => {
    try {
        const db = req.app.get("db");
        const {
            search = "",
            lotId = "",
            operatorId = "",
            status = "",
            dateFrom = "",
            dateTo = ""
        } = req.query;
        const { page, limit, offset } = parsePagination(req.query, 30, 100);

        const nowSql = formatSqlDateTime(new Date());
        const whereClauses = ["1=1"];
        const params = [nowSql, nowSql];

        if (lotId) {
            const parsedLot = parsePositiveInt(lotId);
            if (!parsedLot) return sendError(res, 400, "Invalid parking lot filter.");
            whereClauses.push("p.lot_id = ?");
            params.push(parsedLot);
        }

        if (operatorId) {
            const parsedOp = parsePositiveInt(operatorId);
            if (!parsedOp) return sendError(res, 400, "Invalid operator filter.");
            whereClauses.push("p.operator_id = ?");
            params.push(parsedOp);
        }

        if (status && status !== "all") {
            if (!VALID_BOOKING_STATUSES.includes(status)) {
                return sendError(res, 400, "Invalid booking status filter.");
            }
            whereClauses.push("b.status = ?");
            params.push(status);
        }

        let parsedFrom = null;
        let parsedTo = null;
        if (dateFrom) {
            parsedFrom = parseDateOnly(dateFrom);
            if (!parsedFrom) return sendError(res, 400, "Invalid dateFrom format. Use YYYY-MM-DD.");
        }
        if (dateTo) {
            parsedTo = parseDateOnly(dateTo);
            if (!parsedTo) return sendError(res, 400, "Invalid dateTo format. Use YYYY-MM-DD.");
        }
        if (parsedFrom && parsedTo && parsedFrom > parsedTo) {
            return sendError(res, 400, "dateFrom cannot be after dateTo.");
        }
        if (parsedFrom) {
            whereClauses.push("b.start_time >= ?");
            params.push(`${parsedFrom} 00:00:00`);
        }
        if (parsedTo) {
            whereClauses.push("b.start_time <= ?");
            params.push(`${parsedTo} 23:59:59`);
        }

        if (typeof search === "string" && search.trim()) {
            const term = `%${search.trim()}%`;
            whereClauses.push("(CAST(b.booking_id AS CHAR) LIKE ? OR u.full_name LIKE ? OR u.email LIKE ? OR b.vehicle_number LIKE ? OR p.name LIKE ?)");
            params.push(term, term, term, term, term);
        }

        const whereSql = whereClauses.join(" AND ");

        const [[countRow]] = await db.execute(
            `SELECT COUNT(*) AS total
             FROM bookings b
             JOIN users u ON b.customer_id = u.user_id
             JOIN parking_slots s ON b.slot_id = s.slot_id
             JOIN parking_lots p ON s.lot_id = p.lot_id
             WHERE ${whereSql}`,
            params
        );

        const [bookings] = await db.execute(
            `SELECT
                b.booking_id,
                u.full_name AS customer_name,
                u.email AS customer_email,
                u.phone AS customer_phone,
                b.vehicle_number,
                p.lot_id,
                p.name AS parking_lot,
                op.full_name AS operator_name,
                s.slot_number,
                COALESCE(b.booked_slot_type, s.slot_type) AS slot_type,
                b.booked_slot_type,
                b.hourly_rate_at_booking,
                b.charged_hours,
                DATE_FORMAT(b.start_time, '%Y-%m-%d %H:%i:%s') AS start_time,
                DATE_FORMAT(b.end_time, '%Y-%m-%d %H:%i:%s') AS end_time,
                DATE_FORMAT(b.checked_in_at, '%Y-%m-%d %H:%i:%s') AS checked_in_at,
                b.total_amount,
                b.status,
                b.status_note
             FROM bookings b
             JOIN users u ON b.customer_id = u.user_id
             JOIN parking_slots s ON b.slot_id = s.slot_id
             JOIN parking_lots p ON s.lot_id = p.lot_id
             LEFT JOIN users op ON p.operator_id = op.user_id
             WHERE ${whereSql}
             ORDER BY b.created_at DESC, b.booking_id DESC
             LIMIT ${limit} OFFSET ${offset}`,
            params
        );

        const total = Number(countRow.total || 0);
        return sendSuccess(res, {
            message: "All bookings loaded.",
            data: bookings.map((b) => ({
                ...b,
                booking_id: Number(b.booking_id),
                lot_id: Number(b.lot_id),
                total_amount: Number(b.total_amount),
                hourly_rate_at_booking: b.hourly_rate_at_booking !== null && b.hourly_rate_at_booking !== undefined
                    ? Number(b.hourly_rate_at_booking)
                    : null,
                charged_hours: b.charged_hours !== null && b.charged_hours !== undefined
                    ? Number(b.charged_hours)
                    : null
            })),
            meta: {
                page,
                limit,
                total,
                totalPages: Math.max(1, Math.ceil(total / limit))
            }
        });
    } catch (error) {
        next(error);
    }
};

exports.updateBookingStatus = async (req, res, next) => {
    const db = req.app.get("db");
    let connection;
    let transactionStarted = false;

    try {
        const bookingId = parsePositiveInt(req.params.bookingId);
        if (!bookingId) return sendError(res, 400, "Invalid booking ID.");

        const { status, early_checkout, note = "" } = req.body || {};
        if (!["completed", "no_show", "cancelled"].includes(status)) {
            return sendError(res, 400, "Select a valid target status (completed, no_show, cancelled).");
        }
        if (early_checkout !== undefined && typeof early_checkout !== "boolean") {
            return sendError(res, 400, "early_checkout must be a boolean.");
        }
        const isEarlyCheckout = early_checkout === true;

        const sanitizedNote = typeof note === "string" && note.trim() ? note.trim().slice(0, 255) : null;

        connection = await db.getConnection();
        await connection.beginTransaction();
        transactionStarted = true;

        const [rows] = await connection.execute(
            `SELECT
                b.booking_id,
                b.customer_id,
                b.status,
                DATE_FORMAT(b.start_time, '%Y-%m-%d %H:%i:%s') AS start_time,
                DATE_FORMAT(b.end_time, '%Y-%m-%d %H:%i:%s') AS end_time,
                DATE_FORMAT(b.checked_in_at, '%Y-%m-%d %H:%i:%s') AS checked_in_at,
                p.name AS parking_lot,
                s.slot_number
             FROM bookings b
             JOIN parking_slots s ON b.slot_id = s.slot_id
             JOIN parking_lots p ON s.lot_id = p.lot_id
             WHERE b.booking_id = ?
             FOR UPDATE`,
            [bookingId]
        );

        if (rows.length === 0) {
            await connection.rollback();
            transactionStarted = false;
            return sendError(res, 404, "Booking not found.");
        }

        const booking = rows[0];
        const transition = validateStatusTransition(booking, status, {
            actorRole: "admin",
            earlyCheckout: isEarlyCheckout
        });

        if (transition.status === "completed") {
            await connection.execute(
                `UPDATE bookings
                 SET status = 'completed',
                     checked_in_at = COALESCE(checked_in_at, ?),
                     completed_at = ?,
                     status_updated_by = ?,
                     status_note = ?
                 WHERE booking_id = ?`,
                [transition.checkedInAt, transition.completedAt, req.user.user_id, sanitizedNote || "Completed by admin", bookingId]
            );
        } else if (transition.status === "no_show") {
            await connection.execute(
                `UPDATE bookings
                 SET status = 'no_show', status_updated_by = ?, status_note = ?
                 WHERE booking_id = ?`,
                [req.user.user_id, sanitizedNote || "Marked no-show by admin", bookingId]
            );
        } else if (transition.status === "cancelled") {
            await connection.execute(
                `UPDATE bookings
                 SET status = 'cancelled',
                     cancelled_at = ?,
                     cancelled_by = ?,
                     status_updated_by = ?,
                     status_note = ?
                 WHERE booking_id = ?`,
                [transition.cancelledAt, req.user.user_id, req.user.user_id, sanitizedNote || "Cancelled by admin", bookingId]
            );
        }

        await createNotification(connection, {
            userId: booking.customer_id,
            title: `Booking ${transition.status.replace("_", " ")}`,
            message: `Booking #${bookingId} at ${booking.parking_lot} (Slot ${booking.slot_number}) was updated to ${transition.status} by administrator.`,
            type: `booking_${transition.status}`,
            relatedBookingId: bookingId
        });

        await logActivity(connection, {
            actorId: req.user.user_id,
            actorRole: "admin",
            action: `ADMIN_BOOKING_${transition.status.toUpperCase()}`,
            entityType: "booking",
            entityId: bookingId,
            details: { note: sanitizedNote, early_checkout: isEarlyCheckout }
        });

        await connection.commit();
        transactionStarted = false;

        return sendSuccess(res, { message: `Booking updated to ${transition.status}.` });
    } catch (error) {
        if (connection && transactionStarted) await connection.rollback();
        next(error);
    } finally {
        if (connection) connection.release();
    }
};

exports.getReports = async (req, res, next) => {
    try {
        const db = req.app.get("db");
        const { dateFrom, dateTo } = resolveReportDateRange(req.query);
        const granularity = ["daily", "weekly", "monthly"].includes(req.query.granularity)
            ? req.query.granularity
            : "daily";

        const periodExpr = granularity === "monthly"
            ? "DATE_FORMAT(b.start_time, '%Y-%m')"
            : granularity === "weekly"
                ? "DATE_FORMAT(DATE_SUB(b.start_time, INTERVAL WEEKDAY(b.start_time) DAY), '%Y-%m-%d')"
                : "DATE_FORMAT(b.start_time, '%Y-%m-%d')";

        const startBound = `${dateFrom} 00:00:00`;
        const endBound = `${dateTo} 23:59:59`;

        const [trends] = await db.execute(
            `SELECT
                ${periodExpr} AS period,
                COUNT(*) AS total_bookings,
                SUM(CASE WHEN b.status = 'confirmed' THEN 1 ELSE 0 END) AS confirmed,
                SUM(CASE WHEN b.status = 'completed' THEN 1 ELSE 0 END) AS completed,
                SUM(CASE WHEN b.status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled,
                SUM(CASE WHEN b.status = 'no_show' THEN 1 ELSE 0 END) AS no_show,
                COALESCE(SUM(CASE WHEN b.status = 'completed' THEN b.total_amount ELSE 0 END), 0) AS completed_revenue,
                COALESCE(SUM(CASE WHEN b.status = 'confirmed' THEN b.total_amount ELSE 0 END), 0) AS confirmed_revenue
             FROM bookings b
             WHERE b.start_time >= ? AND b.start_time <= ?
             GROUP BY period
             ORDER BY period ASC`,
            [startBound, endBound]
        );

        const [statusDistribution] = await db.execute(
            `SELECT status, COUNT(*) AS count, COALESCE(SUM(total_amount), 0) AS amount
             FROM bookings
             WHERE start_time >= ? AND start_time <= ?
             GROUP BY status`,
            [startBound, endBound]
        );

        const [lotUtilization] = await db.execute(
            `SELECT
                p.lot_id,
                p.name,
                p.city,
                COUNT(DISTINCT s.slot_id) AS total_slots,
                COUNT(b.booking_id) AS total_bookings,
                SUM(CASE WHEN b.status = 'completed' THEN 1 ELSE 0 END) AS completed_bookings,
                SUM(CASE WHEN b.status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled_bookings,
                COALESCE(SUM(CASE WHEN b.status = 'completed' THEN b.total_amount ELSE 0 END), 0) AS completed_revenue
             FROM parking_lots p
             LEFT JOIN parking_slots s ON p.lot_id = s.lot_id
             LEFT JOIN bookings b ON s.slot_id = b.slot_id
                AND b.start_time >= ? AND b.start_time <= ?
             GROUP BY p.lot_id, p.name, p.city
             ORDER BY total_bookings DESC`,
            [startBound, endBound]
        );

        const [vehicleDistribution] = await db.execute(
            `SELECT
                COALESCE(b.booked_slot_type, s.slot_type) AS slot_type,
                COUNT(b.booking_id) AS bookings_count,
                COALESCE(SUM(CASE WHEN b.status = 'completed' THEN b.total_amount ELSE 0 END), 0) AS completed_revenue
             FROM parking_slots s
             LEFT JOIN bookings b ON s.slot_id = b.slot_id
                AND b.start_time >= ? AND b.start_time <= ?
             GROUP BY COALESCE(b.booked_slot_type, s.slot_type)`,
            [startBound, endBound]
        );

        return sendSuccess(res, {
            message: "Analytics report generated.",
            data: {
                range: { dateFrom, dateTo, granularity },
                trends,
                statusDistribution,
                lotUtilization,
                vehicleDistribution
            }
        });
    } catch (error) {
        next(error);
    }
};

exports.exportReportCsv = async (req, res, next) => {
    try {
        const db = req.app.get("db");
        const { dateFrom, dateTo } = resolveReportDateRange(req.query);

        const [rows] = await db.execute(
            `SELECT
                b.booking_id,
                u.full_name AS customer_name,
                u.email AS customer_email,
                b.vehicle_number,
                p.name AS parking_lot,
                p.city,
                s.slot_number,
                COALESCE(b.booked_slot_type, s.slot_type) AS slot_type,
                DATE_FORMAT(b.start_time, '%Y-%m-%d %H:%i:%s') AS start_time,
                DATE_FORMAT(b.end_time, '%Y-%m-%d %H:%i:%s') AS end_time,
                b.hourly_rate_at_booking,
                b.charged_hours,
                b.total_amount,
                b.status
             FROM bookings b
             JOIN users u ON b.customer_id = u.user_id
             JOIN parking_slots s ON b.slot_id = s.slot_id
             JOIN parking_lots p ON s.lot_id = p.lot_id
             WHERE b.start_time >= ? AND b.start_time <= ?
             ORDER BY b.start_time DESC`,
            [`${dateFrom} 00:00:00`, `${dateTo} 23:59:59`]
        );

        const header = [
            "Booking ID", "Customer Name", "Customer Email", "Vehicle Number",
            "Parking Lot", "City", "Slot", "Booked Slot Type", "Start Time", "End Time",
            "Hourly Rate Snapshot (INR)", "Charged Hours", "Booking Amount (INR)", "Status"
        ];
        const lines = [header.map(escapeCsvCell).join(",")];
        for (const r of rows) {
            lines.push([
                r.booking_id,
                r.customer_name,
                r.customer_email,
                r.vehicle_number,
                r.parking_lot,
                r.city,
                r.slot_number,
                r.slot_type,
                r.start_time,
                r.end_time,
                r.hourly_rate_at_booking !== null && r.hourly_rate_at_booking !== undefined ? Number(r.hourly_rate_at_booking).toFixed(2) : "Not recorded",
                r.charged_hours !== null && r.charged_hours !== undefined ? r.charged_hours : "Not recorded",
                Number(r.total_amount).toFixed(2),
                r.status
            ].map(escapeCsvCell).join(","));
        }

        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", `attachment; filename="admin-bookings-${dateFrom}-to-${dateTo}.csv"`);
        return res.send(lines.join("\n"));
    } catch (error) {
        next(error);
    }
};

exports.getActivityLogs = async (req, res, next) => {
    try {
        const db = req.app.get("db");
        const [logs] = await db.query(`
            SELECT
                al.log_id,
                al.actor_id,
                al.actor_role,
                u.full_name AS actor_name,
                u.email AS actor_email,
                al.action,
                al.entity_type,
                al.entity_id,
                al.details,
                DATE_FORMAT(al.created_at, '%Y-%m-%d %H:%i:%s') AS created_at
            FROM activity_logs al
            LEFT JOIN users u ON al.actor_id = u.user_id
            ORDER BY al.created_at DESC, al.log_id DESC
            LIMIT 100
        `);

        return sendSuccess(res, {
            message: "Activity logs loaded.",
            data: logs
        });
    } catch (error) {
        next(error);
    }
};


