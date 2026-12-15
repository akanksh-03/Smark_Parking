const { sendError } = require("../utils/response");

async function requireAuth(req, res, next) {
    try {
        if (!req.session || !req.session.user || !req.session.user.user_id) {
            return sendError(res, 401, "Please log in first.");
        }

        const db = req.app.get("db");
        const [rows] = await db.execute(
            `SELECT user_id, full_name, email, phone, role, is_active
             FROM users
             WHERE user_id = ?`,
            [req.session.user.user_id]
        );

        const user = rows[0];
        if (!user || !user.is_active) {
            req.session.destroy(() => {});
            res.clearCookie("smartparking.sid");
            return sendError(res, 401, "Your session has expired or your account is inactive.");
        }

        const sessionUser = {
            user_id: Number(user.user_id),
            full_name: user.full_name,
            email: user.email,
            phone: user.phone || null,
            role: user.role
        };

        req.user = sessionUser;
        req.session.user = sessionUser;
        next();
    } catch (error) {
        next(error);
    }
}

function requireRole(...allowedRoles) {
    return (req, res, next) => {
        if (!req.user) {
            return sendError(res, 401, "Please log in first.");
        }

        if (!allowedRoles.includes(req.user.role)) {
            return sendError(res, 403, "Access denied.");
        }

        next();
    };
}

module.exports = {
    requireAuth,
    requireRole
};
