"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.depthGroup = void 0;
exports.loadMatchProfile = loadMatchProfile;
exports.twinSignal = twinSignal;
exports.matchForUser = matchForUser;
const catalog_1 = require("../../models/catalog");
const commerce_1 = require("../../models/commerce");
const skin_1 = require("../../models/skin");
const crypto_1 = require("../../utils/crypto");
const engine_1 = require("../matching/engine");
const depthGroup = (d) => (d == null ? undefined : d <= 3 ? 'fair' : d <= 6 ? 'medium' : 'deep');
exports.depthGroup = depthGroup;
async function loadMatchProfile(userId) {
    const doc = await skin_1.SkinProfile.findOne({ userId }).lean();
    if (!doc)
        return { profile: null, doc: null };
    let sensitive = {};
    if (doc.sensitiveEnc && doc.consent?.sensitiveAcceptedAt && !doc.consent?.withdrawnAt) {
        try {
            sensitive = JSON.parse((0, crypto_1.decryptField)(doc.sensitiveEnc));
        }
        catch {
            sensitive = {};
        }
    }
    const shelfProducts = doc.shelf?.length ? await catalog_1.Product.find({ _id: { $in: doc.shelf.map((s) => s.productId) } }).select('ingredients').lean() : [];
    return {
        doc,
        profile: {
            skinType: doc.skinType ?? undefined, concerns: doc.concerns ?? [], sensitivity: doc.sensitivity ?? undefined,
            climate: doc.climate ?? undefined, ageBand: doc.ageBand ?? undefined,
            preferences: doc.preferences ? { fragranceFree: doc.preferences.fragranceFree ?? undefined, vegan: doc.preferences.vegan ?? undefined, crueltyFree: doc.preferences.crueltyFree ?? undefined } : undefined,
            allergies: sensitive.allergies ?? [], conditions: sensitive.conditions ?? [], pregnant: sensitive.pregnant ?? null, treatments: sensitive.treatments ?? [],
            shelfIngredients: shelfProducts.map((p) => p.ingredients),
        },
    };
}
async function twinSignal(productId, doc) {
    if (!doc)
        return undefined;
    const filter = { productId, moderation: 'approved' };
    if (doc.skinType && doc.skinType !== 'not_sure')
        filter['profileSnapshot.skinType'] = doc.skinType;
    if (doc.undertone)
        filter['profileSnapshot.undertone'] = doc.undertone;
    const g = (0, exports.depthGroup)(doc.depth);
    if (g)
        filter['profileSnapshot.depthGroup'] = g;
    const [a] = await commerce_1.Review.aggregate([{ $match: filter }, { $group: { _id: null, count: { $sum: 1 }, avg: { $avg: '$rating' } } }]);
    return a ? { count: a.count, avgRating: a.avg } : { count: 0, avgRating: 0 };
}
async function matchForUser(userId, productId, persist = true) {
    const [{ profile, doc }, product, kb] = await Promise.all([
        loadMatchProfile(userId), catalog_1.Product.findById(productId).lean(), catalog_1.Ingredient.find().lean(),
    ]);
    if (!profile || !product)
        return null;
    const out = (0, engine_1.computeMatch)(profile, {
        ingredients: product.ingredients, ingredientsVerified: product.ingredientsVerified, skinTypes: product.skinTypes, concerns: product.concerns,
        fragranceFree: product.fragranceFree, vegan: product.vegan, crueltyFree: product.crueltyFree,
    }, kb.map((k) => ({ canonicalName: k.canonicalName, aliases: k.aliases, flags: k.flags })), await twinSignal(productId, doc));
    if (persist)
        await skin_1.MatchResult.findOneAndUpdate({ userId, productId }, { ...out, userId, productId, generatedAt: new Date(out.generatedAt) }, { upsert: true });
    return out;
}
