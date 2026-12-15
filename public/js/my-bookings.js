const {
    apiFetch,
    requirePageSession,
    logoutUser,
    formatINR,
    formatDateTime,
    setAlert,
    createStatusPill
} = window.SmartParking;

let currentPage = 1;

function showBookingDetails(b) {
    const panel = document.getElementById("bookingDetailsPanel");
    document.getElementById("detailsTitle").textContent = `Booking #${b.booking_id} — ${b.parking_lot}`;
    const grid = document.getElementById("detailsGrid");
    grid.replaceChildren();

    const entries = [
        ["Status", b.status.replace("_", " ").toUpperCase()],
        ["Facility", `${b.parking_lot} (${b.address}, ${b.city})`],
        ["Space", `${b.slot_number} (${b.booked_slot_type ? b.booked_slot_type.toUpperCase() : `${String(b.slot_type).toUpperCase()} — current slot type`})`],
        ["Vehicle", b.vehicle_number],
        ["Arrival", formatDateTime(b.start_time)],
        ["Departure", formatDateTime(b.end_time)],
        ["Hourly Rate Snapshot", b.hourly_rate_at_booking !== null && b.hourly_rate_at_booking !== undefined ? `${formatINR(b.hourly_rate_at_booking)}/hr` : "Not recorded (legacy booking)"],
        ["Charged Hours", b.charged_hours !== null && b.charged_hours !== undefined ? `${b.charged_hours} hr(s)` : "Not recorded (legacy booking)"],
        ["Booking Amount", formatINR(b.total_amount)],
        ["Checked In", b.checked_in_at ? formatDateTime(b.checked_in_at) : "Not checked in"],
        ["Note", b.status_note || "—"]
    ];

    entries.forEach(([label, value]) => {
        const col = document.createElement("div");
        col.className = "col-md-6";
        const strong = document.createElement("strong");
        strong.textContent = `${label}: `;
        col.append(strong, document.createTextNode(value));
        grid.appendChild(col);
    });

    panel.classList.remove("d-none");
    panel.scrollIntoView({ behavior: "smooth" });
}

function renderPagination(meta) {
    const container = document.getElementById("bookingPagination");
    container.replaceChildren();
    if (!meta || meta.totalPages <= 1) return;

    const prev = document.createElement("button");
    prev.className = "btn btn-sm btn-outline-secondary";
    prev.textContent = "Previous";
    prev.disabled = meta.page <= 1;
    prev.addEventListener("click", () => {
        currentPage = meta.page - 1;
        loadBookings();
    });

    const info = document.createElement("span");
    info.className = "align-self-center small text-muted px-2";
    info.textContent = `Page ${meta.page} of ${meta.totalPages}`;

    const next = document.createElement("button");
    next.className = "btn btn-sm btn-outline-secondary";
    next.textContent = "Next";
    next.disabled = meta.page >= meta.totalPages;
    next.addEventListener("click", () => {
        currentPage = meta.page + 1;
        loadBookings();
    });

    container.append(prev, info, next);
}

function confirmCancellation(bookingId, footer) {
    footer.replaceChildren();
    const prompt = document.createElement("span");
    prompt.className = "small fw-semibold text-danger";
    prompt.textContent = "Cancel this reservation?";

    const actions = document.createElement("div");
    actions.className = "d-flex gap-2";

    const keepBtn = document.createElement("button");
    keepBtn.type = "button";
    keepBtn.className = "btn btn-sm btn-light";
    keepBtn.textContent = "Keep";
    keepBtn.addEventListener("click", () => loadBookings());

    const yesBtn = document.createElement("button");
    yesBtn.type = "button";
    yesBtn.className = "btn btn-sm btn-danger";
    yesBtn.textContent = "Yes, Cancel";
    yesBtn.addEventListener("click", async () => {
        yesBtn.disabled = true;
        yesBtn.textContent = "Cancelling...";
        try {
            const res = await apiFetch(`/api/bookings/${bookingId}/cancel`, { method: "PATCH" });
            setAlert("bookingNotice", res.message, "success");
            await loadBookings();
        } catch (err) {
            setAlert("bookingNotice", err.message, "error");
            await loadBookings();
        }
    });

    actions.append(keepBtn, yesBtn);
    footer.append(prompt, actions);
}

function renderBookings(bookings, meta) {
    const list = document.getElementById("bookingList");
    list.replaceChildren();
    const total = meta ? meta.total : bookings.length;
    document.getElementById("bookingCount").textContent = `${total} ${total === 1 ? "booking" : "bookings"}`;

    if (!bookings.length) {
        const col = document.createElement("div");
        col.className = "col-12";
        const empty = document.createElement("div");
        empty.className = "empty-state";
        empty.textContent = "No bookings match your current filters.";
        col.appendChild(empty);
        list.appendChild(col);
        renderPagination(meta);
        return;
    }

    bookings.forEach((b) => {
        const col = document.createElement("div");
        col.className = "col-md-6";

        const card = document.createElement("article");
        card.className = "sp-card p-4 h-100 d-flex flex-column";

        const top = document.createElement("div");
        top.className = "d-flex justify-content-between align-items-start gap-2 mb-3";
        const idWrap = document.createElement("div");
        const num = document.createElement("div");
        num.className = "eyebrow";
        num.textContent = `BOOKING #${b.booking_id}`;
        const lot = document.createElement("h2");
        lot.className = "h5 fw-bold mb-0 mt-1";
        lot.textContent = b.parking_lot;
        idWrap.append(num, lot);
        top.append(idWrap, createStatusPill(b.status));

        const details = document.createElement("div");
        details.className = "small d-grid gap-1 mb-3 text-muted";
        [
            ["Space", `${b.slot_number} (${String(b.slot_type).toUpperCase()})`],
            ["Vehicle", b.vehicle_number],
            ["Arrival", formatDateTime(b.start_time)],
            ["Departure", formatDateTime(b.end_time)]
        ].forEach(([label, val]) => {
            const line = document.createElement("div");
            const strong = document.createElement("strong");
            strong.className = "text-dark";
            strong.textContent = `${label}: `;
            line.append(strong, document.createTextNode(val));
            details.appendChild(line);
        });

        const footer = document.createElement("div");
        footer.className = "mt-auto pt-3 border-top d-flex justify-content-between align-items-center flex-wrap gap-2";

        const amount = document.createElement("div");
        amount.className = "fw-bold fs-5";
        amount.textContent = formatINR(b.total_amount);

        const actions = document.createElement("div");
        actions.className = "d-flex gap-2";

        const detailsBtn = document.createElement("button");
        detailsBtn.type = "button";
        detailsBtn.className = "btn btn-sm btn-outline-secondary";
        detailsBtn.textContent = "Details";
        detailsBtn.addEventListener("click", () => showBookingDetails(b));
        actions.appendChild(detailsBtn);

        const canCancel = b.status === "confirmed" && new Date(b.start_time.replace(" ", "T")) > new Date();
        if (canCancel) {
            const cancelBtn = document.createElement("button");
            cancelBtn.type = "button";
            cancelBtn.className = "btn btn-sm btn-outline-danger";
            cancelBtn.textContent = "Cancel";
            cancelBtn.addEventListener("click", () => confirmCancellation(b.booking_id, footer));
            actions.appendChild(cancelBtn);
        }

        footer.append(amount, actions);
        card.append(top, details, footer);
        col.appendChild(card);
        list.appendChild(col);
    });

    renderPagination(meta);
}

async function loadBookings() {
    const params = new URLSearchParams({
        page: String(currentPage),
        limit: "10"
    });
    const search = document.getElementById("bookingSearch").value.trim();
    const timeframe = document.getElementById("bookingTimeframe").value;
    const status = document.getElementById("bookingStatusFilter").value;
    const dateFrom = document.getElementById("dateFrom").value;
    const dateTo = document.getElementById("dateTo").value;
    const sort = document.getElementById("bookingSort").value;

    if (search) params.set("search", search);
    if (timeframe) params.set("timeframe", timeframe);
    if (status) params.set("status", status);
    if (dateFrom) params.set("dateFrom", dateFrom);
    if (dateTo) params.set("dateTo", dateTo);
    if (sort) params.set("sort", sort);

    try {
        const res = await apiFetch(`/api/bookings/my?${params.toString()}`);
        renderBookings(res.data || [], res.meta);
    } catch (err) {
        setAlert("bookingNotice", err.message, "error");
    }
}

async function initMyBookings() {
    const session = await requirePageSession(["customer"]);
    if (!session) return;

    document.getElementById("logoutBtn").addEventListener("click", (e) => logoutUser(e.currentTarget));
    document.getElementById("closeDetailsBtn").addEventListener("click", () => {
        document.getElementById("bookingDetailsPanel").classList.add("d-none");
    });

    document.getElementById("bookingFiltersForm").addEventListener("submit", (e) => {
        e.preventDefault();
        currentPage = 1;
        loadBookings();
    });

    ["bookingTimeframe", "bookingStatusFilter", "bookingSort"].forEach((id) => {
        document.getElementById(id).addEventListener("change", () => {
            currentPage = 1;
            loadBookings();
        });
    });

    let searchTimer;
    document.getElementById("bookingSearch").addEventListener("input", () => {
        clearTimeout(searchTimer);
        searchTimer = setTimeout(() => {
            currentPage = 1;
            loadBookings();
        }, 250);
    });

    await loadBookings();
}

initMyBookings();
