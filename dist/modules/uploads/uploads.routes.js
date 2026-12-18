"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const cloudinary_1 = require("cloudinary");
const zod_1 = require("zod");
const env_1 = require("../../config/env");
const auth_1 = require("../../middleware/auth");
const errors_1 = require("../../utils/errors");
const user_1 = require("../../models/user");
if (env_1.cloudinaryEnabled)
    cloudinary_1.v2.config({ cloud_name: env_1.env.CLOUDINARY_CLOUD_NAME, api_key: env_1.env.CLOUDINARY_API_KEY, api_secret: env_1.env.CLOUDINARY_API_SECRET, secure: true });
const r = (0, express_1.Router)();
r.use(auth_1.authenticate);
const KINDS = {
    product: { folder: 'products', roles: ['SHOP_OWNER', 'ADMIN'], priv: false, maxBytes: 5_000_000, formats: 'jpg,jpeg,png,webp' },
    shop: { folder: 'shops', roles: ['SHOP_OWNER', 'ADMIN'], priv: false, maxBytes: 3_000_000, formats: 'jpg,jpeg,png,webp' },
    kyc: { folder: 'kyc', roles: ['SHOP_OWNER'], priv: true, maxBytes: 8_000_000, formats: 'jpg,jpeg,png,pdf' },
    review: { folder: 'reviews', roles: ['BUYER'], priv: false, maxBytes: 3_000_000, formats: 'jpg,jpeg,png,webp' },
    avatar: { folder: 'avatars', roles: ['BUYER'], priv: false, maxBytes: 1_000_000, formats: 'jpg,jpeg,png,webp' },
};
/** Returns short-lived signed params. API secret never leaves the server. KYC is uploaded as `authenticated` (no public URL). */
r.post('/signature', (0, auth_1.requireRole)('BUYER', 'SHOP_OWNER', 'ADMIN'), (0, errors_1.wrap)(async (req, res) => {
    const { kind } = (0, errors_1.parse)(zod_1.z.object({ kind: zod_1.z.enum(['product', 'shop', 'kyc', 'review', 'avatar']) }), req.body);
    const k = KINDS[kind];
    if (!k.roles.includes(req.user.role))
        throw (0, errors_1.forbidden)();
    let owner = req.user.id;
    if (req.user.role === 'SHOP_OWNER') {
        const s = await user_1.SellerProfile.findOne({ userId: req.user.id }).select('_id');
        if (!s)
            throw (0, errors_1.forbidden)();
        owner = String(s._id);
    }
    if (!env_1.cloudinaryEnabled) {
        const timestamp = Math.round(Date.now() / 1000);
        const mockPublicId = `darpana/${k.folder}/${owner}/doc_${timestamp}`;
        return res.json({
            mock: true,
            publicId: mockPublicId,
            cloudName: 'demo',
            apiKey: 'demo',
            signature: 'demo',
            params: {},
            maxBytes: k.maxBytes,
            resourceType: 'auto',
            expiresInSeconds: 600,
        });
    }
    const timestamp = Math.round(Date.now() / 1000);
    const folder = `darpana/${k.folder}/${owner}`;
    const params = { timestamp, folder, type: k.priv ? 'authenticated' : 'upload', allowed_formats: k.formats, ...(kind === 'review' || kind === 'avatar' ? { transformation: 'a_exif' } : {}) };
    const signature = cloudinary_1.v2.utils.api_sign_request(params, env_1.env.CLOUDINARY_API_SECRET);
    res.json({ cloudName: env_1.env.CLOUDINARY_CLOUD_NAME, apiKey: env_1.env.CLOUDINARY_API_KEY, signature, params, maxBytes: k.maxBytes, resourceType: kind === 'kyc' ? 'auto' : 'image', expiresInSeconds: 600 });
}));
/** Frontend reports the uploaded public_id; we verify it lives under the caller's own folder before accepting it. */
r.post('/confirm', (0, errors_1.wrap)(async (req, res) => {
    const b = (0, errors_1.parse)(zod_1.z.object({ publicId: zod_1.z.string().min(5).max(200), kind: zod_1.z.enum(['product', 'shop', 'kyc', 'review', 'avatar']) }), req.body);
    let owner = req.user.id;
    if (req.user.role === 'SHOP_OWNER') {
        const s = await user_1.SellerProfile.findOne({ userId: req.user.id }).select('_id');
        owner = String(s?._id);
    }
    if (!b.publicId.startsWith(`darpana/${KINDS[b.kind].folder}/${owner}/`) && req.user.role !== 'ADMIN')
        throw (0, errors_1.forbidden)('This file does not belong to you');
    if (!env_1.cloudinaryEnabled) {
        return res.json({
            publicId: b.publicId,
            url: '/demo/rose-velvet-lipstick.jpg',
            width: 800,
            height: 800,
            bytes: 2048,
            format: 'jpg',
        });
    }
    const info = await cloudinary_1.v2.api.resource(b.publicId, { resource_type: b.kind === 'kyc' ? 'image' : 'image', type: KINDS[b.kind].priv ? 'authenticated' : 'upload' }).catch(() => null);
    if (!info)
        throw new errors_1.AppError(404, 'NOT_FOUND', 'We could not find that upload');
    res.json({ publicId: info.public_id, url: KINDS[b.kind].priv ? undefined : info.secure_url, width: info.width, height: info.height, bytes: info.bytes, format: info.format });
}));
exports.default = r;
