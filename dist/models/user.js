"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.Setting = exports.Notification = exports.AuditLog = exports.SellerProfile = exports.Session = exports.User = exports.ROLES = void 0;
const mongoose_1 = require("mongoose");
exports.ROLES = ['BUYER', 'SHOP_OWNER', 'ADMIN'];
const userSchema = new mongoose_1.Schema({
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    name: { type: String, required: true, trim: true, maxlength: 100 },
    phone: { type: String, trim: true, maxlength: 20 },
    passwordHash: { type: String, select: false },
    googleSubject: { type: String, index: true, sparse: true },
    role: { type: String, enum: exports.ROLES, default: 'BUYER', required: true },
    status: { type: String, enum: ['active', 'suspended', 'deletion_requested', 'deleted', 'disabled'], default: 'active' },
    emailVerifiedAt: Date,
    adult18Confirmed: { type: Boolean, default: false },
    mfa: { enabled: { type: Boolean, default: false }, secretEnc: { type: String, select: false } },
    emailVerifyHash: { type: String, select: false },
    resetHash: { type: String, select: false },
    resetExpires: { type: Date, select: false },
    failedLogins: { type: Number, default: 0 },
    lockedUntil: Date,
}, { timestamps: true });
exports.User = (0, mongoose_1.model)('User', userSchema);
const sessionSchema = new mongoose_1.Schema({
    userId: { type: mongoose_1.Schema.Types.ObjectId, ref: 'User', index: true, required: true },
    family: { type: String, index: true, required: true },
    refreshHash: { type: String, index: true, required: true },
    expiresAt: { type: Date, required: true },
    revokedAt: Date,
    userAgent: String,
    ip: String,
    mfaPassed: { type: Boolean, default: false },
}, { timestamps: true });
sessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
exports.Session = (0, mongoose_1.model)('Session', sessionSchema);
const sellerSchema = new mongoose_1.Schema({
    userId: { type: mongoose_1.Schema.Types.ObjectId, ref: 'User', unique: true, required: true },
    shopName: { type: String, required: true, trim: true, maxlength: 120 },
    slug: { type: String, unique: true, sparse: true },
    legalName: { type: String, trim: true },
    contactEmail: String, contactPhone: String,
    address: { line1: String, city: String, state: String, pincode: String },
    gstin: String, pan: String,
    bankRef: { holder: String, last4: String, ifsc: String },
    kycDocs: [{ type: { type: String }, publicId: String, uploadedAt: Date }],
    brandAuthProof: [{ publicId: String, brand: String }],
    description: String, logo: String, banner: String,
    returnPolicy: String, shippingPolicy: String,
    status: { type: String, enum: ['draft', 'submitted', 'under_review', 'approved', 'rejected', 'suspended'], default: 'draft' },
    adminComment: String,
    commissionOverridePercent: Number,
}, { timestamps: true });
exports.SellerProfile = (0, mongoose_1.model)('SellerProfile', sellerSchema);
exports.AuditLog = (0, mongoose_1.model)('AuditLog', new mongoose_1.Schema({
    actorId: { type: mongoose_1.Schema.Types.ObjectId, ref: 'User', index: true },
    role: String, action: { type: String, index: true }, target: String, targetId: String,
    before: mongoose_1.Schema.Types.Mixed, after: mongoose_1.Schema.Types.Mixed, reason: String, ip: String, userAgent: String,
}, { timestamps: { createdAt: 'timestamp', updatedAt: false } }));
exports.Notification = (0, mongoose_1.model)('Notification', new mongoose_1.Schema({
    role: { type: String, index: true }, // audience, e.g. ADMIN
    type: String, title: String, body: String, link: String,
    readAt: Date,
}, { timestamps: true }));
exports.Setting = (0, mongoose_1.model)('Setting', new mongoose_1.Schema({
    key: { type: String, unique: true, required: true },
    value: mongoose_1.Schema.Types.Mixed,
}, { timestamps: true }));
