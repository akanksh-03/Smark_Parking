const { sendSuccess, sendError } = require("../utils/response");
const {
    VALID_SLOT_TYPES,
    VALID_BOOKING_STATUSES,
    parsePositiveInt,
    parseDateOnly,
    formatSqlDateTime,
    getDateStringInTimezone,
    resolveReportDateRange,
    normalizeSlotNumber,
    isValidSlotNumber,
    parsePagination,
    escapeCsvCell
} = require("../utils/validators");
const { validateStatusTransition } = require("../services/bookingLifecycle");
const { logActivity, createNotification } = require("../services/audit.service");

exports.getOperatorStats = async (req, res, next) => {
    try {
        const db = req.app.get("db");
        const operatorId = req.user.user_id;
        const now = new Date();
        const nowSql = formatSqlDateTime(now);
        const todayDate = getDateStringInTimezone(now);

        const [[stats]] = await db.execute(
            `SELECT
                (SELECT COUNT(*) FROM parking_lots WHERE operator_id = ?) AS assigned_lots,
                (SELECT COUNT(*) FROM parking_lots WHERE operator_id = ? AND is_active = TRUE) AS active_lots,
                (SELECT COUNT(*)
                 FROM parking_slots s
                 JOIN parking_lots p ON p.lot_id = s.lot_id
                 WHERE p.operator_id = ?) AS total_slots,
                (SELECT COUNT(*)
                 FROM parking_slots s
                 JOIN parking_lots p ON p.lot_id = s.lot_id
                 WHERE p.operator_id = ? AND p.is_active = TRUE AND s.is_active = TRUE) AS active_slots,
                (SELECT COUNT(DISTINCT s.slot_id)
                 FROM parking_slots s
                 JOIN parking_lots p ON p.lot_id = s.lot_id
                 JOIN bookings b ON b.slot_id = s.slot_id
                 WHERE p.operator_id = ?
                   AND s.is_active = TRUE
                   AND b.status = 'confirmed'
                   AND b.start_time <= ?
                   AND b.end_time > ?) AS occupied_slots_now,
                (SELECT COUNT(*)
                 FROM bookings b
                 JOIN parking_slots s ON b.slot_id = s.slot_id
                 JOIN parking_lots p ON s.lot_id = p.lot_id
                 WHERE p.operator_id = ?
                   AND DATE(b.start_time) = ?) AS todays_bookings,
                (SELECT COUNT(*)
                 FROM bookings b
                 JOIN parking_slots s ON b.slot_id = s.slot_id
                 JOIN parking_lots p ON s.lot_id = p.lot_id
                 WHERE p.operator_id = ?
                   AND b.status = 'confirmed'
                   AND b.end_time > ?) AS upcoming_bookings,
                (SELECT COUNT(*)
                 FROM bookings b
                 JOIN parking_slots s ON b.slot_id = s.slot_id
                 JOIN parking_lots p ON s.lot_id = p.lot_id
                 WHERE p.operator_id = ?
                   AND b.status = 'completed') AS completed_bookings,
                (SELECT COUNT(*)
                 FROM bookings b
                 JOIN parking_slots s ON b.slot_id = s.slot_id
                 JOIN parking_lots p ON s.lot_id = p.lot_id
                 WHERE p.operator_id = ?
                   AND b.status = 'no_show') AS no_show_bookings`,
            [
                operatorId, operatorId, operatorId, operatorId, operatorId,
                nowSql, nowSql,
                operatorId, todayDate,
                operatorId, nowSql,
                operatorId, operatorId
            ]
        );

        const activeSlots = Number(stats.active_slots || 0);
        const occupiedNow = Number(stats.occupied_slots_now || 0);

        return sendSuccess(res, {
            message: "Operator dashboard statistics loaded.",
            data: {
                assigned_lots: Number(stats.assigned_lots || 0),
                active_lots: Number(stats.active_lots || 0),
                total_slots: Number(stats.total_slots || 0),
                active_slots: activeSlots,
                occupied_slots_now: occupiedNow,
                available_slots_now: Math.max(0, activeSlots - occupiedNow),
                todays_bookings: Number(stats.todays_bookings || 0),
                upcoming_bookings: Number(stats.upcoming_bookings || 0),
                completed_bookings: Number(stats.completed_bookings || 0),
                no_show_bookings: Number(stats.no_show_bookings || 0)
            }
        });
    } catch (error) {
        next(error);
    }
};

exports.getAssignedLots = async (req, res, next) => {
    try {
        const db = req.app.get("db");
        const nowSql = formatSqlDateTime(new Date());
        const [lots] = await db.execute(
            `SELECT
                p.lot_id,
                p.name,
                p.address,
                p.city,
                p.description,
                p.hourly_rate,
                p.operator_can_manage_slots,
                p.is_active,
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
             LEFT JOIN parking_slots s ON p.lot_id = s.lot_id
             WHERE p.operator_id = ?
             GROUP BY p.lot_id
             ORDER BY p.lot_id DESC`,
            [nowSql, nowSql, req.user.user_id]
        );

        return sendSuccess(res, {
            message: "Assigned parking lots loaded.",
            data: lots.map((lot) => {
                const active = Number(lot.active_slots || 0);
                const occupied = Number(lot.occupied_slots_now || 0);
                return {
                    lot_id: Number(lot.lot_id),
                    name: lot.name,
                    address: lot.address,
                    city: lot.city,
                    description: lot.description,
                    hourly_rate: Number(lot.hourly_rate),
                    operator_can_manage_slots: Boolean(lot.operator_can_manage_slots),
                    is_active: Boolean(lot.is_active),
                    total_slots: Number(lot.total_slots || 0),
                    active_slots: active,
                    occupied_slots_now: occupied,
                    available_slots_now: Math.max(0, active - occupied)
                };
            })
        });
    } catch (error) {
        next(error);
    }
};

exports.getLotSlots = async (req, res, next) => {
    try {
        const db = req.app.get("db");
        const lotId = parsePositiveInt(req.params.lotId);
        if (!lotId) return sendError(res, 400, "Invalid parking lot ID.");

        const [lots] = await db.execute(
            `SELECT lot_id, name, operator_id, operator_can_manage_slots, is_active
             FROM parking_lots
             WHERE lot_id = ?`,
            [lotId]
        );

        if (lots.length === 0) return sendError(res, 404, "Parking lot not found.");
        if (Number(lots[0].operator_id) !== req.user.user_id) {
            return sendError(res, 403, "Access denied. You are not assigned to this parking lot.");
        }

        const { search = "", type = "", status = "" } = req.query;
        const nowSql = formatSqlDateTime(new Date());
        const whereClauses = ["s.lot_id = ?"];
        const params = [nowSql, nowSql, nowSql, lotId];

        if (type && type !== "all") {
            if (!VALID_SLOT_TYPES.includes(type)) return sendError(res, 400, "Invalid slot type.");
            whereClauses.push("s.slot_type = ?");
            params.push(type);
        }

        if (status === "active") {
            whereClauses.push("s.is_active = TRUE");
        } else if (status === "inactive") {
            whereClauses.push("s.is_active = FALSE");
        }

        if (typeof search === "string" && search.trim()) {
            whereClauses.push("s.slot_number LIKE ?");
            params.push(`%${search.trim()}%`);
        }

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
                (SELECT COUNT(*) FROM bookings b
                 WHERE b.slot_id = s.slot_id
                   AND b.status = 'confirmed'
                   AND b.end_time > ?) AS upcoming_bookings_count
             FROM parking_slots s
             WHERE ${whereClauses.join(" AND ")}
             ORDER BY s.slot_number`,
            params
        );

        return sendSuccess(res, {
            message: "Lot slots loaded.",
            data: {
                lot: {
                    lot_id: Number(lots[0].lot_id),
                    name: lots[0].name,
                    operator_can_manage_slots: Boolean(lots[0].operator_can_manage_slots),
                    is_active: Boolean(lots[0].is_active)
                },
                slots: slots.map((s) => ({
                    slot_id: Number(s.slot_id),
                    lot_id: Number(s.lot_id),
                    slot_number: s.slot_number,
                    slot_type: s.slot_type,
                    is_active: Boolean(s.is_active),
                    is_currently_occupied: Boolean(s.is_currently_occupied),
                    upcoming_bookings_count: Number(s.upcoming_bookings_count || 0)
                }))
            }
        });
    } catch (error) {
        next(error);
    }
};

exports.addLotSlot = async (req, res, next) => {
    try {
        const db = req.app.get("db");
        const lotId = parsePositiveInt(req.params.lotId);
        if (!lotId) return sendError(res, 400, "Invalid parking lot ID.");

        const { slot_number, slot_type } = req.body || {};
        const slotNumber = normalizeSlotNumber(slot_number);
        if (!isValidSlotNumber(slotNumber)) {
            return sendError(res, 400, "Enter a valid slot number (1-20 characters: A-Z, 0-9, _ or -).");
        }
        if (!VALID_SLOT_TYPES.includes(slot_type)) {
            return sendError(res, 400, "Select a valid slot type.");
        }

        const [lots] = await db.execute(
            "SELECT lot_id, operator_id, operator_can_manage_slots, is_active FROM parking_lots WHERE lot_id = ?",
            [lotId]
        );
        if (lots.length === 0) return sendError(res, 404, "Parking lot not found.");
        if (Number(lots[0].operator_id) !== req.user.user_id) {
            return sendError(res, 403, "Access denied. You are not assigned to this parking lot.");
        }
        if (!lots[0].operator_can_manage_slots) {
            return sendError(res, 403, "Slot management is restricted by the administrator for this parking lot.");
        }
        if (!lots[0].is_active) {
            return sendError(res, 409, "Cannot add slots to an inactive parking lot.");
        }

        const [result] = await db.execute(
            "INSERT INTO parking_slots (lot_id, slot_number, slot_type, is_active) VALUES (?, ?, ?, TRUE)",
            [lotId, slotNumber, slot_type]
        );

        await logActivity(db, {
            actorId: req.user.user_id,
            actorRole: "operator",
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

exports.updateLotSlot = async (req, res, next) => {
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
            `SELECT s.slot_id, s.lot_id, p.operator_id, p.operator_can_manage_slots
             FROM parking_slots s
             JOIN parking_lots p ON p.lot_id = s.lot_id
             WHERE s.slot_id = ?
             FOR UPDATE`,
            [slotId]
        );

        if (slots.length === 0) {
            await connection.rollback();
            transactionStarted = false;
            return sendError(res, 404, "Parking slot not found.");
        }

        if (Number(slots[0].operator_id) !== req.user.user_id) {
            await connection.rollback();
            transactionStarted = false;
            return sendError(res, 403, "Access denied. You are not assigned to this parking lot.");
        }

        if (!slots[0].operator_can_manage_slots) {
            await connection.rollback();
            transactionStarted = false;
            return sendError(res, 403, "Slot management is restricted by the administrator for this parking lot.");
        }

        if (is_active === false) {
            const nowSql = formatSqlDateTime(new Date());
            const [activeBookings] = await connection.execute(
                `SELECT booking_id FROM bookings
                 WHERE slot_id = ? AND status = 'confirmed' AND end_time > ?
                 LIMIT 1`,
                [slotId, nowSql]
            );
            if (activeBookings.length > 0) {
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
            actorRole: "operator",
            action: "SLOT_UPDATED",
            entityType: "parking_slot",
            entityId: slotId,
            details: { slot_number, slot_type, is_active }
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

exports.getAssignedBookings = async (req, res, next) => {
    try {
        const db = req.app.get("db");
        const {
            search = "",
            lotId = "",
            status = "",
            dateFrom = "",
            dateTo = ""
        } = req.query;
        const { page, limit, offset } = parsePagination(req.query, 20, 100);

        const whereClauses = ["p.operator_id = ?"];
        const params = [req.user.user_id];

        if (lotId) {
            const parsedLot = parsePositiveInt(lotId);
            if (!parsedLot) return sendError(res, 400, "Invalid parking lot filter.");
            whereClauses.push("p.lot_id = ?");
            params.push(parsedLot);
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
            whereClauses.push("(CAST(b.booking_id AS CHAR) LIKE ? OR b.vehicle_number LIKE ? OR u.full_name LIKE ? OR s.slot_number LIKE ?)");
            params.push(term, term, term, term);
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
                u.phone AS customer_phone,
                u.email AS customer_email,
                b.vehicle_number,
                p.lot_id,
                p.name AS parking_lot,
                s.slot_id,
                s.slot_number,
                COALESCE(b.booked_slot_type, s.slot_type) AS slot_type,
                b.booked_slot_type,
                b.hourly_rate_at_booking,
                b.charged_hours,
                DATE_FORMAT(b.start_time, '%Y-%m-%d %H:%i:%s') AS start_time,
                DATE_FORMAT(b.end_time, '%Y-%m-%d %H:%i:%s') AS end_time,
                DATE_FORMAT(b.checked_in_at, '%Y-%m-%d %H:%i:%s') AS checked_in_at,
                DATE_FORMAT(b.completed_at, '%Y-%m-%d %H:%i:%s') AS completed_at,
                b.total_amount,
                b.status,
                b.status_note
             FROM bookings b
             JOIN users u ON b.customer_id = u.user_id
             JOIN parking_slots s ON b.slot_id = s.slot_id
             JOIN parking_lots p ON s.lot_id = p.lot_id
             WHERE ${whereSql}
             ORDER BY b.start_time DESC, b.booking_id DESC
             LIMIT ${limit} OFFSET ${offset}`,
            params
        );

        const total = Number(countRow.total || 0);
        return sendSuccess(res, {
            message: "Assigned lot bookings loaded.",
            data: bookings.map((b) => ({
                ...b,
                booking_id: Number(b.booking_id),
                lot_id: Number(b.lot_id),
                slot_id: Number(b.slot_id),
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

        const { action, status, early_checkout, note = "" } = req.body || {};
        const checkInOnly = action === "check_in";

        if (!checkInOnly && !["completed", "no_show", "cancelled"].includes(status)) {
            return sendError(res, 400, "Select a valid booking action or status (check_in, completed, no_show, cancelled).");
        }

        if (early_checkout !== undefined && typeof early_checkout !== "boolean") {
            return sendError(res, 400, "early_checkout must be a boolean.");
        }
        const isEarlyCheckout = early_checkout === true;

        const sanitizedNote = typeof note === "string" && note.trim()
            ? note.trim().slice(0, 255)
            : null;

        connection = await db.getConnection();
        await connection.beginTransaction();
        transactionStarted = true;

        const [rows] = await connection.execute(
            `SELECT
                b.booking_id,
                b.customer_id,
                b.status,
                b.vehicle_number,
                DATE_FORMAT(b.start_time, '%Y-%m-%d %H:%i:%s') AS start_time,
                DATE_FORMAT(b.end_time, '%Y-%m-%d %H:%i:%s') AS end_time,
                DATE_FORMAT(b.checked_in_at, '%Y-%m-%d %H:%i:%s') AS checked_in_at,
                p.lot_id,
                p.name AS parking_lot,
                p.operator_id,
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
        if (Number(booking.operator_id) !== req.user.user_id) {
            await connection.rollback();
            transactionStarted = false;
            return sendError(res, 403, "Access denied. This booking does not belong to your assigned parking lot.");
        }

        const transition = validateStatusTransition(booking, status, {
            actorRole: "operator",
            earlyCheckout: isEarlyCheckout,
            checkInOnly
        });

        let responseMessage;
        if (transition.action === "check_in") {
            await connection.execute(
                `UPDATE bookings
                 SET checked_in_at = ?, status_updated_by = ?, status_note = COALESCE(?, status_note)
                 WHERE booking_id = ?`,
                [transition.checkedInAt, req.user.user_id, sanitizedNote, bookingId]
            );
            responseMessage = `Vehicle ${booking.vehicle_number} checked in at ${booking.slot_number}.`;
        } else if (transition.status === "completed") {
            await connection.execute(
                `UPDATE bookings
                 SET status = 'completed',
                     checked_in_at = COALESCE(checked_in_at, ?),
                     completed_at = ?,
                     status_updated_by = ?,
                     status_note = ?
                 WHERE booking_id = ?`,
                [transition.checkedInAt, transition.completedAt, req.user.user_id, sanitizedNote || "Completed by operator", bookingId]
            );
            await createNotification(connection, {
                userId: booking.customer_id,
                title: "Parking Session Completed",
                message: `Your booking #${bookingId} at ${booking.parking_lot} (Slot ${booking.slot_number}) has been marked completed.`,
                type: "booking_completed",
                relatedBookingId: bookingId
            });
            responseMessage = "Booking marked as completed.";
        } else if (transition.status === "no_show") {
            await connection.execute(
                `UPDATE bookings
                 SET status = 'no_show',
                     status_updated_by = ?,
                     status_note = ?
                 WHERE booking_id = ?`,
                [req.user.user_id, sanitizedNote || "Marked no-show by operator", bookingId]
            );
            await createNotification(connection, {
                userId: booking.customer_id,
                title: "Booking Marked No-Show",
                message: `Booking #${bookingId} at ${booking.parking_lot} (Slot ${booking.slot_number}) was marked as no-show after the arrival grace period.`,
                type: "booking_no_show",
                relatedBookingId: bookingId
            });
            responseMessage = "Booking marked as no-show.";
        } else if (transition.status === "cancelled") {
            await connection.execute(
                `UPDATE bookings
                 SET status = 'cancelled',
                     cancelled_at = ?,
                     cancelled_by = ?,
                     status_updated_by = ?,
                     status_note = ?
                 WHERE booking_id = ?`,
                [transition.cancelledAt, req.user.user_id, req.user.user_id, sanitizedNote || "Cancelled by lot operator", bookingId]
            );
            await createNotification(connection, {
                userId: booking.customer_id,
                title: "Booking Cancelled by Operator",
                message: `Booking #${bookingId} at ${booking.parking_lot} was cancelled by the lot operator.`,
                type: "booking_cancelled",
                relatedBookingId: bookingId
            });
            responseMessage = "Booking cancelled.";
        }

        await logActivity(connection, {
            actorId: req.user.user_id,
            actorRole: "operator",
            action: checkInOnly ? "BOOKING_CHECKED_IN" : `BOOKING_${transition.status.toUpperCase()}`,
            entityType: "booking",
            entityId: bookingId,
            details: { note: sanitizedNote, early_checkout: isEarlyCheckout }
        });

        await connection.commit();
        transactionStarted = false;

        return sendSuccess(res, { message: responseMessage });
    } catch (error) {
        if (connection && transactionStarted) await connection.rollback();
        next(error);
    } finally {
        if (connection) connection.release();
    }
};

exports.getOperatorReports = async (req, res, next) => {
    try {
        const db = req.app.get("db");
        const operatorId = req.user.user_id;
        const { dateFrom, dateTo } = resolveReportDateRange(req.query);

        const [dailyActivity] = await db.execute(
            `SELECT
                DATE_FORMAT(b.start_time, '%Y-%m-%d') AS day,
                COUNT(*) AS total_bookings,
                SUM(CASE WHEN b.status = 'completed' THEN 1 ELSE 0 END) AS completed,
                SUM(CASE WHEN b.status = 'no_show' THEN 1 ELSE 0 END) AS no_shows,
                SUM(CASE WHEN b.status = 'cancelled' THEN 1 ELSE 0 END) AS cancelled,
                COALESCE(SUM(CASE WHEN b.status = 'completed' THEN b.total_amount ELSE 0 END), 0) AS completed_revenue
             FROM bookings b
             JOIN parking_slots s ON b.slot_id = s.slot_id
             JOIN parking_lots p ON s.lot_id = p.lot_id
             WHERE p.operator_id = ?
               AND b.start_time >= ?
               AND b.start_time <= ?
             GROUP BY DATE_FORMAT(b.start_time, '%Y-%m-%d')
             ORDER BY day ASC`,
            [operatorId, `${dateFrom} 00:00:00`, `${dateTo} 23:59:59`]
        );

        const [lotUtilization] = await db.execute(
            `SELECT
                p.lot_id,
                p.name,
                COUNT(DISTINCT s.slot_id) AS total_slots,
                COUNT(b.booking_id) AS bookings_in_range,
                SUM(CASE WHEN b.status = 'completed' THEN 1 ELSE 0 END) AS completed_count,
                SUM(CASE WHEN b.status = 'no_show' THEN 1 ELSE 0 END) AS no_show_count,
                COALESCE(SUM(CASE WHEN b.status = 'completed' THEN b.total_amount ELSE 0 END), 0) AS completed_revenue
             FROM parking_lots p
             LEFT JOIN parking_slots s ON p.lot_id = s.lot_id
             LEFT JOIN bookings b ON s.slot_id = b.slot_id
                AND b.start_time >= ? AND b.start_time <= ?
             WHERE p.operator_id = ?
             GROUP BY p.lot_id, p.name
             ORDER BY bookings_in_range DESC`,
            [`${dateFrom} 00:00:00`, `${dateTo} 23:59:59`, operatorId]
        );

        return sendSuccess(res, {
            message: "Operator report generated.",
            data: {
                range: { dateFrom, dateTo },
                dailyActivity,
                lotUtilization
            }
        });
    } catch (error) {
        next(error);
    }
};

exports.exportOperatorReportCsv = async (req, res, next) => {
    try {
        const db = req.app.get("db");
        const { dateFrom, dateTo } = resolveReportDateRange(req.query);

        const [rows] = await db.execute(
            `SELECT
                b.booking_id,
                p.name AS parking_lot,
                s.slot_number,
                COALESCE(b.booked_slot_type, s.slot_type) AS slot_type,
                u.full_name AS customer_name,
                b.vehicle_number,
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
             WHERE p.operator_id = ?
               AND b.start_time >= ?
               AND b.start_time <= ?
             ORDER BY b.start_time DESC`,
            [req.user.user_id, `${dateFrom} 00:00:00`, `${dateTo} 23:59:59`]
        );

        const header = [
            "Booking ID", "Parking Lot", "Slot", "Booked Slot Type", "Customer",
            "Vehicle Number", "Start Time", "End Time", "Hourly Rate Snapshot (INR)",
            "Charged Hours", "Booking Amount (INR)", "Status"
        ];
        const lines = [header.map(escapeCsvCell).join(",")];
        for (const r of rows) {
            lines.push([
                r.booking_id,
                r.parking_lot,
                r.slot_number,
                r.slot_type,
                r.customer_name,
                r.vehicle_number,
                r.start_time,
                r.end_time,
                r.hourly_rate_at_booking !== null && r.hourly_rate_at_booking !== undefined ? Number(r.hourly_rate_at_booking).toFixed(2) : "Not recorded",
                r.charged_hours !== null && r.charged_hours !== undefined ? r.charged_hours : "Not recorded",
                Number(r.total_amount).toFixed(2),
                r.status
            ].map(escapeCsvCell).join(","));
        }

        res.setHeader("Content-Type", "text/csv; charset=utf-8");
        res.setHeader("Content-Disposition", `attachment; filename="operator-bookings-${dateFrom}-to-${dateTo}.csv"`);
        return res.send(lines.join("\n"));
    } catch (error) {
        next(error);
    }
};
