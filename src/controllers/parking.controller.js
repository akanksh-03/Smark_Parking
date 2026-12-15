const { sendSuccess, sendError } = require("../utils/response");
const {
    VALID_SLOT_TYPES,
    parsePositiveInt,
    parseDateTime,
    formatSqlDateTime
} = require("../utils/validators");

exports.getParkingLots = async (req, res, next) => {
    try {
        const db = req.app.get("db");
        const {
            search = "",
            city = "",
            vehicleType = "",
            maxPrice = "",
            sort = "newest",
            start = "",
            end = ""
        } = req.query;

        let availabilityMode = "now";
        let windowStartSql;
        let windowEndSql;

        if ((start && !end) || (!start && end)) {
            return sendError(res, 400, "Both start and end date/time are required when filtering by time window.");
        }

        if (start && end) {
            const parsedStart = parseDateTime(start);
            const parsedEnd = parseDateTime(end);
            if (!parsedStart || !parsedEnd || parsedEnd.date <= parsedStart.date) {
                return sendError(res, 400, "Invalid availability date or time range.");
            }
            availabilityMode = "window";
            windowStartSql = parsedStart.sql;
            windowEndSql = parsedEnd.sql;
        } else {
            const nowSql = formatSqlDateTime(new Date());
            windowStartSql = nowSql;
            windowEndSql = nowSql;
        }

        if (vehicleType && !VALID_SLOT_TYPES.includes(vehicleType)) {
            return sendError(res, 400, "Select a valid vehicle type.");
        }

        let maxPriceNum = null;
        if (maxPrice !== undefined && maxPrice !== "") {
            maxPriceNum = Number(maxPrice);
            if (!Number.isFinite(maxPriceNum) || maxPriceNum <= 0) {
                return sendError(res, 400, "Enter a valid maximum hourly price.");
            }
        }

        const joinParams = [];
        let slotJoinFilter = "p.lot_id = s.lot_id AND s.is_active = TRUE";
        if (vehicleType) {
            slotJoinFilter += " AND s.slot_type = ?";
            joinParams.push(vehicleType);
        }

        const overlapClause = availabilityMode === "window"
            ? "b.start_time < ? AND b.end_time > ?"
            : "b.start_time <= ? AND b.end_time > ?";
        const availabilityParams = [windowEndSql, windowStartSql];

        const whereClauses = ["p.is_active = TRUE"];
        const whereParams = [];

        if (typeof search === "string" && search.trim()) {
            const term = `%${search.trim()}%`;
            whereClauses.push("(p.name LIKE ? OR p.city LIKE ? OR p.address LIKE ?)");
            whereParams.push(term, term, term);
        }

        if (typeof city === "string" && city.trim()) {
            whereClauses.push("p.city LIKE ?");
            whereParams.push(`%${city.trim()}%`);
        }

        if (maxPriceNum !== null) {
            whereClauses.push("p.hourly_rate <= ?");
            whereParams.push(maxPriceNum);
        }

        if (vehicleType) {
            whereClauses.push(`EXISTS (
                SELECT 1 FROM parking_slots vs
                WHERE vs.lot_id = p.lot_id AND vs.is_active = TRUE AND vs.slot_type = ?
            )`);
            whereParams.push(vehicleType);
        }

        const orderMap = {
            price_asc: "p.hourly_rate ASC, p.lot_id DESC",
            price_desc: "p.hourly_rate DESC, p.lot_id DESC",
            availability_desc: "available_slots DESC, p.hourly_rate ASC",
            newest: "p.lot_id DESC"
        };
        const orderBy = orderMap[sort] || orderMap.newest;

        const [lots] = await db.execute(
            `SELECT
                p.lot_id,
                p.name,
                p.address,
                p.city,
                p.description,
                p.hourly_rate,
                COUNT(DISTINCT s.slot_id) AS total_slots,
                COUNT(DISTINCT CASE
                    WHEN s.slot_id IS NOT NULL AND NOT EXISTS (
                        SELECT 1 FROM bookings b
                        WHERE b.slot_id = s.slot_id
                          AND b.status = 'confirmed'
                          AND ${overlapClause}
                    )
                    THEN s.slot_id
                END) AS available_slots,
                (
                    SELECT GROUP_CONCAT(DISTINCT s2.slot_type ORDER BY s2.slot_type SEPARATOR ',')
                    FROM parking_slots s2
                    WHERE s2.lot_id = p.lot_id AND s2.is_active = TRUE
                ) AS supported_types_csv
             FROM parking_lots p
             LEFT JOIN parking_slots s
                ON ${slotJoinFilter}
             WHERE ${whereClauses.join(" AND ")}
             GROUP BY p.lot_id, p.name, p.address, p.city, p.description, p.hourly_rate
             ORDER BY ${orderBy}`,
            [...availabilityParams, ...joinParams, ...whereParams]
        );

        const formatted = lots.map((lot) => ({
            lot_id: Number(lot.lot_id),
            name: lot.name,
            address: lot.address,
            city: lot.city,
            description: lot.description,
            hourly_rate: Number(lot.hourly_rate),
            total_slots: Number(lot.total_slots || 0),
            available_slots: Number(lot.available_slots || 0),
            availability_mode: availabilityMode,
            filtered_vehicle_type: vehicleType || null,
            supported_types: lot.supported_types_csv ? lot.supported_types_csv.split(",") : []
        }));

        return sendSuccess(res, {
            message: "Parking lots loaded.",
            data: formatted
        });
    } catch (error) {
        next(error);
    }
};

exports.getAvailability = async (req, res, next) => {
    try {
        const db = req.app.get("db");
        const lotId = parsePositiveInt(req.params.lotId);
        const { start, end, type } = req.query;

        if (!lotId) {
            return sendError(res, 400, "Invalid parking lot.");
        }

        const parsedStart = parseDateTime(start);
        const parsedEnd = parseDateTime(end);
        const now = new Date();

        if (!parsedStart || !parsedEnd || parsedEnd.date <= parsedStart.date || parsedStart.date <= now) {
            return sendError(res, 400, "Please choose a valid future start and end date/time.");
        }

        const durationHours = (parsedEnd.date.getTime() - parsedStart.date.getTime()) / 3600000;
        if (durationHours > 24 * 30) {
            return sendError(res, 400, "Maximum booking duration is 30 days.");
        }

        if (type && !VALID_SLOT_TYPES.includes(type)) {
            return sendError(res, 400, "Select a valid vehicle type.");
        }

        const [lots] = await db.execute(
            `SELECT lot_id, name, address, city, hourly_rate
             FROM parking_lots
             WHERE lot_id = ? AND is_active = TRUE`,
            [lotId]
        );

        if (lots.length === 0) {
            return sendError(res, 404, "Parking lot not found.");
        }

        const slotParams = [parsedEnd.sql, parsedStart.sql, lotId];
        let typeFilter = "";
        if (type) {
            typeFilter = "AND s.slot_type = ?";
            slotParams.push(type);
        }

        const [slots] = await db.execute(
            `SELECT
                s.slot_id,
                s.slot_number,
                s.slot_type,
                CASE WHEN EXISTS (
                    SELECT 1
                    FROM bookings b
                    WHERE b.slot_id = s.slot_id
                      AND b.status = 'confirmed'
                      AND b.start_time < ?
                      AND b.end_time > ?
                )
                THEN 0 ELSE 1 END AS is_available
             FROM parking_slots s
             WHERE s.lot_id = ?
               AND s.is_active = TRUE
               ${typeFilter}
             ORDER BY s.slot_number`,
            slotParams
        );

        return sendSuccess(res, {
            message: "Slot availability loaded.",
            data: {
                lot: {
                    ...lots[0],
                    lot_id: Number(lots[0].lot_id),
                    hourly_rate: Number(lots[0].hourly_rate)
                },
                slots: slots.map((s) => ({
                    slot_id: Number(s.slot_id),
                    slot_number: s.slot_number,
                    slot_type: s.slot_type,
                    is_available: Number(s.is_available) === 1
                }))
            }
        });
    } catch (error) {
        next(error);
    }
};
