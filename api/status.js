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

  const brevo = !!(process.env.BREVO_API_KEY || '').trim();
  const resend = !!(process.env.RESEND_API_KEY || '').trim();
  const smtp = !!(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS);
  const configured = brevo || resend || smtp;

  const rawFrom = process.env.EMAIL_FROM || process.env.BREVO_FROM || process.env.SMTP_FROM || process.env.SMTP_USER || '';
  const fromMatch = /<([^>]+)>/.exec(rawFrom);
  const from = fromMatch ? fromMatch[1].trim() : rawFrom;

  const mode = brevo ? 'brevo' : resend ? 'resend' : smtp ? 'smtp' : 'none';
  let message = 'Ready — enter your HR name and email in the website before sending';
  if (!configured) {
    message = 'No email provider configured (add BREVO_API_KEY in Vercel Environment Variables only).';
  }

  res.status(200).json({
    configured,
    from,
    message,
    mode,
    dryRun: String(process.env.DRY_RUN || '').toLowerCase() === 'true'
  });
};
