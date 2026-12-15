const DEFAULT_APP_TIMEZONE = "Asia/Kolkata";
const DEFAULT_DB_TIMEZONE_OFFSET = "+05:30";
const OFFSET_REGEX = /^[+-](?:0\d|1[0-4]):[0-5]\d$/;

function getTimezoneOffsetAt(timeZone, date = new Date()) {
    const part = new Intl.DateTimeFormat("en-US", {
        timeZone,
        timeZoneName: "longOffset"
    })
        .formatToParts(date)
        .find((p) => p.type === "timeZoneName");

    if (!part) {
        throw new Error(`Unable to determine UTC offset for APP_TIMEZONE '${timeZone}'.`);
    }

    if (part.value === "GMT" || part.value === "UTC") {
        return "+00:00";
    }

    const match = /^GMT([+-]\d{2}:\d{2})$/.exec(part.value);
    if (!match) {
        throw new Error(`Unsupported offset format '${part.value}' for APP_TIMEZONE '${timeZone}'.`);
    }
    return match[1];
}

function validateTimezoneConfig(
    appTimezone = process.env.APP_TIMEZONE || DEFAULT_APP_TIMEZONE,
    dbOffset = process.env.DB_TIMEZONE_OFFSET || DEFAULT_DB_TIMEZONE_OFFSET
) {
    const cleanTz = typeof appTimezone === "string" ? appTimezone.trim() : "";
    const cleanOffset = typeof dbOffset === "string" ? dbOffset.trim() : "";

    if (!cleanTz) {
        throw new Error("APP_TIMEZONE cannot be empty. Default is 'Asia/Kolkata'.");
    }

    try {
        new Intl.DateTimeFormat("en-US", { timeZone: cleanTz }).format(new Date());
    } catch {
        throw new Error(`Invalid APP_TIMEZONE '${cleanTz}'. Provide a valid IANA timezone such as 'Asia/Kolkata'.`);
    }

    if (!OFFSET_REGEX.test(cleanOffset)) {
        throw new Error(`Invalid DB_TIMEZONE_OFFSET '${cleanOffset}'. Expected format '+HH:MM' or '-HH:MM' (default '+05:30').`);
    }

    const janOffset = getTimezoneOffsetAt(cleanTz, new Date("2026-01-15T12:00:00Z"));
    const julOffset = getTimezoneOffsetAt(cleanTz, new Date("2026-07-15T12:00:00Z"));
    if (janOffset !== julOffset) {
        throw new Error(
            `APP_TIMEZONE '${cleanTz}' observes daylight saving time (${janOffset} / ${julOffset}), which cannot match a fixed DB_TIMEZONE_OFFSET '${cleanOffset}'. Use a fixed-offset timezone such as 'Asia/Kolkata' (+05:30) or 'UTC' (+00:00).`
        );
    }

    if (janOffset !== cleanOffset) {
        throw new Error(
            `Timezone configuration mismatch: APP_TIMEZONE='${cleanTz}' uses UTC${janOffset}, but DB_TIMEZONE_OFFSET='${cleanOffset}'. Align both settings (defaults: Asia/Kolkata and +05:30).`
        );
    }

    return {
        appTimezone: cleanTz,
        dbTimezoneOffset: cleanOffset
    };
}

module.exports = {
    DEFAULT_APP_TIMEZONE,
    DEFAULT_DB_TIMEZONE_OFFSET,
    getTimezoneOffsetAt,
    validateTimezoneConfig
};
