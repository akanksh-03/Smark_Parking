const {
    apiFetch,
    requirePageSession,
    logoutUser,
    formatINR,
    formatDateTime,
    createStatusPill,
    initNotificationsWidget,
    initProfileForms
} = window.SmartParking;

function renderMiniBookingList(containerId, bookings, emptyText) {
    const container = document.getElementById(containerId);
    container.replaceChildren();

    if (!bookings || bookings.length === 0) {
        const empty = document.createElement("div");
        empty.className = "text-muted small py-3 text-center border rounded-3 bg-light";
        empty.textContent = emptyText;
        container.appendChild(empty);
        return;
    }

    bookings.forEach((b) => {
        const card = document.createElement("div");
        card.className = "border rounded-3 p-3 d-flex justify-content-between align-items-start gap-2";

        const left = document.createElement("div");
        const title = document.createElement("div");
        title.className = "fw-semibold";
        title.textContent = `${b.parking_lot} · Slot ${b.slot_number}`;
        const meta = document.createElement("div");
        meta.className = "small text-muted";
        meta.textContent = `${b.vehicle_number} · ${formatDateTime(b.start_time)}`;
        left.append(title, meta);

        const right = document.createElement("div");
        right.className = "text-end";
        const pill = createStatusPill(b.status);
        const amt = document.createElement("div");
        amt.className = "small fw-bold mt-1";
        amt.textContent = formatINR(b.total_amount);
        right.append(pill, amt);

        card.append(left, right);
        container.appendChild(card);
    });
}

function renderParkingLots(lots) {
    const container = document.getElementById("parkingLots");
    container.replaceChildren();

    if (!lots || lots.length === 0) {
        const col = document.createElement("div");
        col.className = "col-12";
        const empty = document.createElement("div");
        empty.className = "empty-state";
        empty.textContent = "No parking lots match the selected filters.";
        col.appendChild(empty);
        container.appendChild(col);
        return;
    }

    lots.forEach((lot) => {
        const col = document.createElement("div");
        col.className = "col-md-6 col-lg-4";

        const card = document.createElement("article");
        card.className = "sp-card p-4 h-100 d-flex flex-column";

        const top = document.createElement("div");
        top.className = "d-flex justify-content-between align-items-start gap-2 mb-2";
        const title = document.createElement("h3");
        title.className = "h5 fw-bold mb-0";
        title.textContent = lot.name;
        const rate = document.createElement("span");
        rate.className = "fw-bold text-success text-nowrap";
        rate.textContent = `${formatINR(lot.hourly_rate)}/hr`;
        top.append(title, rate);

        const loc = document.createElement("p");
        loc.className = "small text-muted mb-2";
        loc.textContent = `${lot.address}, ${lot.city}`;

        const desc = document.createElement("p");
        desc.className = "small mb-3";
        desc.textContent = lot.description || "Convenient, monitored parking facility.";

        const chips = document.createElement("div");
        chips.className = "d-flex flex-wrap gap-1 mb-3";
        (lot.supported_types || []).forEach((t) => {
            const chip = document.createElement("span");
            chip.className = "type-chip";
            chip.textContent = t;
            chips.appendChild(chip);
        });

        const capacity = document.createElement("div");
        capacity.className = "small mb-3";
        const typeLabel = lot.filtered_vehicle_type ? `${lot.filtered_vehicle_type.toUpperCase()} ` : "";
        const windowLabel = lot.availability_mode === "window" ? "available for selected window" : "open now";
        capacity.textContent = `${lot.available_slots} of ${lot.total_slots} ${typeLabel}spaces ${windowLabel}`;

        const action = document.createElement("a");
        action.className = "btn btn-primary mt-auto w-100";
        action.href = `booking.html?lot=${encodeURIComponent(lot.lot_id)}`;
        action.textContent = "Check Availability & Book";

        card.append(top, loc, desc, chips, capacity, action);
        col.appendChild(card);
        container.appendChild(col);
    });
}

async function fetchLots() {
    const params = new URLSearchParams();
    const search = document.getElementById("lotSearch").value.trim();
    const vehicleType = document.getElementById("lotVehicleFilter").value;
    const maxPrice = document.getElementById("lotMaxPrice").value.trim();
    const sort = document.getElementById("lotSort").value;

    if (search) params.set("search", search);
    if (vehicleType) params.set("vehicleType", vehicleType);
    if (maxPrice) params.set("maxPrice", maxPrice);
    if (sort) params.set("sort", sort);

    const res = await apiFetch(`/api/parking-lots?${params.toString()}`);
    renderParkingLots(res.data || []);
}

async function initDashboard() {
    const session = await requirePageSession(["customer"]);
    if (!session) return;

    const { user, unread_notifications } = session;
    document.getElementById("userName").textContent = `Welcome, ${user.full_name}`;

    initNotificationsWidget(unread_notifications);
    initProfileForms(user, (updated) => {
        document.getElementById("userName").textContent = `Welcome, ${updated.full_name}`;
    });

    const profileSection = document.getElementById("profileSection");
    document.getElementById("profileToggleBtn").addEventListener("click", () => {
        profileSection.classList.toggle("d-none");
    });
    document.getElementById("closeProfileBtn").addEventListener("click", () => {
        profileSection.classList.add("d-none");
    });

    document.getElementById("logoutBtn").addEventListener("click", (e) => logoutUser(e.currentTarget));

    document.getElementById("lotFilterForm").addEventListener("submit", (e) => {
        e.preventDefault();
        fetchLots().catch((err) => console.error(err));
    });
    document.getElementById("lotVehicleFilter").addEventListener("change", () => fetchLots().catch(() => {}));
    document.getElementById("lotSort").addEventListener("change", () => fetchLots().catch(() => {}));

    let searchTimer;
    document.getElementById("lotSearch").addEventListener("input", () => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => fetchLots().catch(() => {}), 250);
    });

    const [summaryRes] = await Promise.all([
        apiFetch("/api/bookings/summary"),
        fetchLots()
    ]);

    const { stats, upcoming, recent } = summaryRes.data;
    document.getElementById("statActiveLots").textContent = stats.active_lots;
    document.getElementById("statAvailableNow").textContent = stats.available_spaces_now;
    document.getElementById("heroAvailableCount").textContent = `${stats.available_spaces_now} slots`;
    document.getElementById("statUpcoming").textContent = stats.upcoming_bookings;
    document.getElementById("statCompleted").textContent = stats.completed_bookings;
    document.getElementById("statTotalCount").textContent = `${stats.total_bookings} total bookings`;

    renderMiniBookingList("upcomingList", upcoming, "No upcoming reservations yet.");
    renderMiniBookingList("recentList", recent, "No booking history yet.");
}

initDashboard().catch((err) => {
    console.error(err);
});
