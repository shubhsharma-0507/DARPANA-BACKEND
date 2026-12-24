"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const mongoose_1 = require("mongoose");
const zod_1 = require("zod");
const auth_1 = require("../../middleware/auth");
const audit_1 = require("../../middleware/audit");
const catalog_1 = require("../../models/catalog");
const commerce_1 = require("../../models/commerce");
const skin_1 = require("../../models/skin");
const user_1 = require("../../models/user");
const feedback_1 = require("../../models/feedback");
const errors_1 = require("../../utils/errors");
const slug_1 = require("../../utils/slug");
const order_service_1 = require("../commerce/order.service");
const payments_1 = require("../commerce/payments");
const settings_1 = require("../commerce/settings");
const mailer_1 = require("../notifications/mailer");
const engine_1 = require("../matching/engine");
const r = (0, express_1.Router)();
r.use(auth_1.authenticate, (0, auth_1.requireRole)('ADMIN'));
const oid = zod_1.z.string().refine((s) => mongoose_1.Types.ObjectId.isValid(s), 'Invalid id');
const reasonSchema = zod_1.z.object({ reason: zod_1.z.string().min(3).max(500) });
r.get('/dashboard', (0, errors_1.wrap)(async (_req, res) => {
    const [gmv, orders, buyers, sellers, pendingSellers, pendingProducts, pendingListings, refunds, openReturns, pendingReviews, payable] = await Promise.all([
        commerce_1.Order.aggregate([{ $match: { paymentStatus: { $in: ['captured', 'partially_refunded'] } } }, { $group: { _id: null, gmv: { $sum: '$total' }, n: { $sum: 1 } } }]),
        commerce_1.Order.countDocuments({ status: { $ne: 'pending_payment' } }),
        user_1.User.countDocuments({ role: 'BUYER', status: 'active' }), user_1.SellerProfile.countDocuments({ status: 'approved' }),
        user_1.SellerProfile.countDocuments({ status: { $in: ['submitted', 'under_review'] } }), catalog_1.Product.countDocuments({ approvalStatus: 'submitted' }), catalog_1.Listing.countDocuments({ status: 'submitted' }),
        commerce_1.Order.countDocuments({ paymentStatus: { $in: ['refunded', 'partially_refunded'] } }), commerce_1.ReturnRequest.countDocuments({ status: { $in: ['requested', 'under_review'] } }),
        commerce_1.Review.countDocuments({ 'reports.0': { $exists: true }, moderation: 'approved' }),
        commerce_1.SubOrder.aggregate([{ $match: { status: 'delivered' } }, { $group: { _id: null, payable: { $sum: '$sellerPayable' }, commission: { $sum: '$commission' } } }]),
    ]);
    res.json({ gmv: gmv[0]?.gmv ?? 0, paidOrders: gmv[0]?.n ?? 0, orders, activeBuyers: buyers, activeSellers: sellers, pendingSellers, pendingProducts, pendingListings, refunds, openReturns, reportedReviews: pendingReviews, payoutLiability: payable[0]?.payable ?? 0, commissionEarned: payable[0]?.commission ?? 0 });
}));
r.get('/reports', (0, errors_1.wrap)(async (_req, res) => {
    const since = new Date(Date.now() - 14 * 86400e3);
    const [dailyUsers, dailyOrders, totalUsers, paidOrders, feedbackItems] = await Promise.all([
        user_1.User.aggregate([
            { $match: { createdAt: { $gte: since } } },
            { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } }, count: { $sum: 1 } } },
            { $sort: { _id: 1 } },
        ]),
        commerce_1.Order.aggregate([
            { $match: { createdAt: { $gte: since }, paymentStatus: 'paid' } },
            { $group: { _id: { $dateToString: { format: '%Y-%m-%d', date: '$createdAt' } }, count: { $sum: 1 }, revenue: { $sum: '$grandTotal' } } },
            { $sort: { _id: 1 } },
        ]),
        user_1.User.countDocuments({ role: 'BUYER' }),
        commerce_1.Order.countDocuments({ paymentStatus: 'paid' }),
        feedback_1.Feedback.find().sort('-createdAt').limit(20).lean(),
    ]);
    const conversionRate = totalUsers > 0 ? Number(((paidOrders / totalUsers) * 100).toFixed(1)) : 0;
    res.json({
        dailyAcquisition: dailyUsers.map((d) => ({ date: d._id, users: d.count })),
        dailyOrders: dailyOrders.map((d) => ({ date: d._id, orders: d.count, revenue: d.revenue })),
        conversionRate,
        uptimeSec: Math.round(process.uptime()),
        feedback: feedbackItems,
    });
}));
r.get('/notifications', (0, errors_1.wrap)(async (_req, res) => {
    const items = await user_1.Notification.find({ role: 'ADMIN' }).sort('-createdAt').limit(20).lean();
    res.json({ items, unread: items.filter((i) => !i.readAt).length });
}));
r.post('/notifications/read', (0, errors_1.wrap)(async (_req, res) => { await user_1.Notification.updateMany({ role: 'ADMIN', readAt: { $exists: false } }, { readAt: new Date() }); res.json({ ok: true }); }));
// ---------- Users & sellers ----------
r.get('/users', (0, errors_1.wrap)(async (req, res) => {
    const q = (0, errors_1.parse)(zod_1.z.object({ role: zod_1.z.enum(['BUYER', 'SHOP_OWNER', 'ADMIN']).optional(), status: zod_1.z.string().max(30).optional(), search: zod_1.z.string().max(80).optional(), page: zod_1.z.coerce.number().min(1).default(1) }), req.query);
    const f = {};
    if (q.role)
        f.role = q.role;
    if (q.status)
        f.status = q.status;
    if (q.search)
        f.$or = [{ email: new RegExp(q.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') }, { name: new RegExp(q.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i') }];
    const [items, total] = await Promise.all([user_1.User.find(f).sort('-createdAt').skip((q.page - 1) * 25).limit(25).select('name email role status createdAt emailVerifiedAt').lean(), user_1.User.countDocuments(f)]);
    res.json({ items, total });
}));
r.post('/users/:id/status', (0, errors_1.wrap)(async (req, res) => {
    const b = (0, errors_1.parse)(reasonSchema.extend({ status: zod_1.z.enum(['active', 'suspended']) }), req.body);
    const u = await user_1.User.findById((0, errors_1.parse)(oid, req.params.id));
    if (!u)
        throw (0, errors_1.notFound)();
    if (u.role === 'ADMIN')
        throw (0, errors_1.badRequest)('Admin accounts are managed through the secure provisioning process');
    const before = u.status;
    u.status = b.status;
    await u.save();
    if (b.status === 'suspended')
        await user_1.Session.updateMany({ userId: u._id }, { revokedAt: new Date() });
    await (0, audit_1.audit)(req, 'user.status', 'User', String(u._id), { before, after: b.status, reason: b.reason });
    res.json({ ok: true });
}));
function getMissingKycFields(s) {
    const missing = [];
    if (!s.legalName)
        missing.push('Legal business name');
    if (!s.address?.line1 || !s.address?.pincode)
        missing.push('Business address & pincode');
    if (!s.pan)
        missing.push('PAN');
    if (!s.bankRef?.last4 || !s.bankRef?.ifsc)
        missing.push('Bank details & IFSC');
    if (!s.kycDocs?.length)
        missing.push('At least 1 KYC document');
    return missing;
}
r.get('/sellers', (0, errors_1.wrap)(async (req, res) => {
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    const items = await user_1.SellerProfile.find(status ? { status } : {}).sort('-updatedAt').limit(100).populate('userId', 'email name').lean();
    res.json({
        items: items.map((s) => {
            const missingFields = getMissingKycFields(s);
            return { ...s, kycComplete: missingFields.length === 0, missingFields };
        }),
    });
}));
r.get('/sellers/:id/kyc-doc', (0, errors_1.wrap)(async (req, res) => {
    const s = await user_1.SellerProfile.findById((0, errors_1.parse)(oid, req.params.id)).lean();
    if (!s)
        throw (0, errors_1.notFound)();
    const publicId = typeof req.query.publicId === 'string' ? req.query.publicId : '';
    const doc = s.kycDocs?.find((d) => d.publicId === publicId);
    if (!doc)
        throw (0, errors_1.notFound)('Document not found');
    await (0, audit_1.audit)(req, 'seller.kyc_doc.view', 'SellerProfile', String(s._id), { reason: `Viewed KYC doc ${publicId}` });
    if (!process.env.CLOUDINARY_CLOUD_NAME || !process.env.CLOUDINARY_API_SECRET) {
        return res.json({ url: '/demo/rose-velvet-lipstick.jpg', mock: true });
    }
    const { v2: cloudinary } = await import('cloudinary');
    const url = cloudinary.url(publicId, {
        type: 'authenticated',
        sign_url: true,
        expires_at: Math.floor(Date.now() / 1000) + 300,
        secure: true,
    });
    res.json({ url });
}));
r.post('/sellers/:id/decision', (0, errors_1.wrap)(async (req, res) => {
    const b = (0, errors_1.parse)(zod_1.z.object({ decision: zod_1.z.enum(['under_review', 'approved', 'rejected', 'suspended']), comment: zod_1.z.string().max(500).optional(), commissionOverridePercent: zod_1.z.number().min(0).max(100).nullable().optional() }), req.body);
    if (['rejected', 'suspended'].includes(b.decision) && !b.comment)
        throw (0, errors_1.badRequest)('Add a reason for the seller');
    const s = await user_1.SellerProfile.findById((0, errors_1.parse)(oid, req.params.id)).populate('userId', 'email');
    if (!s)
        throw (0, errors_1.notFound)();
    const missing = getMissingKycFields(s);
    if (b.decision === 'approved' && missing.length > 0) {
        throw (0, errors_1.badRequest)(`Cannot approve seller. Missing: ${missing.join(', ')}`);
    }
    const before = s.status;
    s.status = b.decision;
    s.adminComment = b.comment;
    if (b.commissionOverridePercent !== undefined)
        s.commissionOverridePercent = b.commissionOverridePercent ?? undefined;
    await s.save();
    if (b.decision === 'suspended') {
        await catalog_1.Listing.updateMany({ sellerId: s._id, status: 'approved' }, { status: 'archived' });
        await user_1.Session.updateMany({ userId: s.userId }, { revokedAt: new Date() });
    }
    await (0, audit_1.audit)(req, 'seller.decision', 'SellerProfile', String(s._id), { before, after: b.decision, reason: b.comment });
    await (0, mailer_1.sendMail)(s.userId.email, `Your Darpana seller application: ${b.decision.replace('_', ' ')}`, b.comment ?? 'Open your seller dashboard for details.').catch(() => { });
    res.json({ ok: true });
}));
// ---------- Catalogue governance ----------
r.get('/products', (0, errors_1.wrap)(async (req, res) => {
    const status = typeof req.query.status === 'string' ? req.query.status : 'submitted';
    const items = await catalog_1.Product.find({ approvalStatus: status }).sort('-updatedAt').limit(100).populate('brandId', 'name').populate('createdBySeller', 'shopName').lean();
    res.json({ items });
}));
r.get('/products/:id', (0, errors_1.wrap)(async (req, res) => {
    const p = await catalog_1.Product.findById((0, errors_1.parse)(oid, req.params.id)).lean();
    if (!p)
        throw (0, errors_1.notFound)();
    res.json({ product: p, variants: await catalog_1.Variant.find({ productId: p._id }).lean(), listings: await catalog_1.Listing.find({ productId: p._id }).lean() });
}));
r.post('/products/:id/decision', (0, errors_1.wrap)(async (req, res) => {
    const b = (0, errors_1.parse)(zod_1.z.object({
        decision: zod_1.z.enum(['approved', 'rejected', 'changes_requested']), note: zod_1.z.string().max(800).optional(), ingredientsVerified: zod_1.z.boolean().optional(),
        verifiedClaims: zod_1.z.array(zod_1.z.string()).optional(), verifiedSwatchVariantIds: zod_1.z.array(oid).optional(),
    }), req.body);
    if (b.decision !== 'approved' && !b.note)
        throw (0, errors_1.badRequest)('Tell the seller what to fix');
    const p = await catalog_1.Product.findById((0, errors_1.parse)(oid, req.params.id));
    if (!p)
        throw (0, errors_1.notFound)();
    if (b.decision === 'approved' && !p.ingredients.length)
        throw (0, errors_1.badRequest)('Cannot approve without a full ingredient list');
    const before = p.approvalStatus;
    p.approvalStatus = b.decision;
    p.reviewNote = b.note;
    if (b.decision === 'approved') {
        p.ingredientsVerified = !!b.ingredientsVerified;
        p.claims.forEach((c) => { c.verified = !!b.verifiedClaims?.includes(c.text ?? ''); });
        if (b.verifiedSwatchVariantIds?.length)
            await catalog_1.Variant.updateMany({ _id: { $in: b.verifiedSwatchVariantIds }, productId: p._id }, { swatchVerified: true });
        await catalog_1.Listing.updateMany({ productId: p._id, status: 'submitted' }, { status: 'approved' });
    }
    else
        await catalog_1.Listing.updateMany({ productId: p._id, status: 'submitted' }, { status: b.decision === 'rejected' ? 'rejected' : 'draft', reviewNote: b.note });
    await p.save();
    await (0, audit_1.audit)(req, 'product.decision', 'Product', String(p._id), { before, after: b.decision, reason: b.note });
    res.json({ ok: true });
}));
r.post('/products/:id/delist', (0, errors_1.wrap)(async (req, res) => {
    const { reason } = (0, errors_1.parse)(reasonSchema, req.body);
    const p = await catalog_1.Product.findByIdAndUpdate((0, errors_1.parse)(oid, req.params.id), { approvalStatus: 'rejected', reviewNote: reason });
    if (!p)
        throw (0, errors_1.notFound)();
    await catalog_1.Listing.updateMany({ productId: p._id }, { status: 'archived' });
    await (0, audit_1.audit)(req, 'product.delist', 'Product', String(p._id), { reason });
    res.json({ ok: true });
}));
r.get('/listings', (0, errors_1.wrap)(async (_req, res) => { res.json({ items: await catalog_1.Listing.find({ status: 'submitted' }).populate('productId', 'title approvalStatus').populate('sellerId', 'shopName').limit(100).lean() }); }));
r.post('/listings/:id/decision', (0, errors_1.wrap)(async (req, res) => {
    const { decision } = (0, errors_1.parse)(zod_1.z.object({ decision: zod_1.z.enum(['approved', 'rejected']) }), req.body);
    const l = await catalog_1.Listing.findByIdAndUpdate((0, errors_1.parse)(oid, req.params.id), { status: decision });
    if (!l)
        throw (0, errors_1.notFound)();
    await (0, audit_1.audit)(req, 'listing.decision', 'SellerListing', String(l._id), { after: decision });
    res.json({ ok: true });
}));
const nameSchema = zod_1.z.object({ name: zod_1.z.string().min(2).max(80), description: zod_1.z.string().max(500).optional(), logo: zod_1.z.string().url().optional(), website: zod_1.z.string().url().optional(), verified: zod_1.z.boolean().optional() });
r.post('/brands', (0, errors_1.wrap)(async (req, res) => { const b = (0, errors_1.parse)(nameSchema, req.body); const x = await catalog_1.Brand.create({ ...b, slug: (0, slug_1.slugify)(b.name) }); await (0, audit_1.audit)(req, 'brand.create', 'Brand', String(x._id)); res.status(201).json(x); }));
r.patch('/brands/:id', (0, errors_1.wrap)(async (req, res) => { const b = (0, errors_1.parse)(nameSchema.partial().extend({ status: zod_1.z.enum(['active', 'pending', 'disabled']).optional() }), req.body); const x = await catalog_1.Brand.findByIdAndUpdate((0, errors_1.parse)(oid, req.params.id), b, { new: true }); if (!x)
    throw (0, errors_1.notFound)(); await (0, audit_1.audit)(req, 'brand.update', 'Brand', String(x._id), { after: b }); res.json(x); }));
r.post('/categories', (0, errors_1.wrap)(async (req, res) => {
    const b = (0, errors_1.parse)(zod_1.z.object({ name: zod_1.z.string().min(2).max(60), parentId: oid.optional(), sort: zod_1.z.number().optional() }), req.body);
    const x = await catalog_1.Category.create({ ...b, slug: (0, slug_1.slugify)(b.name) });
    await (0, audit_1.audit)(req, 'category.create', 'Category', String(x._id));
    res.status(201).json(x);
}));
r.patch('/categories/:id', (0, errors_1.wrap)(async (req, res) => { const b = (0, errors_1.parse)(zod_1.z.object({ name: zod_1.z.string().min(2).max(60).optional(), status: zod_1.z.enum(['active', 'disabled']).optional(), sort: zod_1.z.number().optional() }), req.body); const x = await catalog_1.Category.findByIdAndUpdate((0, errors_1.parse)(oid, req.params.id), b, { new: true }); if (!x)
    throw (0, errors_1.notFound)(); res.json(x); }));
// ---------- Skin Match governance ----------
r.get('/ingredients', (0, errors_1.wrap)(async (_req, res) => { res.json({ items: await catalog_1.Ingredient.find().sort('canonicalName').limit(500).lean() }); }));
const ingSchema = zod_1.z.object({ canonicalName: zod_1.z.string().min(2).max(120), aliases: zod_1.z.array(zod_1.z.string().max(120)).max(30).default([]), function: zod_1.z.string().max(200).optional(), explanation: zod_1.z.string().max(800).optional(), flags: zod_1.z.array(zod_1.z.enum(['fragrance', 'irritant', 'comedogenic', 'pregnancy_caution', 'active_retinoid', 'active_acid', 'drying_alcohol', 'allergen'])).default([]), source: zod_1.z.string().max(300).optional(), verified: zod_1.z.boolean().default(false), reason: zod_1.z.string().min(3).max(300) });
r.post('/ingredients', (0, errors_1.wrap)(async (req, res) => { const { reason, ...b } = (0, errors_1.parse)(ingSchema, req.body); const x = await catalog_1.Ingredient.create(b); await (0, audit_1.audit)(req, 'ingredient.create', 'Ingredient', String(x._id), { after: b, reason }); res.status(201).json(x); }));
r.put('/ingredients/:id', (0, errors_1.wrap)(async (req, res) => {
    const { reason, ...b } = (0, errors_1.parse)(ingSchema, req.body);
    const before = await catalog_1.Ingredient.findById((0, errors_1.parse)(oid, req.params.id)).lean();
    if (!before)
        throw (0, errors_1.notFound)();
    const x = await catalog_1.Ingredient.findByIdAndUpdate(req.params.id, b, { new: true });
    await (0, audit_1.audit)(req, 'ingredient.update', 'Ingredient', String(req.params.id), { before, after: b, reason });
    res.json(x);
}));
r.get('/match-rules', (0, errors_1.wrap)(async (_req, res) => { res.json({ current: { version: engine_1.RULES_VERSION, weights: engine_1.WEIGHTS }, stored: await skin_1.MatchRule.find().sort('-createdAt').lean(), feedback: await skin_1.MatchFeedback.aggregate([{ $group: { _id: '$kind', n: { $sum: 1 } } }]) }); }));
// ---------- Orders / returns / reviews ----------
r.get('/orders', (0, errors_1.wrap)(async (_req, res) => { res.json({ items: await commerce_1.Order.find({ status: { $ne: 'pending_payment' } }).sort('-createdAt').limit(100).populate('buyerId', 'email name').lean() }); }));
r.get('/orders/:id', (0, errors_1.wrap)(async (req, res) => { const o = await commerce_1.Order.findById((0, errors_1.parse)(oid, req.params.id)).lean(); if (!o)
    throw (0, errors_1.notFound)(); res.json({ order: o, subOrders: await commerce_1.SubOrder.find({ parentOrderId: o._id }).populate('sellerId', 'shopName').lean() }); }));
r.get('/returns', (0, errors_1.wrap)(async (_req, res) => { res.json({ items: await commerce_1.ReturnRequest.find().sort('-createdAt').limit(100).lean() }); }));
r.post('/returns/:id/decision', (0, errors_1.wrap)(async (req, res) => {
    const b = (0, errors_1.parse)(zod_1.z.object({ decision: zod_1.z.enum(['approved', 'rejected']), note: zod_1.z.string().min(3).max(500), refund: zod_1.z.boolean().default(false) }), req.body);
    const rr = await commerce_1.ReturnRequest.findById((0, errors_1.parse)(oid, req.params.id));
    if (!rr)
        throw (0, errors_1.notFound)();
    if (['refunded', 'closed'].includes(rr.status ?? ''))
        throw (0, errors_1.conflict)('This return is already closed');
    rr.adminNote = b.note;
    rr.status = b.decision === 'rejected' ? 'rejected' : 'approved';
    const sub = await commerce_1.SubOrder.findById(rr.subOrderId);
    if (b.decision === 'approved' && b.refund && sub) {
        const item = sub.items.find((i) => String(i._id) === String(rr.orderItemId));
        const parent = await commerce_1.Order.findById(sub.parentOrderId);
        await (0, payments_1.refundPayment)(parent?.razorpayPaymentId ?? undefined, item?.lineTotal ?? 0, parent?.paymentMethod ?? 'demo');
        rr.status = 'refunded';
        if (parent) {
            parent.paymentStatus = 'partially_refunded';
            await parent.save();
        }
        sub.status = 'returned';
        sub.timeline.push({ status: 'returned', at: new Date(), note: 'Refunded' });
        await sub.save();
        await (0, order_service_1.recomputeParentStatus)(sub.parentOrderId);
    }
    else if (b.decision === 'rejected' && sub) {
        sub.status = 'delivered';
        await sub.save();
        await (0, order_service_1.recomputeParentStatus)(sub.parentOrderId);
    }
    await rr.save();
    await (0, audit_1.audit)(req, 'return.decision', 'ReturnRequest', String(rr._id), { after: rr.status, reason: b.note });
    void order_service_1.restockSubOrder;
    res.json(rr);
}));
r.get('/reviews', (0, errors_1.wrap)(async (_req, res) => { res.json({ items: await commerce_1.Review.find({ $or: [{ 'reports.0': { $exists: true } }, { moderation: 'pending' }] }).sort('-updatedAt').limit(100).lean() }); }));
r.post('/reviews/:id/moderate', (0, errors_1.wrap)(async (req, res) => {
    const b = (0, errors_1.parse)(reasonSchema.extend({ moderation: zod_1.z.enum(['approved', 'rejected']) }), req.body);
    const x = await commerce_1.Review.findByIdAndUpdate((0, errors_1.parse)(oid, req.params.id), { moderation: b.moderation, ...(b.moderation === 'approved' ? { reports: [] } : {}) }, { new: true });
    if (!x)
        throw (0, errors_1.notFound)();
    const [agg] = await commerce_1.Review.aggregate([{ $match: { productId: x.productId, moderation: 'approved' } }, { $group: { _id: null, avg: { $avg: '$rating' }, n: { $sum: 1 } } }]);
    await catalog_1.Product.updateOne({ _id: x.productId }, { ratingAvg: Math.round((agg?.avg ?? 0) * 10) / 10, ratingCount: agg?.n ?? 0 });
    await (0, audit_1.audit)(req, 'review.moderate', 'Review', String(x._id), { after: b.moderation, reason: b.reason });
    res.json({ ok: true });
}));
// ---------- Settlements, settings, audit ----------
r.get('/settlements', (0, errors_1.wrap)(async (_req, res) => {
    const rows = await commerce_1.SubOrder.aggregate([{ $match: { status: 'delivered' } }, { $group: { _id: '$sellerId', gross: { $sum: '$subtotal' }, commission: { $sum: '$commission' }, payable: { $sum: '$sellerPayable' }, orders: { $sum: 1 } } },
        { $lookup: { from: 'sellerprofiles', localField: '_id', foreignField: '_id', as: 's' } }, { $unwind: '$s' }, { $project: { shopName: '$s.shopName', gross: 1, commission: 1, payable: 1, orders: 1 } }]);
    res.json({ items: rows, note: 'Razorpay Route transfers are not enabled. Settle manually and record adjustments with a reason.' });
}));
r.get('/settings', (0, errors_1.wrap)(async (_req, res) => { const out = {}; for (const k of settings_1.SETTING_KEYS)
    out[k] = await (0, settings_1.getSetting)(k); res.json(out); }));
r.put('/settings/:key', (0, errors_1.wrap)(async (req, res) => {
    const key = (0, errors_1.parse)(zod_1.z.enum(settings_1.SETTING_KEYS), req.params.key);
    const { value, reason } = (0, errors_1.parse)(zod_1.z.object({ value: zod_1.z.any(), reason: zod_1.z.string().min(3).max(300) }), req.body);
    const schemas = {
        commissionPercent: zod_1.z.number().min(0).max(60), returnWindowDays: zod_1.z.number().int().min(0).max(60), payoutHoldDays: zod_1.z.number().int().min(0).max(60),
        shipping: zod_1.z.object({ flatPerSeller: zod_1.z.number().min(0), freeAbove: zod_1.z.number().min(0) }),
        coupons: zod_1.z.array(zod_1.z.object({ code: zod_1.z.string().min(3).max(30).transform((s) => s.toUpperCase()), percent: zod_1.z.number().min(1).max(90), minSubtotal: zod_1.z.number().min(0), active: zod_1.z.boolean() })).max(50),
    };
    const before = await (0, settings_1.getSetting)(key);
    const v = (0, errors_1.parse)(schemas[key], value);
    await (0, settings_1.setSetting)(key, v);
    await (0, audit_1.audit)(req, `settings.${key}`, 'Setting', key, { before, after: v, reason });
    res.json({ ok: true });
}));
r.get('/audit-logs', (0, errors_1.wrap)(async (_req, res) => { res.json({ items: await user_1.AuditLog.find().sort('-timestamp').limit(200).lean() }); }));
exports.default = r;
