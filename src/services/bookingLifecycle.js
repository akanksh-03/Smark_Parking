const { AppError } = require("../utils/response");
const { formatSqlDateTime, parseDateTime } = require("../utils/validators");

/**
 * Billing rule:
 * Charge per started hour, rounded up to the nearest integer hour,
 * with a minimum billable duration of 1 hour.
 */
function calculateBookingAmount(startDate, endDate, hourlyRate) {
    const durationMinutes = (endDate.getTime() - startDate.getTime()) / 60000;
    if (!Number.isFinite(durationMinutes) || durationMinutes <= 0) {
        throw new AppError(400, "Booking end time must be after start time.");
    }
    const chargedHours = Math.max(1, Math.ceil(durationMinutes / 60));
    const totalAmount = Number((chargedHours * Number(hourlyRate)).toFixed(2));
    return {
        durationMinutes: Math.round(durationMinutes),
        chargedHours,
        totalAmount: totalAmount.toFixed(2)
    };
}

/**
 * Documented no-show grace period in minutes after booking start_time.
 */
const NO_SHOW_GRACE_MINUTES = 15;

const ALLOWED_TRANSITIONS = {
    confirmed: new Set(["cancelled", "completed", "no_show"]),
    cancelled: new Set([]),
    completed: new Set([]),
    no_show: new Set([])
};

function parseDbDateTime(value) {
    if (value instanceof Date) return value;
    if (typeof value !== "string") return null;
    const parsed = parseDateTime(value);
    return parsed ? parsed.date : null;
}

/**
 * Validates whether a booking status transition is permitted under system policy.
 */
function validateStatusTransition(booking, targetStatus, options = {}) {
    const {
        actorRole,
        now = new Date(),
        earlyCheckout = false,
        checkInOnly = false
    } = options;

    if (typeof earlyCheckout !== "boolean") {
        throw new AppError(400, "early_checkout must be a boolean.");
    }

    if (checkInOnly) {
        if (booking.status !== "confirmed") {
            throw new AppError(409, "Only confirmed bookings can be checked in.");
        }
        if (booking.checked_in_at) {
            throw new AppError(409, "This booking has already been checked in.");
        }
        const start = parseDbDateTime(booking.start_time);
        const end = parseDbDateTime(booking.end_time);
        if (!start || !end) {
            throw new AppError(500, "Booking schedule timestamps are invalid.");
        }
        if (now > end) {
            throw new AppError(409, "Cannot check in after the booking end time has passed.");
        }
        const earliestCheckIn = new Date(start.getTime() - 30 * 60000);
        if (now < earliestCheckIn) {
            throw new AppError(409, "Check-in opens 30 minutes before the scheduled start time.");
        }
        return {
            action: "check_in",
            checkedInAt: formatSqlDateTime(now)
        };
    }

    const allowed = ALLOWED_TRANSITIONS[booking.status];
    if (!allowed || !allowed.has(targetStatus)) {
        throw new AppError(
            409,
            `Cannot transition booking from '${booking.status}' to '${targetStatus}'.`
        );
    }

    const start = parseDbDateTime(booking.start_time);
    const end = parseDbDateTime(booking.end_time);
    if (!start || !end) {
        throw new AppError(500, "Booking schedule timestamps are invalid.");
    }

    if (targetStatus === "cancelled") {
        if (booking.checked_in_at) {
            throw new AppError(
                409,
                "Cannot cancel a booking after the vehicle has checked in. Complete the session instead."
            );
        }
        if (actorRole === "customer" && start <= now) {
            throw new AppError(
                409,
                "Booking cannot be cancelled after its start time has passed."
            );
        }
        return {
            status: "cancelled",
            cancelledAt: formatSqlDateTime(now)
        };
    }

    if (targetStatus === "completed") {
        if (start > now) {
            throw new AppError(
                409,
                "Booking cannot be completed before its scheduled start time."
            );
        }
        if (end > now && earlyCheckout !== true) {
            throw new AppError(
                409,
                "Booking cannot be completed before its scheduled end time unless early checkout is explicitly confirmed."
            );
        }
        return {
            status: "completed",
            completedAt: formatSqlDateTime(now),
            checkedInAt: booking.checked_in_at || formatSqlDateTime(start)
        };
    }

    if (targetStatus === "no_show") {
        if (booking.checked_in_at) {
            throw new AppError(409, "A checked-in booking cannot be marked as no-show.");
        }
        const graceCutoff = new Date(start.getTime() + NO_SHOW_GRACE_MINUTES * 60000);
        if (now < graceCutoff) {
            throw new AppError(
                409,
                `No-show can only be marked at least ${NO_SHOW_GRACE_MINUTES} minutes after the scheduled start time.`
            );
        }
        return {
            status: "no_show"
        };
    }

    throw new AppError(400, "Unsupported booking status.");
}

module.exports = {
    NO_SHOW_GRACE_MINUTES,
    ALLOWED_TRANSITIONS,
    calculateBookingAmount,
    validateStatusTransition
};
