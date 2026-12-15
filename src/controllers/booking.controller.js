const { sendSuccess, sendError } = require("../utils/response");
const {
    VALID_BOOKING_STATUSES,
    parsePositiveInt,
    parseDateTime,
    parseDateOnly,
    formatSqlDateTime,
    normalizeVehicleNumber,
    isValidVehicleNumber,
    parsePagination
} = require("../utils/validators");
const {
    calculateBookingAmount,
    validateStatusTransition
} = require("../services/bookingLifecycle");
const { logActivity, createNotification } = require("../services/audit.service");

exports.getCustomerSummary = async (req, res, next) => {
    try {
        const db = req.app.get("db");
        const customerId = req.user.user_id;
        const nowSql = formatSqlDateTime(new Date());

        const [[stats]] = await db.execute(
            `SELECT
                (SELECT COUNT(*) FROM parking_lots WHERE is_active = TRUE) AS active_lots,
                (SELECT COUNT(*)
                 FROM parking_slots s
                 JOIN parking_lots p ON p.lot_id = s.lot_id
                 WHERE s.is_active = TRUE AND p.is_active = TRUE
                   AND NOT EXISTS (
                       SELECT 1 FROM bookings b
                       WHERE b.slot_id = s.slot_id
                         AND b.status = 'confirmed'
                         AND b.start_time <= ?
                         AND b.end_time > ?
                   )) AS available_spaces_now,
                (SELECT COUNT(*) FROM bookings WHERE customer_id = ? AND status = 'confirmed' AND end_time > ?) AS upcoming_bookings,
                (SELECT COUNT(*) FROM bookings WHERE customer_id = ? AND status = 'completed') AS completed_bookings,
                (SELECT COUNT(*) FROM bookings WHERE customer_id = ?) AS total_bookings,
                (SELECT COALESCE(SUM(total_amount), 0) FROM bookings WHERE customer_id = ? AND status IN ('confirmed', 'completed')) AS total_spent`,
            [nowSql, nowSql, customerId, nowSql, customerId, customerId, customerId]
        );

        const [upcoming] = await db.execute(
            `SELECT
                b.booking_id,
                b.vehicle_number,
                DATE_FORMAT(b.start_time, '%Y-%m-%d %H:%i:%s') AS start_time,
                DATE_FORMAT(b.end_time, '%Y-%m-%d %H:%i:%s') AS end_time,
                b.total_amount,
                b.hourly_rate_at_booking,
                b.charged_hours,
                b.booked_slot_type,
                b.status,
                s.slot_number,
                COALESCE(b.booked_slot_type, s.slot_type) AS slot_type,
                p.name AS parking_lot,
                p.city
             FROM bookings b
             JOIN parking_slots s ON b.slot_id = s.slot_id
             JOIN parking_lots p ON s.lot_id = p.lot_id
             WHERE b.customer_id = ? AND b.status = 'confirmed' AND b.end_time > ?
             ORDER BY b.start_time ASC
             LIMIT 5`,
            [customerId, nowSql]
        );

        const [recent] = await db.execute(
            `SELECT
                b.booking_id,
                b.vehicle_number,
                DATE_FORMAT(b.start_time, '%Y-%m-%d %H:%i:%s') AS start_time,
                DATE_FORMAT(b.end_time, '%Y-%m-%d %H:%i:%s') AS end_time,
                b.total_amount,
                b.hourly_rate_at_booking,
                b.charged_hours,
                b.booked_slot_type,
                b.status,
                s.slot_number,
                COALESCE(b.booked_slot_type, s.slot_type) AS slot_type,
                p.name AS parking_lot,
                p.city
             FROM bookings b
             JOIN parking_slots s ON b.slot_id = s.slot_id
             JOIN parking_lots p ON s.lot_id = p.lot_id
             WHERE b.customer_id = ?
             ORDER BY b.created_at DESC, b.booking_id DESC
             LIMIT 5`,
            [customerId]
        );

        return sendSuccess(res, {
            message: "Customer dashboard summary loaded.",
            data: {
                stats: {
                    active_lots: Number(stats.active_lots || 0),
                    available_spaces_now: Number(stats.available_spaces_now || 0),
                    upcoming_bookings: Number(stats.upcoming_bookings || 0),
                    completed_bookings: Number(stats.completed_bookings || 0),
                    total_bookings: Number(stats.total_bookings || 0),
                    total_spent: Number(stats.total_spent || 0)
                },
                upcoming,
                recent
            }
        });
    } catch (error) {
        next(error);
    }
};

exports.createBooking = async (req, res, next) => {
    const db = req.app.get("db");
    let connection;
    let transactionStarted = false;

    try {
        const { slot_id, vehicle_number, start_time, end_time } = req.body || {};
        const slotId = parsePositiveInt(slot_id);
        if (!slotId) {
            return sendError(res, 400, "Invalid parking slot.");
        }

        const vehicle = normalizeVehicleNumber(vehicle_number);
        if (!isValidVehicleNumber(vehicle)) {
            return sendError(res, 400, "Enter a valid vehicle number (5-20 alphanumeric characters).");
        }

        const start = parseDateTime(start_time);
        const end = parseDateTime(end_time);
        if (!start || !end || end.date <= start.date) {
            return sendError(res, 400, "Invalid booking date or time. End time must be after start time.");
        }

        if (start.date <= new Date()) {
            return sendError(res, 400, "Booking start time must be in the future.");
        }

        const durationHours = (end.date.getTime() - start.date.getTime()) / 3600000;
        if (durationHours > 24 * 30) {
            return sendError(res, 400, "Maximum booking duration is 30 days.");
        }

        connection = await db.getConnection();
        await connection.beginTransaction();
        transactionStarted = true;

        const [slots] = await connection.execute(
            `SELECT
                s.slot_id,
                s.slot_number,
                s.slot_type,
                s.is_active AS slot_active,
                p.lot_id,
                p.name AS lot_name,
                p.address AS lot_address,
                p.city AS lot_city,
                p.is_active AS lot_active,
                p.hourly_rate
             FROM parking_slots s
             JOIN parking_lots p ON s.lot_id = p.lot_id
             WHERE s.slot_id = ?
             FOR UPDATE`,
            [slotId]
        );

        if (slots.length === 0 || !slots[0].slot_active || !slots[0].lot_active) {
            await connection.rollback();
            transactionStarted = false;
            return sendError(res, 404, "Parking slot is unavailable.");
        }

        const [conflicts] = await connection.execute(
            `SELECT booking_id
             FROM bookings
             WHERE slot_id = ?
               AND status = 'confirmed'
               AND start_time < ?
               AND end_time > ?
             LIMIT 1
             FOR UPDATE`,
            [slotId, end.sql, start.sql]
        );

        if (conflicts.length > 0) {
            await connection.rollback();
            transactionStarted = false;
            return sendError(res, 409, "This slot is already booked for the selected time.");
        }

        const slot = slots[0];
        const snapshotRate = Number(slot.hourly_rate).toFixed(2);
        const { chargedHours, totalAmount } = calculateBookingAmount(
            start.date,
            end.date,
            snapshotRate
        );

        const [result] = await connection.execute(
            `INSERT INTO bookings (
                customer_id, slot_id, vehicle_number, start_time, end_time,
                total_amount, hourly_rate_at_booking, charged_hours, booked_slot_type, status
             ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'confirmed')`,
            [
                req.user.user_id,
                slotId,
                vehicle,
                start.sql,
                end.sql,
                totalAmount,
                snapshotRate,
                chargedHours,
                slot.slot_type
            ]
        );

        const bookingId = result.insertId;

        await createNotification(connection, {
            userId: req.user.user_id,
            title: "Booking Confirmed",
            message: `Booking #${bookingId} at ${slot.lot_name} (Slot ${slot.slot_number}) for ${vehicle} is confirmed. Booking amount: INR ${totalAmount}.`,
            type: "booking_confirmed",
            relatedBookingId: bookingId
        });

        await logActivity(connection, {
            actorId: req.user.user_id,
            actorRole: "customer",
            action: "BOOKING_CREATED",
            entityType: "booking",
            entityId: bookingId,
            details: {
                slot_id: slotId,
                lot_id: slot.lot_id,
                hourly_rate_at_booking: Number(snapshotRate),
                charged_hours: chargedHours,
                booked_slot_type: slot.slot_type,
                total_amount: Number(totalAmount)
            }
        });

        await connection.commit();
        transactionStarted = false;

        return sendSuccess(res, {
            statusCode: 201,
            message: "Parking booked successfully!",
            data: {
                booking_id: bookingId,
                parking_lot: slot.lot_name,
                address: slot.lot_address,
                city: slot.lot_city,
                slot_number: slot.slot_number,
                slot_type: slot.slot_type,
                booked_slot_type: slot.slot_type,
                vehicle_number: vehicle,
                start_time: start.sql,
                end_time: end.sql,
                charged_hours: chargedHours,
                hourly_rate: Number(snapshotRate),
                hourly_rate_at_booking: Number(snapshotRate),
                total_amount: Number(totalAmount),
                status: "confirmed"
            }
        });
    } catch (error) {
        if (connection && transactionStarted) {
            await connection.rollback();
        }
        next(error);
    } finally {
        if (connection) {
            connection.release();
        }
    }
};

function mapBookingRow(b) {
    return {
        ...b,
        booking_id: Number(b.booking_id),
        lot_id: Number(b.lot_id),
        total_amount: Number(b.total_amount),
        hourly_rate_at_booking: b.hourly_rate_at_booking !== null && b.hourly_rate_at_booking !== undefined
            ? Number(b.hourly_rate_at_booking)
            : null,
        charged_hours: b.charged_hours !== null && b.charged_hours !== undefined
            ? Number(b.charged_hours)
            : null,
        booked_slot_type: b.booked_slot_type || null,
        slot_type: b.booked_slot_type || b.current_slot_type || b.slot_type || null,
        has_historical_snapshot: b.hourly_rate_at_booking !== null && b.hourly_rate_at_booking !== undefined
    };
}

exports.getMyBookings = async (req, res, next) => {
    try {
        const db = req.app.get("db");
        const {
            search = "",
            status = "",
            timeframe = "all",
            dateFrom = "",
            dateTo = "",
            sort = "newest"
        } = req.query;

        const { page, limit, offset } = parsePagination(req.query, 20, 100);

        const whereClauses = ["b.customer_id = ?"];
        const params = [req.user.user_id];

        if (status && status !== "all") {
            if (!VALID_BOOKING_STATUSES.includes(status)) {
                return sendError(res, 400, "Invalid status filter.");
            }
            whereClauses.push("b.status = ?");
            params.push(status);
        }

        if (timeframe === "upcoming") {
            whereClauses.push("b.status = 'confirmed' AND b.end_time > ?");
            params.push(formatSqlDateTime(new Date()));
        } else if (timeframe === "past") {
            whereClauses.push("(b.end_time <= ? OR b.status != 'confirmed')");
            params.push(formatSqlDateTime(new Date()));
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
            whereClauses.push("(CAST(b.booking_id AS CHAR) LIKE ? OR p.name LIKE ? OR b.vehicle_number LIKE ? OR s.slot_number LIKE ?)");
            params.push(term, term, term, term);
        }

        const whereSql = whereClauses.join(" AND ");
        const orderMap = {
            newest: "b.start_time DESC, b.booking_id DESC",
            oldest: "b.start_time ASC, b.booking_id ASC",
            created_desc: "b.created_at DESC, b.booking_id DESC"
        };
        const orderBy = orderMap[sort] || orderMap.newest;

        const [[countRow]] = await db.execute(
            `SELECT COUNT(*) AS total
             FROM bookings b
             JOIN parking_slots s ON b.slot_id = s.slot_id
             JOIN parking_lots p ON s.lot_id = p.lot_id
             WHERE ${whereSql}`,
            params
        );

        const [bookings] = await db.execute(
            `SELECT
                b.booking_id,
                b.vehicle_number,
                DATE_FORMAT(b.start_time, '%Y-%m-%d %H:%i:%s') AS start_time,
                DATE_FORMAT(b.end_time, '%Y-%m-%d %H:%i:%s') AS end_time,
                DATE_FORMAT(b.checked_in_at, '%Y-%m-%d %H:%i:%s') AS checked_in_at,
                DATE_FORMAT(b.completed_at, '%Y-%m-%d %H:%i:%s') AS completed_at,
                DATE_FORMAT(b.cancelled_at, '%Y-%m-%d %H:%i:%s') AS cancelled_at,
                b.total_amount,
                b.hourly_rate_at_booking,
                b.charged_hours,
                b.booked_slot_type,
                b.status,
                b.status_note,
                s.slot_number,
                s.slot_type AS current_slot_type,
                p.lot_id,
                p.name AS parking_lot,
                p.address,
                p.city
             FROM bookings b
             JOIN parking_slots s ON b.slot_id = s.slot_id
             JOIN parking_lots p ON s.lot_id = p.lot_id
             WHERE ${whereSql}
             ORDER BY ${orderBy}
             LIMIT ${limit} OFFSET ${offset}`,
            params
        );

        const total = Number(countRow.total || 0);
        return sendSuccess(res, {
            message: "Bookings loaded.",
            data: bookings.map(mapBookingRow),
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

exports.getBookingDetails = async (req, res, next) => {
    try {
        const db = req.app.get("db");
        const bookingId = parsePositiveInt(req.params.bookingId);
        if (!bookingId) {
            return sendError(res, 400, "Invalid booking ID.");
        }

        const [rows] = await db.execute(
            `SELECT
                b.booking_id,
                b.vehicle_number,
                DATE_FORMAT(b.start_time, '%Y-%m-%d %H:%i:%s') AS start_time,
                DATE_FORMAT(b.end_time, '%Y-%m-%d %H:%i:%s') AS end_time,
                DATE_FORMAT(b.checked_in_at, '%Y-%m-%d %H:%i:%s') AS checked_in_at,
                DATE_FORMAT(b.completed_at, '%Y-%m-%d %H:%i:%s') AS completed_at,
                DATE_FORMAT(b.cancelled_at, '%Y-%m-%d %H:%i:%s') AS cancelled_at,
                DATE_FORMAT(b.created_at, '%Y-%m-%d %H:%i:%s') AS created_at,
                b.total_amount,
                b.hourly_rate_at_booking,
                b.charged_hours,
                b.booked_slot_type,
                b.status,
                b.status_note,
                s.slot_number,
                s.slot_type AS current_slot_type,
                p.lot_id,
                p.name AS parking_lot,
                p.address,
                p.city
             FROM bookings b
             JOIN parking_slots s ON b.slot_id = s.slot_id
             JOIN parking_lots p ON s.lot_id = p.lot_id
             WHERE b.booking_id = ? AND b.customer_id = ?`,
            [bookingId, req.user.user_id]
        );

        if (rows.length === 0) {
            return sendError(res, 404, "Booking not found.");
        }

        return sendSuccess(res, {
            message: "Booking details loaded.",
            data: mapBookingRow(rows[0])
        });
    } catch (error) {
        next(error);
    }
};

exports.cancelBooking = async (req, res, next) => {
    const db = req.app.get("db");
    let connection;
    let transactionStarted = false;

    try {
        const bookingId = parsePositiveInt(req.params.bookingId);
        if (!bookingId) {
            return sendError(res, 400, "Invalid booking ID.");
        }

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
                s.slot_number,
                p.name AS parking_lot
             FROM bookings b
             JOIN parking_slots s ON b.slot_id = s.slot_id
             JOIN parking_lots p ON s.lot_id = p.lot_id
             WHERE b.booking_id = ? AND b.customer_id = ?
             FOR UPDATE`,
            [bookingId, req.user.user_id]
        );

        if (rows.length === 0) {
            await connection.rollback();
            transactionStarted = false;
            return sendError(res, 404, "Booking not found.");
        }

        const booking = rows[0];
        const transition = validateStatusTransition(booking, "cancelled", {
            actorRole: "customer"
        });

        await connection.execute(
            `UPDATE bookings
             SET status = 'cancelled',
                 cancelled_at = ?,
                 cancelled_by = ?,
                 status_updated_by = ?,
                 status_note = 'Cancelled by customer'
             WHERE booking_id = ?`,
            [transition.cancelledAt, req.user.user_id, req.user.user_id, bookingId]
        );

        await createNotification(connection, {
            userId: req.user.user_id,
            title: "Booking Cancelled",
            message: `Booking #${bookingId} at ${booking.parking_lot} (Slot ${booking.slot_number}) has been cancelled and the slot has been released.`,
            type: "booking_cancelled",
            relatedBookingId: bookingId
        });

        await logActivity(connection, {
            actorId: req.user.user_id,
            actorRole: "customer",
            action: "BOOKING_CANCELLED",
            entityType: "booking",
            entityId: bookingId
        });

        await connection.commit();
        transactionStarted = false;

        return sendSuccess(res, {
            message: "Booking cancelled successfully."
        });
    } catch (error) {
        if (connection && transactionStarted) {
            await connection.rollback();
        }
        next(error);
    } finally {
        if (connection) {
            connection.release();
        }
    }
};
