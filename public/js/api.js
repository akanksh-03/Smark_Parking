(function (global) {
    let cachedCsrfToken = null;

    function getDashboardForRole(role) {
        if (role === "admin") return "admin-dashboard.html";
        if (role === "operator") return "operator-dashboard.html";
        return "dashboard.html";
    }

    async function ensureCsrfToken() {
        if (cachedCsrfToken) return cachedCsrfToken;
        const response = await fetch("/api/auth/csrf-token", { credentials: "same-origin" });
        const payload = await response.json().catch(() => ({}));
        if (payload?.data?.csrfToken) {
            cachedCsrfToken = payload.data.csrfToken;
        }
        return cachedCsrfToken;
    }

    async function apiFetch(url, options = {}) {
        const method = (options.method || "GET").toUpperCase();
        const headers = { ...(options.headers || {}) };

        if (options.body && typeof options.body === "object" && !(options.body instanceof FormData)) {
            headers["Content-Type"] = "application/json";
        }

        if (!["GET", "HEAD", "OPTIONS"].includes(method)) {
            const token = await ensureCsrfToken();
            if (token) {
                headers["X-CSRF-Token"] = token;
            }
        }

        const response = await fetch(url, {
            ...options,
            method,
            headers,
            credentials: "same-origin",
            body: options.body && typeof options.body === "object" && !(options.body instanceof FormData)
                ? JSON.stringify(options.body)
                : options.body
        });

        const payload = await response.json().catch(() => ({}));

        if (payload?.data?.csrfToken) {
            cachedCsrfToken = payload.data.csrfToken;
        }

        if (response.status === 401 && !options.skipAuthRedirect) {
            window.location.href = "login.html";
            throw new Error(payload.message || "Please log in first.");
        }

        if (!response.ok || payload.success === false) {
            throw new Error(payload.message || `Request failed (${response.status}).`);
        }

        return payload;
    }

    async function requirePageSession(allowedRoles = []) {
        try {
            const res = await apiFetch("/api/auth/me", { skipAuthRedirect: true });
            const { user, unread_notifications, csrfToken } = res.data;
            if (csrfToken) cachedCsrfToken = csrfToken;

            if (allowedRoles.length > 0 && !allowedRoles.includes(user.role)) {
                window.location.href = getDashboardForRole(user.role);
                return null;
            }
            return { user, unread_notifications };
        } catch {
            window.location.href = "login.html";
            return null;
        }
    }

    async function logoutUser(button) {
        if (button) {
            button.disabled = true;
            button.textContent = "Signing out...";
        }
        try {
            await apiFetch("/api/auth/logout", { method: "POST", skipAuthRedirect: true });
        } catch {
            // Even if session already expired, redirect to login
        }
        cachedCsrfToken = null;
        window.location.href = "login.html";
    }

    function formatINR(value) {
        return new Intl.NumberFormat("en-IN", {
            style: "currency",
            currency: "INR",
            maximumFractionDigits: 2
        }).format(Number(value || 0));
    }

    function formatDateTime(value) {
        if (!value) return "—";
        const normalized = String(value).replace(" ", "T");
        const parsed = new Date(normalized);
        if (Number.isNaN(parsed.getTime())) return String(value);
        return parsed.toLocaleString("en-IN", {
            day: "2-digit",
            month: "short",
            year: "numeric",
            hour: "2-digit",
            minute: "2-digit"
        });
    }

    function setAlert(elementOrId, message, tone = "success") {
        const el = typeof elementOrId === "string" ? document.getElementById(elementOrId) : elementOrId;
        if (!el) return;
        if (!message) {
            el.className = "d-none";
            el.textContent = "";
            return;
        }
        el.className = `notice notice-${tone}`;
        el.textContent = message;
    }

    function createStatusPill(status) {
        const span = document.createElement("span");
        const safe = String(status || "").toLowerCase();
        span.className = `status-pill status-${safe}`;
        span.textContent = safe.replace("_", " ");
        return span;
    }

    function initSidebarToggle() {
        const toggleBtn = document.getElementById("sidebarToggleBtn");
        const sidebar = document.getElementById("appSidebar");
        const backdrop = document.getElementById("sidebarBackdrop");
        if (!toggleBtn || !sidebar) return;

        const close = () => {
            sidebar.classList.remove("open");
            if (backdrop) backdrop.classList.remove("open");
        };

        toggleBtn.addEventListener("click", () => {
            sidebar.classList.toggle("open");
            if (backdrop) backdrop.classList.toggle("open");
        });

        if (backdrop) {
            backdrop.addEventListener("click", close);
        }

        sidebar.querySelectorAll(".sp-side-link").forEach((link) => {
            link.addEventListener("click", () => {
                if (window.innerWidth < 992) close();
            });
        });
    }

    function initNotificationsWidget(unreadCount = 0) {
        const btn = document.getElementById("notifBtn");
        const badge = document.getElementById("notifBadge");
        const listEl = document.getElementById("notifList");
        const markAllBtn = document.getElementById("markAllNotifsReadBtn");
        const panel = document.getElementById("notifPanel");

        if (!btn || !panel || !listEl) return;

        const updateBadge = (count) => {
            if (!badge) return;
            if (count > 0) {
                badge.textContent = count > 99 ? "99+" : String(count);
                badge.classList.remove("d-none");
            } else {
                badge.classList.add("d-none");
            }
        };

        updateBadge(unreadCount);

        async function loadNotifs() {
            listEl.replaceChildren();
            const loading = document.createElement("div");
            loading.className = "text-muted small py-3 text-center";
            loading.textContent = "Loading notifications...";
            listEl.appendChild(loading);

            try {
                const res = await apiFetch("/api/notifications");
                const items = res.data || [];
                const unread = items.filter((n) => !n.is_read).length;
                updateBadge(unread);
                listEl.replaceChildren();

                if (items.length === 0) {
                    const empty = document.createElement("div");
                    empty.className = "text-muted small py-3 text-center";
                    empty.textContent = "No notifications yet.";
                    listEl.appendChild(empty);
                    return;
                }

                items.forEach((n) => {
                    const row = document.createElement("div");
                    row.className = `p-2 rounded-3 mb-2 border ${n.is_read ? "bg-white" : "bg-light border-success-subtle"}`;
                    const header = document.createElement("div");
                    header.className = "d-flex justify-content-between align-items-start gap-2";
                    const title = document.createElement("strong");
                    title.className = "small";
                    title.textContent = n.title;
                    header.appendChild(title);

                    if (!n.is_read) {
                        const readBtn = document.createElement("button");
                        readBtn.type = "button";
                        readBtn.className = "btn btn-link btn-sm p-0 text-decoration-none";
                        readBtn.textContent = "Mark read";
                        readBtn.addEventListener("click", async () => {
                            await apiFetch(`/api/notifications/${n.notification_id}/read`, { method: "PATCH" });
                            await loadNotifs();
                        });
                        header.appendChild(readBtn);
                    }

                    const msg = document.createElement("div");
                    msg.className = "small text-muted mt-1";
                    msg.textContent = n.message;
                    const time = document.createElement("div");
                    time.className = "text-muted mt-1 sp-notif-time";
                    time.textContent = formatDateTime(n.created_at);

                    row.append(header, msg, time);
                    listEl.appendChild(row);
                });
            } catch (err) {
                listEl.replaceChildren();
                const errDiv = document.createElement("div");
                errDiv.className = "text-danger small py-2";
                errDiv.textContent = err.message;
                listEl.appendChild(errDiv);
            }
        }

        btn.addEventListener("click", () => {
            const isHidden = panel.classList.contains("d-none");
            panel.classList.toggle("d-none", !isHidden);
            if (isHidden) loadNotifs();
        });

        const closeBtn = document.getElementById("closeNotifPanelBtn");
        if (closeBtn) {
            closeBtn.addEventListener("click", () => panel.classList.add("d-none"));
        }

        if (markAllBtn) {
            markAllBtn.addEventListener("click", async () => {
                await apiFetch("/api/notifications/read-all", { method: "PATCH" });
                await loadNotifs();
            });
        }
    }

    function initProfileForms(user, onProfileUpdated) {
        const profileForm = document.getElementById("profileForm");
        const passwordForm = document.getElementById("passwordForm");

        if (profileForm && user) {
            const nameInput = profileForm.querySelector("[name='full_name']");
            const phoneInput = profileForm.querySelector("[name='phone']");
            const emailDisplay = profileForm.querySelector("[name='email']");
            if (nameInput) nameInput.value = user.full_name || "";
            if (phoneInput) phoneInput.value = user.phone || "";
            if (emailDisplay) emailDisplay.value = user.email || "";

            profileForm.addEventListener("submit", async (e) => {
                e.preventDefault();
                const msgEl = document.getElementById("profileMessage");
                const btn = profileForm.querySelector("button[type='submit']");
                btn.disabled = true;
                try {
                    const res = await apiFetch("/api/auth/profile", {
                        method: "PATCH",
                        body: {
                            full_name: nameInput.value.trim(),
                            phone: phoneInput.value.trim()
                        }
                    });
                    setAlert(msgEl, res.message, "success");
                    if (onProfileUpdated) onProfileUpdated(res.data.user);
                } catch (err) {
                    setAlert(msgEl, err.message, "error");
                } finally {
                    btn.disabled = false;
                }
            });
        }

        if (passwordForm) {
            passwordForm.addEventListener("submit", async (e) => {
                e.preventDefault();
                const msgEl = document.getElementById("passwordMessage");
                const currentPassword = passwordForm.querySelector("[name='current_password']").value;
                const newPassword = passwordForm.querySelector("[name='new_password']").value;
                const confirmPassword = passwordForm.querySelector("[name='confirm_password']").value;

                if (newPassword !== confirmPassword) {
                    setAlert(msgEl, "New passwords do not match.", "error");
                    return;
                }

                const btn = passwordForm.querySelector("button[type='submit']");
                btn.disabled = true;
                try {
                    const res = await apiFetch("/api/auth/password", {
                        method: "PATCH",
                        body: {
                            current_password: currentPassword,
                            new_password: newPassword
                        }
                    });
                    setAlert(msgEl, res.message, "success");
                    passwordForm.reset();
                } catch (err) {
                    setAlert(msgEl, err.message, "error");
                } finally {
                    btn.disabled = false;
                }
            });
        }
    }

    function renderBarChart(containerId, items, { labelKey, valueKey, secondaryKey = null, primaryColor = "#13795b", secondaryColor = "#f2c464", valueFormatter = (v) => String(v) } = {}) {
        const container = document.getElementById(containerId);
        if (!container) return;
        container.replaceChildren();

        if (!items || items.length === 0) {
            const empty = document.createElement("div");
            empty.className = "text-muted small py-4 text-center";
            empty.textContent = "No data available for the selected range.";
            container.appendChild(empty);
            return;
        }

        const maxVal = Math.max(
            1,
            ...items.map((item) => Math.max(Number(item[valueKey] || 0), secondaryKey ? Number(item[secondaryKey] || 0) : 0))
        );

        const width = Math.max(460, items.length * 56 + 60);
        const height = 220;
        const padLeft = 48;
        const padBottom = 36;
        const padTop = 20;
        const chartHeight = height - padTop - padBottom;
        const slotW = (width - padLeft - 20) / items.length;
        const barW = secondaryKey ? Math.min(18, Math.max(8, slotW * 0.34)) : Math.min(28, Math.max(12, slotW * 0.55));

        const ns = "http://www.w3.org/2000/svg";
        const svg = document.createElementNS(ns, "svg");
        svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
        svg.setAttribute("width", "100%");
        svg.style.minWidth = `${Math.min(width, 460)}px`;
        svg.style.height = "220px";

        // Grid lines
        for (let i = 0; i <= 4; i++) {
            const y = padTop + (chartHeight * i) / 4;
            const line = document.createElementNS(ns, "line");
            line.setAttribute("x1", padLeft);
            line.setAttribute("x2", width - 10);
            line.setAttribute("y1", y);
            line.setAttribute("y2", y);
            line.setAttribute("stroke", "#e5eeea");
            svg.appendChild(line);

            const tickVal = Math.round(maxVal * (1 - i / 4));
            const label = document.createElementNS(ns, "text");
            label.setAttribute("x", padLeft - 6);
            label.setAttribute("y", y + 4);
            label.setAttribute("text-anchor", "end");
            label.setAttribute("font-size", "10");
            label.setAttribute("fill", "#617871");
            label.textContent = String(tickVal);
            svg.appendChild(label);
        }

        items.forEach((item, idx) => {
            const xCenter = padLeft + slotW * idx + slotW / 2;
            const val1 = Number(item[valueKey] || 0);
            const h1 = (val1 / maxVal) * chartHeight;
            const rect1 = document.createElementNS(ns, "rect");
            rect1.setAttribute("x", secondaryKey ? xCenter - barW - 2 : xCenter - barW / 2);
            rect1.setAttribute("y", padTop + chartHeight - h1);
            rect1.setAttribute("width", barW);
            rect1.setAttribute("height", Math.max(1, h1));
            rect1.setAttribute("rx", "4");
            rect1.setAttribute("fill", primaryColor);
            const title1 = document.createElementNS(ns, "title");
            title1.textContent = `${item[labelKey]}: ${valueFormatter(val1)}`;
            rect1.appendChild(title1);
            svg.appendChild(rect1);

            if (secondaryKey) {
                const val2 = Number(item[secondaryKey] || 0);
                const h2 = (val2 / maxVal) * chartHeight;
                const rect2 = document.createElementNS(ns, "rect");
                rect2.setAttribute("x", xCenter + 2);
                rect2.setAttribute("y", padTop + chartHeight - h2);
                rect2.setAttribute("width", barW);
                rect2.setAttribute("height", Math.max(1, h2));
                rect2.setAttribute("rx", "4");
                rect2.setAttribute("fill", secondaryColor);
                const title2 = document.createElementNS(ns, "title");
                title2.textContent = `${item[labelKey]} (Secondary): ${valueFormatter(val2)}`;
                rect2.appendChild(title2);
                svg.appendChild(rect2);
            }

            const xLabel = document.createElementNS(ns, "text");
            xLabel.setAttribute("x", xCenter);
            xLabel.setAttribute("y", height - 10);
            xLabel.setAttribute("text-anchor", "middle");
            xLabel.setAttribute("font-size", "10");
            xLabel.setAttribute("fill", "#617871");
            const rawText = String(item[labelKey] || "");
            xLabel.textContent = rawText.length > 10 ? rawText.slice(5, 10) : rawText;
            svg.appendChild(xLabel);
        });

        container.appendChild(svg);
    }

    function renderDistributionBars(containerId, items, { labelKey, countKey, colorMap = {} } = {}) {
        const container = document.getElementById(containerId);
        if (!container) return;
        container.replaceChildren();

        if (!items || items.length === 0) {
            const empty = document.createElement("div");
            empty.className = "text-muted small py-4 text-center";
            empty.textContent = "No records found in this date range.";
            container.appendChild(empty);
            return;
        }

        const total = items.reduce((sum, item) => sum + Number(item[countKey] || 0), 0) || 1;
        items.forEach((item) => {
            const count = Number(item[countKey] || 0);
            const pct = Math.round((count / total) * 100);
            const key = String(item[labelKey] || "").toLowerCase();
            const color = colorMap[key] || "#13795b";

            const row = document.createElement("div");
            row.className = "mb-3";
            const top = document.createElement("div");
            top.className = "d-flex justify-content-between small mb-1";
            const label = document.createElement("span");
            label.className = "fw-semibold text-capitalize";
            label.textContent = key.replace("_", " ");
            const val = document.createElement("span");
            val.className = "text-muted";
            val.textContent = `${count} (${pct}%)`;
            top.append(label, val);

            const track = document.createElement("div");
            track.className = "sp-dist-track";
            const fill = document.createElement("div");
            fill.className = "sp-dist-fill";
            fill.style.width = `${pct}%`;
            fill.style.background = color;
            track.appendChild(fill);

            row.append(top, track);
            container.appendChild(row);
        });
    }

    function showConfirmDialog({
        title = "Confirm Action",
        message = "Are you sure you want to proceed?",
        details = [],
        confirmLabel = "Confirm",
        cancelLabel = "Cancel",
        confirmVariant = "primary"
    } = {}) {
        return new Promise((resolve) => {
            const backdrop = document.createElement("div");
            backdrop.className = "sp-modal-backdrop";
            backdrop.setAttribute("role", "dialog");
            backdrop.setAttribute("aria-modal", "true");

            const dialog = document.createElement("div");
            dialog.className = "sp-modal-dialog";

            const heading = document.createElement("h3");
            heading.className = "h5 fw-bold mb-2";
            heading.textContent = title;

            const body = document.createElement("p");
            body.className = "small text-muted mb-3";
            body.textContent = message;

            dialog.append(heading, body);

            if (Array.isArray(details) && details.length > 0) {
                const detailBox = document.createElement("div");
                detailBox.className = "p-3 rounded-3 bg-light border small mb-3 d-grid gap-1";
                details.forEach(([label, val]) => {
                    const line = document.createElement("div");
                    const strong = document.createElement("strong");
                    strong.textContent = `${label}: `;
                    line.append(strong, document.createTextNode(String(val)));
                    detailBox.appendChild(line);
                });
                dialog.appendChild(detailBox);
            }

            const actions = document.createElement("div");
            actions.className = "d-flex justify-content-end gap-2";

            const cancelBtn = document.createElement("button");
            cancelBtn.type = "button";
            cancelBtn.className = "btn btn-outline-secondary btn-sm";
            cancelBtn.textContent = cancelLabel;

            const confirmBtn = document.createElement("button");
            confirmBtn.type = "button";
            confirmBtn.className = `btn btn-${confirmVariant} btn-sm`;
            confirmBtn.textContent = confirmLabel;

            const cleanup = (result) => {
                document.removeEventListener("keydown", onKeyDown);
                backdrop.remove();
                resolve(result);
            };

            const onKeyDown = (e) => {
                if (e.key === "Escape") cleanup(false);
            };

            cancelBtn.addEventListener("click", () => cleanup(false));
            confirmBtn.addEventListener("click", () => cleanup(true));
            backdrop.addEventListener("click", (e) => {
                if (e.target === backdrop) cleanup(false);
            });
            document.addEventListener("keydown", onKeyDown);

            actions.append(cancelBtn, confirmBtn);
            dialog.appendChild(actions);
            backdrop.appendChild(dialog);
            document.body.appendChild(backdrop);
            confirmBtn.focus();
        });
    }

    global.SmartParking = {
        getDashboardForRole,
        ensureCsrfToken,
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
    };
})(window);
