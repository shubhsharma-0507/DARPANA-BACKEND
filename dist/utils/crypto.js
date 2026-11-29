"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.randomToken = exports.sha256 = void 0;
exports.encryptField = encryptField;
exports.decryptField = decryptField;
const crypto_1 = __importDefault(require("crypto"));
const env_1 = require("../config/env");
const key = Buffer.from(env_1.env.FIELD_ENCRYPTION_KEY, 'hex');
function encryptField(plain) {
    const iv = crypto_1.default.randomBytes(12);
    const c = crypto_1.default.createCipheriv('aes-256-gcm', key, iv);
    const enc = Buffer.concat([c.update(plain, 'utf8'), c.final()]);
    return [iv, c.getAuthTag(), enc].map((b) => b.toString('base64')).join('.');
}
function decryptField(payload) {
    const [iv, tag, enc] = payload.split('.').map((p) => Buffer.from(p, 'base64'));
    const d = crypto_1.default.createDecipheriv('aes-256-gcm', key, iv);
    d.setAuthTag(tag);
    return Buffer.concat([d.update(enc), d.final()]).toString('utf8');
}
const sha256 = (s) => crypto_1.default.createHash('sha256').update(s).digest('hex');
exports.sha256 = sha256;
const randomToken = (bytes = 32) => crypto_1.default.randomBytes(bytes).toString('hex');
exports.randomToken = randomToken;
