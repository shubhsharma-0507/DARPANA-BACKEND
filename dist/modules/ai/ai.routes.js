"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const express_rate_limit_1 = __importDefault(require("express-rate-limit"));
const zod_1 = require("zod");
const auth_1 = require("../../middleware/auth");
const catalog_1 = require("../../models/catalog");
const errors_1 = require("../../utils/errors");
const provider_1 = require("./provider");
const r = (0, express_1.Router)();
const limiter = (0, express_rate_limit_1.default)({ windowMs: 60e3, limit: 8, standardHeaders: true, legacyHeaders: false, keyGenerator: (req) => req.user?.id ?? req.ip ?? 'anon' });
r.use(auth_1.optionalAuth, limiter);
/** Explain an ingredient using ONLY admin-verified knowledge-base text. */
r.post('/ingredient', (0, errors_1.wrap)(async (req, res) => {
    const { name } = (0, errors_1.parse)(zod_1.z.object({ name: zod_1.z.string().min(2).max(80) }), req.body);
    const n = name.toLowerCase().trim();
    const i = await catalog_1.Ingredient.findOne({ $or: [{ canonicalName: n }, { aliases: n }], verified: true }).lean();
    if (!i)
        throw (0, errors_1.notFound)('We do not have a verified explanation for this ingredient yet');
    const ctx = `Ingredient: ${i.canonicalName}\nFunction: ${i.function ?? 'n/a'}\nNotes: ${i.explanation ?? 'n/a'}`;
    const out = await (0, provider_1.askModel)(provider_1.openRouter, ctx, `Explain "${i.canonicalName}" simply for a shopper.`);
    res.json({ ingredient: i.canonicalName, answer: out.fallback ? (i.explanation ?? out.answer) : out.answer, source: 'Darpana ingredient guide' });
}));
/** Product Q&A grounded in an approved product. No user identity or health data is sent to the model. */
r.post('/product-question', (0, errors_1.wrap)(async (req, res) => {
    const { productId, question } = (0, errors_1.parse)(zod_1.z.object({ productId: zod_1.z.string().length(24), question: zod_1.z.string().min(3).max(300) }), req.body);
    const p = await catalog_1.Product.findOne({ _id: productId, approvalStatus: 'approved' }).lean();
    if (!p)
        throw (0, errors_1.notFound)('Product not found');
    const ctx = [`Title: ${p.title}`, `Description: ${p.shortDescription ?? ''} ${p.description ?? ''}`.slice(0, 1500), `Usage: ${p.usage ?? 'n/a'}`, `Ingredients: ${p.ingredients.join(', ') || 'not listed'}`, `Finish: ${p.finish ?? 'n/a'}; Coverage: ${p.coverage ?? 'n/a'}`].join('\n');
    res.json(await (0, provider_1.askModel)(provider_1.openRouter, ctx, question));
}));
exports.default = r;
