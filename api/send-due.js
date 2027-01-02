/* Vercel serverless function: GET/POST /api/send-due
   Protected by Authorization: Bearer <CRON_SECRET>. Claims at most five due
   interviews in one SKIP LOCKED update and sends each invitation once. */
'use strict';

const crypto = require('crypto');
const DB = require('../lib/db.js');
const Google = require('../lib/google.js');
const Pipeline = require('../lib/interview-pipeline.js');
const { sendJson, bearerToken } = require('../lib/http.js');

function safeEqual(a, b) {
  const left = Buffer.from(String(a || ''));
  const right = Buffer.from(String(b || ''));
  return left.length === right.length && left.length > 0 && crypto.timingSafeEqual(left, right);
}

module.exports = async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST');
    sendJson(res, 405, { error: 'GET or POST only.' });
    return;
  }
  const secret = String(process.env.CRON_SECRET || '').trim();
  if (!secret) {
    sendJson(res, 503, { error: 'CRON_SECRET is not configured on the server.', code: 'CRON_NOT_CONFIGURED' });
    return;
  }
  const token = bearerToken(req);
  if (!safeEqual(token, secret)) {
    res.setHeader('WWW-Authenticate', 'Bearer');
    sendJson(res, 401, { error: 'Unauthorized.', code: 'UNAUTHORIZED' });
    return;
  }
  const google = Google.googleSettings(process.env);
  if (!google.configured) {
    sendJson(res, 503, {
      error: 'Google Calendar is not configured. Add ' + google.missing.join(', ') + '.',
      code: 'GOOGLE_NOT_CONFIGURED'
    });
    return;
  }

  try {
    const result = await Pipeline.processDue(process.env, 5);
    sendJson(res, 200, {
      ok: result.failed === 0,
      processed: result.processed,
      sent: result.sent,
      failed: result.failed,
      results: result.results
    });
  } catch (err) {
    const mapped = DB.publicDbError(err);
    sendJson(res, mapped.status, { error: mapped.error, code: mapped.code });
  }
};

module.exports._internals = { safeEqual: safeEqual };
