"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.audit = audit;
const user_1 = require("../models/user");
async function audit(req, action, target, targetId, extra = {}) {
    await user_1.AuditLog.create({
        actorId: req.user?.id, role: req.user?.role, action, target, targetId, ...extra,
        ip: req.ip, userAgent: req.headers['user-agent'],
    });
}
