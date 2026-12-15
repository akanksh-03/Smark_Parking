async function logActivity(executor, { actorId = null, actorRole = "system", action, entityType, entityId = null, details = null }) {
    try {
        const serialized = details === null || details === undefined
            ? null
            : typeof details === "string"
                ? details
                : JSON.stringify(details);

        await executor.execute(
            `INSERT INTO activity_logs (actor_id, actor_role, action, entity_type, entity_id, details)
             VALUES (?, ?, ?, ?, ?, ?)`,
            [actorId, actorRole, action, entityType, entityId, serialized]
        );
    } catch (error) {
        // Audit logging should never crash core business workflows if table is missing in legacy DB
        console.warn("Activity log write skipped:", error.message);
    }
}

async function createNotification(executor, { userId, title, message, type = "system", relatedBookingId = null }) {
    try {
        await executor.execute(
            `INSERT INTO notifications (user_id, title, message, type, related_booking_id)
             VALUES (?, ?, ?, ?, ?)`,
            [userId, title, message, type, relatedBookingId]
        );
    } catch (error) {
        console.warn("Notification write skipped:", error.message);
    }
}

module.exports = {
    logActivity,
    createNotification
};
