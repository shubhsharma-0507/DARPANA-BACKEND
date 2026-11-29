"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.demoPayments = exports.cloudinaryEnabled = exports.razorpayEnabled = exports.isProd = exports.env = void 0;
require("dotenv/config");
const zod_1 = require("zod");
const schema = zod_1.z.object({
    NODE_ENV: zod_1.z.enum(['development', 'test', 'production']).default('development'),
    PORT: zod_1.z.coerce.number().default(4000),
    WEB_ORIGIN: zod_1.z.string().default('http://localhost:3000'),
    MONGODB_URI: zod_1.z.string().default('mongodb://127.0.0.1:27017/darpana'),
    JWT_ACCESS_SECRET: zod_1.z.string().min(32),
    JWT_REFRESH_SECRET: zod_1.z.string().min(32),
    FIELD_ENCRYPTION_KEY: zod_1.z.string().length(64),
    GOOGLE_CLIENT_ID: zod_1.z.string().optional().default(''),
    RAZORPAY_KEY_ID: zod_1.z.string().optional().default(''),
    RAZORPAY_KEY_SECRET: zod_1.z.string().optional().default(''),
    RAZORPAY_WEBHOOK_SECRET: zod_1.z.string().optional().default(''),
    CLOUDINARY_CLOUD_NAME: zod_1.z.string().optional().default(''),
    CLOUDINARY_API_KEY: zod_1.z.string().optional().default(''),
    CLOUDINARY_API_SECRET: zod_1.z.string().optional().default(''),
    OPENROUTER_API_KEY: zod_1.z.string().optional().default(''),
    OPENROUTER_MODEL: zod_1.z.string().default('meta-llama/llama-3.3-70b-instruct:free'),
    DEFAULT_COMMISSION_PERCENT: zod_1.z.coerce.number().default(10),
});
const parsed = schema.safeParse(process.env);
if (!parsed.success) {
    console.error('Invalid environment configuration:', parsed.error.flatten().fieldErrors);
    process.exit(1);
}
exports.env = parsed.data;
exports.isProd = exports.env.NODE_ENV === 'production';
exports.razorpayEnabled = !!(exports.env.RAZORPAY_KEY_ID && exports.env.RAZORPAY_KEY_SECRET);
exports.cloudinaryEnabled = !!(exports.env.CLOUDINARY_CLOUD_NAME && exports.env.CLOUDINARY_API_KEY && exports.env.CLOUDINARY_API_SECRET);
// Demo payment mode is only ever allowed outside production.
exports.demoPayments = !exports.razorpayEnabled && !exports.isProd;
