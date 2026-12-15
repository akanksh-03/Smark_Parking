const {
    apiFetch,
    requirePageSession,
    logoutUser,
    formatINR,
    formatDateTime,
    setAlert,
    createStatusPill,
    initSidebarToggle,
    initNotificationsWidget,
    initProfileForms,
    renderBarChart,
    showConfirmDialog
} = window.SmartParking;

let assignedLots = [];
let bookingsPage = 1;

async function loadOperatorStats() {
    const res = await apiFetch("/api/operator/stats");
    const s = res.data;
    document.getElementById("opAssignedLots").textContent = s.assigned_lots;
    document.getElementById("opActiveLots").textContent = `${s.active_lots} active`;
    document.getElementById("opAvailableSlots").textContent = s.available_slots_now;
    document.getElementById("opOccupiedSlots").textContent = `${s.occupied_slots_now} occupied now (${s.active_slots} active)`;
    document.getElementById("opTodaysBookings").textContent = s.todays_bookings;
    document.getElementById("opUpcomingBookings").textContent = `${s.upcoming_bookings} upcoming`;
    document.getElementById("opCompletedBookings").textContent = `${s.completed_bookings} / ${s.no_show_bookings}`;
    document.getElementById("opNoShowBookings").textContent = `${s.no_show_bookings} no-shows`;
}

async function loadAssignedLots() {
    const res = await apiFetch("/api/operator/parking-lots");
    assignedLots = res.data || [];

    const cardsEl = document.getElementById("assignedLotsCards");
    const lotSelect = document.getElementById("opLotSelect");
    const bookingLotFilter = document.getElementById("opBookingLotFilter");
    const prevLot = lotSelect.value;

    cardsEl.replaceChildren();
    lotSelect.replaceChildren();
    bookingLotFilter.replaceChildren(new Option("All assigned lots", ""));

    if (assignedLots.length === 0) {
        const col = document.createElement("div");
        col.className = "col-12";
        const empty = document.createElement("div");
        empty.className = "empty-state";
        empty.textContent = "No parking lots have been assigned to your operator account yet.";
        col.appendChild(empty);
        cardsEl.appendChild(col);
        lotSelect.add(new Option("No lots assigned", ""));
        await loadLotSlots();
        return;
    }

    assignedLots.forEach((lot) => {
        lotSelect.add(new Option(`${lot.name} (${lot.city})`, lot.lot_id));
        bookingLotFilter.add(new Option(lot.name, lot.lot_id));

        const col = document.createElement("div");
        col.className = "col-md-6 col-xl-4";
        const card = document.createElement("div");
        card.className = "sp-card p-3 h-100";

        const head = document.createElement("div");
        head.className = "d-flex justify-content-between align-items-start gap-2 mb-2";
        const title = document.createElement("h3");
        title.className = "h6 fw-bold mb-0";
        title.textContent = lot.name;
        head.append(title, createStatusPill(lot.is_active ? "active" : "inactive"));

        const addr = document.createElement("div");
        addr.className = "small text-muted mb-2";
        addr.textContent = `${lot.address}, ${lot.city}`;

        const stats = document.createElement("div");
        stats.className = "small mb-2";
        stats.textContent = `${lot.available_slots_now} available · ${lot.occupied_slots_now} occupied · ${lot.total_slots} total slots`;

        const perm = document.createElement("div");
        perm.className = "small text-muted";
        perm.textContent = `Rate: ${formatINR(lot.hourly_rate)}/hr · Slot edits: ${lot.operator_can_manage_slots ? "Enabled" : "Restricted by Admin"}`;

        card.append(head, addr, stats, perm);
        col.appendChild(card);
        cardsEl.appendChild(col);
    });

    if (prevLot && assignedLots.some((l) => String(l.lot_id) === prevLot)) {
        lotSelect.value = prevLot;
    } else {
        lotSelect.value = String(assignedLots[0].lot_id);
    }

    await loadLotSlots();
}

async function loadLotSlots() {
    const lotId = document.getElementById("opLotSelect").value;
    const tbody = document.getElementById("opSlotTableBody");
    const addForm = document.getElementById("opAddSlotForm");
    const permHint = document.getElementById("slotPermissionHint");
    tbody.replaceChildren();

    if (!lotId) {
        addForm.classList.add("d-none");
        const tr = document.createElement("tr");
        const td = document.createElement("td");
        td.colSpan = 6;
        td.className = "text-center text-muted py-3";
        td.textContent = "No assigned lot selected.";
        tr.appendChild(td);
        tbody.appendChild(tr);
        return;
    }

    const search = document.getElementById("opSlotSearch").value.trim();
    const params = new URLSearchParams();
    if (search) params.set("search", search);

    const res = await apiFetch(`/api/operator/parking-lots/${lotId}/slots?${params.toString()}`);
    const { lot, slots } = res.data;
    const canManage = lot.operator_can_manage_slots;

    addForm.classList.toggle("d-none", !canManage);
    permHint.textContent = canManage
        ? `Managing spaces for ${lot.name} (Admin slot permissions enabled).`
        : `${lot.name} is read-only for slots (Admin restricted slot editing).`;

    if (slots.length === 0) {
        const tr = document.createElement("tr");
        const td = document.createElement("td");
        td.colSpan = 6;
        td.className = "text-center text-muted py-3";
        td.textContent = "No slots found in this parking lot.";
        tr.appendChild(td);
        tbody.appendChild(tr);
        return;
    }

    slots.forEach((slot) => {
        const tr = document.createElement("tr");

        const tdNum = document.createElement("td");
        const numInput = document.createElement("input");
        numInput.className = "form-control form-control-sm";
        numInput.value = slot.slot_number;
        numInput.maxLength = 20;
        numInput.disabled = !canManage;
        tdNum.appendChild(numInput);

        const tdType = document.createElement("td");
        const typeSelect = document.createElement("select");
        typeSelect.className = "form-select form-select-sm";
        ["car", "bike", "ev"].forEach((t) => typeSelect.add(new Option(t.toUpperCase(), t)));
        typeSelect.value = slot.slot_type;
        typeSelect.disabled = !canManage;
        tdType.appendChild(typeSelect);

        const tdOcc = document.createElement("td");
        tdOcc.appendChild(createStatusPill(slot.is_currently_occupied ? "occupied" : "available"));

        const tdUp = document.createElement("td");
        tdUp.textContent = String(slot.upcoming_bookings_count);

        const tdStatus = document.createElement("td");
        const activeSelect = document.createElement("select");
        activeSelect.className = "form-select form-select-sm";
        activeSelect.add(new Option("Active", "true"));
        activeSelect.add(new Option("Inactive", "false"));
        activeSelect.value = slot.is_active ? "true" : "false";
        activeSelect.disabled = !canManage;
        tdStatus.appendChild(activeSelect);

        const tdAct = document.createElement("td");
        if (canManage) {
            const saveBtn = document.createElement("button");
            saveBtn.type = "button";
            saveBtn.className = "btn btn-primary btn-sm";
            saveBtn.textContent = "Save";
            saveBtn.addEventListener("click", async () => {
                saveBtn.disabled = true;
                try {
                    const updateRes = await apiFetch(`/api/operator/slots/${slot.slot_id}`, {
                        method: "PATCH",
                        body: {
                            slot_number: numInput.value,
                            slot_type: typeSelect.value,
                            is_active: activeSelect.value === "true"
                        }
                    });
                    setAlert("opSlotMessage", updateRes.message, "success");
                    await Promise.all([loadOperatorStats(), loadAssignedLots()]);
                } catch (err) {
                    setAlert("opSlotMessage", err.message, "error");
                } finally {
                    saveBtn.disabled = false;
                }
            });
            tdAct.appendChild(saveBtn);
        } else {
            const muted = document.createElement("span");
            muted.className = "small text-muted";
            muted.textContent = "Read-only";
            tdAct.appendChild(muted);
        }

        tr.append(tdNum, tdType, tdOcc, tdUp, tdStatus, tdAct);
        tbody.appendChild(tr);
    });
}

function renderBookingsPagination(meta) {
    const container = document.getElementById("opBookingsPagination");
    container.replaceChildren();
    if (!meta || meta.totalPages <= 1) return;

    const prev = document.createElement("button");
    prev.className = "btn btn-sm btn-outline-secondary";
    prev.textContent = "Previous";
    prev.disabled = meta.page <= 1;
    prev.addEventListener("click", () => {
        bookingsPage = meta.page - 1;
        loadOperatorBookings();
    });

    const info = document.createElement("span");
    info.className = "align-self-center small text-muted px-2";
    info.textContent = `Page ${meta.page} of ${meta.totalPages}`;

    const next = document.createElement("button");
    next.className = "btn btn-sm btn-outline-secondary";
    next.textContent = "Next";
    next.disabled = meta.page >= meta.totalPages;
    next.addEventListener("click", () => {
        bookingsPage = meta.page + 1;
        loadOperatorBookings();
    });

    container.append(prev, info, next);
}

async function runBookingStatusAction(bookingId, payload) {
    try {
        const res = await apiFetch(`/api/operator/bookings/${bookingId}/status`, {
            method: "PATCH",
            body: payload
        });
        setAlert("opBookingActionMsg", res.message, "success");
        await Promise.all([loadOperatorStats(), loadAssignedLots(), loadOperatorBookings(), loadOperatorReports()]);
    } catch (err) {
        setAlert("opBookingActionMsg", err.message, "error");
    }
}

async function loadOperatorBookings() {
    const params = new URLSearchParams({
        page: String(bookingsPage),
        limit: "15"
    });
    const search = document.getElementById("opBookingSearch").value.trim();
    const lotId = document.getElementById("opBookingLotFilter").value;
    const status = document.getElementById("opBookingStatusFilter").value;
    const dateFrom = document.getElementById("opBookingFrom").value;
    const dateTo = document.getElementById("opBookingTo").value;

    if (search) params.set("search", search);
    if (lotId) params.set("lotId", lotId);
    if (status) params.set("status", status);
    if (dateFrom) params.set("dateFrom", dateFrom);
    if (dateTo) params.set("dateTo", dateTo);

    const res = await apiFetch(`/api/operator/bookings?${params.toString()}`);
    const bookings = res.data || [];
    const tbody = document.getElementById("opBookingsBody");
    tbody.replaceChildren();

    if (bookings.length === 0) {
        const tr = document.createElement("tr");
        const td = document.createElement("td");
        td.colSpan = 8;
        td.className = "text-center text-muted py-3";
        td.textContent = "No bookings found for your assigned parking lots.";
        tr.appendChild(td);
        tbody.appendChild(tr);
        renderBookingsPagination(res.meta);
        return;
    }

    bookings.forEach((b) => {
        const tr = document.createElement("tr");

        const tdId = document.createElement("td");
        tdId.textContent = `#${b.booking_id}`;

        const tdCustomer = document.createElement("td");
        const nameDiv = document.createElement("div");
        nameDiv.className = "fw-semibold";
        nameDiv.textContent = b.customer_name;
        const contactDiv = document.createElement("div");
        contactDiv.className = "small text-muted";
        contactDiv.textContent = b.customer_phone || b.customer_email;
        tdCustomer.append(nameDiv, contactDiv);

        const tdVehicle = document.createElement("td");
        tdVehicle.textContent = b.vehicle_number;

        const tdLot = document.createElement("td");
        tdLot.textContent = `${b.parking_lot} · ${b.slot_number}`;

        const tdWindow = document.createElement("td");
        const w1 = document.createElement("div");
        w1.className = "small";
        w1.textContent = `In: ${formatDateTime(b.start_time)}`;
        const w2 = document.createElement("div");
        w2.className = "small text-muted";
        w2.textContent = `Out: ${formatDateTime(b.end_time)}`;
        tdWindow.append(w1, w2);

        const tdAmt = document.createElement("td");
        tdAmt.textContent = formatINR(b.total_amount);

        const tdStatus = document.createElement("td");
        tdStatus.appendChild(createStatusPill(b.status));
        if (b.checked_in_at) {
            const ci = document.createElement("div");
            ci.className = "text-muted mt-1";
            ci.style.fontSize = "0.72rem";
            ci.textContent = `Checked in: ${formatDateTime(b.checked_in_at)}`;
            tdStatus.appendChild(ci);
        }

        const tdActions = document.createElement("td");
        if (b.status === "confirmed") {
            const wrap = document.createElement("div");
            wrap.className = "d-flex flex-wrap gap-1";

            if (!b.checked_in_at) {
                const checkInBtn = document.createElement("button");
                checkInBtn.type = "button";
                checkInBtn.className = "btn btn-outline-primary btn-sm";
                checkInBtn.textContent = "Check In";
                checkInBtn.addEventListener("click", () => runBookingStatusAction(b.booking_id, { action: "check_in" }));
                wrap.appendChild(checkInBtn);
            }

            const completeBtn = document.createElement("button");
            completeBtn.type = "button";
            completeBtn.className = "btn btn-outline-success btn-sm";
            completeBtn.textContent = "Complete";
            completeBtn.addEventListener("click", async () => {
                const isBeforeEnd = new Date(b.end_time.replace(" ", "T")) > new Date();
                if (isBeforeEnd) {
                    const confirmed = await showConfirmDialog({
                        title: "Confirm Early Checkout",
                        message: "This booking has not reached its scheduled departure time yet. Confirm that the vehicle has actually exited the slot before completing.",
                        details: [
                            ["Booking", `#${b.booking_id}`],
                            ["Vehicle", b.vehicle_number],
                            ["Slot", `${b.parking_lot} · ${b.slot_number}`],
                            ["Scheduled End Time", formatDateTime(b.end_time)]
                        ],
                        confirmLabel: "Confirm Early Checkout",
                        cancelLabel: "Keep Active",
                        confirmVariant: "success"
                    });
                    if (!confirmed) return;
                }
                await runBookingStatusAction(b.booking_id, {
                    status: "completed",
                    early_checkout: isBeforeEnd
                });
            });
            wrap.appendChild(completeBtn);

            if (!b.checked_in_at) {
                const noShowBtn = document.createElement("button");
                noShowBtn.type = "button";
                noShowBtn.className = "btn btn-outline-danger btn-sm";
                noShowBtn.textContent = "No-Show";
                noShowBtn.addEventListener("click", async () => {
                    const confirmed = await showConfirmDialog({
                        title: "Mark Booking as No-Show",
                        message: "This will release the reserved slot and mark the customer as a no-show (allowed 15+ minutes after scheduled start).",
                        details: [
                            ["Booking", `#${b.booking_id}`],
                            ["Vehicle", b.vehicle_number],
                            ["Scheduled Start", formatDateTime(b.start_time)]
                        ],
                        confirmLabel: "Mark No-Show",
                        confirmVariant: "danger"
                    });
                    if (confirmed) {
                        await runBookingStatusAction(b.booking_id, { status: "no_show" });
                    }
                });
                wrap.appendChild(noShowBtn);

                const cancelBtn = document.createElement("button");
                cancelBtn.type = "button";
                cancelBtn.className = "btn btn-outline-secondary btn-sm";
                cancelBtn.textContent = "Cancel";
                cancelBtn.addEventListener("click", async () => {
                    const confirmed = await showConfirmDialog({
                        title: "Cancel Booking",
                        message: "Cancel this pre-arrival booking and release the slot?",
                        details: [
                            ["Booking", `#${b.booking_id}`],
                            ["Vehicle", b.vehicle_number],
                            ["Slot", `${b.parking_lot} · ${b.slot_number}`]
                        ],
                        confirmLabel: "Cancel Booking",
                        confirmVariant: "danger"
                    });
                    if (confirmed) {
                        await runBookingStatusAction(b.booking_id, { status: "cancelled" });
                    }
                });
                wrap.appendChild(cancelBtn);
            }

            tdActions.appendChild(wrap);
        } else {
            const done = document.createElement("span");
            done.className = "small text-muted";
            done.textContent = b.status_note || "Closed";
            tdActions.appendChild(done);
        }

        tr.append(tdId, tdCustomer, tdVehicle, tdLot, tdWindow, tdAmt, tdStatus, tdActions);
        tbody.appendChild(tr);
    });

    renderBookingsPagination(res.meta);
}

async function loadOperatorReports() {
    const params = new URLSearchParams();
    const from = document.getElementById("opReportFrom").value;
    const to = document.getElementById("opReportTo").value;
    if (from) params.set("dateFrom", from);
    if (to) params.set("dateTo", to);

    const res = await apiFetch(`/api/operator/reports?${params.toString()}`);
    const { range, dailyActivity, lotUtilization } = res.data;

    if (!from) document.getElementById("opReportFrom").value = range.dateFrom;
    if (!to) document.getElementById("opReportTo").value = range.dateTo;

    renderBarChart("opDailyChart", dailyActivity, {
        labelKey: "day",
        valueKey: "total_bookings",
        secondaryKey: "completed",
        primaryColor: "#13795b",
        secondaryColor: "#1b5c7a"
    });

    const tbody = document.getElementById("opReportLotsBody");
    tbody.replaceChildren();
    if (!lotUtilization || lotUtilization.length === 0) {
        const tr = document.createElement("tr");
        const td = document.createElement("td");
        td.colSpan = 4;
        td.className = "text-center text-muted";
        td.textContent = "No assigned lots.";
        tr.appendChild(td);
        tbody.appendChild(tr);
        return;
    }

    lotUtilization.forEach((lot) => {
        const tr = document.createElement("tr");
        const tdName = document.createElement("td");
        tdName.textContent = lot.name;
        const tdB = document.createElement("td");
        tdB.textContent = lot.bookings_in_range;
        const tdC = document.createElement("td");
        tdC.textContent = lot.completed_count;
        const tdR = document.createElement("td");
        tdR.textContent = formatINR(lot.completed_revenue);
        tr.append(tdName, tdB, tdC, tdR);
        tbody.appendChild(tr);
    });
}

async function initOperatorDashboard() {
    const session = await requirePageSession(["operator"]);
    if (!session) return;

    const { user, unread_notifications } = session;
    document.getElementById("operatorWelcome").textContent = `Welcome, ${user.full_name}`;
    document.getElementById("sidebarOperatorName").textContent = user.full_name;

    initSidebarToggle();
    initNotificationsWidget(unread_notifications);
    initProfileForms(user, (updated) => {
        document.getElementById("operatorWelcome").textContent = `Welcome, ${updated.full_name}`;
        document.getElementById("sidebarOperatorName").textContent = updated.full_name;
    });

    document.getElementById("logoutBtn").addEventListener("click", (e) => logoutUser(e.currentTarget));

    document.getElementById("opLotSelect").addEventListener("change", () => loadLotSlots().catch((e) => setAlert("opSlotMessage", e.message, "error")));
    let slotSearchTimer;
    document.getElementById("opSlotSearch").addEventListener("input", () => {
        clearTimeout(slotSearchTimer);
        slotSearchTimer = setTimeout(() => loadLotSlots().catch(() => {}), 250);
    });

    document.getElementById("opAddSlotForm").addEventListener("submit", async (e) => {
        e.preventDefault();
        const lotId = document.getElementById("opLotSelect").value;
        const slotNumber = document.getElementById("opNewSlotNumber").value.trim();
        const slotType = document.getElementById("opNewSlotType").value;
        const btn = e.currentTarget.querySelector("button[type='submit']");
        btn.disabled = true;
        try {
            const res = await apiFetch(`/api/operator/parking-lots/${lotId}/slots`, {
                method: "POST",
                body: { slot_number: slotNumber, slot_type: slotType }
            });
            setAlert("opSlotMessage", res.message, "success");
            e.currentTarget.reset();
            await Promise.all([loadOperatorStats(), loadAssignedLots()]);
        } catch (err) {
            setAlert("opSlotMessage", err.message, "error");
        } finally {
            btn.disabled = false;
        }
    });

    document.getElementById("opBookingFilterForm").addEventListener("submit", (e) => {
        e.preventDefault();
        bookingsPage = 1;
        loadOperatorBookings();
    });

    document.getElementById("opReportForm").addEventListener("submit", (e) => {
        e.preventDefault();
        loadOperatorReports();
    });

    document.getElementById("opExportCsvBtn").addEventListener("click", () => {
        const params = new URLSearchParams();
        const from = document.getElementById("opReportFrom").value;
        const to = document.getElementById("opReportTo").value;
        if (from) params.set("dateFrom", from);
        if (to) params.set("dateTo", to);
        window.location.href = `/api/operator/reports/export?${params.toString()}`;
    });

    document.getElementById("refreshAllBtn").addEventListener("click", async () => {
        await Promise.all([loadOperatorStats(), loadAssignedLots(), loadOperatorBookings(), loadOperatorReports()]);
        setAlert("operatorNotice", "Dashboard refreshed.", "success");
    });

    await Promise.all([
        loadOperatorStats(),
        loadAssignedLots(),
        loadOperatorBookings(),
        loadOperatorReports()
    ]);
}

initOperatorDashboard().catch((err) => {
    setAlert("operatorNotice", err.message, "error");
});
