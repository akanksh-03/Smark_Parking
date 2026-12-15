const express = require("express");
const router = express.Router();

const operatorController = require("../controllers/operator.controller");
const { requireAuth, requireRole } = require("../middleware/auth.middleware");

router.use(requireAuth, requireRole("operator"));

router.get("/stats", operatorController.getOperatorStats);
router.get("/parking-lots", operatorController.getAssignedLots);
router.get("/parking-lots/:lotId/slots", operatorController.getLotSlots);
router.post("/parking-lots/:lotId/slots", operatorController.addLotSlot);
router.patch("/slots/:slotId", operatorController.updateLotSlot);
router.get("/bookings", operatorController.getAssignedBookings);
router.patch("/bookings/:bookingId/status", operatorController.updateBookingStatus);
router.get("/reports", operatorController.getOperatorReports);
router.get("/reports/export", operatorController.exportOperatorReportCsv);

module.exports = router;
