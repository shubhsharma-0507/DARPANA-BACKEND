"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const mongoose_1 = require("mongoose");
const zod_1 = require("zod");
const catalog_1 = require("../../models/catalog");
const commerce_1 = require("../../models/commerce");
const errors_1 = require("../../utils/errors");
const slug_1 = require("../../utils/slug");
const settings_1 = require("../commerce/settings");
const r = (0, express_1.Router)();
const inStock = { status: 'approved', $expr: { $gt: ['$availableQty', '$reservedQty'] } };
const listQuery = zod_1.z.object({
    q: zod_1.z.string().max(80).optional(), category: zod_1.z.string().max(60).optional(), brand: zod_1.z.string().max(60).optional(),
    minPrice: zod_1.z.coerce.number().min(0).optional(), maxPrice: zod_1.z.coerce.number().min(0).optional(),
    skinType: zod_1.z.enum(['oily', 'dry', 'combination', 'normal']).optional(), concern: zod_1.z.string().max(40).optional(),
    fragranceFree: zod_1.z.enum(['true']).optional(), vegan: zod_1.z.enum(['true']).optional(), crueltyFree: zod_1.z.enum(['true']).optional(),
    depth: zod_1.z.coerce.number().min(1).max(10).optional(), undertone: zod_1.z.enum(['cool', 'neutral', 'warm', 'olive']).optional(),
    sort: zod_1.z.enum(['relevance', 'price_asc', 'price_desc', 'newest', 'popular', 'rating']).default('relevance'),
    page: zod_1.z.coerce.number().min(1).default(1), limit: zod_1.z.coerce.number().min(1).max(48).default(24),
});
r.get('/products', (0, errors_1.wrap)(async (req, res) => {
    const q = (0, errors_1.parse)(listQuery, req.query);
    const pf = { approvalStatus: 'approved' };
    if (q.q)
        pf.$or = [{ title: new RegExp((0, slug_1.escapeRegex)(q.q), 'i') }, { shortDescription: new RegExp((0, slug_1.escapeRegex)(q.q), 'i') }];
    if (q.skinType)
        pf.skinTypes = { $in: [q.skinType, 'all'] };
    if (q.concern)
        pf.concerns = q.concern;
    if (q.fragranceFree)
        pf.fragranceFree = true;
    if (q.vegan)
        pf.vegan = true;
    if (q.crueltyFree)
        pf.crueltyFree = true;
    if (q.category) {
        const c = await catalog_1.Category.findOne({ slug: q.category });
        pf.categoryId = { $in: c ? [c._id, ...(await catalog_1.Category.find({ parentId: c._id }).distinct('_id'))] : [] };
    }
    if (q.brand) {
        const b = await catalog_1.Brand.findOne({ slug: q.brand });
        pf.brandId = b ? b._id : null;
    }
    if (q.q) {
        const bs = await catalog_1.Brand.find({ name: new RegExp((0, slug_1.escapeRegex)(q.q), 'i') }).distinct('_id');
        if (bs.length)
            pf.$or = [...pf.$or, { brandId: { $in: bs } }];
    }
    const productIds = await catalog_1.Product.find(pf).distinct('_id');
    let variantFilter = null;
    if (q.depth || q.undertone) {
        const vf = { productId: { $in: productIds } };
        if (q.depth)
            vf.depth = { $gte: q.depth - 1, $lte: q.depth + 1 };
        if (q.undertone)
            vf.undertone = q.undertone;
        variantFilter = await catalog_1.Variant.find(vf).distinct('_id');
    }
    const lm = { ...inStock, productId: { $in: productIds } };
    if (variantFilter)
        lm.variantId = { $in: variantFilter };
    const priceMatch = {};
    if (q.minPrice != null)
        priceMatch.$gte = q.minPrice;
    if (q.maxPrice != null)
        priceMatch.$lte = q.maxPrice;
    if (Object.keys(priceMatch).length)
        lm.price = priceMatch;
    const sortStage = q.sort === 'price_asc' ? { minPrice: 1 } : q.sort === 'price_desc' ? { minPrice: -1 } :
        q.sort === 'newest' ? { 'p.createdAt': -1 } : q.sort === 'rating' ? { 'p.ratingAvg': -1 } : { 'p.popularity': -1, 'p.createdAt': -1 };
    const [agg] = await catalog_1.Listing.aggregate([
        { $match: lm },
        { $group: { _id: '$productId', minPrice: { $min: '$price' }, minMrp: { $min: '$mrp' }, offers: { $sum: 1 }, minDispatch: { $min: '$dispatchDays' } } },
        { $lookup: { from: 'products', localField: '_id', foreignField: '_id', as: 'p' } }, { $unwind: '$p' },
        { $lookup: { from: 'brands', localField: 'p.brandId', foreignField: '_id', as: 'b' } }, { $unwind: '$b' },
        { $sort: sortStage },
        { $facet: { items: [{ $skip: (q.page - 1) * q.limit }, { $limit: q.limit }], total: [{ $count: 'n' }] } },
    ]);
    const items = agg.items.map((x) => ({
        id: String(x._id), slug: x.p.slug, title: x.p.title, brand: { name: x.b.name, slug: x.b.slug },
        image: x.p.media?.[0]?.url ?? null, alt: x.p.media?.[0]?.alt ?? x.p.title,
        price: x.minPrice, mrp: x.minMrp, discountPercent: x.minMrp > x.minPrice ? Math.round((1 - x.minPrice / x.minMrp) * 100) : 0,
        rating: x.p.ratingAvg, ratingCount: x.p.ratingCount, offers: x.offers, dispatchDays: x.minDispatch,
        fragranceFree: x.p.fragranceFree, vegan: x.p.vegan, crueltyFree: x.p.crueltyFree,
    }));
    res.json({ items, total: agg.total[0]?.n ?? 0, page: q.page, limit: q.limit });
}));
r.get('/products/:slug', (0, errors_1.wrap)(async (req, res) => {
    const p = await catalog_1.Product.findOne({ slug: req.params.slug, approvalStatus: 'approved' }).lean();
    if (!p)
        throw (0, errors_1.notFound)('Product not found');
    const [brand, category, variants, listings] = await Promise.all([
        catalog_1.Brand.findById(p.brandId).lean(), catalog_1.Category.findById(p.categoryId).lean(), catalog_1.Variant.find({ productId: p._id }).lean(),
        catalog_1.Listing.aggregate([{ $match: { ...inStock, productId: p._id } },
            { $lookup: { from: 'sellerprofiles', localField: 'sellerId', foreignField: '_id', as: 's' } }, { $unwind: '$s' }]),
    ]);
    const verifiedClaims = (p.claims ?? []).filter((c) => c.verified).map((c) => c.text);
    const { createdBySeller: _c, reviewNote: _r, ...safe } = p;
    res.json({
        product: { ...safe, claims: verifiedClaims, id: String(p._id) }, brand, category,
        variants: variants.map((v) => ({ ...v, id: String(v._id), swatchHex: v.swatchVerified ? v.swatchHex : undefined, unverifiedShade: v.kind === 'shade' && !v.swatchVerified })),
        offers: listings.map((l) => ({
            listingId: String(l._id), variantId: String(l.variantId), price: l.price, mrp: l.mrp, stock: l.availableQty - l.reservedQty,
            dispatchDays: l.dispatchDays, seller: { id: String(l.s._id), shopName: l.s.shopName, verified: l.s.status === 'approved' },
        })).sort((a, b) => a.price - b.price),
    });
}));
r.get('/site-config', (0, errors_1.wrap)(async (_req, res) => {
    const [ship, coupons] = await Promise.all([(0, settings_1.getSetting)('shipping'), (0, settings_1.getSetting)('coupons')]);
    const offers = coupons.filter((c) => c.active).map((c) => ({ code: c.code, percent: c.percent, minSubtotal: c.minSubtotal }));
    res.json({ freeShippingAbove: ship.freeAbove, flatShipping: ship.flatPerSeller, offers });
}));
r.get('/brands', (0, errors_1.wrap)(async (_req, res) => { res.json({ items: await catalog_1.Brand.find({ status: 'active' }).sort('name').lean() }); }));
r.get('/categories', (0, errors_1.wrap)(async (_req, res) => { res.json({ items: await catalog_1.Category.find({ status: 'active' }).sort('sort').lean() }); }));
r.get('/search/suggest', (0, errors_1.wrap)(async (req, res) => {
    const { q } = (0, errors_1.parse)(zod_1.z.object({ q: zod_1.z.string().min(1).max(60) }), req.query);
    const rx = new RegExp('^' + (0, slug_1.escapeRegex)(q), 'i');
    const [products, brands] = await Promise.all([
        catalog_1.Product.find({ approvalStatus: 'approved', title: new RegExp((0, slug_1.escapeRegex)(q), 'i') }).limit(6).select('title slug').lean(),
        catalog_1.Brand.find({ name: rx }).limit(3).select('name slug').lean(),
    ]);
    res.json({ products, brands });
}));
r.get('/products/:id/reviews', (0, errors_1.wrap)(async (req, res) => {
    const q = (0, errors_1.parse)(zod_1.z.object({ skinType: zod_1.z.string().optional(), undertone: zod_1.z.string().optional(), depthGroup: zod_1.z.string().optional(), page: zod_1.z.coerce.number().min(1).default(1) }), req.query);
    if (!mongoose_1.Types.ObjectId.isValid(String(req.params.id)))
        throw (0, errors_1.notFound)();
    const f = { productId: req.params.id, moderation: 'approved' };
    if (q.skinType)
        f['profileSnapshot.skinType'] = q.skinType;
    if (q.undertone)
        f['profileSnapshot.undertone'] = q.undertone;
    if (q.depthGroup)
        f['profileSnapshot.depthGroup'] = q.depthGroup;
    const [items, count] = await Promise.all([
        commerce_1.Review.find(f).sort('-createdAt').skip((q.page - 1) * 10).limit(10).select('rating title text profileSnapshot createdAt photos').lean(),
        commerce_1.Review.countDocuments(f),
    ]);
    res.json({ items: items.map((x) => ({ ...x, verifiedPurchase: true })), count, twinFilterActive: !!(q.skinType || q.undertone || q.depthGroup), limitedEvidence: count < 5 });
}));
exports.default = r;
