"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.razorpayWebhook = razorpayWebhook;
const commerce_1 = require("../../models/commerce");
const order_service_1 = require("./order.service");
const payments_1 = require("./payments");
/** Mounted with express.raw BEFORE express.json so the signature is checked on the exact bytes. */
async function razorpayWebhook(req, res) {
    const sig = String(req.headers['x-razorpay-signature'] ?? '');
    const body = req.body;
    if (!Buffer.isBuffer(body) || !sig || !(0, payments_1.verifyWebhookSignature)(body, sig))
        return res.status(400).json({ code: 'BAD_SIGNATURE', message: 'Invalid signature' });
    const eventId = String(req.headers['x-razorpay-event-id'] ?? '');
    if (!eventId)
        return res.status(400).json({ code: 'NO_EVENT_ID', message: 'Missing event id' });
    try {
        await commerce_1.WebhookEvent.create({ eventId, processedAt: new Date() });
    }
    catch (e) {
        if (e?.code === 11000)
            return res.json({ ok: true, duplicate: true });
        throw e;
    } // dedupe
    const evt = JSON.parse(body.toString('utf8'));
    const payment = evt?.payload?.payment?.entity;
    const rpOrderId = payment?.order_id;
    if (rpOrderId) {
        const order = await commerce_1.Order.findOne({ razorpayOrderId: rpOrderId });
        if (order) {
            if (evt.event === 'payment.captured' || evt.event === 'order.paid')
                await (0, order_service_1.finalizePaid)(order._id, payment?.id);
            else if (evt.event === 'payment.failed')
                await (0, order_service_1.releaseUnpaid)(order._id, 'failed');
        }
    }
    res.json({ ok: true });
}
