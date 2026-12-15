const express = require("express");

const authController = require("../controllers/auth.controller");
const { requireAuth } = require("../middleware/auth.middleware");

module.exports = ({ authLimiter } = {}) => {
    const router = express.Router();
    const limiter = authLimiter || ((req, res, next) => next());

    router.get("/csrf-token", authController.getCsrfToken);
    router.post("/register", limiter, authController.register);
    router.post("/login", limiter, authController.login);
    router.post("/logout", requireAuth, authController.logout);
    router.get("/me", requireAuth, authController.me);
    router.patch("/profile", requireAuth, authController.updateProfile);
    router.patch("/password", requireAuth, authController.changePassword);

    return router;
};
