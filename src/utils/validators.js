const { AppError } = require("./response");
const { validateTimezoneConfig } = require("./timezone");

const { appTimezone: APP_TIMEZONE, dbTimezoneOffset: APP_UTC_OFFSET } = validateTimezoneConfig();

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const VEHICLE_REGEX = /^[A-Z0-9 -]{5,20}$/;
const SLOT_NUMBER_REGEX = /^[A-Z0-9_-]{1,20}$/;
const DATE_ONLY_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATETIME_REGEX = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/;

const VALID_SLOT_TYPES = ["car", "bike", "ev"];
const VALID_ROLES = ["customer", "operator", "admin"];
const VALID_BOOKING_STATUSES = ["confirmed", "cancelled", "completed", "no_show"];

function parsePositiveInt(value) {
    const num = Number(value);
    return Number.isSafeInteger(num) && num > 0 ? num : null;
}

function getDateTimePartsInTimezone(date = new Date(), timeZone = APP_TIMEZONE) {
    const formatter = new Intl.DateTimeFormat("en-CA", {
        timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hourCycle: "h23"
    });
    const map = {};
    for (const part of formatter.formatToParts(date)) {
        if (part.type !== "literal") {
            map[part.type] = part.value;
        }
    }
    return {
        year: map.year,
        month: map.month,
        day: map.day,
        hour: map.hour,
        minute: map.minute,
        second: map.second
    };
}

function formatSqlDateTime(date = new Date(), timeZone = APP_TIMEZONE) {
    const p = getDateTimePartsInTimezone(date, timeZone);
    return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second}`;
}

function getDateStringInTimezone(date = new Date(), timeZone = APP_TIMEZONE) {
    const p = getDateTimePartsInTimezone(date, timeZone);
    return `${p.year}-${p.month}-${p.day}`;
}

function parseDateTime(value, offset = APP_UTC_OFFSET) {
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    const match = DATETIME_REGEX.exec(trimmed);
    if (!match) return null;

    const [, yStr, mStr, dStr, hStr, minStr, sStr = "00"] = match;
    const year = Number(yStr);
    const month = Number(mStr);
    const day = Number(dStr);
    const hour = Number(hStr);
    const minute = Number(minStr);
    const second = Number(sStr);

    // Validate strict Gregorian calendar day/time without rollover
    const checkUtc = new Date(Date.UTC(year, month - 1, day, hour, minute, second));
    if (
        checkUtc.getUTCFullYear() !== year ||
        checkUtc.getUTCMonth() !== month - 1 ||
        checkUtc.getUTCDate() !== day ||
        checkUtc.getUTCHours() !== hour ||
        checkUtc.getUTCMinutes() !== minute ||
        checkUtc.getUTCSeconds() !== second
    ) {
        return null;
    }

    const isoWithOffset = `${yStr}-${mStr}-${dStr}T${hStr}:${minStr}:${sStr}${offset}`;
    const timestamp = Date.parse(isoWithOffset);
    if (Number.isNaN(timestamp)) return null;

    return {
        date: new Date(timestamp),
        sql: `${yStr}-${mStr}-${dStr} ${hStr}:${minStr}:${sStr}`
    };
}

function parseDateOnly(value) {
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    const match = DATE_ONLY_REGEX.exec(trimmed);
    if (!match) return null;
    const [, yStr, mStr, dStr] = match;
    const year = Number(yStr);
    const month = Number(mStr);
    const day = Number(dStr);
    const checkUtc = new Date(Date.UTC(year, month - 1, day));
    if (
        checkUtc.getUTCFullYear() !== year ||
        checkUtc.getUTCMonth() !== month - 1 ||
        checkUtc.getUTCDate() !== day
    ) {
        return null;
    }
    return trimmed;
}

function shiftDateString(dateStr, deltaDays) {
    const [y, m, d] = dateStr.split("-").map(Number);
    const shifted = new Date(Date.UTC(y, m - 1, d + deltaDays));
    return shifted.toISOString().slice(0, 10);
}

function resolveReportDateRange(query = {}, now = new Date(), timeZone = APP_TIMEZONE) {
    const hasFrom = query.dateFrom !== undefined && query.dateFrom !== "";
    const hasTo = query.dateTo !== undefined && query.dateTo !== "";

    let dateFrom = null;
    let dateTo = null;

    if (hasFrom) {
        dateFrom = parseDateOnly(query.dateFrom);
        if (!dateFrom) {
            throw new AppError(400, "Invalid dateFrom format. Use YYYY-MM-DD.");
        }
    }

    if (hasTo) {
        dateTo = parseDateOnly(query.dateTo);
        if (!dateTo) {
            throw new AppError(400, "Invalid dateTo format. Use YYYY-MM-DD.");
        }
    }

    const todayLocal = getDateStringInTimezone(now, timeZone);

    if (!dateFrom && !dateTo) {
        dateTo = todayLocal;
        dateFrom = shiftDateString(todayLocal, -29);
    } else if (dateFrom && !dateTo) {
        dateTo = dateFrom > todayLocal ? dateFrom : todayLocal;
    } else if (!dateFrom && dateTo) {
        dateFrom = shiftDateString(dateTo, -29);
    }

    if (dateFrom > dateTo) {
        throw new AppError(400, "dateFrom cannot be after dateTo.");
    }

    return { dateFrom, dateTo };
}

function validatePasswordStrength(password) {
    if (typeof password !== "string") {
        return "Password is required.";
    }
    if (password.length < 8 || Buffer.byteLength(password, "utf8") > 72) {
        return "Password must be 8 to 72 bytes long.";
    }
    if (!/[a-z]/.test(password) || !/[A-Z]/.test(password) || !/\d/.test(password)) {
        return "Password must contain at least one uppercase letter, one lowercase letter, and one number.";
    }
    return null;
}

function normalizeEmail(email) {
    if (typeof email !== "string") return "";
    return email.trim().toLowerCase();
}

function isValidEmail(email) {
    return typeof email === "string" && email.length <= 150 && EMAIL_REGEX.test(email);
}

function normalizeVehicleNumber(value) {
    if (typeof value !== "string") return "";
    return value.trim().toUpperCase().replace(/\s+/g, " ");
}

function isValidVehicleNumber(value) {
    return VEHICLE_REGEX.test(value);
}

function normalizeSlotNumber(value) {
    if (typeof value !== "string") return "";
    return value.trim().toUpperCase();
}

function isValidSlotNumber(value) {
    return SLOT_NUMBER_REGEX.test(value);
}

function parsePagination(query = {}, defaultLimit = 20, maxLimit = 100) {
    const pageRaw = Number(query.page || 1);
    const limitRaw = Number(query.limit || defaultLimit);
    const page = Number.isInteger(pageRaw) && pageRaw > 0 ? pageRaw : 1;
    const limit = Number.isInteger(limitRaw) && limitRaw > 0 ? Math.min(limitRaw, maxLimit) : defaultLimit;
    const offset = (page - 1) * limit;
    return { page, limit, offset };
}

function escapeCsvCell(value) {
    const raw = value === null || value === undefined ? "" : String(value);
    const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
    if (/[",\n\r]/.test(safe)) {
        return `"${safe.replace(/"/g, '""')}"`;
    }
    return safe;
}

module.exports = {
    APP_TIMEZONE,
    APP_UTC_OFFSET,
    VALID_SLOT_TYPES,
    VALID_ROLES,
    VALID_BOOKING_STATUSES,
    parsePositiveInt,
    getDateTimePartsInTimezone,
    getDateStringInTimezone,
    formatSqlDateTime,
    parseDateTime,
    parseDateOnly,
    resolveReportDateRange,
    validatePasswordStrength,
    normalizeEmail,
    isValidEmail,
    normalizeVehicleNumber,
    isValidVehicleNumber,
    normalizeSlotNumber,
    isValidSlotNumber,
    parsePagination,
    escapeCsvCell
};
