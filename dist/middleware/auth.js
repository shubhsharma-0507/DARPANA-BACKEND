"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.requireRole = exports.optionalAuth = exports.REFRESH_COOKIE = exports.ACCESS_COOKIE = void 0;
exports.signAccess = signAccess;
exports.authenticate = authenticate;
exports.requireApprovedSeller = requireApprovedSeller;
const jsonwebtoken_1 = __importDefault(require("jsonwebtoken"));
const env_1 = require("../config/env");
const errors_1 = require("../utils/errors");
const user_1 = require("../models/user");
exports.ACCESS_COOKIE = 'dp_access';
exports.REFRESH_COOKIE = 'dp_refresh';
function signAccess(p) {
    return jsonwebtoken_1.default.sign(p, env_1.env.JWT_ACCESS_SECRET, { expiresIn: '15m' });
}
/** Verifies JWT, then re-checks live user + session status in DB (role is never trusted from the client). */
async function authenticate(req, _res, next) {
    try {
        const token = req.cookies?.[exports.ACCESS_COOKIE];
        if (!token)
            throw (0, errors_1.unauthorized)();
        let payload;
        try {
            payload = jsonwebtoken_1.default.verify(token, env_1.env.JWT_ACCESS_SECRET);
        }
        catch {
            throw (0, errors_1.unauthorized)('Session expired');
        }
        const [user, session] = await Promise.all([user_1.User.findById(payload.id).lean(), user_1.Session.findById(payload.sid).lean()]);
        if (!user || !session || session.revokedAt || user.status !== 'active')
            throw (0, errors_1.unauthorized)('Session is no longer valid');
        req.user = { id: String(user._id), role: user.role, sid: payload.sid, mfa: !!session.mfaPassed };
        next();
    }
    catch (e) {
        next(e);
    }
}
const optionalAuth = (req, res, next) => req.cookies?.[exports.ACCESS_COOKIE] ? authenticate(req, res, (err) => (err ? next() : next())) : next();
exports.optionalAuth = optionalAuth;
/** Default-deny role guard. Admin & seller operational access also requires MFA in production. */
const requireRole = (...roles) => (req, _res, next) => {
    if (!req.user)
        return next((0, errors_1.unauthorized)());
    if (!roles.includes(req.user.role))
        return next((0, errors_1.forbidden)());
    if (env_1.env.NODE_ENV === 'production' && (req.user.role === 'ADMIN' || req.user.role === 'SHOP_OWNER') && !req.user.mfa) {
        return next(new errors_1.AppError(403, 'MFA_REQUIRED', 'Two-step verification is required to continue'));
    }
    next();
};
exports.requireRole = requireRole;
/** Loads the approved seller profile for the signed-in SHOP_OWNER; all seller routes use req.seller.id for ownership. */
async function requireApprovedSeller(req, _res, next) {
    try {
        const sp = await user_1.SellerProfile.findOne({ userId: req.user.id });
        if (!sp)
            throw (0, errors_1.forbidden)('Please submit your seller application first');
        if (sp.status !== 'approved')
            throw (0, errors_1.forbidden)(`Your seller account is ${sp.status.replace('_', ' ')}`);
        req.seller = sp;
        next();
    }
    catch (e) {
        next(e);
    }
}
