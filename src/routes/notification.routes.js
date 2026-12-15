const express = require("express");
const router = express.Router();

const notificationController = require("../controllers/notification.controller");
const { requireAuth } = require("../middleware/auth.middleware");

router.get("/", requireAuth, notificationController.getMyNotifications);
router.patch("/read-all", requireAuth, notificationController.markAllRead);
router.patch("/:notificationId/read", requireAuth, notificationController.markNotificationRead);

module.exports = router;
