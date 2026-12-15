const crypto = require("crypto");
const { sendError } = require("../utils/response");

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

function generateCsrfToken() {
    return crypto.randomBytes(32).toString("hex");
}

function ensureCsrfToken(req) {
    if (!req.session) return null;
    if (!req.session.csrfToken) {
        req.session.csrfToken = generateCsrfToken();
    }
    return req.session.csrfToken;
}

function tokensMatch(expected, received) {
    if (typeof expected !== "string" || typeof received !== "string") return false;
    const expectedBuf = Buffer.from(expected, "utf8");
    const receivedBuf = Buffer.from(received, "utf8");
    if (expectedBuf.length !== receivedBuf.length) return false;
    return crypto.timingSafeEqual(expectedBuf, receivedBuf);
}

function isSameOriginRequest(req) {
    const origin = req.get("origin");
    const host = req.get("host");
    if (!origin || !host) return true;
    try {
        const parsed = new URL(origin);
        return parsed.host === host;
    } catch {
        return false;
    }
}

function csrfProtection(req, res, next) {
    if (SAFE_METHODS.has(req.method)) {
        return next();
    }

    if (!isSameOriginRequest(req)) {
        return sendError(res, 403, "Cross-origin request blocked.");
    }

    // Require CSRF token whenever a session has an authenticated user or already holds a CSRF token.
    // Pre-auth endpoints (/api/auth/login, /api/auth/register) require the token if a CSRF token was issued.
    const hasSessionUser = Boolean(req.session && req.session.user);
    const hasIssuedToken = Boolean(req.session && req.session.csrfToken);

    if (hasSessionUser || hasIssuedToken) {
        const headerToken = req.get("x-csrf-token");
        const expected = req.session.csrfToken;
        if (!expected || !tokensMatch(expected, headerToken)) {
            return sendError(res, 403, "Invalid or missing CSRF token. Please refresh the page.");
        }
    }

    next();
}

module.exports = {
    generateCsrfToken,
    ensureCsrfToken,
    csrfProtection
};
