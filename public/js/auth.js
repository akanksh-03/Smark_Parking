const { apiFetch, getDashboardForRole, setAlert, ensureCsrfToken } = window.SmartParking;

function isStrongPassword(password) {
    return (
        typeof password === "string" &&
        password.length >= 8 &&
        /[a-z]/.test(password) &&
        /[A-Z]/.test(password) &&
        /\d/.test(password)
    );
}

// Pre-warm CSRF token on auth pages
ensureCsrfToken().catch(() => {});

document.querySelectorAll("[data-password-toggle]").forEach((toggle) => {
    toggle.addEventListener("click", () => {
        const input = document.getElementById(toggle.dataset.passwordToggle);
        if (!input) return;
        const showing = input.type === "password";
        input.type = showing ? "text" : "password";
        toggle.textContent = showing ? "Hide" : "Show";
        toggle.setAttribute("aria-label", `${showing ? "Hide" : "Show"} password`);
    });
});

const registerForm = document.getElementById("registerForm");
if (registerForm) {
    const passwordInput = registerForm.elements.password;
    const meter = document.getElementById("passwordMeter");
    const hint = document.getElementById("passwordHint");

    passwordInput.addEventListener("input", () => {
        const password = passwordInput.value;
        const checks = [
            password.length >= 8,
            /[a-z]/.test(password),
            /[A-Z]/.test(password),
            /\d/.test(password),
            /[^A-Za-z0-9]/.test(password) || password.length >= 12
        ];
        const score = checks.filter(Boolean).length;
        meter.style.width = `${Math.min(score * 20, 100)}%`;
        meter.style.background = score < 3 ? "#d9534f" : score < 4 ? "#e0a82e" : "#13795b";
        hint.textContent = !password
            ? "Use 8+ chars with uppercase, lowercase, and a number."
            : !isStrongPassword(password)
                ? "Must include at least 8 characters, uppercase, lowercase, and a number."
                : score === 5
                    ? "Strong password."
                    : "Meets requirements. Adding symbols or length makes it stronger.";
    });

    registerForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        const msgEl = document.getElementById("message");
        const submitBtn = registerForm.querySelector("button[type='submit']");
        const form = new FormData(registerForm);
        const password = form.get("password");

        if (!isStrongPassword(password)) {
            setAlert(msgEl, "Password must be at least 8 characters with uppercase, lowercase, and a number.", "error");
            passwordInput.focus();
            return;
        }

        if (password !== form.get("confirm_password")) {
            setAlert(msgEl, "Passwords do not match.", "error");
            registerForm.elements.confirm_password.focus();
            return;
        }

        const originalText = submitBtn.textContent;
        submitBtn.disabled = true;
        submitBtn.textContent = "Creating account...";
        try {
            const res = await apiFetch("/api/auth/register", {
                method: "POST",
                skipAuthRedirect: true,
                body: {
                    full_name: String(form.get("full_name") || "").trim(),
                    email: String(form.get("email") || "").trim().toLowerCase(),
                    phone: String(form.get("phone") || "").trim(),
                    password
                }
            });
            setAlert(msgEl, res.message, "success");
            registerForm.reset();
            meter.style.width = "0";
            window.setTimeout(() => {
                window.location.href = "login.html";
            }, 900);
        } catch (error) {
            setAlert(msgEl, error.message, "error");
        } finally {
            submitBtn.disabled = false;
            submitBtn.textContent = originalText;
        }
    });
}

const loginForm = document.getElementById("loginForm");
if (loginForm) {
    loginForm.addEventListener("submit", async (event) => {
        event.preventDefault();
        const msgEl = document.getElementById("message");
        const submitBtn = loginForm.querySelector("button[type='submit']");
        const form = new FormData(loginForm);

        const originalText = submitBtn.textContent;
        submitBtn.disabled = true;
        submitBtn.textContent = "Signing in...";
        try {
            const res = await apiFetch("/api/auth/login", {
                method: "POST",
                skipAuthRedirect: true,
                body: {
                    email: String(form.get("email") || "").trim().toLowerCase(),
                    password: String(form.get("password") || "")
                }
            });
            setAlert(msgEl, "Signed in successfully. Redirecting...", "success");
            const target = getDashboardForRole(res.data.user.role);
            window.setTimeout(() => {
                window.location.href = target;
            }, 350);
        } catch (error) {
            setAlert(msgEl, error.message, "error");
        } finally {
            submitBtn.disabled = false;
            submitBtn.textContent = originalText;
        }
    });
}
