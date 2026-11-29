"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const mongoose_1 = require("mongoose");
const zod_1 = require("zod");
const express_rate_limit_1 = __importDefault(require("express-rate-limit"));
const env_1 = require("../../config/env");
const auth_1 = require("../../middleware/auth");
const catalog_1 = require("../../models/catalog");
const commerce_1 = require("../../models/commerce");
const user_1 = require("../../models/user");
const skin_1 = require("../../models/skin");
const errors_1 = require("../../utils/errors");
const skin_service_1 = require("../skin/skin.service");
const order_service_1 = require("./order.service");
const payments_1 = require("./payments");
const settings_1 = require("./settings");
const r = (0, express_1.Router)();
r.use(auth_1.authenticate, (0, auth_1.requireRole)('BUYER'));
const oid = zod_1.z.string().refine((s) => mongoose_1.Types.ObjectId.isValid(s), 'Invalid id');
// ---------------- Account ----------------
r.get('/me/profile', (0, errors_1.wrap)(async (req, res) => {
    const u = await user_1.User.findById(req.user.id).select('name email phone emailVerifiedAt createdAt').lean();
    res.json({ user: u });
}));
r.patch('/me/profile', (0, errors_1.wrap)(async (req, res) => {
    const b = (0, errors_1.parse)(zod_1.z.object({ name: zod_1.z.string().min(2).max(100).optional(), phone: zod_1.z.string().regex(/^[6-9]\d{9}$/, 'Enter a 10-digit mobile number').optional() }).strict(), req.body);
    await user_1.User.updateOne({ _id: req.user.id }, { $set: b });
    res.json({ ok: true });
}));
r.get('/me/sessions', (0, errors_1.wrap)(async (req, res) => {
    const items = await user_1.Session.find({ userId: req.user.id, revokedAt: { $exists: false }, expiresAt: { $gt: new Date() } }).select('userAgent ip createdAt').lean();
    res.json({ items: items.map((s) => ({ ...s, current: String(s._id) === req.user.sid })) });
}));
r.post('/me/delete-request', (0, errors_1.wrap)(async (req, res) => {
    await user_1.User.updateOne({ _id: req.user.id }, { status: 'deletion_requested' });
    await skin_1.SkinProfile.deleteOne({ userId: req.user.id });
    await user_1.Session.updateMany({ userId: req.user.id }, { revokedAt: new Date() });
    res.json({ ok: true, message: 'Your deletion request is recorded and your skin profile is erased.' });
}));
const addressSchema = zod_1.z.object({ fullName: zod_1.z.string().min(2).max(100), phone: zod_1.z.string().regex(/^[6-9]\d{9}$/, 'Enter a 10-digit mobile number'), line1: zod_1.z.string().min(3).max(200), line2: zod_1.z.string().max(200).optional(), city: zod_1.z.string().min(2).max(80), state: zod_1.z.string().min(2).max(80), pincode: zod_1.z.string().regex(/^[1-9][0-9]{5}$/, 'Enter a valid 6-digit pincode'), isDefault: zod_1.z.boolean().optional() }).strict();
r.get('/me/addresses', (0, errors_1.wrap)(async (req, res) => { res.json({ items: await commerce_1.Address.find({ buyerId: req.user.id }).sort('-isDefault -createdAt').lean() }); }));
r.post('/me/addresses', (0, errors_1.wrap)(async (req, res) => {
    const b = (0, errors_1.parse)(addressSchema, req.body);
    const first = !(await commerce_1.Address.exists({ buyerId: req.user.id }));
    if (b.isDefault || first)
        await commerce_1.Address.updateMany({ buyerId: req.user.id }, { isDefault: false });
    res.status(201).json(await commerce_1.Address.create({ ...b, buyerId: req.user.id, isDefault: b.isDefault || first }));
}));
r.put('/me/addresses/:id', (0, errors_1.wrap)(async (req, res) => {
    const b = (0, errors_1.parse)(addressSchema, req.body);
    if (b.isDefault)
        await commerce_1.Address.updateMany({ buyerId: req.user.id }, { isDefault: false });
    const a = await commerce_1.Address.findOneAndUpdate({ _id: (0, errors_1.parse)(oid, req.params.id), buyerId: req.user.id }, b, { new: true });
    if (!a)
        throw (0, errors_1.notFound)();
    res.json(a);
}));
r.delete('/me/addresses/:id', (0, errors_1.wrap)(async (req, res) => { await commerce_1.Address.deleteOne({ _id: (0, errors_1.parse)(oid, req.params.id), buyerId: req.user.id }); res.json({ ok: true }); }));
// ---------------- Wishlist ----------------
r.get('/wishlist', (0, errors_1.wrap)(async (req, res) => {
    const w = await commerce_1.Wishlist.findOne({ userId: req.user.id }).lean();
    const items = await catalog_1.Product.find({ _id: { $in: w?.productIds ?? [] } }).select('title slug media approvalStatus').lean();
    res.json({ items: items.map((p) => ({ id: String(p._id), title: p.title, slug: p.slug, image: p.media?.[0]?.url, unavailable: p.approvalStatus !== 'approved' })) });
}));
r.post('/wishlist/:productId', (0, errors_1.wrap)(async (req, res) => { await commerce_1.Wishlist.updateOne({ userId: req.user.id }, { $addToSet: { productIds: (0, errors_1.parse)(oid, req.params.productId) } }, { upsert: true }); res.json({ ok: true }); }));
r.delete('/wishlist/:productId', (0, errors_1.wrap)(async (req, res) => { await commerce_1.Wishlist.updateOne({ userId: req.user.id }, { $pull: { productIds: (0, errors_1.parse)(oid, req.params.productId) } }); res.json({ ok: true }); }));
// ---------------- Cart (server authoritative) ----------------
async function cartView(userId) {
    const cart = await commerce_1.Cart.findOne({ userId }).lean();
    const { lines, problems } = await (0, order_service_1.buildLines)(userId, (cart?.items ?? []).map((i) => ({ listingId: String(i.listingId), qty: i.qty ?? 1 })));
    const totals = await (0, order_service_1.computeTotals)(lines);
    const groups = new Map();
    for (const l of lines) {
        const k = String(l.seller._id);
        const g = groups.get(k) ?? { seller: { id: k, shopName: l.seller.shopName }, items: [], dispatchDays: 0 };
        g.items.push({ listingId: String(l.listing._id), productId: String(l.product._id), slug: l.product.slug, title: l.product.title, variant: l.variant?.name, image: l.product.media?.[0]?.url, qty: l.qty, price: l.unit, mrp: l.listing.mrp, lineTotal: l.total, stock: l.listing.availableQty - l.listing.reservedQty, matchLevel: l.matchLevel ?? null });
        g.dispatchDays = Math.max(g.dispatchDays, l.listing.dispatchDays);
        groups.set(k, g);
    }
    const hasNotRecommended = lines.some((l) => l.matchLevel === 'not_recommended');
    return { groups: [...groups.values()], problems, subtotal: totals.subtotal, shipping: totals.shipping, total: totals.total, hasNotRecommended, itemCount: lines.reduce((s, l) => s + l.qty, 0) };
}
r.get('/cart', (0, errors_1.wrap)(async (req, res) => { res.json(await cartView(req.user.id)); }));
r.post('/cart/items', (0, errors_1.wrap)(async (req, res) => {
    const { listingId, qty } = (0, errors_1.parse)(zod_1.z.object({ listingId: oid, qty: zod_1.z.number().int().min(1).max(10).default(1) }), req.body);
    const l = await catalog_1.Listing.findOne({ _id: listingId, status: 'approved' }).lean();
    if (!l)
        throw (0, errors_1.notFound)('This item is not available');
    const cart = (await commerce_1.Cart.findOne({ userId: req.user.id })) ?? new commerce_1.Cart({ userId: req.user.id, items: [] });
    const ex = cart.items.find((i) => String(i.listingId) === listingId);
    const next = Math.min(10, (ex?.qty ?? 0) + qty);
    if (next > l.availableQty - l.reservedQty)
        throw (0, errors_1.conflict)(`Only ${Math.max(0, l.availableQty - l.reservedQty)} available`);
    if (ex)
        ex.qty = next;
    else
        cart.items.push({ listingId: new mongoose_1.Types.ObjectId(listingId), qty: next });
    await cart.save();
    res.json(await cartView(req.user.id));
}));
r.patch('/cart/items/:listingId', (0, errors_1.wrap)(async (req, res) => {
    const { qty } = (0, errors_1.parse)(zod_1.z.object({ qty: zod_1.z.number().int().min(0).max(10) }), req.body);
    const lid = (0, errors_1.parse)(oid, req.params.listingId);
    if (qty === 0)
        await commerce_1.Cart.updateOne({ userId: req.user.id }, { $pull: { items: { listingId: lid } } });
    else
        await commerce_1.Cart.updateOne({ userId: req.user.id, 'items.listingId': lid }, { $set: { 'items.$.qty': qty } });
    res.json(await cartView(req.user.id));
}));
r.post('/cart/merge', (0, errors_1.wrap)(async (req, res) => {
    const { items } = (0, errors_1.parse)(zod_1.z.object({ items: zod_1.z.array(zod_1.z.object({ listingId: oid, qty: zod_1.z.number().int().min(1).max(10) })).max(30) }), req.body);
    const cart = (await commerce_1.Cart.findOne({ userId: req.user.id })) ?? new commerce_1.Cart({ userId: req.user.id, items: [] });
    for (const it of items) {
        if (!(await catalog_1.Listing.exists({ _id: it.listingId, status: 'approved' })))
            continue;
        const ex = cart.items.find((i) => String(i.listingId) === it.listingId);
        if (ex)
            ex.qty = Math.min(10, (ex.qty ?? 0) + it.qty);
        else
            cart.items.push({ listingId: new mongoose_1.Types.ObjectId(it.listingId), qty: it.qty });
    }
    await cart.save();
    res.json(await cartView(req.user.id));
}));
// ---------------- Checkout ----------------
r.post('/checkout/prepare', (0, errors_1.wrap)(async (req, res) => {
    const { couponCode } = (0, errors_1.parse)(zod_1.z.object({ couponCode: zod_1.z.string().max(30).optional() }), req.body ?? {});
    const cart = await commerce_1.Cart.findOne({ userId: req.user.id }).lean();
    const { lines, problems } = await (0, order_service_1.buildLines)(req.user.id, (cart?.items ?? []).map((i) => ({ listingId: String(i.listingId), qty: i.qty ?? 1 })));
    const t = await (0, order_service_1.computeTotals)(lines, couponCode);
    res.json({ problems, subtotal: t.subtotal, shipping: t.shipping, discount: t.discount, total: t.total, couponCode: t.couponCode, notRecommended: lines.filter((l) => l.matchLevel === 'not_recommended').map((l) => l.product.title), paymentMode: env_1.razorpayEnabled ? 'razorpay' : env_1.demoPayments ? 'demo' : 'unavailable' });
}));
const orderLimiter = (0, express_rate_limit_1.default)({ windowMs: 60e3, limit: 10, standardHeaders: true, legacyHeaders: false });
r.post('/orders', orderLimiter, (0, errors_1.wrap)(async (req, res) => {
    const b = (0, errors_1.parse)(zod_1.z.object({ addressId: oid, couponCode: zod_1.z.string().max(30).optional(), acknowledgeNotRecommended: zod_1.z.boolean().optional(), idempotencyKey: zod_1.z.string().min(8).max(80) }), req.body);
    const existing = await commerce_1.Order.findOne({ buyerId: req.user.id, idempotencyKey: b.idempotencyKey });
    if (existing)
        return res.json({ order: existing, payment: existing.razorpayOrderId ? { keyId: env_1.env.RAZORPAY_KEY_ID, razorpayOrderId: existing.razorpayOrderId, amount: (0, payments_1.toPaise)(existing.total ?? 0) } : null, mode: existing.paymentMethod });
    if (!env_1.razorpayEnabled && !env_1.demoPayments)
        throw new errors_1.AppError(503, 'PAYMENTS_UNAVAILABLE', 'Online payments are not available right now');
    const address = await commerce_1.Address.findOne({ _id: b.addressId, buyerId: req.user.id }).lean();
    if (!address)
        throw (0, errors_1.notFound)('Choose a delivery address');
    const cart = await commerce_1.Cart.findOne({ userId: req.user.id }).lean();
    if (!cart?.items.length)
        throw (0, errors_1.badRequest)('Your cart is empty');
    const { lines, problems } = await (0, order_service_1.buildLines)(req.user.id, cart.items.map((i) => ({ listingId: String(i.listingId), qty: i.qty ?? 1 })));
    if (problems.length)
        throw new errors_1.AppError(409, 'CART_CHANGED', problems[0]);
    if (lines.some((l) => l.matchLevel === 'not_recommended') && !b.acknowledgeNotRecommended)
        throw new errors_1.AppError(409, 'MATCH_ACK_REQUIRED', 'One or more items are marked Not recommended for your profile. Please review and confirm to continue.');
    const totals = await (0, order_service_1.computeTotals)(lines, b.couponCode);
    await (0, order_service_1.reserveStock)(lines);
    try {
        const { _id, buyerId, createdAt, updatedAt, __v, ...snap } = address;
        void _id;
        void buyerId;
        void createdAt;
        void updatedAt;
        void __v;
        const mode = env_1.razorpayEnabled ? 'razorpay' : 'demo';
        const order = await (0, order_service_1.createOrderWithSubOrders)(req.user.id, lines, totals, snap, { idempotencyKey: b.idempotencyKey, method: mode });
        let payment = null;
        if (mode === 'razorpay') {
            const rp = await (0, payments_1.razorpay)().orders.create({ amount: (0, payments_1.toPaise)(totals.total), currency: 'INR', receipt: order.orderNumber, notes: { orderId: String(order._id) } });
            order.razorpayOrderId = rp.id;
            order.paymentStatus = 'pending';
            await order.save();
            payment = { keyId: env_1.env.RAZORPAY_KEY_ID, razorpayOrderId: rp.id, amount: rp.amount, currency: 'INR' };
        }
        res.status(201).json({ order: { id: String(order._id), orderNumber: order.orderNumber, total: order.total }, payment, mode });
    }
    catch (e) {
        // roll back reservations if anything after reserve failed
        for (const l of lines)
            await catalog_1.Listing.updateOne({ _id: l.listing._id, reservedQty: { $gte: l.qty } }, { $inc: { reservedQty: -l.qty } });
        throw e;
    }
}));
r.post('/payments/verify', (0, errors_1.wrap)(async (req, res) => {
    const b = (0, errors_1.parse)(zod_1.z.object({ razorpay_order_id: zod_1.z.string(), razorpay_payment_id: zod_1.z.string(), razorpay_signature: zod_1.z.string() }), req.body);
    const order = await commerce_1.Order.findOne({ razorpayOrderId: b.razorpay_order_id, buyerId: req.user.id });
    if (!order)
        throw (0, errors_1.notFound)('Order not found');
    if (!(0, payments_1.verifyPaymentSignature)(b.razorpay_order_id, b.razorpay_payment_id, b.razorpay_signature))
        throw new errors_1.AppError(400, 'BAD_SIGNATURE', 'Payment could not be verified');
    const done = await (0, order_service_1.finalizePaid)(order._id, b.razorpay_payment_id);
    res.json({ ok: true, orderId: String(done._id), orderNumber: done.orderNumber });
}));
/** DEMO mode only: refused in production or when Razorpay keys exist. */
r.post('/payments/demo-confirm', (0, errors_1.wrap)(async (req, res) => {
    if (!env_1.demoPayments)
        throw (0, errors_1.forbidden)('Demo payments are disabled');
    const { orderId } = (0, errors_1.parse)(zod_1.z.object({ orderId: oid }), req.body);
    const o = await commerce_1.Order.findOne({ _id: orderId, buyerId: req.user.id, paymentMethod: 'demo' });
    if (!o)
        throw (0, errors_1.notFound)();
    const done = await (0, order_service_1.finalizePaid)(o._id, `demo_pay_${Date.now()}`);
    res.json({ ok: true, orderId: String(done._id), orderNumber: done.orderNumber, demo: true });
}));
// ---------------- Orders ----------------
r.get('/orders', (0, errors_1.wrap)(async (req, res) => {
    const orders = await commerce_1.Order.find({ buyerId: req.user.id, status: { $ne: 'pending_payment' } }).sort('-createdAt').limit(50).lean();
    const subs = await commerce_1.SubOrder.find({ parentOrderId: { $in: orders.map((o) => o._id) } }).select('parentOrderId items.title items.image status').lean();
    res.json({ items: orders.map((o) => ({ id: String(o._id), orderNumber: o.orderNumber, total: o.total, status: o.status, paymentStatus: o.paymentStatus, createdAt: o.createdAt, preview: subs.filter((s) => String(s.parentOrderId) === String(o._id)).flatMap((s) => s.items.map((i) => ({ title: i.title, image: i.image }))).slice(0, 4) })) });
}));
r.get('/orders/:id', (0, errors_1.wrap)(async (req, res) => {
    const o = await commerce_1.Order.findOne({ _id: (0, errors_1.parse)(oid, req.params.id), buyerId: req.user.id }).lean();
    if (!o)
        throw (0, errors_1.notFound)('Order not found');
    const subs = await commerce_1.SubOrder.find({ parentOrderId: o._id }).populate('sellerId', 'shopName').lean();
    res.json({ order: o, shipments: subs.map((s) => ({ id: String(s._id), seller: s.sellerId?.shopName, status: s.status, shipping: s.shipping, timeline: s.timeline, items: s.items, subtotal: s.subtotal })) });
}));
r.post('/orders/:id/cancel', (0, errors_1.wrap)(async (req, res) => {
    const o = await commerce_1.Order.findOne({ _id: (0, errors_1.parse)(oid, req.params.id), buyerId: req.user.id });
    if (!o)
        throw (0, errors_1.notFound)();
    const subs = await commerce_1.SubOrder.find({ parentOrderId: o._id });
    if (subs.some((s) => !['pending_acceptance', 'accepted', 'packing'].includes(s.status)))
        throw (0, errors_1.conflict)('Some items have already shipped. Please request a return after delivery.');
    if (o.status === 'pending_payment') {
        await (0, order_service_1.releaseUnpaid)(o._id, 'failed');
        return res.json({ ok: true });
    }
    if (o.status === 'cancelled')
        return res.json({ ok: true });
    for (const s of subs) {
        s.status = 'cancelled';
        s.timeline.push({ status: 'cancelled', at: new Date(), note: 'Cancelled by buyer' });
        await s.save();
        await (0, order_service_1.restockSubOrder)(s, 'cancellation');
    }
    await (0, payments_1.refundPayment)(o.razorpayPaymentId ?? undefined, o.total ?? 0, o.paymentMethod ?? 'demo');
    o.status = 'cancelled';
    o.paymentStatus = 'refunded';
    await o.save();
    res.json({ ok: true, message: 'Order cancelled. Your refund has been started.' });
}));
// ---------------- Returns ----------------
r.post('/returns', (0, errors_1.wrap)(async (req, res) => {
    const b = (0, errors_1.parse)(zod_1.z.object({ subOrderId: oid, orderItemId: oid, reason: zod_1.z.enum(['wrong_item', 'damaged_item', 'defective_item', 'missing_item', 'shade_mismatch', 'did_not_suit']), comment: zod_1.z.string().max(1000).optional(), evidence: zod_1.z.array(zod_1.z.string().url()).max(5).optional() }), req.body);
    const sub = await commerce_1.SubOrder.findOne({ _id: b.subOrderId, buyerId: req.user.id });
    if (!sub || sub.status !== 'delivered')
        throw (0, errors_1.badRequest)('Returns can only be requested after delivery');
    const item = sub.items.find((i) => String(i._id) === b.orderItemId);
    if (!item)
        throw (0, errors_1.notFound)('Item not found');
    const days = await (0, settings_1.getSetting)('returnWindowDays');
    if (sub.shipping?.deliveredAt && Date.now() - sub.shipping.deliveredAt.getTime() > days * 864e5)
        throw (0, errors_1.badRequest)(`The ${days}-day return window has ended`);
    if (await commerce_1.ReturnRequest.exists({ subOrderId: sub._id, orderItemId: b.orderItemId }))
        throw (0, errors_1.conflict)('A return was already requested for this item');
    const rr = await commerce_1.ReturnRequest.create({ ...b, buyerId: req.user.id, sellerId: sub.sellerId });
    sub.status = 'return_requested';
    sub.timeline.push({ status: 'return_requested', at: new Date(), note: b.reason });
    await sub.save();
    await (0, order_service_1.recomputeParentStatus)(sub.parentOrderId);
    res.status(201).json(rr);
}));
r.get('/returns', (0, errors_1.wrap)(async (req, res) => { res.json({ items: await commerce_1.ReturnRequest.find({ buyerId: req.user.id }).sort('-createdAt').lean() }); }));
// ---------------- Reviews ----------------
const reviewLimiter = (0, express_rate_limit_1.default)({ windowMs: 3600e3, limit: 10, standardHeaders: true, legacyHeaders: false });
r.post('/products/:id/reviews', reviewLimiter, (0, errors_1.wrap)(async (req, res) => {
    const b = (0, errors_1.parse)(zod_1.z.object({ orderItemId: oid, rating: zod_1.z.number().int().min(1).max(5), title: zod_1.z.string().max(120).optional(), text: zod_1.z.string().max(2000).optional(), includeProfileSnapshot: zod_1.z.boolean().default(false) }), req.body);
    const productId = (0, errors_1.parse)(oid, req.params.id);
    const sub = await commerce_1.SubOrder.findOne({ buyerId: req.user.id, status: 'delivered', 'items._id': b.orderItemId, 'items.productId': productId });
    if (!sub)
        throw (0, errors_1.forbidden)('Only verified buyers can review a delivered product');
    if (await commerce_1.Review.exists({ orderItemId: b.orderItemId }))
        throw (0, errors_1.conflict)('You already reviewed this item');
    let snapshot;
    if (b.includeProfileSnapshot) {
        const p = await skin_1.SkinProfile.findOne({ userId: req.user.id }).lean();
        if (p)
            snapshot = { skinType: p.skinType ?? undefined, undertone: p.undertone ?? undefined, depthGroup: (0, skin_service_1.depthGroup)(p.depth) };
    }
    const rv = await commerce_1.Review.create({ buyerId: req.user.id, productId, orderItemId: b.orderItemId, rating: b.rating, title: b.title, text: b.text, profileSnapshot: snapshot });
    const [agg] = await commerce_1.Review.aggregate([{ $match: { productId: new mongoose_1.Types.ObjectId(productId), moderation: 'approved' } }, { $group: { _id: null, avg: { $avg: '$rating' }, n: { $sum: 1 } } }]);
    await catalog_1.Product.updateOne({ _id: productId }, { ratingAvg: Math.round((agg?.avg ?? 0) * 10) / 10, ratingCount: agg?.n ?? 0 });
    res.status(201).json({ id: String(rv._id) });
}));
r.post('/reviews/:id/report', (0, errors_1.wrap)(async (req, res) => {
    const { reason } = (0, errors_1.parse)(zod_1.z.object({ reason: zod_1.z.string().min(3).max(200) }), req.body);
    await commerce_1.Review.updateOne({ _id: (0, errors_1.parse)(oid, req.params.id) }, { $push: { reports: { by: req.user.id, reason } } });
    res.json({ ok: true });
}));
exports.default = r;
