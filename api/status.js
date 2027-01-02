/* Vercel serverless function: GET /api/status
   Reports safe configuration and connection state. Never returns credentials. */
'use strict';

const AI = require('./analyze.js')._internals;
const DB = require('../lib/db.js');
const Google = require('../lib/google.js');

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Cache-Control', 'no-store');
  if (req.method === 'OPTIONS') { res.statusCode = 204; res.end(); return; }
  if (req.method !== 'GET') { res.statusCode = 405; res.setHeader('Allow', 'GET, OPTIONS'); res.end(JSON.stringify({ error: 'GET only' })); return; }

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

  const google = Google.googleStatus(process.env);
  const database = await DB.status(process.env);

  res.statusCode = 200;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify({
    configured: configured && (mode !== 'brevo' || !!from),
    from,
    fromName,
    message,
    mode,
    dryRun: String(process.env.DRY_RUN || '').toLowerCase() === 'true',
    ai: AI.publicAiStatus(process.env),
    meeting: {
      provider: 'google',
      label: 'Google Meet',
      configured: google.configured,
      message: google.message,
      options: [
        { value: 'google', label: 'Google Meet', available: google.configured },
        { value: 'jitsi', label: 'Jitsi Meet', available: true }
      ]
    },
    google: google,
    database: database,
    cron: { configured: !!String(process.env.CRON_SECRET || '').trim() }
  }));
};
