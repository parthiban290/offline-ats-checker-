/* Vercel serverless function: GET /api/status
   Reports whether outcome-email sending is configured on the host. */
'use strict';

const AI = require('./analyze.js')._internals;
const INTERVIEW = require('./interview.js')._internals;

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

module.exports = async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') { res.status(204).end(); return; }
  if (req.method !== 'GET') { res.status(405).json({ error: 'GET only' }); return; }

  const brevo = !!(process.env.BREVO_API_KEY || '').trim();
  const resend = !!(process.env.RESEND_API_KEY || '').trim();
  const smtp = !!(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
  const configured = brevo || resend || smtp;

  const rawFrom = process.env.BREVO_SENDER_EMAIL || process.env.EMAIL_FROM || process.env.SMTP_FROM || process.env.SMTP_USER || '';
  const fromMatch = /<([^>]+)>/.exec(rawFrom);
  const from = fromMatch ? fromMatch[1].trim() : rawFrom;
  const fromName = process.env.BREVO_SENDER_NAME || process.env.SENDER_NAME || '';

  const mode = brevo ? 'brevo' : resend ? 'resend' : smtp ? 'smtp' : 'none';
  let message = 'Ready — sender is configured from environment variables';
  if (!configured) {
    message = 'No email provider configured (add BREVO_API_KEY in Vercel Environment Variables).';
  } else if (brevo && !from) {
    message = 'BREVO_SENDER_EMAIL is missing in Vercel Environment Variables.';
  }

  res.status(200).json({
    configured: configured && (mode !== 'brevo' || !!from),
    from,
    fromName,
    message,
    mode,
    dryRun: String(process.env.DRY_RUN || '').toLowerCase() === 'true',
    ai: AI.publicAiStatus(process.env),
    meeting: INTERVIEW.meetingStatus(process.env),
    database: INTERVIEW.databaseStatus(process.env)
  });
};
