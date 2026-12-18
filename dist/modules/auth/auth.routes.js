"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const bcryptjs_1 = __importDefault(require("bcryptjs"));
const zod_1 = require("zod");
const google_auth_library_1 = require("google-auth-library");
const otplib_1 = require("otplib");
const env_1 = require("../../config/env");
const user_1 = require("../../models/user");
const auth_1 = require("../../middleware/auth");
const errors_1 = require("../../utils/errors");
const crypto_1 = require("../../utils/crypto");
const mailer_1 = require("../notifications/mailer");
const notify_1 = require("../notifications/notify");
const r = (0, express_1.Router)();
const REFRESH_DAYS = 14;
const cookieBase = { httpOnly: true, secure: env_1.isProd, sameSite: 'lax', path: '/' };
async function issueSession(req, res, userId, role, family = (0, crypto_1.randomToken)(8), mfaPassed = false) {
    const refresh = (0, crypto_1.randomToken)(48);
    const session = await user_1.Session.create({
        userId, family, refreshHash: (0, crypto_1.sha256)(refresh), mfaPassed,
        expiresAt: new Date(Date.now() + REFRESH_DAYS * 864e5), userAgent: req.headers['user-agent'], ip: req.ip,
    });
    res.cookie(auth_1.ACCESS_COOKIE, (0, auth_1.signAccess)({ id: userId, role, sid: String(session._id), mfa: mfaPassed }), { ...cookieBase, maxAge: 15 * 60e3 });
    res.cookie(auth_1.REFRESH_COOKIE, `${session._id}.${refresh}`, { ...cookieBase, path: '/api/v1/auth', maxAge: REFRESH_DAYS * 864e5 });
    return session;
}
const pwd = zod_1.z.string().min(8).max(100).regex(/[A-Za-z]/, 'Include a letter').regex(/[0-9]/, 'Include a number');
const registerSchema = zod_1.z.object({
    name: zod_1.z.string().min(2).max(100), email: zod_1.z.string().email(), password: pwd,
    accountType: zod_1.z.enum(['BUYER', 'SHOP_OWNER']).default('BUYER'), // ADMIN is never accepted
    adult18Confirmed: zod_1.z.literal(true, { errorMap: () => ({ message: 'You must be 18 or older' }) }),
    shopName: zod_1.z.string().min(2).max(120).optional(),
}).strict();
const publicUser = (u) => ({ id: String(u._id), name: u.name, email: u.email, role: u.role, emailVerified: !!u.emailVerifiedAt, mfaEnabled: !!u.mfa?.enabled });
r.post('/register', (0, errors_1.wrap)(async (req, res) => {
    const body = (0, errors_1.parse)(registerSchema, req.body);
    if (await user_1.User.findOne({ email: body.email.toLowerCase() }))
        throw (0, errors_1.conflict)('An account with this email already exists');
    if (body.accountType === 'SHOP_OWNER' && !body.shopName)
        throw new errors_1.AppError(422, 'VALIDATION_ERROR', 'Shop name is required', { shopName: ['Required'] });
    const verifyToken = (0, crypto_1.randomToken)(24);
    const user = await user_1.User.create({
        name: body.name, email: body.email, passwordHash: await bcryptjs_1.default.hash(body.password, 12),
        role: body.accountType, adult18Confirmed: true, emailVerifyHash: (0, crypto_1.sha256)(verifyToken),
    });
    if (body.accountType === 'SHOP_OWNER') {
        // The signup itself is the seller request: it appears in the admin queue right away.
        await user_1.SellerProfile.create({ userId: user._id, shopName: body.shopName, contactEmail: user.email, status: 'submitted' });
        await (0, notify_1.notifyAdmins)('New seller request', `${body.shopName} (${user.email}) wants to sell on Darpana. Review it under Admin → Sellers & KYC.`, '/admin/sellers');
    }
    await (0, mailer_1.sendMail)(user.email, 'Verify your Darpana account', `Verify your email: ${env_1.env.WEB_ORIGIN}/verify-email?token=${verifyToken}`);
    await issueSession(req, res, String(user._id), user.role);
    res.status(201).json({ user: publicUser(user), ...(env_1.isProd ? {} : { devVerifyToken: verifyToken }) });
}));
r.post('/verify-email', (0, errors_1.wrap)(async (req, res) => {
    const { token } = (0, errors_1.parse)(zod_1.z.object({ token: zod_1.z.string().min(10) }), req.body);
    const u = await user_1.User.findOneAndUpdate({ emailVerifyHash: (0, crypto_1.sha256)(token) }, { $set: { emailVerifiedAt: new Date() }, $unset: { emailVerifyHash: 1 } });
    if (!u)
        throw (0, errors_1.badRequest)('This verification link is invalid or already used');
    res.json({ ok: true });
}));
r.post('/login', (0, errors_1.wrap)(async (req, res) => {
    const { email, password, mfaCode } = (0, errors_1.parse)(zod_1.z.object({ email: zod_1.z.string().email(), password: zod_1.z.string().min(1), mfaCode: zod_1.z.string().optional() }), req.body);
    const user = await user_1.User.findOne({ email: email.toLowerCase() }).select('+passwordHash +mfa.secretEnc');
    const generic = (0, errors_1.unauthorized)('Incorrect email or password');
    if (!user || !user.passwordHash)
        throw generic;
    if (user.lockedUntil && user.lockedUntil > new Date())
        throw new errors_1.AppError(429, 'LOCKED', 'Too many attempts. Try again in a few minutes.');
    if (!(await bcryptjs_1.default.compare(password, user.passwordHash))) {
        user.failedLogins += 1;
        if (user.failedLogins >= 5) {
            user.lockedUntil = new Date(Date.now() + 15 * 60e3);
            user.failedLogins = 0;
        }
        await user.save();
        throw generic;
    }
    if (user.status !== 'active')
        throw (0, errors_1.unauthorized)('This account is not active');
    user.failedLogins = 0;
    await user.save();
    let mfaPassed = false;
    if (user.mfa?.enabled) {
        if (!mfaCode)
            return res.status(200).json({ mfaRequired: true });
        if (!user.mfa.secretEnc || !otplib_1.authenticator.check(mfaCode, (0, crypto_1.decryptField)(user.mfa.secretEnc)))
            throw (0, errors_1.unauthorized)('Incorrect verification code');
        mfaPassed = true;
    }
    await issueSession(req, res, String(user._id), user.role, undefined, mfaPassed);
    res.json({ user: publicUser(user), mfaSetupRequired: env_1.isProd && user.role !== 'BUYER' && !user.mfa?.enabled });
}));
const google = new google_auth_library_1.OAuth2Client(env_1.env.GOOGLE_CLIENT_ID || undefined);
r.post('/google', (0, errors_1.wrap)(async (req, res) => {
    if (!env_1.env.GOOGLE_CLIENT_ID)
        throw new errors_1.AppError(503, 'GOOGLE_NOT_CONFIGURED', 'Google sign-in is not configured yet');
    const { idToken, adult18Confirmed } = (0, errors_1.parse)(zod_1.z.object({ idToken: zod_1.z.string().min(20), adult18Confirmed: zod_1.z.boolean().optional() }), req.body);
    const ticket = await google.verifyIdToken({ idToken, audience: env_1.env.GOOGLE_CLIENT_ID });
    const p = ticket.getPayload();
    if (!p?.email || !p.email_verified || !p.sub)
        throw (0, errors_1.unauthorized)('Google account email is not verified');
    let user = await user_1.User.findOne({ $or: [{ googleSubject: p.sub }, { email: p.email.toLowerCase() }] });
    if (user && !user.googleSubject) {
        user.googleSubject = p.sub;
        user.emailVerifiedAt ??= new Date();
        await user.save();
    } // safe link: verified email only
    if (!user) {
        if (!adult18Confirmed)
            throw new errors_1.AppError(422, 'ADULT_REQUIRED', 'Please confirm you are 18 or older to create an account');
        user = await user_1.User.create({ email: p.email, name: p.name || p.email.split('@')[0], googleSubject: p.sub, role: 'BUYER', emailVerifiedAt: new Date(), adult18Confirmed: true });
    }
    if (user.status !== 'active')
        throw (0, errors_1.unauthorized)('This account is not active');
    await issueSession(req, res, String(user._id), user.role);
    res.json({ user: publicUser(user) });
}));
/** Rotating refresh token with reuse detection (revokes whole family). */
r.post('/refresh', (0, errors_1.wrap)(async (req, res) => {
    const raw = req.cookies?.[auth_1.REFRESH_COOKIE];
    if (!raw || !raw.includes('.'))
        throw (0, errors_1.unauthorized)();
    const [sid, token] = raw.split('.');
    const s = await user_1.Session.findById(sid).catch(() => null);
    if (!s || s.refreshHash !== (0, crypto_1.sha256)(token)) {
        if (s)
            await user_1.Session.updateMany({ family: s.family }, { $set: { revokedAt: new Date() } }); // reuse detected
        throw (0, errors_1.unauthorized)();
    }
    if (s.revokedAt || s.expiresAt < new Date())
        throw (0, errors_1.unauthorized)();
    const user = await user_1.User.findById(s.userId);
    if (!user || user.status !== 'active')
        throw (0, errors_1.unauthorized)();
    s.revokedAt = new Date();
    await s.save();
    await issueSession(req, res, String(user._id), user.role, s.family, s.mfaPassed);
    res.json({ user: publicUser(user) });
}));
r.post('/logout', (0, errors_1.wrap)(async (req, res) => {
    const raw = req.cookies?.[auth_1.REFRESH_COOKIE];
    if (raw)
        await user_1.Session.findByIdAndUpdate(raw.split('.')[0], { revokedAt: new Date() }).catch(() => null);
    res.clearCookie(auth_1.ACCESS_COOKIE, cookieBase).clearCookie(auth_1.REFRESH_COOKIE, { ...cookieBase, path: '/api/v1/auth' }).json({ ok: true });
}));
r.post('/logout-all', auth_1.authenticate, (0, errors_1.wrap)(async (req, res) => {
    await user_1.Session.updateMany({ userId: req.user.id, revokedAt: { $exists: false } }, { $set: { revokedAt: new Date() } });
    res.clearCookie(auth_1.ACCESS_COOKIE, cookieBase).clearCookie(auth_1.REFRESH_COOKIE, { ...cookieBase, path: '/api/v1/auth' }).json({ ok: true });
}));
r.post('/forgot-password', (0, errors_1.wrap)(async (req, res) => {
    const { email } = (0, errors_1.parse)(zod_1.z.object({ email: zod_1.z.string().email() }), req.body);
    const u = await user_1.User.findOne({ email: email.toLowerCase() });
    let dev;
    if (u) {
        const t = (0, crypto_1.randomToken)(24);
        dev = t;
        await user_1.User.updateOne({ _id: u._id }, { resetHash: (0, crypto_1.sha256)(t), resetExpires: new Date(Date.now() + 30 * 60e3) });
        await (0, mailer_1.sendMail)(u.email, 'Reset your Darpana password', `Reset link (valid 30 min): ${env_1.env.WEB_ORIGIN}/reset-password?token=${t}`);
    }
    res.json({ ok: true, message: 'If that email exists, a reset link has been sent.', ...(!env_1.isProd && dev ? { devResetToken: dev } : {}) });
}));
r.post('/reset-password', (0, errors_1.wrap)(async (req, res) => {
    const { token, password } = (0, errors_1.parse)(zod_1.z.object({ token: zod_1.z.string().min(10), password: pwd }), req.body);
    const u = await user_1.User.findOne({ resetHash: (0, crypto_1.sha256)(token), resetExpires: { $gt: new Date() } }).select('+resetHash +resetExpires');
    if (!u)
        throw (0, errors_1.badRequest)('This reset link is invalid or has expired');
    u.passwordHash = await bcryptjs_1.default.hash(password, 12);
    u.resetHash = undefined;
    u.resetExpires = undefined;
    await u.save();
    await user_1.Session.updateMany({ userId: u._id }, { $set: { revokedAt: new Date() } });
    res.json({ ok: true });
}));
// ---- MFA (TOTP) ----
r.post('/mfa/setup', auth_1.authenticate, (0, errors_1.wrap)(async (req, res) => {
    const secret = otplib_1.authenticator.generateSecret();
    await user_1.User.updateOne({ _id: req.user.id }, { 'mfa.secretEnc': (0, crypto_1.encryptField)(secret), 'mfa.enabled': false });
    const u = await user_1.User.findById(req.user.id);
    res.json({ secret, otpauthUrl: otplib_1.authenticator.keyuri(u.email, 'Darpana', secret) });
}));
r.post('/mfa/verify', auth_1.authenticate, (0, errors_1.wrap)(async (req, res) => {
    const { code } = (0, errors_1.parse)(zod_1.z.object({ code: zod_1.z.string().length(6) }), req.body);
    const u = await user_1.User.findById(req.user.id).select('+mfa.secretEnc');
    if (!u?.mfa?.secretEnc || !otplib_1.authenticator.check(code, (0, crypto_1.decryptField)(u.mfa.secretEnc)))
        throw (0, errors_1.badRequest)('Incorrect code');
    u.mfa.enabled = true;
    await u.save();
    await user_1.Session.updateOne({ _id: req.user.sid }, { mfaPassed: true });
    res.cookie(auth_1.ACCESS_COOKIE, (0, auth_1.signAccess)({ id: req.user.id, role: req.user.role, sid: req.user.sid, mfa: true }), { ...cookieBase, maxAge: 15 * 60e3 });
    res.json({ ok: true });
}));
r.post('/switch-role', auth_1.authenticate, (0, errors_1.wrap)(async (req, res) => {
    const user = await user_1.User.findById(req.user.id);
    if (!user)
        throw (0, errors_1.unauthorized)();
    if (user.role === 'ADMIN')
        throw (0, errors_1.forbidden)('Admin cannot switch roles');
    if (user.role === 'BUYER') {
        // Switch from BUYER to SHOP_OWNER
        let sp = await user_1.SellerProfile.findOne({ userId: user._id });
        if (!sp) {
            sp = await user_1.SellerProfile.create({
                userId: user._id,
                shopName: `${user.name} Studio`,
                contactEmail: user.email,
                status: 'draft',
            });
            await (0, notify_1.notifyAdmins)('New seller registration (switched from buyer)', `${user.name} (${user.email}) activated seller access.`, '/admin/sellers');
        }
        user.role = 'SHOP_OWNER';
        await user.save();
        await issueSession(req, res, String(user._id), 'SHOP_OWNER', undefined, req.user.mfa);
        return res.json({
            ok: true,
            role: 'SHOP_OWNER',
            user: publicUser(user),
            seller: { status: sp.status, shopName: sp.shopName, adminComment: sp.adminComment, kycComplete: (sp.kycDocs?.length ?? 0) > 0 },
        });
    }
    else if (user.role === 'SHOP_OWNER') {
        // Switch from SHOP_OWNER to BUYER
        user.role = 'BUYER';
        await user.save();
        await issueSession(req, res, String(user._id), 'BUYER', undefined, req.user.mfa);
        return res.json({
            ok: true,
            role: 'BUYER',
            user: publicUser(user),
        });
    }
}));
r.get('/me', auth_1.authenticate, (0, errors_1.wrap)(async (req, res) => {
    const u = await user_1.User.findById(req.user.id);
    const sp = await user_1.SellerProfile.findOne({ userId: u._id }).select('status shopName adminComment kycDocs').lean();
    const seller = sp ? { status: sp.status, shopName: sp.shopName, adminComment: sp.adminComment, kycComplete: (sp.kycDocs?.length ?? 0) > 0 } : null;
    res.json({ user: publicUser(u), seller, hasSellerAccount: !!sp });
}));
exports.default = r;
