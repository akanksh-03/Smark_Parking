const { AppError, sendError } = require("../utils/response");

function notFoundApiHandler(req, res) {
    return sendError(res, 404, "API endpoint not found.");
}

function errorHandler(err, req, res, next) {
    if (res.headersSent) {
        return next(err);
    }

    if (err instanceof AppError) {
        return sendError(res, err.statusCode, err.message);
    }

    if (err instanceof SyntaxError && err.status === 400 && "body" in err) {
        return sendError(res, 400, "Invalid JSON request body.");
    }

    if (err && err.code === "ER_DUP_ENTRY") {
        return sendError(res, 409, "A record with this value already exists.");
    }

    if (err && err.code === "ER_DATA_TOO_LONG") {
        return sendError(res, 400, "One or more input fields exceed the maximum allowed length.");
    }

    if (err && err.code === "ER_NO_REFERENCED_ROW_2") {
        return sendError(res, 400, "Referenced resource does not exist.");
    }

    if (err && err.code === "ER_ROW_IS_REFERENCED_2") {
        return sendError(res, 409, "Cannot delete record because it has dependent history.");
    }

    console.error("Unhandled server error:", err);
    return sendError(res, 500, "Internal server error.");
}

module.exports = {
    notFoundApiHandler,
    errorHandler
};
