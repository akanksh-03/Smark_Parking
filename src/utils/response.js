class AppError extends Error {
    constructor(statusCode, message, details = null) {
        super(message);
        this.statusCode = statusCode;
        this.details = details;
    }
}

function sendSuccess(res, { statusCode = 200, message = "Success", data = null, meta = null } = {}) {
    const payload = {
        success: true,
        message
    };
    if (data !== null) {
        payload.data = data;
    }
    if (meta !== null) {
        payload.meta = meta;
    }
    return res.status(statusCode).json(payload);
}

function sendError(res, statusCode = 500, message = "Internal server error.") {
    return res.status(statusCode).json({
        success: false,
        message
    });
}

module.exports = {
    AppError,
    sendSuccess,
    sendError
};
