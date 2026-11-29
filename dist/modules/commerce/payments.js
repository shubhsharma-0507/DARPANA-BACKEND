"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.toPaise = exports.razorpay = void 0;
exports.verifyPaymentSignature = verifyPaymentSignature;
exports.verifyWebhookSignature = verifyWebhookSignature;
exports.refundPayment = refundPayment;
const crypto_1 = __importDefault(require("crypto"));
const razorpay_1 = __importDefault(require("razorpay"));
const env_1 = require("../../config/env");
let client = null;
const razorpay = () => (client ??= new razorpay_1.default({ key_id: env_1.env.RAZORPAY_KEY_ID, key_secret: env_1.env.RAZORPAY_KEY_SECRET }));
exports.razorpay = razorpay;
const toPaise = (rupees) => Math.round(rupees * 100);
exports.toPaise = toPaise;
const safeEq = (a, b) => a.length === b.length && crypto_1.default.timingSafeEqual(Buffer.from(a), Buffer.from(b));
function verifyPaymentSignature(orderId, paymentId, signature) {
    const expected = crypto_1.default.createHmac('sha256', env_1.env.RAZORPAY_KEY_SECRET).update(`${orderId}|${paymentId}`).digest('hex');
    return safeEq(expected, signature);
}
function verifyWebhookSignature(rawBody, signature) {
    if (!env_1.env.RAZORPAY_WEBHOOK_SECRET)
        return false;
    const expected = crypto_1.default.createHmac('sha256', env_1.env.RAZORPAY_WEBHOOK_SECRET).update(rawBody).digest('hex');
    return safeEq(expected, signature);
}
async function refundPayment(paymentId, amountRupees, mode) {
    if (mode === 'demo' || !env_1.razorpayEnabled || !paymentId)
        return { id: `demo_rfnd_${Date.now()}`, demo: true };
    return (0, exports.razorpay)().payments.refund(paymentId, { amount: (0, exports.toPaise)(amountRupees) });
}
