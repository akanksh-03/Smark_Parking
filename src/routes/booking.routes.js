const express = require("express");
const router = express.Router();

const bookingController = require("../controllers/booking.controller");
const { requireAuth, requireRole } = require("../middleware/auth.middleware");

router.get("/summary", requireAuth, requireRole("customer"), bookingController.getCustomerSummary);
router.post("/", requireAuth, requireRole("customer"), bookingController.createBooking);
router.get("/my", requireAuth, requireRole("customer"), bookingController.getMyBookings);
router.get("/:bookingId", requireAuth, requireRole("customer"), bookingController.getBookingDetails);
router.patch("/:bookingId/cancel", requireAuth, requireRole("customer"), bookingController.cancelBooking);

module.exports = router;
