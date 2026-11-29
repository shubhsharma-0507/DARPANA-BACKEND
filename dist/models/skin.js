"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.MatchFeedback = exports.MatchResult = exports.MatchRule = exports.SkinProfile = void 0;
const mongoose_1 = require("mongoose");
exports.SkinProfile = (0, mongoose_1.model)('SkinProfile', new mongoose_1.Schema({
    userId: { type: mongoose_1.Schema.Types.ObjectId, ref: 'User', unique: true, required: true },
    skinType: { type: String, enum: ['oily', 'dry', 'combination', 'normal', 'not_sure'] },
    concerns: [String],
    sensitivity: { type: String, enum: ['none', 'mild', 'high'] },
    ageBand: { type: String, enum: ['18-24', '25-34', '35-44', '45+'] },
    undertone: { type: String, enum: ['cool', 'neutral', 'warm', 'olive'] },
    depth: { type: Number, min: 1, max: 10 },
    climate: { type: String, enum: ['hot_humid', 'hot_dry', 'temperate', 'cold'] },
    preferences: { fragranceFree: Boolean, vegan: Boolean, crueltyFree: Boolean, budgetMax: Number },
    currentFoundation: { brand: String, product: String, variantId: mongoose_1.Schema.Types.ObjectId },
    shelf: [{ productId: mongoose_1.Schema.Types.ObjectId }],
    // High-sensitivity fields: AES-256-GCM encrypted JSON blob. Never sent to sellers or analytics.
    sensitiveEnc: String,
    consent: {
        version: String, acceptedAt: Date, sensitiveAcceptedAt: Date, withdrawnAt: Date,
    },
}, { timestamps: true }));
exports.MatchRule = (0, mongoose_1.model)('MatchRule', new mongoose_1.Schema({
    version: { type: String, required: true, unique: true },
    weights: mongoose_1.Schema.Types.Mixed,
    active: { type: Boolean, default: false },
    approvedBy: mongoose_1.Schema.Types.ObjectId, reason: String,
}, { timestamps: true }));
exports.MatchResult = (0, mongoose_1.model)('MatchResult', new mongoose_1.Schema({
    userId: { type: mongoose_1.Schema.Types.ObjectId, index: true },
    productId: { type: mongoose_1.Schema.Types.ObjectId, index: true },
    score: Number, level: String, confidence: String,
    reasons: [String], warnings: [String], blocks: [String],
    rulesVersion: String, generatedAt: Date,
}, { timestamps: true }));
exports.MatchFeedback = (0, mongoose_1.model)('MatchFeedback', new mongoose_1.Schema({
    userId: mongoose_1.Schema.Types.ObjectId, productId: mongoose_1.Schema.Types.ObjectId, kind: String, note: String,
}, { timestamps: true }));
