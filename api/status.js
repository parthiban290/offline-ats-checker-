/* Vercel serverless function: GET /api/status
   Reports whether outcome-email sending is configured on the host. */
'use strict';

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

module.exports = async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') { res.status(204).end(); return; }
  if (req.method !== 'GET') { res.status(405).json({ error: 'GET only' }); return; }

  const resend = !!(process.env.RESEND_API_KEY || '').trim();
  const smtp = !!(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
  const configured = resend || smtp;

  const from = resend
    ? (process.env.EMAIL_FROM || process.env.SMTP_FROM || '')
    : (process.env.SMTP_FROM || process.env.SMTP_USER || '');

  let message = 'Ready';
  if (!configured) {
    message = resend
      ? 'Resend key present but disabled'
      : smtp
        ? 'SMTP ready'
        : 'No email provider configured (set RESEND_API_KEY or SMTP_HOST/USER/PASS in Vercel Environment Variables)';
  }

  res.status(200).json({
    configured,
    from,
    message,
    mode: resend ? 'resend' : smtp ? 'smtp' : 'none',
    dryRun: String(process.env.DRY_RUN || '').toLowerCase() === 'true'
  });
};
