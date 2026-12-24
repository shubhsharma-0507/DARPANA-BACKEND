"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.createApp = createApp;
const cookie_parser_1 = __importDefault(require("cookie-parser"));
const cors_1 = __importDefault(require("cors"));
const crypto_1 = __importDefault(require("crypto"));
const express_1 = __importDefault(require("express"));
const express_rate_limit_1 = __importDefault(require("express-rate-limit"));
const helmet_1 = __importDefault(require("helmet"));
const env_1 = require("./config/env");
const errors_1 = require("./utils/errors");
const auth_routes_1 = __importDefault(require("./modules/auth/auth.routes"));
const catalog_routes_1 = __importDefault(require("./modules/catalog/catalog.routes"));
const skin_routes_1 = __importStar(require("./modules/skin/skin.routes"));
const buyer_routes_1 = __importDefault(require("./modules/commerce/buyer.routes"));
const seller_routes_1 = __importDefault(require("./modules/seller/seller.routes"));
const admin_routes_1 = __importDefault(require("./modules/admin/admin.routes"));
const uploads_routes_1 = __importDefault(require("./modules/uploads/uploads.routes"));
const ai_routes_1 = __importDefault(require("./modules/ai/ai.routes"));
const webhook_1 = require("./modules/commerce/webhook");
const errors_2 = require("./utils/errors");
function createApp() {
    const app = (0, express_1.default)();
    app.set('trust proxy', 1);
    app.disable('x-powered-by');
    app.use((req, _res, next) => { req.requestId = crypto_1.default.randomUUID(); next(); });
    app.use((0, helmet_1.default)());
    app.use((0, cors_1.default)({ origin: [env_1.env.WEB_ORIGIN], credentials: true, methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] }));
    app.use((0, express_rate_limit_1.default)({ windowMs: 60e3, limit: 300, standardHeaders: true, legacyHeaders: false }));
    // Razorpay webhook needs the raw body for signature verification, so it is mounted before express.json().
    app.post('/api/v1/webhooks/razorpay', express_1.default.raw({ type: '*/*', limit: '1mb' }), (0, errors_2.wrap)(webhook_1.razorpayWebhook));
    app.use(express_1.default.json({ limit: '200kb' }));
    app.use((0, cookie_parser_1.default)());
    // CSRF defence: state-changing requests must come from the allow-listed Origin (cookies are SameSite=Lax too).
    app.use((req, res, next) => {
        if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || req.path.startsWith('/api/v1/webhooks/'))
            return next();
        const origin = req.headers.origin ?? (req.headers.referer ? new URL(req.headers.referer).origin : undefined);
        if (origin && origin !== env_1.env.WEB_ORIGIN)
            return res.status(403).json({ code: 'BAD_ORIGIN', message: 'Request origin not allowed', requestId: req.requestId });
        if (!origin && env_1.isProd)
            return res.status(403).json({ code: 'BAD_ORIGIN', message: 'Request origin required', requestId: req.requestId });
        next();
    });
    app.get('/api/v1/health', (_req, res) => res.json({ ok: true, service: 'darpana-api', uptimeSec: Math.round(process.uptime()), time: new Date().toISOString() }));
    app.post('/api/v1/feedback', async (req, res, next) => {
        try {
            const { Feedback } = await import('./models/feedback');
            const { rating, message, page } = req.body ?? {};
            if (!message || typeof message !== 'string')
                return res.status(400).json({ code: 'BAD_REQUEST', message: 'Message required' });
            await Feedback.create({ userId: req.user?.id, rating: Number(rating) || 5, message: message.slice(0, 500), page: String(page || '/') });
            res.status(201).json({ ok: true });
        }
        catch (e) {
            next(e);
        }
    });
    const authLimiter = (0, express_rate_limit_1.default)({ windowMs: 15 * 60e3, limit: 40, standardHeaders: true, legacyHeaders: false });
    app.use('/api/v1/auth', authLimiter, auth_routes_1.default);
    app.use('/api/v1/seller', seller_routes_1.default);
    app.use('/api/v1/admin', admin_routes_1.default);
    app.use('/api/v1/uploads', uploads_routes_1.default);
    app.use('/api/v1/ai', ai_routes_1.default);
    app.use('/api/v1', catalog_routes_1.default);
    app.use('/api/v1', skin_routes_1.ingredientGuide);
    app.use('/api/v1/me', skin_routes_1.default); // /me/skin-profile, /me/shelf, /me/shade-finder/*, /me/skin-match/*
    app.use('/api/v1', buyer_routes_1.default); // MUST stay last: its router-level guard is BUYER-only
    app.use('/api/v1', (_req, res) => res.status(404).json({ code: 'NOT_FOUND', message: 'Route not found' }));
    app.use(errors_1.errorHandler);
    return app;
}
