const express = require("express");
const router = express.Router();

const bookingController = require("../controllers/booking.controller");
const { requireAuth, requireRole } = require("../middleware/auth.middleware");

router.get("/summary", requireAuth, requireRole("driver"), bookingController.getDriverSummary);
router.post("/", requireAuth, requireRole("driver"), bookingController.createBooking);
router.get("/my", requireAuth, requireRole("driver"), bookingController.getMyBookings);
router.get("/:bookingId", requireAuth, requireRole("driver"), bookingController.getBookingDetails);
router.patch("/:bookingId/cancel", requireAuth, requireRole("driver"), bookingController.cancelBooking);

module.exports = router;
