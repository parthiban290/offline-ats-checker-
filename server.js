#!/usr/bin/env node
/* =====================================================================
   ATS Resume Checker — local mail bridge
   Serves the app at http://127.0.0.1:8787 and sends outcome emails
   through your own SMTP account. Nothing leaves this machine except
   the mail you explicitly send.
   ===================================================================== */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const analyzeHandler = require('./api/analyze.js');
const analyzeInternals = analyzeHandler._internals;
const interviewHandler = require('./api/interview.js');
const interviewInternals = interviewHandler._internals;

const ROOT = __dirname;
const HOST = '127.0.0.1';
const PORT = Number(process.env.PORT || 8787);

/* ---------------- tiny .env loader (no dependency) ---------------- */
function loadEnvFile() {
  const p = path.join(ROOT, '.env');
  if (!fs.existsSync(p)) return {};
  const out = {};
  fs.readFileSync(p, 'utf8').split(/\r?\n/).forEach((line) => {
    const t = line.trim();
    if (!t || t.startsWith('#')) return;
    const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(t);
    if (!m) return;
    let v = m[2].trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    out[m[1]] = v;
  });
  return out;
}

const FILE_ENV = loadEnvFile();
Object.keys(FILE_ENV).forEach(function (key) {
  if (process.env[key] === undefined) process.env[key] = FILE_ENV[key];
});
const ENV = Object.assign({}, FILE_ENV, process.env);

const SMTP = {
  host: ENV.SMTP_HOST || '',
  port: Number(ENV.SMTP_PORT || 587),
  secure: String(ENV.SMTP_SECURE || '').toLowerCase() === 'true' || Number(ENV.SMTP_PORT) === 465,
  user: ENV.SMTP_USER || '',
  pass: ENV.SMTP_PASS || '',
  from: ENV.SMTP_FROM || ENV.SMTP_USER || '',
  replyTo: ENV.SMTP_REPLY_TO || '',
  delayMs: Number(ENV.SEND_DELAY_MS || 900),
  dryRun: String(ENV.DRY_RUN || '').toLowerCase() === 'true'
};

const BREVO_KEY = (ENV.BREVO_API_KEY || '').trim();
const BREVO_FROM = (ENV.BREVO_SENDER_EMAIL || ENV.EMAIL_FROM || ENV.BREVO_FROM || '').trim();
const BREVO_NAME = (ENV.BREVO_SENDER_NAME || ENV.SENDER_NAME || 'Recruitment Team').trim();

let nodemailer = null;
try { nodemailer = require('nodemailer'); } catch (e) { nodemailer = null; }

let transporter = null;
function getTransport() {
  if (!nodemailer) return null;
  if (!SMTP.host || !SMTP.user || !SMTP.pass) return null;
  if (!transporter) {
    transporter = nodemailer.createTransport({
      host: SMTP.host,
      port: SMTP.port,
      secure: SMTP.secure,
      auth: { user: SMTP.user, pass: SMTP.pass },
      connectionTimeout: 20000,
      greetingTimeout: 20000,
      socketTimeout: 40000
    });
  }
  return transporter;
}

/* ---------------- static file server ---------------- */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.pdf': 'application/pdf',
  '.map': 'application/json',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.woff2': 'font/woff2'
};

function serveStatic(req, res) {
  let rel = decodeURIComponent(req.url.split('?')[0]);
  if (rel === '/') rel = '/index.html';
  const full = path.normalize(path.join(ROOT, rel));
  if (!full.startsWith(ROOT)) { res.writeHead(403); return res.end('Forbidden'); }
  fs.stat(full, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Not found'); }
    res.writeHead(200, {
      'Content-Type': MIME[path.extname(full).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'no-store'
    });
    fs.createReadStream(full).pipe(res);
  });
}

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Access-Control-Max-Age', '86400');
}

function readBody(req, limitBytes) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limitBytes) { reject(new Error('Request body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function json(res, code, obj) {
  cors(res);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ---------------- API ---------------- */
async function handleSend(req, res) {
  const tx = getTransport();
  if (!tx) {
    return json(res, 503, {
      error: 'SMTP not configured',
      hint: 'Add SMTP_HOST, SMTP_USER and SMTP_PASS to .env next to server.js, then restart this window.'
    });
  }

  let payload;
  try {
    payload = JSON.parse(await readBody(req, 12 * 1024 * 1024));
  } catch (e) {
    return json(res, 400, { error: 'Invalid JSON body' });
  }

  const messages = Array.isArray(payload.messages) ? payload.messages : [];
  if (!messages.length) return json(res, 400, { error: 'No messages supplied' });
  if (messages.length > 500) return json(res, 400, { error: 'Refusing to send more than 500 messages in one batch' });

  // Sender comes only from environment variables in .env / Vercel.
  const fromObj = BREVO_FROM
    ? { email: BREVO_FROM, name: BREVO_NAME }
    : null;
  const from = BREVO_FROM ? (BREVO_NAME + ' <' + BREVO_FROM + '>') : SMTP.from;
  const replyTo = BREVO_FROM || SMTP.replyTo;

  const log = [];
  let sent = 0, failed = 0;

  if (BREVO_KEY && !fromObj) {
    return json(res, 400, { error: 'BREVO_SENDER_EMAIL is missing in .env — add your verified Brevo sender email and restart.' });
  }

  for (const m of messages) {
    const to = String(m.to || '').trim();
    const subject = String(m.subject || '').replace(/[\r\n]+/g, ' ').slice(0, 300);
    const text = String(m.body || '');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(to)) {
      failed++;
      log.push({ to, ok: false, error: 'Invalid address' });
      continue;
    }
    if (SMTP.dryRun) {
      sent++;
      log.push({ to, ok: true, error: 'dry run — not sent' });
      continue;
    }
    try {
      if (BREVO_KEY) {
        const payloadBrevo = {
          sender: fromObj,
          to: [{ email: to }],
          subject,
          textContent: text
        };
        payloadBrevo.replyTo = { email: fromObj.email, name: fromObj.name || 'HR Team' };
        const r = await fetch('https://api.brevo.com/v3/smtp/email', {
          method: 'POST',
          headers: { 'api-key': BREVO_KEY, 'Content-Type': 'application/json', 'Accept': 'application/json' },
          body: JSON.stringify(payloadBrevo)
        });
        const j = await r.json().catch(() => ({}));
        if (r.ok) { sent++; log.push({ to, ok: true }); }
        else { failed++; log.push({ to, ok: false, error: j.message || ('HTTP ' + r.status) }); }
      } else {
        await tx.sendMail({ from, to, subject, text, replyTo: replyTo || undefined });
        sent++;
        log.push({ to, ok: true });
      }
    } catch (err) {
      failed++;
      log.push({ to, ok: false, error: (err && err.message) ? err.message : String(err) });
    }
    if (SMTP.delayMs > 0) await sleep(SMTP.delayMs);
  }

  return json(res, 200, { sent, failed, log, from: BREVO_KEY ? fromObj.email : SMTP.from, mode: BREVO_KEY ? 'brevo' : 'smtp' });
}

async function handleVerify(req, res) {
  const tx = getTransport();
  if (!tx) return json(res, 200, { configured: false, message: 'SMTP not configured yet', from: '' });
  try {
    await tx.verify();
    return json(res, 200, { configured: true, message: 'SMTP login OK', from: SMTP.from, dryRun: SMTP.dryRun });
  } catch (err) {
    return json(res, 200, { configured: false, message: 'SMTP login failed: ' + (err.message || err), from: SMTP.from });
  }
}

function handleStop(req, res) {
  cors(res);
  res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify({ ok: true, message: 'stopping' }));
  setTimeout(() => server.close(() => process.exit(0)), 300);
}

/* ---------------- server ---------------- */
const server = http.createServer(async (req, res) => {
  const p = req.url.split('?')[0];

  if (req.method === 'OPTIONS') { cors(res); res.writeHead(204); return res.end(); }

  if (p === '/api/status' && req.method === 'GET') {
    const mode = BREVO_KEY ? 'brevo' : getTransport() ? 'smtp' : 'none';
    return json(res, 200, {
      configured: mode !== 'none',
      from: BREVO_KEY ? BREVO_FROM : SMTP.from,
      dryRun: SMTP.dryRun,
      mode: mode,
      message: mode === 'brevo' ? 'Ready — sender is configured from environment variables'
        : !nodemailer ? 'nodemailer is not installed — run "npm install" in this folder'
          : (!SMTP.host || !SMTP.user || !SMTP.pass) ? 'Add BREVO_API_KEY (recommended) or SMTP_HOST/USER/PASS to .env'
            : 'Ready',
      ai: analyzeInternals.publicAiStatus(ENV),
      meeting: interviewInternals.meetingStatus(ENV),
      database: interviewInternals.databaseStatus(ENV)
    });
  }
  if (p === '/api/verify' && req.method === 'GET') return handleVerify(req, res);
  if (p === '/api/send' && req.method === 'POST') return handleSend(req, res);
  if (p === '/api/analyze') return analyzeHandler(req, res);
  if (p === '/api/interview') return interviewHandler(req, res);
  if (p === '/api/stop' && req.method === 'POST') return handleStop(req, res);

  return serveStatic(req, res);
});

server.listen(PORT, HOST, () => {
  const ready = getTransport() ? 'SMTP configured — emails can be sent.' : 'SMTP NOT configured yet (edit .env).';
  console.log('');
  console.log('  ATS Resume Checker — local mail bridge');
  console.log('  --------------------------------------');
  console.log('  App:    http://' + HOST + ':' + PORT + '/');
  console.log('  Mail:   ' + ready);
  if (!nodemailer) console.log('  NOTE:   nodemailer missing — run "npm install" in this folder.');
  console.log('  Stop:   press Ctrl+C');
  console.log('');
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.error('\n  Port ' + PORT + ' is already in use. Close the other window or set PORT=8788 in .env.\n');
  } else {
    console.error(err);
  }
  process.exit(1);
});
