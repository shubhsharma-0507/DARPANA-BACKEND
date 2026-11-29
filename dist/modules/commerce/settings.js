"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SETTING_KEYS = exports.setSetting = void 0;
exports.getSetting = getSetting;
const env_1 = require("../../config/env");
const user_1 = require("../../models/user");
const defaults = {
    commissionPercent: env_1.env.DEFAULT_COMMISSION_PERCENT,
    shipping: { flatPerSeller: 49, freeAbove: 999 },
    returnWindowDays: 7,
    payoutHoldDays: 7,
    coupons: [{ code: 'WELCOME10', percent: 10, minSubtotal: 499, active: true }],
};
async function getSetting(key) {
    const s = await user_1.Setting.findOne({ key }).lean();
    return s?.value ?? defaults[key];
}
const setSetting = (key, value) => user_1.Setting.findOneAndUpdate({ key }, { value }, { upsert: true, new: true });
exports.setSetting = setSetting;
exports.SETTING_KEYS = Object.keys(defaults);
