const express = require("express");
const router = express.Router();

const adminController = require("../controllers/admin.controller");
const { requireAuth, requireRole } = require("../middleware/auth.middleware");

router.use(requireAuth, requireRole("admin"));

// Dashboard statistics & analytics
router.get("/stats", adminController.getDashboardStats);
router.get("/reports", adminController.getReports);
router.get("/reports/export", adminController.exportReportCsv);
router.get("/activity-logs", adminController.getActivityLogs);

// Parking lot management
router.get("/parking-lots", adminController.getAllParkingLots);
router.post("/parking-lots", adminController.addParkingLot);
router.patch("/parking-lots/:lotId", adminController.updateParkingLot);
router.patch("/parking-lots/:lotId/status", adminController.updateParkingLotStatus);

// Parking slot management
router.get("/parking-lots/:lotId/slots", adminController.getParkingSlots);
router.post("/parking-lots/:lotId/slots", adminController.addParkingSlot);
router.patch("/slots/:slotId", adminController.updateParkingSlot);
router.delete("/slots/:slotId", adminController.deleteParkingSlot);
router.get("/slots/:slotId/bookings", adminController.getSlotBookings);

// Users & operators
router.get("/users", adminController.getAllUsers);
router.post("/users", adminController.createUser);
router.patch("/users/:userId", adminController.updateUser);
router.patch("/users/:userId/status", adminController.updateUserStatus);
router.get("/operators", adminController.getOperators);

// Bookings management
router.get("/bookings", adminController.getAllBookings);
router.patch("/bookings/:bookingId/status", adminController.updateBookingStatus);

module.exports = router;
