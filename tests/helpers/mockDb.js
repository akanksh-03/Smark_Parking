/**
 * Stateful in-memory MySQL pool emulator for deterministic API integration tests
 * without requiring an external MySQL server or altering the user's real DB.
 */
const { formatSqlDateTime } = require("../../src/utils/validators");

function createMockDb() {
    const state = {
        users: [],
        parking_lots: [],
        parking_slots: [],
        bookings: [],
        notifications: [],
        activity_logs: [],
        seq: { users: 1, parking_lots: 1, parking_slots: 1, bookings: 1, notifications: 1, activity_logs: 1 }
    };

    function nowSql() {
        return formatSqlDateTime(new Date(), "Asia/Kolkata");
    }

    function normalizeSql(sql) {
        return sql.replace(/\s+/g, " ").trim();
    }

    function cloneState() {
        return JSON.parse(JSON.stringify(state));
    }

    function restoreState(snapshot) {
        Object.assign(state, snapshot);
    }

    function runQuery(rawSql, params = []) {
        const sql = normalizeSql(rawSql);
        const upper = sql.toUpperCase();

        if (upper === "SELECT 1") {
            return [[{ 1: 1 }], []];
        }

        if (upper.includes("SESSION.TIME_ZONE")) {
            return [[{ database_name: "smart_parking_db", session_time_zone: "+05:30" }], []];
        }

        if (upper.includes("FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = DATABASE()")) {
            return [[
                { table_name: "users" },
                { table_name: "parking_lots" },
                { table_name: "parking_slots" },
                { table_name: "bookings" },
                { table_name: "notifications" },
                { table_name: "activity_logs" },
                { table_name: "schema_migrations" }
            ], []];
        }

        if (upper.includes("FROM SCHEMA_MIGRATIONS")) {
            return [[{ version: "001" }, { version: "002" }, { version: "003" }, { version: "004" }], []];
        }

        // --- USERS ---
        if (upper.startsWith("INSERT INTO USERS")) {
            const [full_name, email, password_hash, phone] = params;
            const roleMatch = /VALUES \(\?, \?, \?, \?, '(customer|operator|admin)'/.exec(sql);
            const role = roleMatch ? roleMatch[1] : params[4] || "customer";
            if (state.users.some((u) => u.email === email)) {
                const err = new Error("Duplicate entry");
                err.code = "ER_DUP_ENTRY";
                throw err;
            }
            const user = {
                user_id: state.seq.users++,
                full_name,
                email,
                password_hash,
                phone: phone || null,
                role,
                is_active: true,
                created_at: nowSql()
            };
            state.users.push(user);
            return [{ insertId: user.user_id, affectedRows: 1 }, []];
        }

        if (upper.includes("FROM USERS WHERE EMAIL = ?")) {
            const rows = state.users.filter((u) => u.email === params[0]).map((u) => ({ ...u }));
            return [rows, []];
        }

        if (upper.includes("FROM USERS WHERE USER_ID = ?")) {
            const id = Number(params[0]);
            const rows = state.users.filter((u) => u.user_id === id).map((u) => ({ ...u }));
            return [rows, []];
        }

        if (upper.startsWith("SELECT COUNT(*) AS TOTAL FROM USERS WHERE ROLE = 'ADMIN'")) {
            const total = state.users.filter((u) => u.role === "admin" && u.is_active).length;
            return [[{ total }], []];
        }

        if (upper.startsWith("SELECT COUNT(*) AS TOTAL FROM USERS U WHERE")) {
            return [[{ total: filterUsers(sql, params).length }], []];
        }

        if (upper.includes("FROM USERS U WHERE")) {
            const filtered = filterUsers(sql, params).sort((a, b) => b.user_id - a.user_id);
            const { limit, offset } = extractLimitOffset(sql);
            const rows = filtered.slice(offset, offset + limit).map((u) => ({
                ...u,
                assigned_lots_count: state.parking_lots.filter((l) => l.operator_id === u.user_id).length,
                bookings_count: state.bookings.filter((b) => b.customer_id === u.user_id).length
            }));
            return [rows, []];
        }

        if (upper.includes("FROM USERS U LEFT JOIN PARKING_LOTS P ON P.OPERATOR_ID = U.USER_ID WHERE U.ROLE = 'OPERATOR'")) {
            const ops = state.users.filter((u) => u.role === "operator").map((u) => {
                const lots = state.parking_lots.filter((l) => l.operator_id === u.user_id);
                return {
                    ...u,
                    assigned_lots_count: lots.length,
                    assigned_lot_names: lots.map((l) => l.name).join(", "),
                    actions_count: state.activity_logs.filter((al) => al.actor_id === u.user_id).length
                };
            });
            return [ops, []];
        }

        if (upper.startsWith("UPDATE USERS SET FULL_NAME = ?, PHONE = ? WHERE USER_ID = ?")) {
            const [full_name, phone, userId] = params;
            const u = state.users.find((x) => x.user_id === Number(userId));
            if (!u) return [{ affectedRows: 0 }, []];
            u.full_name = full_name;
            u.phone = phone;
            return [{ affectedRows: 1 }, []];
        }

        if (upper.startsWith("UPDATE USERS SET PASSWORD_HASH = ? WHERE USER_ID = ?")) {
            const [hash, userId] = params;
            const u = state.users.find((x) => x.user_id === Number(userId));
            if (!u) return [{ affectedRows: 0 }, []];
            u.password_hash = hash;
            return [{ affectedRows: 1 }, []];
        }

        if (upper.startsWith("UPDATE USERS SET IS_ACTIVE = ? WHERE USER_ID = ?")) {
            const [is_active, userId] = params;
            const u = state.users.find((x) => x.user_id === Number(userId));
            if (!u) return [{ affectedRows: 0 }, []];
            u.is_active = Boolean(is_active);
            return [{ affectedRows: 1 }, []];
        }

        if (upper.startsWith("UPDATE USERS SET ") && upper.includes("WHERE USER_ID = ?")) {
            const userId = Number(params[params.length - 1]);
            const u = state.users.find((x) => x.user_id === userId);
            if (!u) return [{ affectedRows: 0 }, []];
            const setPart = sql.slice(sql.indexOf("SET ") + 4, sql.indexOf(" WHERE "));
            const assignments = setPart.split(",").map((s) => s.trim());
            let pIdx = 0;
            for (const a of assignments) {
                if (a.startsWith("full_name = ?")) u.full_name = params[pIdx++];
                else if (a.startsWith("phone = NULL")) u.phone = null;
                else if (a.startsWith("phone = ?")) u.phone = params[pIdx++];
                else if (a.startsWith("role = ?")) u.role = params[pIdx++];
            }
            return [{ affectedRows: 1 }, []];
        }

        // --- PARKING LOTS ---
        if (upper.startsWith("INSERT INTO PARKING_LOTS")) {
            const [name, address, city, description, hourly_rate, operator_id, operator_can_manage_slots] = params;
            const lot = {
                lot_id: state.seq.parking_lots++,
                name,
                address,
                city,
                description,
                hourly_rate: Number(hourly_rate),
                operator_id: operator_id ? Number(operator_id) : null,
                operator_can_manage_slots: Boolean(operator_can_manage_slots),
                is_active: true,
                created_at: nowSql()
            };
            state.parking_lots.push(lot);
            return [{ insertId: lot.lot_id, affectedRows: 1 }, []];
        }

        if (upper.startsWith("SELECT COUNT(*) AS TOTAL FROM PARKING_LOTS WHERE OPERATOR_ID = ?")) {
            const total = state.parking_lots.filter((l) => l.operator_id === Number(params[0])).length;
            return [[{ total }], []];
        }

        if (upper.startsWith("UPDATE PARKING_LOTS SET OPERATOR_ID = NULL WHERE OPERATOR_ID = ?")) {
            let count = 0;
            state.parking_lots.forEach((l) => {
                if (l.operator_id === Number(params[0])) {
                    l.operator_id = null;
                    count++;
                }
            });
            return [{ affectedRows: count }, []];
        }

        if (upper.startsWith("UPDATE PARKING_LOTS SET IS_ACTIVE = ? WHERE LOT_ID = ?")) {
            const [is_active, lotId] = params;
            const lot = state.parking_lots.find((l) => l.lot_id === Number(lotId));
            if (!lot) return [{ affectedRows: 0 }, []];
            lot.is_active = Boolean(is_active);
            return [{ affectedRows: 1 }, []];
        }

        if (upper.startsWith("UPDATE PARKING_LOTS SET ") && upper.includes("WHERE LOT_ID = ?")) {
            const lotId = Number(params[params.length - 1]);
            const lot = state.parking_lots.find((l) => l.lot_id === lotId);
            if (!lot) return [{ affectedRows: 0 }, []];
            const setPart = sql.slice(sql.indexOf("SET ") + 4, sql.indexOf(" WHERE "));
            const assignments = setPart.split(",").map((s) => s.trim());
            let pIdx = 0;
            for (const a of assignments) {
                if (a.startsWith("name = ?")) lot.name = params[pIdx++];
                else if (a.startsWith("address = ?")) lot.address = params[pIdx++];
                else if (a.startsWith("city = ?")) lot.city = params[pIdx++];
                else if (a.startsWith("description = ?")) lot.description = params[pIdx++];
                else if (a.startsWith("hourly_rate = ?")) lot.hourly_rate = Number(params[pIdx++]);
                else if (a.startsWith("operator_id = ?")) lot.operator_id = params[pIdx] ? Number(params[pIdx++]) : (pIdx++, null);
                else if (a.startsWith("operator_can_manage_slots = ?")) lot.operator_can_manage_slots = Boolean(params[pIdx++]);
            }
            return [{ affectedRows: 1 }, []];
        }

        if (upper.includes("FROM PARKING_LOTS P LEFT JOIN USERS U ON P.OPERATOR_ID = U.USER_ID")) {
            const [now1, now2] = params;
            const now = now1 || nowSql();
            const rows = state.parking_lots
                .filter((l) => filterAdminLot(sql, params.slice(2), l))
                .sort((a, b) => b.lot_id - a.lot_id)
                .map((l) => {
                    const op = state.users.find((u) => u.user_id === l.operator_id);
                    const slots = state.parking_slots.filter((s) => s.lot_id === l.lot_id);
                    const activeSlots = slots.filter((s) => s.is_active);
                    const occupiedNow = activeSlots.filter((s) =>
                        state.bookings.some((b) => b.slot_id === s.slot_id && b.status === "confirmed" && b.start_time <= now && b.end_time > now)
                    ).length;
                    return {
                        ...l,
                        operator_name: op ? op.full_name : null,
                        operator_email: op ? op.email : null,
                        total_slots: slots.length,
                        active_slots: activeSlots.length,
                        occupied_slots_now: occupiedNow
                    };
                });
            return [rows, []];
        }

        if (upper.includes("FROM PARKING_LOTS P LEFT JOIN PARKING_SLOTS S ON P.LOT_ID = S.LOT_ID WHERE P.OPERATOR_ID = ?")) {
            const opId = Number(params[2]);
            const now = params[0] || nowSql();
            const rows = state.parking_lots
                .filter((l) => l.operator_id === opId)
                .sort((a, b) => b.lot_id - a.lot_id)
                .map((l) => {
                    const slots = state.parking_slots.filter((s) => s.lot_id === l.lot_id);
                    const activeSlots = slots.filter((s) => s.is_active);
                    const occupiedNow = activeSlots.filter((s) =>
                        state.bookings.some((b) => b.slot_id === s.slot_id && b.status === "confirmed" && b.start_time <= now && b.end_time > now)
                    ).length;
                    return {
                        ...l,
                        total_slots: slots.length,
                        active_slots: activeSlots.length,
                        occupied_slots_now: occupiedNow
                    };
                });
            return [rows, []];
        }

        if (upper.includes("FROM PARKING_LOTS P LEFT JOIN PARKING_SLOTS S ON P.LOT_ID = S.LOT_ID AND S.IS_ACTIVE = TRUE")) {
            const [endSql, startSql] = params;
            const isNowMode = upper.includes("B.START_TIME <= ? AND B.END_TIME > ?");
            let idx = 2;
            let joinedType = null;
            if (upper.includes("ON P.LOT_ID = S.LOT_ID AND S.IS_ACTIVE = TRUE AND S.SLOT_TYPE = ?")) {
                joinedType = params[idx++];
            }

            let lots = state.parking_lots.filter((l) => l.is_active);
            if (sql.includes("p.name LIKE ?")) {
                const term = params[idx].replace(/%/g, "").toLowerCase();
                idx += 3;
                lots = lots.filter((l) => `${l.name} ${l.city} ${l.address}`.toLowerCase().includes(term));
            }
            if (sql.includes("p.city LIKE ?")) {
                const term = params[idx++].replace(/%/g, "").toLowerCase();
                lots = lots.filter((l) => l.city.toLowerCase().includes(term));
            }
            if (sql.includes("p.hourly_rate <= ?")) {
                const maxP = Number(params[idx++]);
                lots = lots.filter((l) => l.hourly_rate <= maxP);
            }
            if (sql.includes("vs.slot_type = ?")) {
                const vt = params[idx++];
                lots = lots.filter((l) => state.parking_slots.some((s) => s.lot_id === l.lot_id && s.is_active && s.slot_type === vt));
            }
            const rows = lots.map((l) => {
                const allActive = state.parking_slots.filter((s) => s.lot_id === l.lot_id && s.is_active);
                const matchingSlots = joinedType ? allActive.filter((s) => s.slot_type === joinedType) : allActive;
                const avail = matchingSlots.filter((s) =>
                    !state.bookings.some((b) => {
                        if (b.slot_id !== s.slot_id || b.status !== "confirmed") return false;
                        return isNowMode
                            ? (b.start_time <= endSql && b.end_time > startSql)
                            : (b.start_time < endSql && b.end_time > startSql);
                    })
                ).length;
                const types = [...new Set(allActive.map((s) => s.slot_type))].sort();
                return {
                    ...l,
                    total_slots: matchingSlots.length,
                    available_slots: avail,
                    supported_types_csv: types.join(",")
                };
            });

            if (upper.includes("AVAILABLE_SLOTS DESC")) {
                rows.sort((a, b) => (b.available_slots - a.available_slots) || (a.hourly_rate - b.hourly_rate));
            } else if (upper.includes("P.HOURLY_RATE ASC")) {
                rows.sort((a, b) => a.hourly_rate - b.hourly_rate);
            } else if (upper.includes("P.HOURLY_RATE DESC")) {
                rows.sort((a, b) => b.hourly_rate - a.hourly_rate);
            } else {
                rows.sort((a, b) => b.lot_id - a.lot_id);
            }
            return [rows, []];
        }

        if (upper.includes("FROM PARKING_LOTS WHERE LOT_ID = ?")) {
            const lotId = Number(params[0]);
            const mustActive = upper.includes("AND IS_ACTIVE = TRUE");
            const rows = state.parking_lots.filter((l) => l.lot_id === lotId && (!mustActive || l.is_active)).map((l) => ({ ...l }));
            return [rows, []];
        }

        // --- PARKING SLOTS ---
        if (upper.startsWith("INSERT INTO PARKING_SLOTS")) {
            const [lotId, slotNumber, slotType] = params;
            if (state.parking_slots.some((s) => s.lot_id === Number(lotId) && s.slot_number === slotNumber)) {
                const err = new Error("Duplicate slot");
                err.code = "ER_DUP_ENTRY";
                throw err;
            }
            const slot = {
                slot_id: state.seq.parking_slots++,
                lot_id: Number(lotId),
                slot_number: slotNumber,
                slot_type: slotType,
                is_active: true,
                created_at: nowSql()
            };
            state.parking_slots.push(slot);
            return [{ insertId: slot.slot_id, affectedRows: 1 }, []];
        }

        if (upper.includes("FROM PARKING_SLOTS S JOIN PARKING_LOTS P ON S.LOT_ID = P.LOT_ID WHERE S.SLOT_ID = ?")) {
            const slotId = Number(params[0]);
            const s = state.parking_slots.find((x) => x.slot_id === slotId);
            if (!s) return [[], []];
            const p = state.parking_lots.find((x) => x.lot_id === s.lot_id);
            return [[{
                slot_id: s.slot_id,
                slot_number: s.slot_number,
                slot_type: s.slot_type,
                slot_active: s.is_active,
                lot_id: p.lot_id,
                lot_name: p.name,
                lot_address: p.address,
                lot_city: p.city,
                lot_active: p.is_active,
                hourly_rate: p.hourly_rate
            }], []];
        }

        if (upper.includes("FROM PARKING_SLOTS S JOIN PARKING_LOTS P ON P.LOT_ID = S.LOT_ID WHERE S.SLOT_ID = ?")) {
            const slotId = Number(params[0]);
            const s = state.parking_slots.find((x) => x.slot_id === slotId);
            if (!s) return [[], []];
            const p = state.parking_lots.find((x) => x.lot_id === s.lot_id);
            return [[{
                slot_id: s.slot_id,
                lot_id: s.lot_id,
                operator_id: p.operator_id,
                operator_can_manage_slots: p.operator_can_manage_slots
            }], []];
        }

        if (upper.includes("FROM PARKING_SLOTS WHERE SLOT_ID = ?")) {
            const s = state.parking_slots.find((x) => x.slot_id === Number(params[0]));
            return [s ? [{ ...s }] : [], []];
        }

        if (upper.includes("FROM PARKING_SLOTS S WHERE S.LOT_ID = ? AND S.IS_ACTIVE = TRUE")) {
            const [endSql, startSql, lotId, type] = params;
            const rows = state.parking_slots
                .filter((s) => s.lot_id === Number(lotId) && s.is_active && (!type || s.slot_type === type))
                .sort((a, b) => a.slot_number.localeCompare(b.slot_number))
                .map((s) => ({
                    ...s,
                    is_available: state.bookings.some(
                        (b) => b.slot_id === s.slot_id && b.status === "confirmed" && b.start_time < endSql && b.end_time > startSql
                    ) ? 0 : 1
                }));
            return [rows, []];
        }

        if (upper.includes("FROM PARKING_SLOTS S WHERE") && upper.includes("S.LOT_ID = ?")) {
            const hasUpcoming = upper.includes("UPCOMING_BOOKINGS_COUNT");
            const now = params[0] || nowSql();
            const rest = hasUpcoming ? params.slice(3) : params.slice(2);
            const lotId = Number(rest[0]);
            let slots = state.parking_slots.filter((s) => s.lot_id === lotId);
            if (sql.includes("s.slot_type = ?")) slots = slots.filter((s) => s.slot_type === rest[1]);
            const rows = slots.sort((a, b) => a.slot_number.localeCompare(b.slot_number)).map((s) => ({
                ...s,
                is_currently_occupied: state.bookings.some((b) => b.slot_id === s.slot_id && b.status === "confirmed" && b.start_time <= now && b.end_time > now) ? 1 : 0,
                upcoming_bookings_count: state.bookings.filter((b) => b.slot_id === s.slot_id && b.status === "confirmed" && b.end_time > now).length,
                total_bookings_count: state.bookings.filter((b) => b.slot_id === s.slot_id).length
            }));
            return [rows, []];
        }

        if (upper.startsWith("UPDATE PARKING_SLOTS SET ") && upper.includes("WHERE SLOT_ID = ?")) {
            const slotId = Number(params[params.length - 1]);
            const slot = state.parking_slots.find((s) => s.slot_id === slotId);
            if (!slot) return [{ affectedRows: 0 }, []];
            const setPart = sql.slice(sql.indexOf("SET ") + 4, sql.indexOf(" WHERE "));
            const assignments = setPart.split(",").map((s) => s.trim());
            let pIdx = 0;
            let nextNum = slot.slot_number;
            let nextType = slot.slot_type;
            let nextActive = slot.is_active;
            for (const a of assignments) {
                if (a.startsWith("slot_number = ?")) nextNum = params[pIdx++];
                else if (a.startsWith("slot_type = ?")) nextType = params[pIdx++];
                else if (a.startsWith("is_active = ?")) nextActive = Boolean(params[pIdx++]);
            }
            if (state.parking_slots.some((s) => s.lot_id === slot.lot_id && s.slot_number === nextNum && s.slot_id !== slotId)) {
                const err = new Error("Duplicate slot number");
                err.code = "ER_DUP_ENTRY";
                throw err;
            }
            slot.slot_number = nextNum;
            slot.slot_type = nextType;
            slot.is_active = nextActive;
            return [{ affectedRows: 1 }, []];
        }

        if (upper.startsWith("SELECT COUNT(*) AS TOTAL FROM BOOKINGS WHERE SLOT_ID = ?")) {
            const total = state.bookings.filter((b) => b.slot_id === Number(params[0])).length;
            return [[{ total }], []];
        }

        if (upper.startsWith("DELETE FROM PARKING_SLOTS WHERE SLOT_ID = ?")) {
            const slotId = Number(params[0]);
            if (state.bookings.some((b) => b.slot_id === slotId)) {
                const err = new Error("FK constraint");
                err.code = "ER_ROW_IS_REFERENCED_2";
                throw err;
            }
            const before = state.parking_slots.length;
            state.parking_slots = state.parking_slots.filter((s) => s.slot_id !== slotId);
            return [{ affectedRows: before - state.parking_slots.length }, []];
        }

        // --- BOOKINGS ---
        if (upper.includes("FROM BOOKINGS B JOIN PARKING_SLOTS S ON S.SLOT_ID = B.SLOT_ID WHERE S.LOT_ID = ? AND B.STATUS = 'CONFIRMED'")) {
            const lotId = Number(params[0]);
            const now = nowSql();
            const rows = state.bookings.filter((b) => {
                const s = state.parking_slots.find((x) => x.slot_id === b.slot_id);
                return s && s.lot_id === lotId && b.status === "confirmed" && b.end_time > now;
            });
            return [rows.slice(0, 1), []];
        }

        if (upper.startsWith("SELECT BOOKING_ID FROM BOOKINGS WHERE SLOT_ID = ? AND STATUS = 'CONFIRMED' AND START_TIME < ?")) {
            const [slotId, endSql, startSql] = params;
            const rows = state.bookings.filter(
                (b) => b.slot_id === Number(slotId) && b.status === "confirmed" && b.start_time < endSql && b.end_time > startSql
            );
            return [rows.slice(0, 1), []];
        }

        if (upper.startsWith("SELECT BOOKING_ID FROM BOOKINGS WHERE SLOT_ID = ? AND STATUS = 'CONFIRMED' AND END_TIME > ?")) {
            const now = params[1] || nowSql();
            const rows = state.bookings.filter(
                (b) => b.slot_id === Number(params[0]) && b.status === "confirmed" && b.end_time > now
            );
            return [rows.slice(0, 1), []];
        }

        if (upper.startsWith("INSERT INTO BOOKINGS")) {
            const [
                customer_id,
                slot_id,
                vehicle_number,
                start_time,
                end_time,
                total_amount,
                hourly_rate_at_booking = null,
                charged_hours = null,
                booked_slot_type = null
            ] = params;
            const booking = {
                booking_id: state.seq.bookings++,
                customer_id: Number(customer_id),
                slot_id: Number(slot_id),
                vehicle_number,
                start_time,
                end_time,
                total_amount: Number(total_amount),
                hourly_rate_at_booking: hourly_rate_at_booking !== null ? Number(hourly_rate_at_booking) : null,
                charged_hours: charged_hours !== null ? Number(charged_hours) : null,
                booked_slot_type,
                status: "confirmed",
                checked_in_at: null,
                completed_at: null,
                cancelled_at: null,
                cancelled_by: null,
                status_updated_by: null,
                status_note: null,
                created_at: nowSql()
            };
            state.bookings.push(booking);
            return [{ insertId: booking.booking_id, affectedRows: 1 }, []];
        }

        if (upper.includes("FROM BOOKINGS B JOIN PARKING_SLOTS S ON B.SLOT_ID = S.SLOT_ID JOIN PARKING_LOTS P ON S.LOT_ID = P.LOT_ID WHERE B.BOOKING_ID = ? AND B.CUSTOMER_ID = ?")) {
            const [bookingId, customerId] = params;
            const b = state.bookings.find((x) => x.booking_id === Number(bookingId) && x.customer_id === Number(customerId));
            if (!b) return [[], []];
            const s = state.parking_slots.find((x) => x.slot_id === b.slot_id);
            const p = state.parking_lots.find((x) => x.lot_id === s.lot_id);
            return [[{
                ...b,
                slot_number: s.slot_number,
                slot_type: s.slot_type,
                lot_id: p.lot_id,
                parking_lot: p.name,
                address: p.address,
                city: p.city,
                hourly_rate: p.hourly_rate
            }], []];
        }

        if (upper.includes("FROM BOOKINGS B JOIN PARKING_SLOTS S ON B.SLOT_ID = S.SLOT_ID JOIN PARKING_LOTS P ON S.LOT_ID = P.LOT_ID WHERE B.BOOKING_ID = ? FOR UPDATE")) {
            const b = state.bookings.find((x) => x.booking_id === Number(params[0]));
            if (!b) return [[], []];
            const s = state.parking_slots.find((x) => x.slot_id === b.slot_id);
            const p = state.parking_lots.find((x) => x.lot_id === s.lot_id);
            return [[{
                ...b,
                lot_id: p.lot_id,
                parking_lot: p.name,
                operator_id: p.operator_id,
                slot_number: s.slot_number
            }], []];
        }

        if (upper.startsWith("UPDATE BOOKINGS SET")) {
            const bookingId = Number(params[params.length - 1]);
            const b = state.bookings.find((x) => x.booking_id === bookingId);
            if (!b) return [{ affectedRows: 0 }, []];
            if (upper.includes("SET STATUS = 'CANCELLED'")) {
                b.status = "cancelled";
                b.cancelled_at = params[0];
                b.cancelled_by = params[1];
                b.status_updated_by = params[2];
                b.status_note = params[3] || "Cancelled";
            } else if (upper.includes("SET STATUS = 'COMPLETED'")) {
                b.status = "completed";
                b.checked_in_at = b.checked_in_at || params[0];
                b.completed_at = params[1];
                b.status_updated_by = params[2];
                b.status_note = params[3];
            } else if (upper.includes("SET STATUS = 'NO_SHOW'")) {
                b.status = "no_show";
                b.status_updated_by = params[0];
                b.status_note = params[1];
            } else if (upper.includes("SET CHECKED_IN_AT = ?")) {
                b.checked_in_at = params[0];
                b.status_updated_by = params[1];
                if (params[2]) b.status_note = params[2];
            }
            return [{ affectedRows: 1 }, []];
        }

        if (upper.includes("FROM BOOKINGS B") && upper.includes("WHERE B.CUSTOMER_ID = ?")) {
            const rows = filterJoinedBookings(sql, params, { customerId: Number(params[0]) });
            if (upper.startsWith("SELECT COUNT(*) AS TOTAL")) return [[{ total: rows.length }], []];
            const { limit, offset } = extractLimitOffset(sql);
            return [rows.slice(offset, offset + limit), []];
        }

        if (upper.includes("FROM BOOKINGS B") && upper.includes("WHERE P.OPERATOR_ID = ?")) {
            const rows = filterJoinedBookings(sql, params, { operatorId: Number(params[0]) });
            if (upper.startsWith("SELECT COUNT(*) AS TOTAL")) return [[{ total: rows.length }], []];
            const { limit, offset } = extractLimitOffset(sql);
            return [rows.slice(offset, offset + limit), []];
        }

        if (upper.includes("FROM BOOKINGS B JOIN USERS U") && upper.includes("WHERE 1=1")) {
            const rows = filterJoinedBookings(sql, params, {});
            if (upper.startsWith("SELECT COUNT(*) AS TOTAL")) return [[{ total: rows.length }], []];
            const { limit, offset } = extractLimitOffset(sql);
            return [rows.slice(offset, offset + limit), []];
        }

        // --- STATS ---
        if (upper.includes("AS ACTIVE_LOTS") && upper.includes("AS AVAILABLE_SPACES_NOW")) {
            const customerId = Number(params[2]);
            const now = params[0] || nowSql();
            const activeLots = state.parking_lots.filter((l) => l.is_active).length;
            const availNow = state.parking_slots.filter((s) => {
                const l = state.parking_lots.find((x) => x.lot_id === s.lot_id);
                return s.is_active && l && l.is_active && !state.bookings.some((b) => b.slot_id === s.slot_id && b.status === "confirmed" && b.start_time <= now && b.end_time > now);
            }).length;
            const mine = state.bookings.filter((b) => b.customer_id === customerId);
            return [[{
                active_lots: activeLots,
                available_spaces_now: availNow,
                upcoming_bookings: mine.filter((b) => b.status === "confirmed" && b.end_time > now).length,
                completed_bookings: mine.filter((b) => b.status === "completed").length,
                total_bookings: mine.length,
                total_spent: mine.filter((b) => b.status === "confirmed" || b.status === "completed").reduce((s, b) => s + b.total_amount, 0)
            }], []];
        }

        if (upper.includes("AS ASSIGNED_LOTS")) {
            const opId = Number(params[0]);
            const now = nowSql();
            const opLots = state.parking_lots.filter((l) => l.operator_id === opId);
            const lotIds = new Set(opLots.map((l) => l.lot_id));
            const opSlots = state.parking_slots.filter((s) => lotIds.has(s.lot_id));
            const slotIds = new Set(opSlots.map((s) => s.slot_id));
            const opBookings = state.bookings.filter((b) => slotIds.has(b.slot_id));
            const activeSlots = opSlots.filter((s) => s.is_active && opLots.find((l) => l.lot_id === s.lot_id)?.is_active).length;
            const occupiedNow = opSlots.filter((s) => s.is_active && opBookings.some((b) => b.slot_id === s.slot_id && b.status === "confirmed" && b.start_time <= now && b.end_time > now)).length;
            const today = now.slice(0, 10);
            return [[{
                assigned_lots: opLots.length,
                active_lots: opLots.filter((l) => l.is_active).length,
                total_slots: opSlots.length,
                active_slots: activeSlots,
                occupied_slots_now: occupiedNow,
                todays_bookings: opBookings.filter((b) => b.start_time.startsWith(today)).length,
                upcoming_bookings: opBookings.filter((b) => b.status === "confirmed" && b.end_time > now).length,
                completed_bookings: opBookings.filter((b) => b.status === "completed").length,
                no_show_bookings: opBookings.filter((b) => b.status === "no_show").length
            }], []];
        }

        if (upper.includes("AS COMPLETED_REVENUE") && upper.includes("AS PROJECTED_CONFIRMED_REVENUE")) {
            const now = nowSql();
            const activeSlots = state.parking_slots.filter((s) => s.is_active && state.parking_lots.find((l) => l.lot_id === s.lot_id)?.is_active);
            const occupiedNow = activeSlots.filter((s) => state.bookings.some((b) => b.slot_id === s.slot_id && b.status === "confirmed" && b.start_time <= now && b.end_time > now)).length;
            return [[{
                total_users: state.users.length,
                active_users: state.users.filter((u) => u.is_active).length,
                total_customers: state.users.filter((u) => u.role === "customer").length,
                total_operators: state.users.filter((u) => u.role === "operator").length,
                total_admins: state.users.filter((u) => u.role === "admin").length,
                total_lots: state.parking_lots.length,
                active_lots: state.parking_lots.filter((l) => l.is_active).length,
                total_slots: state.parking_slots.length,
                active_slots: activeSlots.length,
                occupied_slots_now: occupiedNow,
                total_bookings: state.bookings.length,
                confirmed_bookings: state.bookings.filter((b) => b.status === "confirmed").length,
                active_bookings: state.bookings.filter((b) => b.status === "confirmed" && b.end_time > now).length,
                cancelled_bookings: state.bookings.filter((b) => b.status === "cancelled").length,
                completed_bookings: state.bookings.filter((b) => b.status === "completed").length,
                no_show_bookings: state.bookings.filter((b) => b.status === "no_show").length,
                completed_revenue: state.bookings.filter((b) => b.status === "completed").reduce((s, b) => s + b.total_amount, 0),
                projected_confirmed_revenue: state.bookings.filter((b) => b.status === "confirmed").reduce((s, b) => s + b.total_amount, 0)
            }], []];
        }

        // --- NOTIFICATIONS & ACTIVITY LOGS ---
        if (upper.startsWith("INSERT INTO NOTIFICATIONS")) {
            const [user_id, title, message, type, related_booking_id] = params;
            const notif = {
                notification_id: state.seq.notifications++,
                user_id: Number(user_id),
                title,
                message,
                type,
                related_booking_id,
                is_read: false,
                created_at: nowSql()
            };
            state.notifications.push(notif);
            return [{ insertId: notif.notification_id, affectedRows: 1 }, []];
        }

        if (upper.startsWith("SELECT COUNT(*) AS UNREAD_COUNT FROM NOTIFICATIONS")) {
            const unread_count = state.notifications.filter((n) => n.user_id === Number(params[0]) && !n.is_read).length;
            return [[{ unread_count }], []];
        }

        if (upper.includes("FROM NOTIFICATIONS WHERE USER_ID = ?")) {
            const rows = state.notifications
                .filter((n) => n.user_id === Number(params[0]) && (!upper.includes("IS_READ = FALSE") || !n.is_read))
                .sort((a, b) => b.notification_id - a.notification_id);
            return [rows, []];
        }

        if (upper.startsWith("UPDATE NOTIFICATIONS SET IS_READ = TRUE WHERE NOTIFICATION_ID = ?")) {
            const n = state.notifications.find((x) => x.notification_id === Number(params[0]) && x.user_id === Number(params[1]));
            if (!n) return [{ affectedRows: 0 }, []];
            n.is_read = true;
            return [{ affectedRows: 1 }, []];
        }

        if (upper.startsWith("UPDATE NOTIFICATIONS SET IS_READ = TRUE WHERE USER_ID = ?")) {
            state.notifications.forEach((n) => {
                if (n.user_id === Number(params[0])) n.is_read = true;
            });
            return [{ affectedRows: 1 }, []];
        }

        if (upper.startsWith("INSERT INTO ACTIVITY_LOGS")) {
            const [actor_id, actor_role, action, entity_type, entity_id, details] = params;
            const log = {
                log_id: state.seq.activity_logs++,
                actor_id,
                actor_role,
                action,
                entity_type,
                entity_id,
                details,
                created_at: nowSql()
            };
            state.activity_logs.push(log);
            return [{ insertId: log.log_id, affectedRows: 1 }, []];
        }

        if (upper.includes("FROM ACTIVITY_LOGS AL")) {
            const rows = state.activity_logs
                .slice()
                .sort((a, b) => b.log_id - a.log_id)
                .map((al) => {
                    const u = state.users.find((x) => x.user_id === al.actor_id);
                    return { ...al, actor_name: u ? u.full_name : null, actor_email: u ? u.email : null };
                });
            return [rows, []];
        }

        // --- REPORTS (ADMIN & OPERATOR) ---
        if (upper.includes("AS PERIOD") && upper.includes("FROM BOOKINGS B")) {
            return [[], []];
        }
        if (upper.includes("AS DAY") && upper.includes("FROM BOOKINGS B")) {
            return [[], []];
        }
        if (upper.includes("FROM BOOKINGS WHERE START_TIME >=") && upper.includes("GROUP BY STATUS")) {
            const counts = {};
            state.bookings.forEach((b) => {
                counts[b.status] = (counts[b.status] || 0) + 1;
            });
            return [Object.entries(counts).map(([status, count]) => ({ status, count, amount: 0 })), []];
        }
        if (upper.includes("FROM PARKING_LOTS P LEFT JOIN PARKING_SLOTS S ON P.LOT_ID = S.LOT_ID LEFT JOIN BOOKINGS B")) {
            return [state.parking_lots.map((l) => ({
                lot_id: l.lot_id,
                name: l.name,
                city: l.city,
                total_slots: state.parking_slots.filter((s) => s.lot_id === l.lot_id).length,
                total_bookings: 0,
                bookings_in_range: 0,
                completed_count: 0,
                completed_bookings: 0,
                cancelled_bookings: 0,
                no_show_count: 0,
                completed_revenue: 0
            })), []];
        }
        if (upper.includes("FROM PARKING_SLOTS S LEFT JOIN BOOKINGS B ON S.SLOT_ID = B.SLOT_ID")) {
            return [[{ slot_type: "car", bookings_count: state.bookings.length, completed_revenue: 0 }], []];
        }
        if (upper.includes("FROM BOOKINGS B JOIN USERS U ON B.CUSTOMER_ID = U.USER_ID JOIN PARKING_SLOTS S ON B.SLOT_ID = S.SLOT_ID JOIN PARKING_LOTS P ON S.LOT_ID = P.LOT_ID WHERE P.OPERATOR_ID = ? AND B.START_TIME >=")) {
            return [filterJoinedBookings(sql, [params[0]], { operatorId: Number(params[0]) }), []];
        }
        if (upper.includes("FROM BOOKINGS B JOIN USERS U ON B.CUSTOMER_ID = U.USER_ID JOIN PARKING_SLOTS S ON B.SLOT_ID = S.SLOT_ID JOIN PARKING_LOTS P ON S.LOT_ID = P.LOT_ID WHERE B.START_TIME >=")) {
            return [filterJoinedBookings(sql, [], {}), []];
        }

        throw new Error(`MockDB unhandled SQL: ${sql}`);
    }

    function filterUsers(sql, params) {
        let list = state.users.slice();
        let idx = 0;
        if (sql.includes("u.role = ?")) {
            list = list.filter((u) => u.role === params[idx++]);
        }
        if (sql.includes("u.is_active = TRUE")) list = list.filter((u) => u.is_active);
        if (sql.includes("u.is_active = FALSE")) list = list.filter((u) => !u.is_active);
        if (sql.includes("u.full_name LIKE ?")) {
            const term = params[idx].replace(/%/g, "").toLowerCase();
            idx += 3;
            list = list.filter((u) => `${u.full_name} ${u.email} ${u.phone || ""}`.toLowerCase().includes(term));
        }
        return list;
    }

    function filterAdminLot(sql, params, lot) {
        let idx = 0;
        if (sql.includes("p.is_active = TRUE") && !lot.is_active) return false;
        if (sql.includes("p.is_active = FALSE") && lot.is_active) return false;
        if (sql.includes("p.operator_id IS NULL") && lot.operator_id !== null) return false;
        if (sql.includes("p.operator_id = ?")) {
            if (lot.operator_id !== Number(params[idx++])) return false;
        }
        if (sql.includes("p.name LIKE ?")) {
            const term = params[idx].replace(/%/g, "").toLowerCase();
            if (!`${lot.name} ${lot.city} ${lot.address}`.toLowerCase().includes(term)) return false;
        }
        return true;
    }

    function filterJoinedBookings(sql, params, { customerId = null, operatorId = null }) {
        return state.bookings
            .map((b) => {
                const u = state.users.find((x) => x.user_id === b.customer_id);
                const s = state.parking_slots.find((x) => x.slot_id === b.slot_id);
                const p = state.parking_lots.find((x) => x.lot_id === s.lot_id);
                const op = p.operator_id ? state.users.find((x) => x.user_id === p.operator_id) : null;
                return {
                    ...b,
                    customer_name: u.full_name,
                    customer_email: u.email,
                    customer_phone: u.phone,
                    slot_number: s.slot_number,
                    slot_type: b.booked_slot_type || s.slot_type,
                    current_slot_type: s.slot_type,
                    lot_id: p.lot_id,
                    parking_lot: p.name,
                    address: p.address,
                    city: p.city,
                    hourly_rate: p.hourly_rate,
                    operator_id: p.operator_id,
                    operator_name: op ? op.full_name : null
                };
            })
            .filter((row) => {
                if (customerId && row.customer_id !== customerId) return false;
                if (operatorId && row.operator_id !== operatorId) return false;
                if (sql.includes("b.status = 'confirmed'") && row.status !== "confirmed") return false;
                if (sql.includes("b.status = ?")) {
                    // simple match for status param if present
                    const statusVal = params.find((v) => ["confirmed", "cancelled", "completed", "no_show"].includes(v));
                    if (statusVal && row.status !== statusVal) return false;
                }
                return true;
            })
            .sort((a, b) => b.booking_id - a.booking_id);
    }

    function extractLimitOffset(sql) {
        const m = /LIMIT (\d+) OFFSET (\d+)/i.exec(sql);
        if (!m) return { limit: 100, offset: 0 };
        return { limit: Number(m[1]), offset: Number(m[2]) };
    }

    return {
        state,
        async execute(sql, params = []) {
            return runQuery(sql, params);
        },
        async query(sql, params = []) {
            return runQuery(sql, params);
        },
        async getConnection() {
            let snapshot = null;
            return {
                async beginTransaction() {
                    snapshot = cloneState();
                },
                async commit() {
                    snapshot = null;
                },
                async rollback() {
                    if (snapshot) {
                        restoreState(snapshot);
                        snapshot = null;
                    }
                },
                async execute(sql, params = []) {
                    return runQuery(sql, params);
                },
                async query(sql, params = []) {
                    return runQuery(sql, params);
                },
                release() {}
            };
        }
    };
}

module.exports = { createMockDb };
