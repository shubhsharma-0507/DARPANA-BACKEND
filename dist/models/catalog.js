"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.Ingredient = exports.StockMovement = exports.Listing = exports.Variant = exports.Product = exports.Category = exports.Brand = void 0;
const mongoose_1 = require("mongoose");
exports.Brand = (0, mongoose_1.model)('Brand', new mongoose_1.Schema({
    name: { type: String, required: true, unique: true, trim: true },
    slug: { type: String, required: true, unique: true },
    logo: String, description: String, website: String,
    status: { type: String, enum: ['active', 'pending', 'disabled'], default: 'active' },
    verified: { type: Boolean, default: false },
}, { timestamps: true }));
exports.Category = (0, mongoose_1.model)('Category', new mongoose_1.Schema({
    name: { type: String, required: true, trim: true },
    slug: { type: String, required: true, unique: true },
    parentId: { type: mongoose_1.Schema.Types.ObjectId, ref: 'Category' },
    sort: { type: Number, default: 0 },
    status: { type: String, enum: ['active', 'disabled'], default: 'active' },
}, { timestamps: true }));
const productSchema = new mongoose_1.Schema({
    brandId: { type: mongoose_1.Schema.Types.ObjectId, ref: 'Brand', required: true, index: true },
    categoryId: { type: mongoose_1.Schema.Types.ObjectId, ref: 'Category', required: true, index: true },
    createdBySeller: { type: mongoose_1.Schema.Types.ObjectId, ref: 'SellerProfile', index: true },
    title: { type: String, required: true, trim: true, maxlength: 200 },
    slug: { type: String, required: true, unique: true },
    productType: String, subcategory: String, manufacturer: String, countryOfOrigin: String, barcode: String,
    shortDescription: { type: String, maxlength: 300 },
    description: { type: String, maxlength: 10000 },
    benefits: [String], usage: String, precautions: String, targetAudience: String,
    ingredients: [{ type: String, trim: true }], // INCI list, in label order
    ingredientsVerified: { type: Boolean, default: false },
    allergens: [String],
    fragranceFree: { type: Boolean, default: false },
    skinTypes: [{ type: String, enum: ['oily', 'dry', 'combination', 'normal', 'all'] }],
    concerns: [String],
    finish: String, coverage: String, texture: String, formulation: String, spf: Number,
    claims: [{ text: String, verified: { type: Boolean, default: false } }],
    vegan: { type: Boolean, default: false }, crueltyFree: { type: Boolean, default: false },
    regulatory: { licence: String, importer: String, batchNote: String },
    media: [{ publicId: String, url: String, alt: String, kind: String, sort: Number }],
    approvalStatus: { type: String, enum: ['draft', 'submitted', 'approved', 'rejected', 'changes_requested'], default: 'draft', index: true },
    reviewNote: String,
    ratingAvg: { type: Number, default: 0 }, ratingCount: { type: Number, default: 0 },
    popularity: { type: Number, default: 0 },
}, { timestamps: true });
productSchema.index({ title: 'text', shortDescription: 'text' });
exports.Product = (0, mongoose_1.model)('Product', productSchema);
exports.Variant = (0, mongoose_1.model)('ProductVariant', new mongoose_1.Schema({
    productId: { type: mongoose_1.Schema.Types.ObjectId, ref: 'Product', required: true, index: true },
    name: { type: String, required: true }, // "Warm Beige 220" or "30 ml"
    kind: { type: String, enum: ['shade', 'size'], default: 'size' },
    depth: { type: Number, min: 1, max: 10 }, // 1 = fairest, 10 = deepest
    undertone: { type: String, enum: ['cool', 'neutral', 'warm', 'olive'] },
    swatchHex: String, swatchImage: String,
    swatchVerified: { type: Boolean, default: false },
    barcode: String,
}, { timestamps: true }));
exports.Listing = (0, mongoose_1.model)('SellerListing', new mongoose_1.Schema({
    sellerId: { type: mongoose_1.Schema.Types.ObjectId, ref: 'SellerProfile', required: true, index: true },
    productId: { type: mongoose_1.Schema.Types.ObjectId, ref: 'Product', required: true, index: true },
    variantId: { type: mongoose_1.Schema.Types.ObjectId, ref: 'ProductVariant', required: true, index: true },
    sku: { type: String, required: true },
    mrp: { type: Number, required: true, min: 1 },
    price: { type: Number, required: true, min: 1 },
    taxPercent: { type: Number, default: 18 },
    availableQty: { type: Number, default: 0, min: 0 },
    reservedQty: { type: Number, default: 0, min: 0 },
    lowStockThreshold: { type: Number, default: 5 },
    dispatchDays: { type: Number, default: 2 },
    weightGrams: Number, returnEligible: { type: Boolean, default: true },
    status: { type: String, enum: ['draft', 'submitted', 'approved', 'rejected', 'archived'], default: 'draft', index: true },
    reviewNote: String,
}, { timestamps: true }).index({ sellerId: 1, sku: 1 }, { unique: true }));
exports.StockMovement = (0, mongoose_1.model)('StockMovement', new mongoose_1.Schema({
    listingId: { type: mongoose_1.Schema.Types.ObjectId, ref: 'SellerListing', index: true },
    delta: Number, reason: String, actorId: mongoose_1.Schema.Types.ObjectId, orderRef: String,
}, { timestamps: true }));
exports.Ingredient = (0, mongoose_1.model)('Ingredient', new mongoose_1.Schema({
    canonicalName: { type: String, required: true, unique: true, lowercase: true, trim: true },
    aliases: [{ type: String, lowercase: true, trim: true }],
    function: String,
    explanation: String,
    flags: [{ type: String, enum: ['fragrance', 'irritant', 'comedogenic', 'pregnancy_caution', 'active_retinoid', 'active_acid', 'drying_alcohol', 'allergen'] }],
    source: String,
    verified: { type: Boolean, default: false },
}, { timestamps: true }));
