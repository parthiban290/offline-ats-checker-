/* Vercel serverless function: POST /api/send
   Sends outcome emails. Providers, in priority order:
   1) BREVO_API_KEY   -> Brevo HTTP API (recommended — free tier, HTTPS)
   2) RESEND_API_KEY  -> Resend HTTP API
   3) SMTP_HOST/...   -> nodemailer SMTP

   Request body:
   { messages: [{ to, subject, body }] }
   Sender (From + Reply-To) comes from environment variables only:
   BREVO_SENDER_EMAIL + BREVO_SENDER_NAME (or EMAIL_FROM / SENDER_NAME). */
'use strict';

/* Parse "HR Team <hr@company.com>" or a bare address into {name,email}. */
function parseSender(raw) {
  const s = String(raw || '').trim();
  const m = /^(.*?)<\s*([^\s>]+)\s*>$/.exec(s);
  if (m) return { name: m[1].trim() || 'Recruitment Team', email: m[2].trim() };
  return { name: process.env.SENDER_NAME || 'Recruitment Team', email: s };
}

async function sendViaBrevo(messages, fromOverride) {
  const key = (process.env.BREVO_API_KEY || '').trim();
  const from = fromOverride || parseSender(process.env.EMAIL_FROM || process.env.BREVO_FROM || process.env.SMTP_FROM || '');
  if (!okEmail(from.email)) throw new Error('BREVO_SENDER_EMAIL is missing or invalid in Vercel Environment Variables.');

  const dryRun = String(process.env.DRY_RUN || '').toLowerCase() === 'true';
  const log = [];
  let sent = 0, failed = 0;

  for (const m of messages) {
    if (dryRun) { sent++; log.push({ to: m.to, ok: true, error: 'dry run - not sent' }); continue; }
    try {
      const payload = {
        sender: { name: from.name, email: from.email },
        to: [{ email: m.to }],
        subject: m.subject,
        textContent: m.body
      };
      payload.replyTo = { email: from.email, name: from.name || 'HR Team' };
      if (m.attachments && m.attachments.length) {
        payload.attachment = m.attachments.map((a) => ({ name: a.name, content: a.contentBase64 }));
      }
      const r = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: { 'api-key': key, 'Content-Type': 'application/json', 'Accept': 'application/json' },
        body: JSON.stringify(payload)
      });
      const j = await r.json().catch(() => ({}));
      if (r.ok) { sent++; log.push({ to: m.to, ok: true, id: j.messageId }); }
      else { failed++; log.push({ to: m.to, ok: false, error: j.message || j.error || ('HTTP ' + r.status) }); }
    } catch (e) {
      failed++; log.push({ to: m.to, ok: false, error: e.message || String(e) });
    }
  }
  return { sent, failed, log, from: from.email, mode: 'brevo' };
}

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 12 * 1024 * 1024) { reject(new Error('Request body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch (e) { reject(new Error('Invalid JSON body')); }
    });
    req.on('error', reject);
  });
}

function okEmail(s) { return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(String(s || '').trim()); }

async function sendViaResend(messages) {
  const key = (process.env.RESEND_API_KEY || '').trim();
  const from = (process.env.BREVO_SENDER_EMAIL || process.env.EMAIL_FROM || process.env.SMTP_FROM || '').trim();
  if (!from) throw new Error('BREVO_SENDER_EMAIL is not set in Vercel Environment Variables.');

  const dryRun = String(process.env.DRY_RUN || '').toLowerCase() === 'true';
  const log = [];
  let sent = 0, failed = 0;

  for (const m of messages) {
    if (dryRun) { sent++; log.push({ to: m.to, ok: true, error: 'dry run - not sent' }); continue; }
    try {
      const payload = {
        from,
        to: [m.to],
        subject: m.subject,
        text: m.body
      };
      payload.reply_to = from;
      if (m.attachments && m.attachments.length) {
        payload.attachments = m.attachments.map((a) => ({ filename: a.name, content: a.contentBase64 }));
      }
      const r = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: { 'Authorization': 'Bearer ' + key, 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      const j = await r.json().catch(() => ({}));
      if (r.ok) { sent++; log.push({ to: m.to, ok: true }); }
      else { failed++; log.push({ to: m.to, ok: false, error: j.message || j.error || ('HTTP ' + r.status) }); }
    } catch (e) {
      failed++;
      log.push({ to: m.to, ok: false, error: e.message || String(e) });
    }
  }
  return { sent, failed, log, from, mode: 'resend' };
}

async function sendViaSmtp(messages) {
  let nodemailer;
  try { nodemailer = require('nodemailer'); }
  catch (e) { throw new Error('nodemailer is not installed (run npm install).'); }

  const host = process.env.SMTP_HOST;
  const user = process.env.SMTP_USER;
  const pass = process.env.SMTP_PASS;
  if (!host || !user || !pass) throw new Error('SMTP_HOST / SMTP_USER / SMTP_PASS are not set.');

  const port = Number(process.env.SMTP_PORT || 587);
  const secure = String(process.env.SMTP_SECURE || '').toLowerCase() === 'true' || port === 465;
  const from = process.env.SMTP_FROM || user;
  const replyTo = process.env.BREVO_SENDER_EMAIL || process.env.SMTP_REPLY_TO || '';
  const dryRun = String(process.env.DRY_RUN || '').toLowerCase() === 'true';

  const tx = nodemailer.createTransport({
    host, port, secure,
    auth: { user, pass },
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 30000
  });

  const log = [];
  let sent = 0, failed = 0;
  for (const m of messages) {
    if (dryRun) { sent++; log.push({ to: m.to, ok: true, error: 'dry run - not sent' }); continue; }
    try {
      const mail = { from, to: m.to, subject: m.subject, text: m.body, replyTo: replyTo || undefined };
      if (m.attachments && m.attachments.length) {
        mail.attachments = m.attachments.map((a) => ({
          filename: a.name,
          content: a.contentBase64,
          encoding: 'base64',
          contentType: a.contentType || undefined
        }));
      }
      await tx.sendMail(mail);
      sent++; log.push({ to: m.to, ok: true });
    } catch (e) {
      failed++; log.push({ to: m.to, ok: false, error: e.message || String(e) });
    }
  }
  tx.close();
  return { sent, failed, log, from, mode: 'smtp' };
}

/* Sender comes only from environment variables on the host. */
function resolveFrom() {
  const fromEmail = String(process.env.BREVO_SENDER_EMAIL || process.env.EMAIL_FROM || process.env.BREVO_FROM || '').trim();
  const fromName = String(process.env.BREVO_SENDER_NAME || process.env.SENDER_NAME || '').trim();
  return okEmail(fromEmail) ? { email: fromEmail, name: fromName || 'Recruitment Team' } : null;
}

/* Internal entry point used by /api/interview. Public /api/send never passes
   caller-supplied attachments through to a provider. */
async function sendMessages(messages) {
  const fromOverride = resolveFrom();
  if ((process.env.BREVO_API_KEY || process.env.RESEND_API_KEY) && !fromOverride) {
    throw new Error('BREVO_SENDER_EMAIL is missing in Vercel Environment Variables — add your verified Brevo sender email and redeploy.');
  }
  return process.env.BREVO_API_KEY
    ? sendViaBrevo(messages, fromOverride)
    : process.env.RESEND_API_KEY
      ? sendViaResend(messages)
      : sendViaSmtp(messages);
}

async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') { res.status(204).end(); return; }
  if (req.method !== 'POST') { res.status(405).json({ error: 'POST only' }); return; }

  let payload;
  try { payload = await readBody(req); }
  catch (e) { res.status(400).json({ error: e.message }); return; }

  const raw = Array.isArray(payload.messages) ? payload.messages : [];
  const messages = raw
    .map((m) => ({
      to: String(m.to || '').trim(),
      subject: String(m.subject || '').replace(/[\r\n]+/g, ' ').slice(0, 300),
      body: String(m.body || '')
    }))
    .filter((m) => okEmail(m.to));

  if (!messages.length) { res.status(400).json({ error: 'No valid recipient addresses supplied' }); return; }
  if (messages.length > 200) { res.status(400).json({ error: 'Refusing to send more than 200 messages in one batch' }); return; }

  // Sender must be configured on the host for Brevo/Resend.
  if ((process.env.BREVO_API_KEY || process.env.RESEND_API_KEY) && !resolveFrom()) {
    res.status(400).json({ error: 'BREVO_SENDER_EMAIL is missing in Vercel Environment Variables — add your verified Brevo sender email and redeploy.' });
    return;
  }

  try {
    const result = await sendMessages(messages);
    res.status(200).json(result);
  } catch (e) {
    res.status(503).json({ error: e.message || String(e), hint: 'Check BREVO_API_KEY and BREVO_SENDER_EMAIL in Vercel Environment Variables.' });
  }
}

module.exports = handler;
module.exports._internals = { sendMessages: sendMessages, resolveFrom: resolveFrom, okEmail: okEmail };
