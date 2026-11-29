"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.notifyAdmins = notifyAdmins;
const user_1 = require("../../models/user");
const mailer_1 = require("./mailer");
/** In-app notification for every admin + an email copy (printed to the console in development). */
async function notifyAdmins(title, body, link) {
    await user_1.Notification.create({ role: 'ADMIN', type: 'request', title, body, link });
    const admins = await user_1.User.find({ role: 'ADMIN', status: 'active' }).select('email').lean();
    await Promise.all(admins.map((a) => (0, mailer_1.sendMail)(a.email, title, body).catch(() => undefined)));
}
