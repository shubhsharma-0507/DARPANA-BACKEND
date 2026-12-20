"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.sendMail = sendMail;
const env_1 = require("../../config/env");
// Transactional email adapter via Resend.
async function sendMail(to, subject, text) {
    const apiKey = process.env.RESEND_API_KEY?.trim();
    if (!apiKey) {
        if (!env_1.isProd) {
            console.log(`[mail:dev] to=${to} subject="${subject}"\n${text}`);
        }
        else {
            console.warn('[mail] RESEND_API_KEY missing; email not sent');
        }
        return;
    }
    const from = process.env.MAIL_FROM?.trim() || 'Darpana Cosmetics <onboarding@resend.dev>';
    const html = `<div style="font-family:Georgia,serif;max-width:520px;margin:0 auto;padding:24px;background:#FAF6F7;color:#24141E;border:1px solid #EFE3E6;border-radius:12px;">
    <h2 style="color:#5C0F2E;margin-top:0;">DARPANA Cosmetics</h2>
    <p style="font-family:system-ui,sans-serif;font-size:14px;line-height:1.6;white-space:pre-line;">${text.replace(/(https?:\/\/[^\s]+)/g, '<a href="$1" style="color:#5C0F2E;font-weight:600;">$1</a>')}</p>
  </div>`;
    const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ from, to, subject, text, html }),
    }).catch((e) => {
        console.error('[mail] network failed', e);
        return null;
    });
    if (res && !res.ok) {
        const errText = await res.text().catch(() => '');
        console.error(`[mail] Resend error ${res.status}: ${errText}`);
    }
    void env_1.env;
}
