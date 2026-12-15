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
    renderDistributionBars,
    showConfirmDialog
} = window.SmartParking;

let currentUserId = null;
let operatorsCache = [];
let lotsCache = [];
let usersPage = 1;
let bookingsPage = 1;

function renderPager(containerId, meta, onChange) {
    const container = document.getElementById(containerId);
    container.replaceChildren();
    if (!meta || meta.totalPages <= 1) return;

    const prev = document.createElement("button");
    prev.className = "btn btn-sm btn-outline-secondary";
    prev.textContent = "Previous";
    prev.disabled = meta.page <= 1;
    prev.addEventListener("click", () => onChange(meta.page - 1));

    const info = document.createElement("span");
    info.className = "align-self-center small text-muted px-2";
    info.textContent = `Page ${meta.page} of ${meta.totalPages}`;

    const next = document.createElement("button");
    next.className = "btn btn-sm btn-outline-secondary";
    next.textContent = "Next";
    next.disabled = meta.page >= meta.totalPages;
    next.addEventListener("click", () => onChange(meta.page + 1));

    container.append(prev, info, next);
}

async function loadStats() {
    const res = await apiFetch("/api/admin/stats");
    const s = res.data;
    document.getElementById("statTotalUsers").textContent = s.total_users;
    document.getElementById("statUserBreakdown").textContent = `${s.total_customers} customers · ${s.total_operators} ops · ${s.total_admins} admin`;
    document.getElementById("statTotalLots").textContent = s.total_lots;
    document.getElementById("statActiveLots").textContent = `${s.active_lots} active`;
    document.getElementById("statAvailableNow").textContent = `${s.available_slots_now}/${s.active_slots}`;
    document.getElementById("statOccupiedNow").textContent = `${s.occupied_slots_now} occupied right now`;
    document.getElementById("statConfirmed").textContent = s.confirmed_bookings;
    document.getElementById("statActiveBookings").textContent = `${s.active_bookings} currently active`;
    document.getElementById("statCompleted").textContent = s.completed_bookings;
    document.getElementById("statCancelledNoShow").textContent = `${s.cancelled_bookings} cancelled · ${s.no_show_bookings} no-show`;
    document.getElementById("statCompletedRevenue").textContent = formatINR(s.completed_revenue);
    document.getElementById("statProjectedRevenue").textContent = `${formatINR(s.projected_confirmed_revenue)} confirmed booking value`;
}

async function loadReports() {
    const params = new URLSearchParams();
    const from = document.getElementById("reportFrom").value;
    const to = document.getElementById("reportTo").value;
    const granularity = document.getElementById("reportGranularity").value;
    if (from) params.set("dateFrom", from);
    if (to) params.set("dateTo", to);
    if (granularity) params.set("granularity", granularity);

    const res = await apiFetch(`/api/admin/reports?${params.toString()}`);
    const { range, trends, statusDistribution, lotUtilization, vehicleDistribution } = res.data;

    if (!from) document.getElementById("reportFrom").value = range.dateFrom;
    if (!to) document.getElementById("reportTo").value = range.dateTo;

    renderBarChart("adminBookingsTrendChart", trends, {
        labelKey: "period",
        valueKey: "total_bookings",
        secondaryKey: "completed",
        primaryColor: "#13795b",
        secondaryColor: "#1b5c7a"
    });

    renderBarChart("adminRevenueTrendChart", trends, {
        labelKey: "period",
        valueKey: "completed_revenue",
        secondaryKey: "confirmed_revenue",
        primaryColor: "#13795b",
        secondaryColor: "#f2c464",
        valueFormatter: formatINR
    });

    renderDistributionBars("adminStatusDistChart", statusDistribution, {
        labelKey: "status",
        countKey: "count",
        colorMap: {
            confirmed: "#13795b",
            completed: "#1b5c7a",
            cancelled: "#7f8c8d",
            no_show: "#b43c32"
        }
    });

    renderDistributionBars("adminVehicleDistChart", vehicleDistribution, {
        labelKey: "slot_type",
        countKey: "bookings_count",
        colorMap: {
            car: "#13795b",
            bike: "#2e8b57",
            ev: "#1b5c7a"
        }
    });

    const utilBody = document.getElementById("adminLotUtilBody");
    utilBody.replaceChildren();
    if (!lotUtilization.length) {
        const tr = document.createElement("tr");
        const td = document.createElement("td");
        td.colSpan = 7;
        td.className = "text-center text-muted";
        td.textContent = "No parking lots found.";
        tr.appendChild(td);
        utilBody.appendChild(tr);
        return;
    }

    lotUtilization.forEach((lot) => {
        const tr = document.createElement("tr");
        [
            lot.name,
            lot.city,
            lot.total_slots,
            lot.total_bookings,
            lot.completed_bookings,
            lot.cancelled_bookings,
            formatINR(lot.completed_revenue)
        ].forEach((val) => {
            const td = document.createElement("td");
            td.textContent = String(val);
            tr.appendChild(td);
        });
        utilBody.appendChild(tr);
    });
}

async function loadOperators() {
    const res = await apiFetch("/api/admin/operators");
    operatorsCache = res.data || [];

    const lotOpSelect = document.getElementById("lotOperatorId");
    const lotFilterOp = document.getElementById("lotFilterOperator");
    const bookingFilterOp = document.getElementById("adminBookingOperator");

    const prevLotOp = lotOpSelect.value;
    lotOpSelect.replaceChildren(new Option("Unassigned", ""));
    lotFilterOp.replaceChildren(new Option("All operators", ""), new Option("Unassigned lots", "unassigned"));
    bookingFilterOp.replaceChildren(new Option("All operators", ""));

    operatorsCache.forEach((op) => {
        if (op.is_active) {
            lotOpSelect.add(new Option(`${op.full_name} (${op.email})`, op.user_id));
        }
        lotFilterOp.add(new Option(op.full_name, op.user_id));
        bookingFilterOp.add(new Option(op.full_name, op.user_id));
    });

    if (prevLotOp && Array.from(lotOpSelect.options).some((o) => o.value === prevLotOp)) {
        lotOpSelect.value = prevLotOp;
    }

    const tbody = document.getElementById("operatorSummaryBody");
    tbody.replaceChildren();
    if (operatorsCache.length === 0) {
        const tr = document.createElement("tr");
        const td = document.createElement("td");
        td.colSpan = 5;
        td.className = "text-center text-muted py-3";
        td.textContent = "No operator accounts yet. Create or promote one.";
        tr.appendChild(td);
        tbody.appendChild(tr);
        return;
    }

    operatorsCache.forEach((op) => {
        const tr = document.createElement("tr");
        const tdName = document.createElement("td");
        tdName.textContent = op.full_name;
        const tdContact = document.createElement("td");
        tdContact.textContent = op.phone ? `${op.email} · ${op.phone}` : op.email;
        const tdLots = document.createElement("td");
        tdLots.textContent = op.assigned_lots_count ? `${op.assigned_lots_count} (${op.assigned_lot_names})` : "0";
        const tdAct = document.createElement("td");
        tdAct.textContent = String(op.actions_count);
        const tdStatus = document.createElement("td");
        tdStatus.appendChild(createStatusPill(op.is_active ? "active" : "inactive"));
        tr.append(tdName, tdContact, tdLots, tdAct, tdStatus);
        tbody.appendChild(tr);
    });
}

function startEditLot(lot) {
    document.getElementById("editLotId").value = lot.lot_id;
    document.getElementById("lotFormTitle").textContent = `Edit Parking Lot #${lot.lot_id}`;
    document.getElementById("lotSubmitBtn").textContent = "Save Lot Changes";
    document.getElementById("lotCancelEditBtn").classList.remove("d-none");

    document.getElementById("lotName").value = lot.name;
    document.getElementById("lotCity").value = lot.city;
    document.getElementById("lotAddress").value = lot.address;
    document.getElementById("hourlyRate").value = lot.hourly_rate;
    document.getElementById("lotDescription").value = lot.description || "";
    document.getElementById("lotOperatorId").value = lot.operator_id ? String(lot.operator_id) : "";
    document.getElementById("lotOperatorCanManageSlots").checked = lot.operator_can_manage_slots;
    document.getElementById("lotForm").scrollIntoView({ behavior: "smooth" });
}

function resetLotForm() {
    document.getElementById("editLotId").value = "";
    document.getElementById("lotFormTitle").textContent = "Add Parking Lot";
    document.getElementById("lotSubmitBtn").textContent = "Add Parking Lot";
    document.getElementById("lotCancelEditBtn").classList.add("d-none");
    document.getElementById("lotForm").reset();
    document.getElementById("lotOperatorCanManageSlots").checked = true;
}

async function loadParkingLots() {
    const params = new URLSearchParams();
    const search = document.getElementById("lotFilterSearch").value.trim();
    const status = document.getElementById("lotFilterStatus").value;
    const operatorId = document.getElementById("lotFilterOperator").value;
    if (search) params.set("search", search);
    if (status) params.set("status", status);
    if (operatorId) params.set("operatorId", operatorId);

    const res = await apiFetch(`/api/admin/parking-lots?${params.toString()}`);
    lotsCache = res.data || [];

    const tbody = document.getElementById("parkingLotList");
    const slotLotSelect = document.getElementById("slotLotId");
    const bookingLotSelect = document.getElementById("adminBookingLot");
    const prevSlotLot = slotLotSelect.value;

    tbody.replaceChildren();
    slotLotSelect.replaceChildren(new Option("Select a parking lot", ""));
    bookingLotSelect.replaceChildren(new Option("All lots", ""));

    // Populate dropdowns using unfiltered or current cache cleanly (note: even inactive lots appear in slotLotSelect!)
    lotsCache.forEach((lot) => {
        slotLotSelect.add(new Option(`${lot.name} (${lot.is_active ? "Active" : "Inactive"})`, lot.lot_id));
        bookingLotSelect.add(new Option(lot.name, lot.lot_id));
    });

    if (prevSlotLot && lotsCache.some((l) => String(l.lot_id) === prevSlotLot)) {
        slotLotSelect.value = prevSlotLot;
    }

    if (lotsCache.length === 0) {
        const tr = document.createElement("tr");
        const td = document.createElement("td");
        td.colSpan = 8;
        td.className = "text-center text-muted py-3";
        td.textContent = "No parking lots match the current filters.";
        tr.appendChild(td);
        tbody.appendChild(tr);
        await loadParkingSlots();
        return;
    }

    lotsCache.forEach((lot) => {
        const tr = document.createElement("tr");

        const tdId = document.createElement("td");
        tdId.textContent = lot.lot_id;
        const tdName = document.createElement("td");
        tdName.className = "fw-semibold";
        tdName.textContent = lot.name;
        const tdCity = document.createElement("td");
        tdCity.textContent = lot.city;
        const tdRate = document.createElement("td");
        tdRate.textContent = formatINR(lot.hourly_rate);
        const tdOp = document.createElement("td");
        tdOp.textContent = lot.operator_name ? `${lot.operator_name}` : "Unassigned";
        const tdSlots = document.createElement("td");
        tdSlots.textContent = `${lot.active_slots}/${lot.total_slots} (${lot.occupied_slots_now} busy)`;
        const tdStatus = document.createElement("td");
        tdStatus.appendChild(createStatusPill(lot.is_active ? "active" : "inactive"));

        const tdActions = document.createElement("td");
        const wrap = document.createElement("div");
        wrap.className = "d-flex gap-1 flex-wrap";

        const editBtn = document.createElement("button");
        editBtn.type = "button";
        editBtn.className = "btn btn-sm btn-outline-primary";
        editBtn.textContent = "Edit";
        editBtn.addEventListener("click", () => startEditLot(lot));

        const toggleBtn = document.createElement("button");
        toggleBtn.type = "button";
        toggleBtn.className = lot.is_active ? "btn btn-sm btn-outline-danger" : "btn btn-sm btn-outline-success";
        toggleBtn.textContent = lot.is_active ? "Deactivate" : "Activate";
        toggleBtn.addEventListener("click", async () => {
            toggleBtn.disabled = true;
            try {
                const statusRes = await apiFetch(`/api/admin/parking-lots/${lot.lot_id}/status`, {
                    method: "PATCH",
                    body: { is_active: !lot.is_active }
                });
                setAlert("lotMessage", statusRes.message, "success");
                await Promise.all([loadStats(), loadParkingLots(), loadOperators(), loadActivityLogs()]);
            } catch (err) {
                setAlert("lotMessage", err.message, "error");
            } finally {
                toggleBtn.disabled = false;
            }
        });

        wrap.append(editBtn, toggleBtn);
        tdActions.appendChild(wrap);

        tr.append(tdId, tdName, tdCity, tdRate, tdOp, tdSlots, tdStatus, tdActions);
        tbody.appendChild(tr);
    });

    await loadParkingSlots();
}

async function loadSlotHistory(slot) {
    const panel = document.getElementById("slotHistoryPanel");
    const tbody = document.getElementById("slotHistoryBody");
    document.getElementById("slotHistoryTitle").textContent = `Booking History — Slot ${slot.slot_number}`;
    tbody.replaceChildren();
    panel.classList.remove("d-none");

    const res = await apiFetch(`/api/admin/slots/${slot.slot_id}/bookings`);
    const rows = res.data || [];
    if (rows.length === 0) {
        const tr = document.createElement("tr");
        const td = document.createElement("td");
        td.colSpan = 7;
        td.className = "text-center text-muted py-2";
        td.textContent = "No bookings recorded for this slot yet.";
        tr.appendChild(td);
        tbody.appendChild(tr);
        return;
    }

    rows.forEach((b) => {
        const tr = document.createElement("tr");
        [
            `#${b.booking_id}`,
            b.customer_name,
            b.vehicle_number,
            formatDateTime(b.start_time),
            formatDateTime(b.end_time),
            formatINR(b.total_amount)
        ].forEach((val) => {
            const td = document.createElement("td");
            td.textContent = val;
            tr.appendChild(td);
        });
        const tdSt = document.createElement("td");
        tdSt.appendChild(createStatusPill(b.status));
        tr.appendChild(tdSt);
        tbody.appendChild(tr);
    });
}

async function loadParkingSlots() {
    const lotId = document.getElementById("slotLotId").value;
    const tbody = document.getElementById("slotList");
    tbody.replaceChildren();

    if (!lotId) {
        const tr = document.createElement("tr");
        const td = document.createElement("td");
        td.colSpan = 7;
        td.className = "text-center text-muted py-3";
        td.textContent = "Select a parking lot to view and manage its slots.";
        tr.appendChild(td);
        tbody.appendChild(tr);
        return;
    }

    const res = await apiFetch(`/api/admin/parking-lots/${lotId}/slots`);
    const slots = res.data || [];
    const searchQuery = document.getElementById("slotTableSearch").value.trim().toLowerCase();
    const filtered = slots.filter((s) => `${s.slot_number} ${s.slot_type}`.toLowerCase().includes(searchQuery));

    if (filtered.length === 0) {
        const tr = document.createElement("tr");
        const td = document.createElement("td");
        td.colSpan = 7;
        td.className = "text-center text-muted py-3";
        td.textContent = "No slots found in this parking lot.";
        tr.appendChild(td);
        tbody.appendChild(tr);
        return;
    }

    filtered.forEach((slot) => {
        const tr = document.createElement("tr");

        const tdId = document.createElement("td");
        tdId.textContent = slot.slot_id;

        const tdNum = document.createElement("td");
        const numInput = document.createElement("input");
        numInput.className = "form-control form-control-sm";
        numInput.value = slot.slot_number;
        numInput.maxLength = 20;
        tdNum.appendChild(numInput);

        const tdType = document.createElement("td");
        const typeSelect = document.createElement("select");
        typeSelect.className = "form-select form-select-sm";
        ["car", "bike", "ev"].forEach((t) => typeSelect.add(new Option(t.toUpperCase(), t)));
        typeSelect.value = slot.slot_type;
        tdType.appendChild(typeSelect);

        const tdOcc = document.createElement("td");
        tdOcc.appendChild(createStatusPill(slot.is_currently_occupied ? "occupied" : "available"));

        const tdHist = document.createElement("td");
        const histBtn = document.createElement("button");
        histBtn.type = "button";
        histBtn.className = "btn btn-link btn-sm p-0 text-decoration-none";
        histBtn.textContent = `${slot.total_bookings_count} view`;
        histBtn.addEventListener("click", () => loadSlotHistory(slot));
        tdHist.appendChild(histBtn);

        const tdStatus = document.createElement("td");
        const statusSelect = document.createElement("select");
        statusSelect.className = "form-select form-select-sm";
        statusSelect.add(new Option("Active", "true"));
        statusSelect.add(new Option("Inactive", "false"));
        statusSelect.value = slot.is_active ? "true" : "false";
        tdStatus.appendChild(statusSelect);

        const tdActions = document.createElement("td");
        const wrap = document.createElement("div");
        wrap.className = "d-flex gap-1";

        const saveBtn = document.createElement("button");
        saveBtn.type = "button";
        saveBtn.className = "btn btn-primary btn-sm";
        saveBtn.textContent = "Save";
        saveBtn.addEventListener("click", async () => {
            saveBtn.disabled = true;
            try {
                const upRes = await apiFetch(`/api/admin/slots/${slot.slot_id}`, {
                    method: "PATCH",
                    body: {
                        slot_number: numInput.value,
                        slot_type: typeSelect.value,
                        is_active: statusSelect.value === "true"
                    }
                });
                setAlert("slotMessage", upRes.message, "success");
                await Promise.all([loadStats(), loadParkingLots(), loadActivityLogs()]);
            } catch (err) {
                setAlert("slotMessage", err.message, "error");
            } finally {
                saveBtn.disabled = false;
            }
        });

        const delBtn = document.createElement("button");
        delBtn.type = "button";
        delBtn.className = "btn btn-outline-danger btn-sm";
        delBtn.textContent = "Delete";
        delBtn.disabled = slot.total_bookings_count > 0;
        delBtn.title = slot.total_bookings_count > 0 ? "Slots with booking history cannot be deleted" : "Delete unused slot";
        delBtn.addEventListener("click", async () => {
            delBtn.disabled = true;
            try {
                const delRes = await apiFetch(`/api/admin/slots/${slot.slot_id}`, { method: "DELETE" });
                setAlert("slotMessage", delRes.message, "success");
                await Promise.all([loadStats(), loadParkingLots(), loadActivityLogs()]);
            } catch (err) {
                setAlert("slotMessage", err.message, "error");
                delBtn.disabled = false;
            }
        });

        wrap.append(saveBtn, delBtn);
        tdActions.appendChild(wrap);

        tr.append(tdId, tdNum, tdType, tdOcc, tdHist, tdStatus, tdActions);
        tbody.appendChild(tr);
    });
}

async function loadUsers() {
    const params = new URLSearchParams({
        page: String(usersPage),
        limit: "15"
    });
    const search = document.getElementById("userFilterSearch").value.trim();
    const role = document.getElementById("userFilterRole").value;
    const status = document.getElementById("userFilterStatus").value;
    if (search) params.set("search", search);
    if (role) params.set("role", role);
    if (status) params.set("status", status);

    const res = await apiFetch(`/api/admin/users?${params.toString()}`);
    const users = res.data || [];
    const tbody = document.getElementById("userList");
    tbody.replaceChildren();

    if (users.length === 0) {
        const tr = document.createElement("tr");
        const td = document.createElement("td");
        td.colSpan = 8;
        td.className = "text-center text-muted py-3";
        td.textContent = "No users match the current filters.";
        tr.appendChild(td);
        tbody.appendChild(tr);
        renderPager("userPagination", res.meta, (p) => { usersPage = p; loadUsers(); });
        return;
    }

    users.forEach((user) => {
        const tr = document.createElement("tr");
        const tdId = document.createElement("td");
        tdId.textContent = user.user_id;

        const tdName = document.createElement("td");
        tdName.textContent = user.full_name;

        const tdEmail = document.createElement("td");
        tdEmail.textContent = user.email;

        const tdPhone = document.createElement("td");
        tdPhone.textContent = user.phone || "—";

        const tdRole = document.createElement("td");
        const roleSelect = document.createElement("select");
        roleSelect.className = "form-select form-select-sm";
        ["customer", "operator", "admin"].forEach((r) => roleSelect.add(new Option(r.toUpperCase(), r)));
        roleSelect.value = user.role;
        roleSelect.disabled = user.user_id === currentUserId;
        tdRole.appendChild(roleSelect);

        const tdMeta = document.createElement("td");
        tdMeta.className = "small text-muted";
        tdMeta.textContent = user.role === "operator"
            ? `${user.assigned_lots_count} lot(s)`
            : `${user.bookings_count} booking(s)`;

        const tdStatus = document.createElement("td");
        tdStatus.appendChild(createStatusPill(user.is_active ? "active" : "inactive"));

        const tdAct = document.createElement("td");
        const wrap = document.createElement("div");
        wrap.className = "d-flex gap-1 flex-wrap";

        if (user.user_id !== currentUserId) {
            const saveRoleBtn = document.createElement("button");
            saveRoleBtn.type = "button";
            saveRoleBtn.className = "btn btn-sm btn-outline-primary";
            saveRoleBtn.textContent = "Save Role";
            saveRoleBtn.addEventListener("click", async () => {
                saveRoleBtn.disabled = true;
                try {
                    const rRes = await apiFetch(`/api/admin/users/${user.user_id}`, {
                        method: "PATCH",
                        body: { role: roleSelect.value }
                    });
                    setAlert("userMessage", rRes.message, "success");
                    await Promise.all([loadUsers(), loadOperators(), loadParkingLots(), loadStats(), loadActivityLogs()]);
                } catch (err) {
                    setAlert("userMessage", err.message, "error");
                } finally {
                    saveRoleBtn.disabled = false;
                }
            });
            wrap.appendChild(saveRoleBtn);
        }

        const statusBtn = document.createElement("button");
        statusBtn.type = "button";
        statusBtn.className = user.is_active ? "btn btn-sm btn-outline-danger" : "btn btn-sm btn-outline-success";
        statusBtn.textContent = user.is_active ? "Deactivate" : "Activate";
        if (user.user_id === currentUserId) {
            statusBtn.disabled = true;
            statusBtn.title = "You cannot deactivate your own account.";
        }
        statusBtn.addEventListener("click", async () => {
            statusBtn.disabled = true;
            try {
                const sRes = await apiFetch(`/api/admin/users/${user.user_id}/status`, {
                    method: "PATCH",
                    body: { is_active: !user.is_active }
                });
                setAlert("userMessage", sRes.message, "success");
                await Promise.all([loadUsers(), loadOperators(), loadStats(), loadActivityLogs()]);
            } catch (err) {
                setAlert("userMessage", err.message, "error");
                statusBtn.disabled = false;
            }
        });

        wrap.appendChild(statusBtn);
        tdAct.appendChild(wrap);

        tr.append(tdId, tdName, tdEmail, tdPhone, tdRole, tdMeta, tdStatus, tdAct);
        tbody.appendChild(tr);
    });

    renderPager("userPagination", res.meta, (p) => { usersPage = p; loadUsers(); });
}

async function runAdminBookingAction(bookingId, payload) {
    try {
        const res = await apiFetch(`/api/admin/bookings/${bookingId}/status`, {
            method: "PATCH",
            body: payload
        });
        setAlert("adminBookingMsg", res.message, "success");
        await Promise.all([loadStats(), loadAdminBookings(), loadReports(), loadActivityLogs()]);
    } catch (err) {
        setAlert("adminBookingMsg", err.message, "error");
    }
}

async function loadAdminBookings() {
    const params = new URLSearchParams({
        page: String(bookingsPage),
        limit: "15"
    });
    const search = document.getElementById("adminBookingSearch").value.trim();
    const lotId = document.getElementById("adminBookingLot").value;
    const operatorId = document.getElementById("adminBookingOperator").value;
    const status = document.getElementById("adminBookingStatus").value;
    const dateFrom = document.getElementById("adminBookingFrom").value;

    if (search) params.set("search", search);
    if (lotId) params.set("lotId", lotId);
    if (operatorId) params.set("operatorId", operatorId);
    if (status) params.set("status", status);
    if (dateFrom) params.set("dateFrom", dateFrom);

    const res = await apiFetch(`/api/admin/bookings?${params.toString()}`);
    const bookings = res.data || [];
    const tbody = document.getElementById("adminBookingList");
    tbody.replaceChildren();

    if (bookings.length === 0) {
        const tr = document.createElement("tr");
        const td = document.createElement("td");
        td.colSpan = 9;
        td.className = "text-center text-muted py-3";
        td.textContent = "No bookings found.";
        tr.appendChild(td);
        tbody.appendChild(tr);
        renderPager("adminBookingPagination", res.meta, (p) => { bookingsPage = p; loadAdminBookings(); });
        return;
    }

    bookings.forEach((b) => {
        const tr = document.createElement("tr");
        const tdId = document.createElement("td");
        tdId.textContent = `#${b.booking_id}`;

        const tdCustomer = document.createElement("td");
        const cName = document.createElement("div");
        cName.className = "fw-semibold";
        cName.textContent = b.customer_name;
        const cMail = document.createElement("div");
        cMail.className = "small text-muted";
        cMail.textContent = b.customer_email;
        tdCustomer.append(cName, cMail);

        const tdVeh = document.createElement("td");
        tdVeh.textContent = b.vehicle_number;

        const tdLot = document.createElement("td");
        const lName = document.createElement("div");
        lName.textContent = b.parking_lot;
        const lOp = document.createElement("div");
        lOp.className = "small text-muted";
        lOp.textContent = b.operator_name ? `Op: ${b.operator_name}` : "Unassigned";
        tdLot.append(lName, lOp);

        const tdSlot = document.createElement("td");
        tdSlot.textContent = `${b.slot_number} (${String(b.slot_type).toUpperCase()})`;

        const tdWin = document.createElement("td");
        const w1 = document.createElement("div");
        w1.className = "small";
        w1.textContent = formatDateTime(b.start_time);
        const w2 = document.createElement("div");
        w2.className = "small text-muted";
        w2.textContent = formatDateTime(b.end_time);
        tdWin.append(w1, w2);

        const tdAmt = document.createElement("td");
        tdAmt.textContent = formatINR(b.total_amount);

        const tdStatus = document.createElement("td");
        tdStatus.appendChild(createStatusPill(b.status));

        const tdAct = document.createElement("td");
        if (b.status === "confirmed") {
            const wrap = document.createElement("div");
            wrap.className = "d-flex flex-wrap gap-1";

            const compBtn = document.createElement("button");
            compBtn.type = "button";
            compBtn.className = "btn btn-sm btn-outline-success";
            compBtn.textContent = "Complete";
            compBtn.addEventListener("click", async () => {
                const isEarly = new Date(b.end_time.replace(" ", "T")) > new Date();
                if (isEarly) {
                    const confirmed = await showConfirmDialog({
                        title: "Confirm Early Checkout",
                        message: "This booking has not reached its scheduled end time yet. Confirm that the vehicle has actually exited the parking slot before completing.",
                        details: [
                            ["Booking", `#${b.booking_id}`],
                            ["Customer / Vehicle", `${b.customer_name} · ${b.vehicle_number}`],
                            ["Slot", `${b.parking_lot} · ${b.slot_number}`],
                            ["Scheduled End Time", formatDateTime(b.end_time)]
                        ],
                        confirmLabel: "Confirm Early Checkout",
                        cancelLabel: "Keep Active",
                        confirmVariant: "success"
                    });
                    if (!confirmed) return;
                }
                await runAdminBookingAction(b.booking_id, { status: "completed", early_checkout: isEarly });
            });
            wrap.appendChild(compBtn);

            if (!b.checked_in_at) {
                const noShowBtn = document.createElement("button");
                noShowBtn.type = "button";
                noShowBtn.className = "btn btn-sm btn-outline-danger";
                noShowBtn.textContent = "No-Show";
                noShowBtn.addEventListener("click", async () => {
                    const confirmed = await showConfirmDialog({
                        title: "Mark Booking as No-Show",
                        message: "Release the slot and mark this reservation as no-show (requires 15+ minutes past scheduled start)?",
                        details: [
                            ["Booking", `#${b.booking_id}`],
                            ["Vehicle", b.vehicle_number],
                            ["Scheduled Start", formatDateTime(b.start_time)]
                        ],
                        confirmLabel: "Mark No-Show",
                        confirmVariant: "danger"
                    });
                    if (confirmed) {
                        await runAdminBookingAction(b.booking_id, { status: "no_show" });
                    }
                });

                const cancelBtn = document.createElement("button");
                cancelBtn.type = "button";
                cancelBtn.className = "btn btn-sm btn-outline-secondary";
                cancelBtn.textContent = "Cancel";
                cancelBtn.addEventListener("click", async () => {
                    const confirmed = await showConfirmDialog({
                        title: "Cancel Booking",
                        message: "Cancel this confirmed pre-arrival booking and release the slot?",
                        details: [
                            ["Booking", `#${b.booking_id}`],
                            ["Vehicle", b.vehicle_number],
                            ["Slot", `${b.parking_lot} · ${b.slot_number}`]
                        ],
                        confirmLabel: "Cancel Booking",
                        confirmVariant: "danger"
                    });
                    if (confirmed) {
                        await runAdminBookingAction(b.booking_id, { status: "cancelled" });
                    }
                });

                wrap.append(noShowBtn, cancelBtn);
            }

            tdAct.appendChild(wrap);
        } else {
            const note = document.createElement("span");
            note.className = "small text-muted";
            note.textContent = b.status_note || "Closed";
            tdAct.appendChild(note);
        }

        tr.append(tdId, tdCustomer, tdVeh, tdLot, tdSlot, tdWin, tdAmt, tdStatus, tdAct);
        tbody.appendChild(tr);
    });

    renderPager("adminBookingPagination", res.meta, (p) => { bookingsPage = p; loadAdminBookings(); });
}

async function loadActivityLogs() {
    const res = await apiFetch("/api/admin/activity-logs");
    const logs = res.data || [];
    const tbody = document.getElementById("auditLogsBody");
    tbody.replaceChildren();

    if (logs.length === 0) {
        const tr = document.createElement("tr");
        const td = document.createElement("td");
        td.colSpan = 6;
        td.className = "text-center text-muted py-3";
        td.textContent = "No audit activity recorded yet.";
        tr.appendChild(td);
        tbody.appendChild(tr);
        return;
    }

    logs.forEach((log) => {
        const tr = document.createElement("tr");
        [
            formatDateTime(log.created_at),
            log.actor_name || "System",
            String(log.actor_role).toUpperCase(),
            log.action,
            `${log.entity_type}${log.entity_id ? ` #${log.entity_id}` : ""}`,
            log.details || "—"
        ].forEach((val) => {
            const td = document.createElement("td");
            td.textContent = String(val);
            tr.appendChild(td);
        });
        tbody.appendChild(tr);
    });
}

async function initAdminDashboard() {
    const session = await requirePageSession(["admin"]);
    if (!session) return;

    const { user, unread_notifications } = session;
    currentUserId = user.user_id;
    document.getElementById("adminWelcome").textContent = `Welcome, ${user.full_name}`;
    document.getElementById("sidebarAdminName").textContent = user.full_name;

    initSidebarToggle();
    initNotificationsWidget(unread_notifications);
    initProfileForms(user, (updated) => {
        document.getElementById("adminWelcome").textContent = `Welcome, ${updated.full_name}`;
        document.getElementById("sidebarAdminName").textContent = updated.full_name;
    });

    document.getElementById("logoutBtn").addEventListener("click", (e) => logoutUser(e.currentTarget));

    // Lot Create / Update form
    document.getElementById("lotForm").addEventListener("submit", async (e) => {
        e.preventDefault();
        const editId = document.getElementById("editLotId").value;
        const btn = document.getElementById("lotSubmitBtn");
        btn.disabled = true;

        const payload = {
            name: document.getElementById("lotName").value.trim(),
            city: document.getElementById("lotCity").value.trim(),
            address: document.getElementById("lotAddress").value.trim(),
            hourly_rate: Number(document.getElementById("hourlyRate").value),
            description: document.getElementById("lotDescription").value.trim(),
            operator_id: document.getElementById("lotOperatorId").value || null,
            operator_can_manage_slots: document.getElementById("lotOperatorCanManageSlots").checked
        };

        try {
            const res = await apiFetch(
                editId ? `/api/admin/parking-lots/${editId}` : "/api/admin/parking-lots",
                {
                    method: editId ? "PATCH" : "POST",
                    body: payload
                }
            );
            setAlert("lotMessage", res.message, "success");
            resetLotForm();
            await Promise.all([loadStats(), loadParkingLots(), loadOperators(), loadActivityLogs()]);
        } catch (err) {
            setAlert("lotMessage", err.message, "error");
        } finally {
            btn.disabled = false;
        }
    });

    document.getElementById("lotCancelEditBtn").addEventListener("click", resetLotForm);

    ["lotFilterStatus", "lotFilterOperator"].forEach((id) => {
        document.getElementById(id).addEventListener("change", () => loadParkingLots().catch(() => {}));
    });
    let lotTimer;
    document.getElementById("lotFilterSearch").addEventListener("input", () => {
        clearTimeout(lotTimer);
        lotTimer = setTimeout(() => loadParkingLots().catch(() => {}), 250);
    });

    // Slot Add & Search
    document.getElementById("slotLotId").addEventListener("change", () => loadParkingSlots().catch(() => {}));
    document.getElementById("slotTableSearch").addEventListener("input", () => loadParkingSlots().catch(() => {}));
    document.getElementById("closeSlotHistoryBtn").addEventListener("click", () => {
        document.getElementById("slotHistoryPanel").classList.add("d-none");
    });

    document.getElementById("addSlotForm").addEventListener("submit", async (e) => {
        e.preventDefault();
        const lotId = document.getElementById("slotLotId").value;
        const btn = e.currentTarget.querySelector("button[type='submit']");
        btn.disabled = true;
        try {
            const res = await apiFetch(`/api/admin/parking-lots/${lotId}/slots`, {
                method: "POST",
                body: {
                    slot_number: document.getElementById("slotNumber").value,
                    slot_type: document.getElementById("slotType").value
                }
            });
            setAlert("slotMessage", res.message, "success");
            document.getElementById("slotNumber").value = "";
            await Promise.all([loadStats(), loadParkingLots(), loadActivityLogs()]);
        } catch (err) {
            setAlert("slotMessage", err.message, "error");
        } finally {
            btn.disabled = false;
        }
    });

    // Create User / Operator
    document.getElementById("createUserForm").addEventListener("submit", async (e) => {
        e.preventDefault();
        const btn = e.currentTarget.querySelector("button[type='submit']");
        btn.disabled = true;
        try {
            const res = await apiFetch("/api/admin/users", {
                method: "POST",
                body: {
                    full_name: document.getElementById("newUserName").value.trim(),
                    email: document.getElementById("newUserEmail").value.trim(),
                    phone: document.getElementById("newUserPhone").value.trim(),
                    role: document.getElementById("newUserRole").value,
                    password: document.getElementById("newUserPass").value
                }
            });
            setAlert("createUserMsg", res.message, "success");
            e.currentTarget.reset();
            await Promise.all([loadUsers(), loadOperators(), loadStats(), loadActivityLogs()]);
        } catch (err) {
            setAlert("createUserMsg", err.message, "error");
        } finally {
            btn.disabled = false;
        }
    });

    ["userFilterRole", "userFilterStatus"].forEach((id) => {
        document.getElementById(id).addEventListener("change", () => {
            usersPage = 1;
            loadUsers().catch(() => {});
        });
    });
    let userTimer;
    document.getElementById("userFilterSearch").addEventListener("input", () => {
        clearTimeout(userTimer);
        userTimer = setTimeout(() => {
            usersPage = 1;
            loadUsers().catch(() => {});
        }, 250);
    });

    // Bookings Filter
    document.getElementById("adminBookingFilterForm").addEventListener("submit", (e) => {
        e.preventDefault();
        bookingsPage = 1;
        loadAdminBookings().catch(() => {});
    });

    // Reports & CSV
    document.getElementById("adminReportForm").addEventListener("submit", (e) => {
        e.preventDefault();
        loadReports().catch(() => {});
    });

    document.getElementById("adminExportCsvBtn").addEventListener("click", () => {
        const params = new URLSearchParams();
        const from = document.getElementById("reportFrom").value;
        const to = document.getElementById("reportTo").value;
        if (from) params.set("dateFrom", from);
        if (to) params.set("dateTo", to);
        window.location.href = `/api/admin/reports/export?${params.toString()}`;
    });

    document.getElementById("refreshBtn").addEventListener("click", async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        btn.textContent = "Refreshing...";
        try {
            await Promise.all([
                loadStats(),
                loadReports(),
                loadOperators(),
                loadParkingLots(),
                loadUsers(),
                loadAdminBookings(),
                loadActivityLogs()
            ]);
            setAlert("dashboardNotice", "All dashboard data refreshed.", "success");
        } catch (err) {
            setAlert("dashboardNotice", err.message, "error");
        } finally {
            btn.disabled = false;
            btn.textContent = "Refresh";
        }
    });

    await loadOperators();
    await Promise.all([
        loadStats(),
        loadReports(),
        loadParkingLots(),
        loadUsers(),
        loadAdminBookings(),
        loadActivityLogs()
    ]);

    window.setInterval(() => loadStats().catch(() => {}), 60000);
}

initAdminDashboard().catch((err) => {
    setAlert("dashboardNotice", err.message, "error");
});
