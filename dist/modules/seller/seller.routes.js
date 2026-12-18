"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const mongoose_1 = require("mongoose");
const zod_1 = require("zod");
const auth_1 = require("../../middleware/auth");
const catalog_1 = require("../../models/catalog");
const commerce_1 = require("../../models/commerce");
const user_1 = require("../../models/user");
const errors_1 = require("../../utils/errors");
const slug_1 = require("../../utils/slug");
const order_service_1 = require("../commerce/order.service");
const payments_1 = require("../commerce/payments");
const settings_1 = require("../commerce/settings");
const notify_1 = require("../notifications/notify");
const r = (0, express_1.Router)();
r.use(auth_1.authenticate, (0, auth_1.requireRole)('SHOP_OWNER'));
const oid = zod_1.z.string().refine((s) => mongoose_1.Types.ObjectId.isValid(s), 'Invalid id');
// ---------- Onboarding (works before approval) ----------
const applySchema = zod_1.z.object({
    shopName: zod_1.z.string().min(2).max(120), legalName: zod_1.z.string().min(2).max(160), contactEmail: zod_1.z.string().email(), contactPhone: zod_1.z.string().regex(/^[6-9]\d{9}$/, 'Enter a 10-digit mobile number'),
    address: zod_1.z.object({ line1: zod_1.z.string().min(3), city: zod_1.z.string().min(2), state: zod_1.z.string().min(2), pincode: zod_1.z.string().regex(/^[1-9][0-9]{5}$/) }),
    gstin: zod_1.z.string().regex(/^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/, 'Enter a valid GSTIN').optional().or(zod_1.z.literal('')),
    pan: zod_1.z.string().regex(/^[A-Z]{5}[0-9]{4}[A-Z]$/, 'Enter a valid PAN'),
    bank: zod_1.z.object({ holder: zod_1.z.string().min(2), accountLast4: zod_1.z.string().length(4), ifsc: zod_1.z.string().regex(/^[A-Z]{4}0[A-Z0-9]{6}$/, 'Enter a valid IFSC') }),
    kycDocs: zod_1.z.array(zod_1.z.object({ type: zod_1.z.enum(['pan', 'gst', 'address_proof', 'identity', 'cancelled_cheque']), publicId: zod_1.z.string().min(1) })).max(8).default([]),
    brandAuthProof: zod_1.z.array(zod_1.z.object({ brand: zod_1.z.string().min(1), publicId: zod_1.z.string().min(3) })).max(10).optional(),
    description: zod_1.z.string().max(1000).optional(), returnPolicy: zod_1.z.string().max(1500).optional(), shippingPolicy: zod_1.z.string().max(1500).optional(),
}).strict();
r.get('/profile', (0, errors_1.wrap)(async (req, res) => {
    const p = await user_1.SellerProfile.findOne({ userId: req.user.id }).select('-kycDocs.publicId -brandAuthProof.publicId').lean();
    res.json({ profile: p });
}));
r.post('/apply', (0, errors_1.wrap)(async (req, res) => {
    const b = (0, errors_1.parse)(applySchema, req.body);
    const p = await user_1.SellerProfile.findOne({ userId: req.user.id });
    if (!p)
        throw (0, errors_1.notFound)();
    if (['under_review', 'approved'].includes(p.status))
        throw (0, errors_1.conflict)(`Your application is ${p.status.replace('_', ' ')} and can't be edited now`);
    const firstKyc = !p.kycDocs?.length;
    Object.assign(p, { shopName: b.shopName, legalName: b.legalName, contactEmail: b.contactEmail, contactPhone: b.contactPhone, address: b.address, gstin: b.gstin || undefined, pan: b.pan, description: b.description, returnPolicy: b.returnPolicy, shippingPolicy: b.shippingPolicy,
        bankRef: { holder: b.bank.holder, last4: b.bank.accountLast4, ifsc: b.bank.ifsc }, kycDocs: b.kycDocs.map((d) => ({ ...d, uploadedAt: new Date() })), brandAuthProof: b.brandAuthProof ?? [], status: 'submitted', adminComment: undefined });
    p.slug ??= (0, slug_1.slugify)(b.shopName) + '-' + String(p._id).slice(-4);
    await p.save();
    if (firstKyc)
        await (0, notify_1.notifyAdmins)('Seller KYC submitted', `${p.shopName} has submitted KYC details and is ready for review.`, '/admin/sellers');
    res.json({ ok: true, status: p.status });
}));
r.patch('/profile', auth_1.requireApprovedSeller, (0, errors_1.wrap)(async (req, res) => {
    const b = (0, errors_1.parse)(zod_1.z.object({ description: zod_1.z.string().max(1000).optional(), logo: zod_1.z.string().url().optional(), banner: zod_1.z.string().url().optional(), returnPolicy: zod_1.z.string().max(1500).optional(), shippingPolicy: zod_1.z.string().max(1500).optional(), contactPhone: zod_1.z.string().optional() }).strict(), req.body);
    await user_1.SellerProfile.updateOne({ userId: req.user.id }, { $set: b });
    res.json({ ok: true });
}));
// Drafts are allowed while under review (client-configurable); publishing needs approval.
async function mySeller(req) { const s = await user_1.SellerProfile.findOne({ userId: req.user.id }); if (!s)
    throw (0, errors_1.forbidden)(); return s; }
// ---------- Products (create product + variants + listings in one guided form) ----------
const variantSchema = zod_1.z.object({
    name: zod_1.z.string().min(1).max(80), kind: zod_1.z.enum(['shade', 'size']).default('size'),
    depth: zod_1.z.number().int().min(1).max(10).optional(), undertone: zod_1.z.enum(['cool', 'neutral', 'warm', 'olive']).optional(),
    swatchHex: zod_1.z.string().regex(/^#[0-9a-fA-F]{6}$/).optional(), swatchImage: zod_1.z.string().url().optional(), barcode: zod_1.z.string().max(40).optional(),
    sku: zod_1.z.string().min(1).max(40), mrp: zod_1.z.number().positive(), price: zod_1.z.number().positive(), taxPercent: zod_1.z.number().min(0).max(40).default(18),
    stock: zod_1.z.number().int().min(0), lowStockThreshold: zod_1.z.number().int().min(0).default(5), dispatchDays: zod_1.z.number().int().min(0).max(30).default(2), weightGrams: zod_1.z.number().positive().optional(),
}).refine((v) => v.price <= v.mrp, { message: 'Selling price cannot be higher than MRP', path: ['price'] });
const productSchema = zod_1.z.object({
    brandId: oid, categoryId: oid, title: zod_1.z.string().min(3).max(200), productType: zod_1.z.string().max(80).optional(), subcategory: zod_1.z.string().max(80).optional(),
    manufacturer: zod_1.z.string().max(160).optional(), countryOfOrigin: zod_1.z.string().max(80).optional(), barcode: zod_1.z.string().max(40).optional(),
    shortDescription: zod_1.z.string().max(300).optional(), description: zod_1.z.string().max(10000).optional(), benefits: zod_1.z.array(zod_1.z.string().max(200)).max(12).optional(),
    usage: zod_1.z.string().max(2000).optional(), precautions: zod_1.z.string().max(2000).optional(), targetAudience: zod_1.z.string().max(300).optional(),
    ingredients: zod_1.z.array(zod_1.z.string().min(1).max(120)).max(200).default([]), allergens: zod_1.z.array(zod_1.z.string().max(60)).max(30).optional(), fragranceFree: zod_1.z.boolean().optional(),
    skinTypes: zod_1.z.array(zod_1.z.enum(['oily', 'dry', 'combination', 'normal', 'all'])).optional(), concerns: zod_1.z.array(zod_1.z.string().max(40)).max(10).optional(),
    finish: zod_1.z.string().max(60).optional(), coverage: zod_1.z.string().max(60).optional(), texture: zod_1.z.string().max(60).optional(), formulation: zod_1.z.string().max(60).optional(), spf: zod_1.z.number().min(0).max(100).optional(),
    claims: zod_1.z.array(zod_1.z.string().max(160)).max(10).optional(), vegan: zod_1.z.boolean().optional(), crueltyFree: zod_1.z.boolean().optional(),
    regulatory: zod_1.z.object({ licence: zod_1.z.string().max(120).optional(), importer: zod_1.z.string().max(160).optional(), batchNote: zod_1.z.string().max(200).optional() }).optional(),
    media: zod_1.z.array(zod_1.z.object({ publicId: zod_1.z.string(), url: zod_1.z.string().url(), alt: zod_1.z.string().min(3).max(200), kind: zod_1.z.enum(['front', 'back', 'texture', 'in_use', 'other']).default('other') })).max(10).optional(),
    variants: zod_1.z.array(variantSchema).min(1).max(40),
}).strict();
function sanitiseClaims(texts) { return (texts ?? []).map((text) => ({ text, verified: false })); } // only admin can verify
r.post('/products', (0, errors_1.wrap)(async (req, res) => {
    const seller = await mySeller(req);
    const { variants, claims, media, ...p } = (0, errors_1.parse)(productSchema, req.body);
    const [brand, cat] = await Promise.all([catalog_1.Brand.exists({ _id: p.brandId }), catalog_1.Category.exists({ _id: p.categoryId })]);
    if (!brand || !cat)
        throw (0, errors_1.badRequest)('Choose a valid brand and category');
    const skus = new Set(variants.map((v) => v.sku));
    if (skus.size !== variants.length)
        throw (0, errors_1.badRequest)('Each variant needs a unique SKU');
    if (await catalog_1.Listing.exists({ sellerId: seller._id, sku: { $in: [...skus] } }))
        throw (0, errors_1.conflict)('One of these SKUs already exists in your catalogue');
    const product = await catalog_1.Product.create({ ...p, slug: (0, slug_1.slugify)(p.title) + '-' + Math.random().toString(36).slice(2, 6), claims: sanitiseClaims(claims), media: (media ?? []).map((m, i) => ({ ...m, sort: i })), createdBySeller: seller._id, approvalStatus: 'draft', ingredientsVerified: false });
    for (const v of variants) {
        const variant = await catalog_1.Variant.create({ productId: product._id, name: v.name, kind: v.kind, depth: v.depth, undertone: v.undertone, swatchHex: v.swatchHex, swatchImage: v.swatchImage, barcode: v.barcode, swatchVerified: false });
        const l = await catalog_1.Listing.create({ sellerId: seller._id, productId: product._id, variantId: variant._id, sku: v.sku, mrp: v.mrp, price: v.price, taxPercent: v.taxPercent, availableQty: v.stock, lowStockThreshold: v.lowStockThreshold, dispatchDays: v.dispatchDays, weightGrams: v.weightGrams, status: 'draft' });
        if (v.stock)
            await catalog_1.StockMovement.create({ listingId: l._id, delta: v.stock, reason: 'initial_stock', actorId: req.user.id });
    }
    res.status(201).json({ id: String(product._id), slug: product.slug });
}));
async function ownProduct(req, id) {
    const seller = await mySeller(req);
    const p = await catalog_1.Product.findOne({ _id: (0, errors_1.parse)(oid, id), createdBySeller: seller._id }); // ownership check, role alone is not enough
    if (!p)
        throw (0, errors_1.notFound)('Product not found');
    return { seller, p };
}
r.get('/products', (0, errors_1.wrap)(async (req, res) => {
    const seller = await mySeller(req);
    const items = await catalog_1.Product.find({ createdBySeller: seller._id }).sort('-updatedAt').select('title slug approvalStatus reviewNote media updatedAt ingredients').lean();
    res.json({ items: items.map((p) => ({ id: String(p._id), title: p.title, slug: p.slug, status: p.approvalStatus, reviewNote: p.reviewNote, image: p.media?.[0]?.url, incompleteIngredients: !p.ingredients?.length, updatedAt: p.updatedAt })) });
}));
r.get('/products/:id', (0, errors_1.wrap)(async (req, res) => {
    const { seller, p } = await ownProduct(req, String(req.params.id));
    const [variants, listings] = await Promise.all([catalog_1.Variant.find({ productId: p._id }).lean(), catalog_1.Listing.find({ sellerId: seller._id, productId: p._id }).lean()]);
    res.json({ product: p, variants, listings });
}));
r.patch('/products/:id', (0, errors_1.wrap)(async (req, res) => {
    const { p } = await ownProduct(req, String(req.params.id));
    const { claims, media, ...b } = (0, errors_1.parse)(productSchema.omit({ variants: true }).partial(), req.body);
    const same = (a, c) => JSON.stringify(a ?? null) === JSON.stringify(c ?? null);
    const sensitive = (b.ingredients !== undefined && !same(b.ingredients, [...p.ingredients]))
        || (claims !== undefined && !same(claims, p.claims.map((c) => c.text)))
        || (b.regulatory !== undefined && !same(b.regulatory, { licence: p.regulatory?.licence, importer: p.regulatory?.importer, batchNote: p.regulatory?.batchNote }))
        || (b.allergens !== undefined && !same(b.allergens, [...(p.allergens ?? [])]));
    Object.assign(p, b);
    if (claims && !same(claims, p.claims.map((c) => c.text)))
        p.set('claims', sanitiseClaims(claims));
    if (media)
        p.set('media', media.map((m, i) => ({ ...m, sort: i })));
    if (sensitive)
        p.ingredientsVerified = false; // any ingredient/claim edit forces admin re-verification
    if (p.approvalStatus === 'approved' && sensitive)
        p.approvalStatus = 'submitted';
    else if (p.approvalStatus === 'rejected' || p.approvalStatus === 'changes_requested')
        p.approvalStatus = 'draft';
    await p.save();
    res.json({ ok: true, status: p.approvalStatus, sentForReview: sensitive });
}));
r.post('/products/:id/submit', (0, errors_1.wrap)(async (req, res) => {
    const { p } = await ownProduct(req, String(req.params.id));
    if (!['draft', 'changes_requested', 'rejected'].includes(p.approvalStatus))
        throw (0, errors_1.conflict)('This product is already submitted');
    const missing = [];
    if (!p.ingredients?.length)
        missing.push('Full ingredient list (INCI) is required for Skin Match');
    if (!p.description && !p.shortDescription)
        missing.push('Add a description');
    if ((p.media?.length ?? 0) < 1)
        missing.push('Add at least one product image');
    if (missing.length)
        throw new errors_1.AppError(422, 'INCOMPLETE', 'Complete these before submitting', { form: missing });
    p.approvalStatus = 'submitted';
    await p.save();
    await catalog_1.Listing.updateMany({ productId: p._id, sellerId: p.createdBySeller, status: { $in: ['draft', 'rejected'] } }, { status: 'submitted' });
    res.json({ ok: true });
}));
// ---------- Listings / inventory ----------
r.post('/listings', (0, errors_1.wrap)(async (req, res) => {
    const seller = await mySeller(req);
    const b = (0, errors_1.parse)(zod_1.z.object({ productId: oid, variantId: oid, sku: zod_1.z.string().min(1).max(40), mrp: zod_1.z.number().positive(), price: zod_1.z.number().positive(), stock: zod_1.z.number().int().min(0), dispatchDays: zod_1.z.number().int().min(0).max(30).default(2) }).refine((v) => v.price <= v.mrp, { message: 'Selling price cannot be higher than MRP', path: ['price'] }), req.body);
    const v = await catalog_1.Variant.findOne({ _id: b.variantId, productId: b.productId }).lean();
    const prod = await catalog_1.Product.findOne({ _id: b.productId, approvalStatus: 'approved' }).lean();
    if (!v || !prod)
        throw (0, errors_1.notFound)('Product not found');
    const l = await catalog_1.Listing.create({ sellerId: seller._id, productId: b.productId, variantId: b.variantId, sku: b.sku, mrp: b.mrp, price: b.price, availableQty: b.stock, dispatchDays: b.dispatchDays, status: 'submitted' });
    res.status(201).json({ id: String(l._id) });
}));
r.get('/listings', (0, errors_1.wrap)(async (req, res) => {
    const seller = await mySeller(req);
    const items = await catalog_1.Listing.find({ sellerId: seller._id }).populate('productId', 'title').populate('variantId', 'name').sort('-updatedAt').lean();
    res.json({ items: items.map((l) => ({ id: String(l._id), product: l.productId?.title, variant: l.variantId?.name, sku: l.sku, mrp: l.mrp, price: l.price, available: l.availableQty, reserved: l.reservedQty, low: l.availableQty - l.reservedQty <= l.lowStockThreshold, status: l.status })) });
}));
r.patch('/listings/:id', (0, errors_1.wrap)(async (req, res) => {
    const seller = await mySeller(req);
    const b = (0, errors_1.parse)(zod_1.z.object({ price: zod_1.z.number().positive().optional(), mrp: zod_1.z.number().positive().optional(), dispatchDays: zod_1.z.number().int().min(0).max(30).optional(), lowStockThreshold: zod_1.z.number().int().min(0).optional() }).strict(), req.body);
    const l = await catalog_1.Listing.findOne({ _id: (0, errors_1.parse)(oid, req.params.id), sellerId: seller._id });
    if (!l)
        throw (0, errors_1.notFound)();
    const price = b.price ?? l.price, mrp = b.mrp ?? l.mrp;
    if (price > mrp)
        throw (0, errors_1.badRequest)('Selling price cannot be higher than MRP');
    Object.assign(l, b);
    await l.save();
    res.json({ ok: true });
}));
r.post('/listings/:id/stock', (0, errors_1.wrap)(async (req, res) => {
    const seller = await mySeller(req);
    const b = (0, errors_1.parse)(zod_1.z.object({ delta: zod_1.z.number().int().min(-100000).max(100000), reason: zod_1.z.string().min(3).max(120) }), req.body);
    const l = await catalog_1.Listing.findOneAndUpdate({ _id: (0, errors_1.parse)(oid, req.params.id), sellerId: seller._id, availableQty: { $gte: b.delta < 0 ? -b.delta + 0 : 0 } }, { $inc: { availableQty: b.delta } }, { new: true });
    if (!l)
        throw (0, errors_1.conflict)('Stock cannot go below zero');
    if (l.availableQty < l.reservedQty) {
        await catalog_1.Listing.updateOne({ _id: l._id }, { $inc: { availableQty: -b.delta } });
        throw (0, errors_1.conflict)('Stock cannot go below reserved quantity');
    }
    await catalog_1.StockMovement.create({ listingId: l._id, delta: b.delta, reason: b.reason, actorId: req.user.id });
    res.json({ availableQty: l.availableQty });
}));
r.get('/listings/:id/movements', (0, errors_1.wrap)(async (req, res) => {
    const seller = await mySeller(req);
    if (!(await catalog_1.Listing.exists({ _id: (0, errors_1.parse)(oid, req.params.id), sellerId: seller._id })))
        throw (0, errors_1.notFound)();
    res.json({ items: await catalog_1.StockMovement.find({ listingId: req.params.id }).sort('-createdAt').limit(100).lean() });
}));
// ---------- Orders (own sub-orders only) ----------
r.get('/orders', (0, errors_1.wrap)(async (req, res) => {
    const seller = await mySeller(req);
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    const f = { sellerId: seller._id };
    if (status)
        f.status = status;
    // sub-orders of unpaid parents are never visible
    const subs = await commerce_1.SubOrder.find(f).sort('-createdAt').limit(100).populate('parentOrderId', 'orderNumber address paymentStatus createdAt').lean();
    res.json({ items: subs.filter((s) => s.parentOrderId?.paymentStatus === 'captured' || s.parentOrderId?.paymentStatus === 'refunded' || s.parentOrderId?.paymentStatus === 'partially_refunded').map((s) => ({
            id: String(s._id), orderNumber: s.parentOrderId.orderNumber, createdAt: s.createdAt, status: s.status, items: s.items, subtotal: s.subtotal, commission: s.commission, payable: s.sellerPayable, shipping: s.shipping,
            ship_to: { name: s.parentOrderId.address?.fullName, city: s.parentOrderId.address?.city, state: s.parentOrderId.address?.state, pincode: s.parentOrderId.address?.pincode, line1: s.parentOrderId.address?.line1, phone: s.parentOrderId.address?.phone },
        })) });
}));
const NEXT = { pending_acceptance: ['accepted', 'rejected'], accepted: ['packing'], packing: ['ready_to_ship'], ready_to_ship: ['shipped'], shipped: ['delivered'] };
r.post('/orders/:id/status', (0, errors_1.wrap)(async (req, res) => {
    const seller = await mySeller(req);
    const b = (0, errors_1.parse)(zod_1.z.object({ status: zod_1.z.enum(['accepted', 'rejected', 'packing', 'ready_to_ship', 'shipped', 'delivered']), courier: zod_1.z.string().max(60).optional(), trackingId: zod_1.z.string().max(60).optional(), note: zod_1.z.string().max(300).optional() }), req.body);
    const s = await commerce_1.SubOrder.findOne({ _id: (0, errors_1.parse)(oid, req.params.id), sellerId: seller._id });
    if (!s)
        throw (0, errors_1.notFound)();
    if (!NEXT[s.status]?.includes(b.status))
        throw (0, errors_1.conflict)(`Cannot move from ${s.status.replace(/_/g, ' ')} to ${b.status.replace(/_/g, ' ')}`);
    if (b.status === 'shipped' && (!b.courier || !b.trackingId))
        throw (0, errors_1.badRequest)('Add courier and tracking ID to mark as shipped');
    s.status = b.status;
    s.timeline.push({ status: b.status, at: new Date(), note: b.note });
    if (b.status === 'shipped') {
        s.shipping = { ...(s.shipping ?? {}), courier: b.courier, trackingId: b.trackingId, shippedAt: new Date() };
    }
    if (b.status === 'delivered') {
        s.shipping = { ...(s.shipping ?? {}), deliveredAt: new Date() };
    }
    if (b.status === 'rejected') {
        await (0, order_service_1.restockSubOrder)(s, 'seller_rejected');
        const parent = await commerce_1.Order.findById(s.parentOrderId);
        await (0, payments_1.refundPayment)(parent?.razorpayPaymentId ?? undefined, s.subtotal ?? 0, parent?.paymentMethod ?? 'demo');
        if (parent) {
            parent.paymentStatus = 'partially_refunded';
            await parent.save();
        }
    }
    await s.save();
    await (0, order_service_1.recomputeParentStatus)(s.parentOrderId);
    res.json({ ok: true, status: s.status });
}));
// ---------- Returns ----------
r.get('/returns', (0, errors_1.wrap)(async (req, res) => { const s = await mySeller(req); res.json({ items: await commerce_1.ReturnRequest.find({ sellerId: s._id }).sort('-createdAt').lean() }); }));
r.post('/returns/:id/respond', (0, errors_1.wrap)(async (req, res) => {
    const s = await mySeller(req);
    const { comment } = (0, errors_1.parse)(zod_1.z.object({ comment: zod_1.z.string().min(3).max(1000) }), req.body);
    const rr = await commerce_1.ReturnRequest.findOneAndUpdate({ _id: (0, errors_1.parse)(oid, req.params.id), sellerId: s._id }, { sellerResponse: comment, status: 'under_review' }, { new: true });
    if (!rr)
        throw (0, errors_1.notFound)();
    res.json(rr);
}));
// ---------- Dashboard & earnings ----------
r.get('/dashboard', (0, errors_1.wrap)(async (req, res) => {
    const s = await mySeller(req);
    const [byStatus, low, sales] = await Promise.all([
        commerce_1.SubOrder.aggregate([{ $match: { sellerId: s._id } }, { $group: { _id: '$status', n: { $sum: 1 }, amount: { $sum: '$subtotal' } } }]),
        catalog_1.Listing.countDocuments({ sellerId: s._id, status: 'approved', $expr: { $lte: [{ $subtract: ['$availableQty', '$reservedQty'] }, '$lowStockThreshold'] } }),
        commerce_1.SubOrder.aggregate([{ $match: { sellerId: s._id, status: { $in: ['delivered', 'shipped', 'accepted', 'packing', 'ready_to_ship'] } } }, { $group: { _id: null, gross: { $sum: '$subtotal' }, commission: { $sum: '$commission' }, payable: { $sum: '$sellerPayable' } } }]),
    ]);
    const c = (k) => byStatus.find((b) => b._id === k)?.n ?? 0;
    res.json({ status: s.status, orders: byStatus.reduce((a, b) => a + b.n, 0), pendingFulfilment: c('pending_acceptance') + c('accepted') + c('packing') + c('ready_to_ship'), returns: c('return_requested'), lowStock: low, gross: sales[0]?.gross ?? 0, commission: sales[0]?.commission ?? 0, payable: sales[0]?.payable ?? 0 });
}));
r.get('/earnings', (0, errors_1.wrap)(async (req, res) => {
    const s = await mySeller(req);
    const hold = await (0, settings_1.getSetting)('payoutHoldDays');
    const delivered = await commerce_1.SubOrder.find({ sellerId: s._id, status: 'delivered' }).select('parentOrderId subtotal commissionPercent commission sellerPayable shipping.deliveredAt').sort('-updatedAt').limit(200).lean();
    const now = Date.now();
    const rows = delivered.map((d) => ({ id: String(d._id), gross: d.subtotal, commissionPercent: d.commissionPercent, commission: d.commission, payable: d.sellerPayable, eligibleOn: d.shipping?.deliveredAt ? new Date(d.shipping.deliveredAt.getTime() + hold * 864e5) : null }));
    res.json({ holdDays: hold, rows, payableNow: rows.filter((x) => x.eligibleOn && x.eligibleOn.getTime() <= now).reduce((a, b) => a + b.payable, 0), onHold: rows.filter((x) => !x.eligibleOn || x.eligibleOn.getTime() > now).reduce((a, b) => a + b.payable, 0) });
}));
exports.default = r;
