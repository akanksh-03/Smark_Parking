const {
    apiFetch,
    requirePageSession,
    logoutUser,
    formatINR,
    formatDateTime,
    setAlert
} = window.SmartParking;

const availabilityForm = document.getElementById("availabilityForm");
const bookingForm = document.getElementById("bookingForm");
const results = document.getElementById("slotResults");
const bookingPanel = document.getElementById("bookingPanel");
const receiptCard = document.getElementById("receiptCard");
const startInput = document.getElementById("startDateTime");
const endInput = document.getElementById("endDateTime");

let selectedSlotId = null;
let selectedBooking = null;
let parkingLots = [];

function toLocalInputValue(date) {
    return [
        date.getFullYear(),
        String(date.getMonth() + 1).padStart(2, "0"),
        String(date.getDate()).padStart(2, "0")
    ].join("-") + "T" + [
        String(date.getHours()).padStart(2, "0"),
        String(date.getMinutes()).padStart(2, "0")
    ].join(":");
}

function initDefaultDates() {
    const now = new Date();
    const start = new Date(now.getTime() + 60 * 60000);
    start.setMinutes(0, 0, 0);
    const end = new Date(start.getTime() + 2 * 60 * 60000);

    startInput.min = toLocalInputValue(now);
    startInput.value = toLocalInputValue(start);
    endInput.min = toLocalInputValue(start);
    endInput.value = toLocalInputValue(end);
}

function updateSteps(activeIdx) {
    document.querySelectorAll(".booking-steps .step").forEach((step, idx) => {
        step.classList.toggle("active", idx <= activeIdx);
    });
}

function renderMessage(message) {
    results.replaceChildren();
    const col = document.createElement("div");
    col.className = "col-12";
    const box = document.createElement("div");
    box.className = "empty-state";
    box.textContent = message;
    col.appendChild(box);
    results.appendChild(col);
}

async function loadLots() {
    const res = await apiFetch("/api/parking-lots");
    const data = res.data || [];
    parkingLots = data;

    const select = document.getElementById("lotId");
    select.replaceChildren(new Option("Choose a parking lot", ""));
    data.forEach((lot) => {
        select.add(
            new Option(`${lot.name} · ${lot.city} (${formatINR(lot.hourly_rate)}/hr)`, lot.lot_id)
        );
    });

    const requestedLot = new URLSearchParams(window.location.search).get("lot");
    if (requestedLot && data.some((lot) => String(lot.lot_id) === requestedLot)) {
        select.value = requestedLot;
    }
}

async function loadAvailability() {
    const lotId = document.getElementById("lotId").value;
    const startVal = startInput.value;
    const endVal = endInput.value;
    const slotType = document.getElementById("slotType").value;

    if (!lotId || !startVal || !endVal) {
        renderMessage("Select a parking lot, arrival time, and departure time.");
        return;
    }

    const startDate = new Date(startVal);
    const endDate = new Date(endVal);
    if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime()) || endDate <= startDate || startDate <= new Date()) {
        renderMessage("Please select a future arrival time and a departure time after arrival.");
        return;
    }

    const params = new URLSearchParams({ start: startVal, end: endVal });
    if (slotType) params.set("type", slotType);

    renderMessage("Checking real-time availability...");

    try {
        const res = await apiFetch(`/api/parking-lots/${lotId}/availability?${params.toString()}`);
        const { lot, slots } = res.data;

        results.replaceChildren();
        const availableCount = slots.filter((s) => s.is_available).length;
        document.getElementById("availabilitySummary").textContent = `${availableCount} of ${slots.length} spaces available`;

        if (slots.length === 0) {
            renderMessage("No matching parking spaces found at this lot.");
            return;
        }

        slots.forEach((slot) => {
            const col = document.createElement("div");
            col.className = "col-sm-6 col-md-4";

            const card = document.createElement("div");
            card.className = `slot-card ${slot.is_available ? "slot-open" : "slot-busy"}`;

            const head = document.createElement("div");
            head.className = "d-flex justify-content-between align-items-center mb-2";
            const title = document.createElement("h3");
            title.className = "h5 fw-bold mb-0";
            title.textContent = slot.slot_number;
            const chip = document.createElement("span");
            chip.className = "type-chip";
            chip.textContent = slot.slot_type;
            head.append(title, chip);

            const statusLine = document.createElement("div");
            statusLine.className = `small fw-semibold mb-3 ${slot.is_available ? "text-success" : "text-danger"}`;
            statusLine.textContent = slot.is_available ? "Available for selected window" : "Booked during this window";

            card.append(head, statusLine);

            if (slot.is_available) {
                const btn = document.createElement("button");
                btn.type = "button";
                btn.className = "btn btn-primary btn-sm mt-auto";
                btn.textContent = "Select Space";
                btn.addEventListener("click", () => {
                    selectedSlotId = slot.slot_id;
                    selectedBooking = { start_time: startVal, end_time: endVal };
                    updateSteps(1);
                    document.querySelectorAll(".slot-card").forEach((el) => el.classList.remove("slot-selected"));
                    card.classList.add("slot-selected");

                    const durationHrs = (endDate.getTime() - startDate.getTime()) / 3600000;
                    const billableHours = Math.max(1, Math.ceil(durationHrs));
                    const rate = Number(lot.hourly_rate);
                    const total = billableHours * rate;

                    document.getElementById("selectedSlotInfo").textContent =
                        `${lot.name} · Space ${slot.slot_number} (${slot.slot_type.toUpperCase()}) · ${formatDateTime(startVal)} → ${formatDateTime(endVal)}`;
                    document.getElementById("priceEstimate").textContent =
                        `${formatINR(total)} (${billableHours} hr${billableHours === 1 ? "" : "s"} × ${formatINR(rate)}/hr)`;

                    setAlert("bookingMessage", "");
                    receiptCard.classList.add("d-none");
                    bookingForm.classList.remove("d-none");
                    document.getElementById("vehicleNumber").value = "";
                    bookingPanel.classList.remove("d-none");
                    bookingPanel.scrollIntoView({ behavior: "smooth" });
                });
                card.appendChild(btn);
            }

            col.appendChild(card);
            results.appendChild(col);
        });
    } catch (err) {
        renderMessage(err.message);
    }
}

function resetSelection() {
    selectedSlotId = null;
    selectedBooking = null;
    bookingPanel.classList.add("d-none");
    receiptCard.classList.add("d-none");
    document.getElementById("availabilitySummary").textContent = "";
    updateSteps(0);
    renderMessage("Visit details updated. Click Find Available Spaces to refresh spaces.");
}

async function initBookingPage() {
    const session = await requirePageSession(["customer"]);
    if (!session) return;

    initDefaultDates();
    document.getElementById("logoutBtn").addEventListener("click", (e) => logoutUser(e.currentTarget));

    await loadLots().catch((err) => renderMessage(err.message));

    availabilityForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        selectedSlotId = null;
        selectedBooking = null;
        bookingPanel.classList.add("d-none");
        receiptCard.classList.add("d-none");
        updateSteps(0);

        const btn = availabilityForm.querySelector("button[type='submit']");
        btn.disabled = true;
        btn.textContent = "Checking...";
        try {
            await loadAvailability();
        } finally {
            btn.disabled = false;
            btn.textContent = "Check Availability";
        }
    });

    availabilityForm.querySelectorAll("select, input").forEach((el) => {
        el.addEventListener("change", resetSelection);
    });

    bookingForm.addEventListener("submit", async (e) => {
        e.preventDefault();
        if (!selectedSlotId || !selectedBooking) return;

        const vehicleNumber = document.getElementById("vehicleNumber").value.trim().toUpperCase();
        const msgEl = document.getElementById("bookingMessage");
        const btn = bookingForm.querySelector("button[type='submit']");
        btn.disabled = true;
        btn.textContent = "Reserving...";
        setAlert(msgEl, "");

        try {
            const res = await apiFetch("/api/bookings", {
                method: "POST",
                body: {
                    slot_id: selectedSlotId,
                    vehicle_number: vehicleNumber,
                    ...selectedBooking
                }
            });

            const b = res.data;
            updateSteps(2);
            bookingForm.classList.add("d-none");
            setAlert(msgEl, res.message, "success");

            document.getElementById("receiptTitle").textContent = `Booking #${b.booking_id} — ${b.parking_lot}`;
            const detailsEl = document.getElementById("receiptDetails");
            detailsEl.replaceChildren();
            const rows = [
                ["Slot", `${b.slot_number} (${String(b.booked_slot_type || b.slot_type).toUpperCase()})`],
                ["Vehicle", b.vehicle_number],
                ["Arrival", formatDateTime(b.start_time)],
                ["Departure", formatDateTime(b.end_time)],
                ["Rate Snapshot", `${formatINR(b.hourly_rate_at_booking)}/hr`],
                ["Billed Hours", `${b.charged_hours} hr(s)`],
                ["Booking Amount", formatINR(b.total_amount)]
            ];
            rows.forEach(([label, value]) => {
                const item = document.createElement("div");
                item.className = "col-sm-6";
                const strong = document.createElement("strong");
                strong.textContent = `${label}: `;
                item.append(strong, document.createTextNode(value));
                detailsEl.appendChild(item);
            });
            receiptCard.classList.remove("d-none");

            selectedSlotId = null;
            selectedBooking = null;
            // Refresh slot grid safely without wiping receipt if start time is still future
            if (new Date(startInput.value) > new Date()) {
                await loadAvailability();
            }
        } catch (err) {
            setAlert(msgEl, err.message, "error");
        } finally {
            btn.disabled = false;
            btn.textContent = "Confirm & Reserve Space";
        }
    });

    document.getElementById("bookAnotherBtn").addEventListener("click", () => {
        bookingPanel.classList.add("d-none");
        receiptCard.classList.add("d-none");
        updateSteps(0);
    });
}

initBookingPage();
