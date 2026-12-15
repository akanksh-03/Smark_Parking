const bcrypt = require("bcryptjs");
const { sendSuccess, sendError } = require("../utils/response");
const {
    normalizeEmail,
    isValidEmail,
    validatePasswordStrength
} = require("../utils/validators");
const { ensureCsrfToken, generateCsrfToken } = require("../middleware/csrf.middleware");
const { logActivity } = require("../services/audit.service");

exports.getCsrfToken = (req, res) => {
    const csrfToken = ensureCsrfToken(req);
    return sendSuccess(res, {
        message: "CSRF token issued.",
        data: { csrfToken }
    });
};

exports.register = async (req, res, next) => {
    try {
        const db = req.app.get("db");
        const { full_name, email, password, phone } = req.body || {};

        if (
            typeof full_name !== "string" ||
            typeof email !== "string" ||
            typeof password !== "string" ||
            !full_name.trim() ||
            !email.trim() ||
            !password
        ) {
            return sendError(res, 400, "Full name, email, and password are required.");
        }

        const trimmedName = full_name.trim();
        if (trimmedName.length < 2 || trimmedName.length > 100) {
            return sendError(res, 400, "Full name must be between 2 and 100 characters.");
        }

        const normalizedEmail = normalizeEmail(email);
        if (!isValidEmail(normalizedEmail)) {
            return sendError(res, 400, "Enter a valid email address.");
        }

        let normalizedPhone = null;
        if (phone !== undefined && phone !== null && phone !== "") {
            if (typeof phone !== "string" || phone.trim().length > 20) {
                return sendError(res, 400, "Phone number must be 20 characters or fewer.");
            }
            const trimmedPhone = phone.trim();
            if (!/^[0-9+\-() ]{6,20}$/.test(trimmedPhone)) {
                return sendError(res, 400, "Enter a valid phone number.");
            }
            normalizedPhone = trimmedPhone;
        }

        const passwordError = validatePasswordStrength(password);
        if (passwordError) {
            return sendError(res, 400, passwordError);
        }

        const passwordHash = await bcrypt.hash(password, 12);

        const [result] = await db.execute(
            `INSERT INTO users (full_name, email, password_hash, phone, role, is_active)
             VALUES (?, ?, ?, ?, 'customer', TRUE)`,
            [trimmedName, normalizedEmail, passwordHash, normalizedPhone]
        );

        await logActivity(db, {
            actorId: result.insertId,
            actorRole: "customer",
            action: "CUSTOMER_REGISTERED",
            entityType: "user",
            entityId: result.insertId
        });

        return sendSuccess(res, {
            statusCode: 201,
            message: "Registration successful. Please log in.",
            data: { user_id: result.insertId }
        });
    } catch (error) {
        if (error.code === "ER_DUP_ENTRY") {
            return sendError(res, 409, "Email is already registered.");
        }
        next(error);
    }
};

exports.login = async (req, res, next) => {
    try {
        const db = req.app.get("db");
        const { email, password } = req.body || {};

        if (typeof email !== "string" || typeof password !== "string" || !email.trim() || !password) {
            return sendError(res, 400, "Email and password are required.");
        }

        const normalizedEmail = normalizeEmail(email);
        const [users] = await db.execute(
            `SELECT user_id, full_name, email, phone, password_hash, role, is_active
             FROM users
             WHERE email = ?`,
            [normalizedEmail]
        );

        const user = users[0];
        if (!user || !(await bcrypt.compare(password, user.password_hash))) {
            return sendError(res, 401, "Invalid email or password.");
        }

        if (!user.is_active) {
            return sendError(res, 403, "Your account is deactivated. Please contact an administrator.");
        }

        await new Promise((resolve, reject) => {
            req.session.regenerate((err) => (err ? reject(err) : resolve()));
        });

        const sessionUser = {
            user_id: Number(user.user_id),
            full_name: user.full_name,
            email: user.email,
            phone: user.phone || null,
            role: user.role
        };

        const csrfToken = generateCsrfToken();
        req.session.user = sessionUser;
        req.session.csrfToken = csrfToken;

        await new Promise((resolve, reject) => {
            req.session.save((err) => (err ? reject(err) : resolve()));
        });

        return sendSuccess(res, {
            message: "Login successful.",
            data: {
                user: sessionUser,
                csrfToken
            }
        });
    } catch (error) {
        next(error);
    }
};

exports.logout = async (req, res, next) => {
    try {
        await new Promise((resolve, reject) => {
            req.session.destroy((err) => (err ? reject(err) : resolve()));
        });

        res.clearCookie("smartparking.sid");
        return sendSuccess(res, {
            message: "Logged out successfully."
        });
    } catch (error) {
        next(error);
    }
};

exports.me = async (req, res, next) => {
    try {
        const db = req.app.get("db");
        let unreadCount = 0;
        try {
            const [[notif]] = await db.execute(
                `SELECT COUNT(*) AS unread_count
                 FROM notifications
                 WHERE user_id = ? AND is_read = FALSE`,
                [req.user.user_id]
            );
            unreadCount = Number(notif?.unread_count || 0);
        } catch {
            unreadCount = 0;
        }

        const csrfToken = ensureCsrfToken(req);
        return sendSuccess(res, {
            message: "Authenticated session active.",
            data: {
                user: req.user,
                unread_notifications: unreadCount,
                csrfToken
            }
        });
    } catch (error) {
        next(error);
    }
};

exports.updateProfile = async (req, res, next) => {
    try {
        const db = req.app.get("db");
        const { full_name, phone } = req.body || {};

        if (typeof full_name !== "string" || !full_name.trim()) {
            return sendError(res, 400, "Full name is required.");
        }

        const trimmedName = full_name.trim();
        if (trimmedName.length < 2 || trimmedName.length > 100) {
            return sendError(res, 400, "Full name must be between 2 and 100 characters.");
        }

        let normalizedPhone = null;
        if (phone !== undefined && phone !== null && phone !== "") {
            if (typeof phone !== "string" || phone.trim().length > 20) {
                return sendError(res, 400, "Phone number must be 20 characters or fewer.");
            }
            const trimmedPhone = phone.trim();
            if (!/^[0-9+\-() ]{6,20}$/.test(trimmedPhone)) {
                return sendError(res, 400, "Enter a valid phone number.");
            }
            normalizedPhone = trimmedPhone;
        }

        await db.execute(
            "UPDATE users SET full_name = ?, phone = ? WHERE user_id = ?",
            [trimmedName, normalizedPhone, req.user.user_id]
        );

        const updatedUser = {
            ...req.user,
            full_name: trimmedName,
            phone: normalizedPhone
        };
        req.user = updatedUser;
        req.session.user = updatedUser;

        await logActivity(db, {
            actorId: req.user.user_id,
            actorRole: req.user.role,
            action: "PROFILE_UPDATED",
            entityType: "user",
            entityId: req.user.user_id
        });

        return sendSuccess(res, {
            message: "Profile updated successfully.",
            data: { user: updatedUser }
        });
    } catch (error) {
        next(error);
    }
};

exports.changePassword = async (req, res, next) => {
    try {
        const db = req.app.get("db");
        const { current_password, new_password } = req.body || {};

        if (typeof current_password !== "string" || typeof new_password !== "string" || !current_password || !new_password) {
            return sendError(res, 400, "Current password and new password are required.");
        }

        const passwordError = validatePasswordStrength(new_password);
        if (passwordError) {
            return sendError(res, 400, passwordError);
        }

        if (current_password === new_password) {
            return sendError(res, 400, "New password must be different from your current password.");
        }

        const [users] = await db.execute(
            "SELECT password_hash FROM users WHERE user_id = ?",
            [req.user.user_id]
        );

        if (!users.length || !(await bcrypt.compare(current_password, users[0].password_hash))) {
            return sendError(res, 401, "Current password is incorrect.");
        }

        const newHash = await bcrypt.hash(new_password, 12);
        await db.execute(
            "UPDATE users SET password_hash = ? WHERE user_id = ?",
            [newHash, req.user.user_id]
        );

        await logActivity(db, {
            actorId: req.user.user_id,
            actorRole: req.user.role,
            action: "PASSWORD_CHANGED",
            entityType: "user",
            entityId: req.user.user_id
        });

        return sendSuccess(res, {
            message: "Password updated successfully."
        });
    } catch (error) {
        next(error);
    }
};
