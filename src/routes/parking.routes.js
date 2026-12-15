const express = require("express");
const router = express.Router();

const parkingController = require("../controllers/parking.controller");
const { requireAuth } = require("../middleware/auth.middleware");

router.get("/", requireAuth, parkingController.getParkingLots);
router.get("/:lotId/availability", requireAuth, parkingController.getAvailability);

module.exports = router;
