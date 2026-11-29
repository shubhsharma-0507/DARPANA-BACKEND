"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.orderNumber = void 0;
exports.buildLines = buildLines;
exports.computeTotals = computeTotals;
exports.reserveStock = reserveStock;
exports.createOrderWithSubOrders = createOrderWithSubOrders;
exports.finalizePaid = finalizePaid;
exports.releaseUnpaid = releaseUnpaid;
exports.restockSubOrder = restockSubOrder;
exports.recomputeParentStatus = recomputeParentStatus;
const crypto_1 = __importDefault(require("crypto"));
const catalog_1 = require("../../models/catalog");
const commerce_1 = require("../../models/commerce");
const user_1 = require("../../models/user");
const errors_1 = require("../../utils/errors");
const skin_service_1 = require("../skin/skin.service");
const settings_1 = require("./settings");
/** Re-reads everything from the DB. NEVER trusts browser-sent price/stock/totals. */
async function buildLines(userId, items) {
    const problems = [];
    const lines = [];
    for (const it of items) {
        const listing = await catalog_1.Listing.findById(it.listingId).lean();
        if (!listing) {
            problems.push('An item in your cart is no longer available.');
            continue;
        }
        const [product, variant, seller] = await Promise.all([catalog_1.Product.findById(listing.productId).lean(), catalog_1.Variant.findById(listing.variantId).lean(), user_1.SellerProfile.findById(listing.sellerId).lean()]);
        const title = product?.title ?? 'Item';
        if (!product || product.approvalStatus !== 'approved' || listing.status !== 'approved' || seller?.status !== 'approved') {
            problems.push(`${title} is no longer available.`);
            continue;
        }
        const free = listing.availableQty - listing.reservedQty;
        if (free < it.qty) {
            problems.push(free <= 0 ? `${title} is out of stock.` : `Only ${free} left of ${title}.`);
            continue;
        }
        const m = await (0, skin_service_1.matchForUser)(userId, String(product._id), false).catch(() => null);
        lines.push({ listing, product, variant, seller, qty: it.qty, unit: listing.price, total: listing.price * it.qty, matchLevel: m?.level });
    }
    return { lines, problems };
}
async function computeTotals(lines, couponCode) {
    const ship = await (0, settings_1.getSetting)('shipping');
    const bySeller = new Map();
    for (const l of lines)
        bySeller.set(String(l.seller._id), (bySeller.get(String(l.seller._id)) ?? 0) + l.total);
    const shipping = [...bySeller.values()].reduce((s, sub) => s + (sub >= ship.freeAbove ? 0 : ship.flatPerSeller), 0);
    const subtotal = lines.reduce((s, l) => s + l.total, 0);
    let discount = 0;
    let applied;
    if (couponCode) {
        const c = (await (0, settings_1.getSetting)('coupons')).find((x) => x.active && x.code === couponCode.toUpperCase());
        if (!c)
            throw new errors_1.AppError(422, 'COUPON_INVALID', 'This coupon code is not valid');
        if (subtotal < c.minSubtotal)
            throw new errors_1.AppError(422, 'COUPON_MIN', `Add items worth ₹${c.minSubtotal - subtotal} more to use this coupon`);
        discount = Math.round(subtotal * c.percent) / 100;
        applied = c.code;
    }
    return { subtotal, shipping, discount, total: Math.max(0, subtotal + shipping - discount), couponCode: applied, bySeller };
}
async function reserveStock(lines) {
    const done = [];
    for (const l of lines) {
        const r = await catalog_1.Listing.updateOne({ _id: l.listing._id, status: 'approved', $expr: { $gte: [{ $subtract: ['$availableQty', '$reservedQty'] }, l.qty] } }, { $inc: { reservedQty: l.qty } });
        if (r.modifiedCount !== 1) {
            await releaseLines(done);
            throw new errors_1.AppError(409, 'STOCK_CHANGED', `${l.product.title} just went out of stock. Please review your cart.`);
        }
        done.push(l);
    }
}
const releaseLines = async (lines) => { for (const l of lines)
    await catalog_1.Listing.updateOne({ _id: l.listing._id, reservedQty: { $gte: l.qty } }, { $inc: { reservedQty: -l.qty } }); };
const orderNumber = () => 'DP' + Date.now().toString(36).toUpperCase() + crypto_1.default.randomBytes(2).toString('hex').toUpperCase();
exports.orderNumber = orderNumber;
async function createOrderWithSubOrders(userId, lines, totals, address, extra) {
    const order = await commerce_1.Order.create({
        orderNumber: (0, exports.orderNumber)(), buyerId: userId, address, subtotal: totals.subtotal, shipping: totals.shipping, discount: totals.discount, total: totals.total,
        couponCode: totals.couponCode, paymentMethod: extra.method, paymentStatus: 'created', status: 'pending_payment',
        idempotencyKey: extra.idempotencyKey, reservationExpiresAt: new Date(Date.now() + 15 * 60e3),
    });
    const commissionDefault = await (0, settings_1.getSetting)('commissionPercent');
    const groups = new Map();
    for (const l of lines)
        groups.set(String(l.seller._id), [...(groups.get(String(l.seller._id)) ?? []), l]);
    for (const [sellerId, ls] of groups) {
        const subtotal = ls.reduce((s, l) => s + l.total, 0);
        const pct = ls[0].seller.commissionOverridePercent ?? commissionDefault;
        const commission = Math.round(subtotal * pct) / 100;
        await commerce_1.SubOrder.create({
            parentOrderId: order._id, buyerId: userId, sellerId, subtotal, commissionPercent: pct, commission, sellerPayable: subtotal - commission,
            items: ls.map((l) => ({ listingId: l.listing._id, productId: l.product._id, variantId: l.variant._id, title: l.product.title, variantName: l.variant.name, image: l.product.media?.[0]?.url, sku: l.listing.sku, qty: l.qty, unitPrice: l.unit, lineTotal: l.total, matchLevel: l.matchLevel })),
            timeline: [{ status: 'pending_acceptance', at: new Date() }],
        });
    }
    return order;
}
/** Idempotent: safe to call from verify endpoint AND webhook. Converts reservation -> sold. */
async function finalizePaid(orderId, paymentId) {
    const claimed = await commerce_1.Order.findOneAndUpdate({ _id: orderId, paymentStatus: { $ne: 'captured' }, status: 'pending_payment' }, { $set: { paymentStatus: 'captured', status: 'confirmed', razorpayPaymentId: paymentId }, $unset: { reservationExpiresAt: 1 } }, { new: true });
    if (!claimed)
        return commerce_1.Order.findById(orderId); // already processed
    const subs = await commerce_1.SubOrder.find({ parentOrderId: orderId });
    for (const s of subs)
        for (const i of s.items) {
            await catalog_1.Listing.updateOne({ _id: i.listingId }, { $inc: { availableQty: -(i.qty ?? 0), reservedQty: -(i.qty ?? 0) } });
            await catalog_1.StockMovement.create({ listingId: i.listingId, delta: -(i.qty ?? 0), reason: 'sale', orderRef: claimed.orderNumber });
        }
    await commerce_1.Cart.updateOne({ userId: claimed.buyerId }, { $set: { items: [] } });
    return claimed;
}
async function releaseUnpaid(orderId, why) {
    const o = await commerce_1.Order.findOneAndUpdate({ _id: orderId, status: 'pending_payment' }, { $set: { status: 'cancelled', paymentStatus: 'failed' }, $unset: { reservationExpiresAt: 1 } });
    if (!o)
        return;
    const subs = await commerce_1.SubOrder.find({ parentOrderId: orderId });
    for (const s of subs) {
        await releaseLines(s.items.map((i) => ({ listing: { _id: i.listingId }, qty: i.qty ?? 0 })));
        s.status = 'cancelled';
        s.timeline.push({ status: `cancelled_${why}`, at: new Date(), note: why });
        await s.save();
    }
}
async function restockSubOrder(sub, reason) {
    for (const i of sub.items) {
        await catalog_1.Listing.updateOne({ _id: i.listingId }, { $inc: { availableQty: i.qty ?? 0 } });
        await catalog_1.StockMovement.create({ listingId: i.listingId, delta: i.qty, reason, orderRef: String(sub.parentOrderId) });
    }
}
async function recomputeParentStatus(orderId) {
    const subs = await commerce_1.SubOrder.find({ parentOrderId: orderId }).lean();
    const st = subs.map((s) => s.status);
    const all = (x) => st.every((s) => x.includes(s));
    let status = null;
    if (all(['cancelled', 'rejected']))
        status = 'cancelled';
    else if (all(['delivered', 'cancelled', 'rejected', 'returned']))
        status = st.includes('delivered') ? 'delivered' : 'closed';
    else if (st.some((s) => s === 'return_requested'))
        status = 'return_requested';
    else if (st.some((s) => s === 'cancelled' || s === 'rejected'))
        status = 'partially_cancelled';
    else if (all(['shipped', 'delivered']))
        status = 'shipped';
    else if (st.some((s) => s === 'shipped' || s === 'delivered'))
        status = 'partially_shipped';
    else if (st.some((s) => ['accepted', 'packing', 'ready_to_ship'].includes(s)))
        status = 'processing';
    else
        status = 'confirmed';
    await commerce_1.Order.updateOne({ _id: orderId, status: { $ne: 'pending_payment' } }, { status });
}
