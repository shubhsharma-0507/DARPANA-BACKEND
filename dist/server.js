"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const mongoose_1 = __importDefault(require("mongoose"));
const app_1 = require("./app");
const env_1 = require("./config/env");
const commerce_1 = require("./models/commerce");
const order_service_1 = require("./modules/commerce/order.service");
async function main() {
    await mongoose_1.default.connect(env_1.env.MONGODB_URI, { autoIndex: env_1.env.NODE_ENV !== 'production' });
    console.log('MongoDB connected');
    const app = (0, app_1.createApp)();
    app.listen(env_1.env.PORT, () => console.log(`Darpana API listening on :${env_1.env.PORT}`));
    // Release stock reserved by unpaid checkouts after expiry.
    setInterval(async () => {
        try {
            const stale = await commerce_1.Order.find({ status: 'pending_payment', reservationExpiresAt: { $lt: new Date() } }).select('_id').limit(50).lean();
            for (const o of stale)
                await (0, order_service_1.releaseUnpaid)(o._id, 'expired');
        }
        catch (e) {
            console.error('[sweeper]', e);
        }
    }, 120_000).unref();
}
main().catch((e) => { console.error(e); process.exit(1); });
