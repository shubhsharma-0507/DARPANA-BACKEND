"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ingredientGuide = void 0;
const express_1 = require("express");
const zod_1 = require("zod");
const catalog_1 = require("../../models/catalog");
const skin_1 = require("../../models/skin");
const auth_1 = require("../../middleware/auth");
const crypto_1 = require("../../utils/crypto");
const errors_1 = require("../../utils/errors");
const skin_service_1 = require("./skin.service");
const shade_1 = require("../matching/shade");
const engine_1 = require("../matching/engine");
const r = (0, express_1.Router)();
const CONSENT_VERSION = '2026-11-v1';
r.use(auth_1.authenticate, (0, auth_1.requireRole)('BUYER'));
const profileSchema = zod_1.z.object({
    skinType: zod_1.z.enum(['oily', 'dry', 'combination', 'normal', 'not_sure']).optional(),
    concerns: zod_1.z.array(zod_1.z.enum(['acne', 'pigmentation', 'dryness', 'redness', 'dullness', 'ageing', 'pores'])).max(7).optional(),
    sensitivity: zod_1.z.enum(['none', 'mild', 'high']).optional(),
    ageBand: zod_1.z.enum(['18-24', '25-34', '35-44', '45+']).optional(),
    climate: zod_1.z.enum(['hot_humid', 'hot_dry', 'temperate', 'cold']).optional(),
    preferences: zod_1.z.object({ fragranceFree: zod_1.z.boolean().optional(), vegan: zod_1.z.boolean().optional(), crueltyFree: zod_1.z.boolean().optional(), budgetMax: zod_1.z.number().min(0).optional() }).optional(),
    undertone: zod_1.z.enum(['cool', 'neutral', 'warm', 'olive']).optional(), depth: zod_1.z.number().min(1).max(10).optional(),
    consentAccepted: zod_1.z.literal(true, { errorMap: () => ({ message: 'Please accept the profile consent to save' }) }),
    sensitive: zod_1.z.object({
        consentAccepted: zod_1.z.literal(true),
        allergies: zod_1.z.array(zod_1.z.string().max(60)).max(30).optional(),
        pastReactions: zod_1.z.string().max(500).optional(),
        conditions: zod_1.z.array(zod_1.z.enum(['eczema', 'rosacea', 'psoriasis', 'active_acne', 'none', 'prefer_not_to_say'])).optional(),
        pregnant: zod_1.z.boolean().nullable().optional(),
        treatments: zod_1.z.array(zod_1.z.string().max(80)).max(10).optional(),
    }).optional(),
}).strict();
r.get('/skin-profile', (0, errors_1.wrap)(async (req, res) => {
    const { profile, doc } = await (0, skin_service_1.loadMatchProfile)(req.user.id);
    if (!doc)
        return res.json({ exists: false });
    const { sensitiveEnc, shelf, ...visible } = doc;
    let sensitive = null;
    if (sensitiveEnc && !doc.consent?.withdrawnAt) {
        try {
            sensitive = JSON.parse((0, crypto_1.decryptField)(sensitiveEnc));
        }
        catch {
            sensitive = null;
        }
    }
    res.json({ exists: true, profile: visible, sensitive, completion: Math.round((0, engine_1.profileCompleteness)(profile) * 100), shelfCount: shelf?.length ?? 0 });
}));
r.put('/skin-profile', (0, errors_1.wrap)(async (req, res) => {
    const b = (0, errors_1.parse)(profileSchema, req.body);
    const { sensitive, consentAccepted: _c, ...plain } = b;
    const update = { ...plain, 'consent.version': CONSENT_VERSION, 'consent.acceptedAt': new Date() };
    if (sensitive) {
        const { consentAccepted: _s, ...data } = sensitive;
        update.sensitiveEnc = (0, crypto_1.encryptField)(JSON.stringify(data));
        update['consent.sensitiveAcceptedAt'] = new Date();
        update['consent.withdrawnAt'] = null;
    }
    await skin_1.SkinProfile.findOneAndUpdate({ userId: req.user.id }, { $set: update }, { upsert: true, new: true });
    res.json({ ok: true });
}));
r.delete('/skin-profile', (0, errors_1.wrap)(async (req, res) => { await skin_1.SkinProfile.deleteOne({ userId: req.user.id }); res.json({ ok: true }); }));
r.post('/skin-profile/withdraw-sensitive', (0, errors_1.wrap)(async (req, res) => {
    await skin_1.SkinProfile.updateOne({ userId: req.user.id }, { $unset: { sensitiveEnc: 1 }, $set: { 'consent.withdrawnAt': new Date() } });
    res.json({ ok: true });
}));
r.get('/skin-match/products/:productId', (0, errors_1.wrap)(async (req, res) => {
    const out = await (0, skin_service_1.matchForUser)(req.user.id, String(req.params.productId));
    if (!out)
        return res.json({ available: false, message: 'Complete your skin profile to see how this product fits you.' });
    res.json({ available: true, match: out });
}));
r.post('/skin-match/feedback', (0, errors_1.wrap)(async (req, res) => {
    const b = (0, errors_1.parse)(zod_1.z.object({ productId: zod_1.z.string(), kind: zod_1.z.enum(['wrong_too_strict', 'wrong_too_lenient', 'other']), note: zod_1.z.string().max(300).optional() }), req.body);
    await skin_1.MatchFeedback.create({ ...b, userId: req.user.id });
    res.json({ ok: true });
}));
// ---- My Shelf (P1) ----
r.post('/shelf', (0, errors_1.wrap)(async (req, res) => {
    const { productId } = (0, errors_1.parse)(zod_1.z.object({ productId: zod_1.z.string() }), req.body);
    if (!(await catalog_1.Product.exists({ _id: productId, approvalStatus: 'approved' })))
        throw (0, errors_1.notFound)('Product not found');
    await skin_1.SkinProfile.updateOne({ userId: req.user.id }, { $addToSet: { shelf: { productId } } }, { upsert: true });
    res.json({ ok: true });
}));
r.delete('/shelf/:productId', (0, errors_1.wrap)(async (req, res) => {
    await skin_1.SkinProfile.updateOne({ userId: req.user.id }, { $pull: { shelf: { productId: req.params.productId } } });
    res.json({ ok: true });
}));
r.get('/shelf', (0, errors_1.wrap)(async (req, res) => {
    const d = await skin_1.SkinProfile.findOne({ userId: req.user.id }).lean();
    const items = d?.shelf?.length ? await catalog_1.Product.find({ _id: { $in: d.shelf.map((s) => s.productId) } }).select('title slug media').lean() : [];
    res.json({ items });
}));
// ---- Shade finder ----
async function candidates() {
    const vs = await catalog_1.Variant.find({ kind: 'shade' }).populate({ path: 'productId', select: 'title brandId approvalStatus', populate: { path: 'brandId', select: 'name' } }).lean();
    return vs.filter((v) => v.productId?.approvalStatus === 'approved').map((v) => ({
        variantId: String(v._id), productId: String(v.productId._id), brand: v.productId.brandId?.name ?? '', product: v.productId.title,
        name: v.name, depth: v.depth, undertone: v.undertone, swatchVerified: v.swatchVerified, swatchHex: v.swatchVerified ? v.swatchHex : null,
    }));
}
r.post('/shade-finder/quiz', (0, errors_1.wrap)(async (req, res) => {
    const q = (0, errors_1.parse)(zod_1.z.object({ sunReaction: zod_1.z.enum(['burns', 'burns_then_tans', 'tans_easily', 'rarely_burns']), jewellery: zod_1.z.enum(['silver', 'gold', 'both']), veins: zod_1.z.enum(['blue', 'green', 'mixed']), depth: zod_1.z.number().min(1).max(10), save: zod_1.z.boolean().optional() }), req.body);
    const undertone = (0, shade_1.undertoneFromQuiz)(q);
    const suggestions = (0, shade_1.rankShades)({ depth: q.depth, undertone }, await candidates());
    if (q.save)
        await skin_1.SkinProfile.updateOne({ userId: req.user.id }, { $set: { undertone, depth: q.depth } }, { upsert: true });
    res.json({ undertone, depth: q.depth, suggestions, note: 'Colours vary by screen. These are suggestions, not a guarantee.' });
}));
r.post('/shade-finder/reference', (0, errors_1.wrap)(async (req, res) => {
    const { variantId } = (0, errors_1.parse)(zod_1.z.object({ variantId: zod_1.z.string() }), req.body);
    const ref = await catalog_1.Variant.findById(variantId).lean();
    if (!ref?.depth || !ref.undertone)
        throw (0, errors_1.notFound)('That shade has no verified depth/undertone data yet');
    const suggestions = (0, shade_1.rankShades)({ depth: ref.depth, undertone: ref.undertone }, await candidates(), [variantId]);
    await skin_1.SkinProfile.updateOne({ userId: req.user.id }, { $set: { 'currentFoundation.variantId': ref._id, undertone: ref.undertone, depth: ref.depth } }, { upsert: true });
    res.json({ suggestions, note: 'Colours vary by screen. These are suggestions, not a guarantee.' });
}));
// Ingredient guide is public-ish but lives here for convenience
exports.ingredientGuide = (0, express_1.Router)();
exports.ingredientGuide.get('/ingredients/:name', (0, errors_1.wrap)(async (req, res) => {
    const n = String(req.params.name).toLowerCase();
    const i = await catalog_1.Ingredient.findOne({ $or: [{ canonicalName: n }, { aliases: n }], verified: true }).select('canonicalName function explanation flags').lean();
    if (!i)
        throw (0, errors_1.notFound)('We do not have a verified explanation for this ingredient yet');
    res.json(i);
}));
exports.default = r;
