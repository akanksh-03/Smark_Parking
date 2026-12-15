const { sendSuccess, sendError } = require("../utils/response");
const { parsePositiveInt } = require("../utils/validators");

exports.getMyNotifications = async (req, res, next) => {
    try {
        const db = req.app.get("db");
        const unreadOnly = req.query.unreadOnly === "true";

        const [rows] = await db.execute(
            `SELECT
                notification_id,
                title,
                message,
                type,
                related_booking_id,
                is_read,
                DATE_FORMAT(created_at, '%Y-%m-%d %H:%i:%s') AS created_at
             FROM notifications
             WHERE user_id = ?
             ${unreadOnly ? "AND is_read = FALSE" : ""}
             ORDER BY created_at DESC, notification_id DESC
             LIMIT 50`,
            [req.user.user_id]
        );

        return sendSuccess(res, {
            message: "Notifications loaded.",
            data: rows
        });
    } catch (error) {
        next(error);
    }
};

exports.markNotificationRead = async (req, res, next) => {
    try {
        const db = req.app.get("db");
        const notificationId = parsePositiveInt(req.params.notificationId);
        if (!notificationId) {
            return sendError(res, 400, "Invalid notification ID.");
        }

        const [result] = await db.execute(
            `UPDATE notifications
             SET is_read = TRUE
             WHERE notification_id = ? AND user_id = ?`,
            [notificationId, req.user.user_id]
        );

        if (result.affectedRows === 0) {
            return sendError(res, 404, "Notification not found.");
        }

        return sendSuccess(res, {
            message: "Notification marked as read."
        });
    } catch (error) {
        next(error);
    }
};

exports.markAllRead = async (req, res, next) => {
    try {
        const db = req.app.get("db");
        await db.execute(
            `UPDATE notifications
             SET is_read = TRUE
             WHERE user_id = ? AND is_read = FALSE`,
            [req.user.user_id]
        );

        return sendSuccess(res, {
            message: "All notifications marked as read."
        });
    } catch (error) {
        next(error);
    }
};
