/* Shared serverless helpers: CORS, JSON responses, body parsing, and input limits. */
'use strict';

const DEFAULT_BODY_BYTES = 64 * 1024;

function setCors(res, methods) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', methods || 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Cache-Control', 'no-store');
}

function sendJson(res, status, payload) {
  if (res.headersSent) return;
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(payload));
}

function sendOptions(res, methods) {
  setCors(res, methods);
  res.statusCode = 204;
  res.end();
}

function httpError(status, message, code, extra) {
  const err = new Error(message);
  err.status = status;
  if (code) err.code = code;
  if (extra && typeof extra === 'object') Object.assign(err, extra);
  return err;
}

function cleanLine(value, max) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max || 200);
}

function cleanEmail(value, max) {
  return cleanLine(value, max || 254).toLowerCase();
}

function isEmail(value) {
  const email = String(value || '').trim();
  return email.length <= 254 && /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]{2,}$/.test(email);
}

function isUuid(value) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(String(value || ''));
}

function parseJsonValue(value) {
  if (value === undefined || value === null) return {};
  let parsed = value;
  if (Buffer.isBuffer(parsed)) parsed = parsed.toString('utf8');
  if (typeof parsed === 'string') {
    if (!parsed.trim()) return {};
    parsed = JSON.parse(parsed);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('bad shape');
  return parsed;
}

function readJsonBody(req, limitBytes) {
  const limit = limitBytes || DEFAULT_BODY_BYTES;
  if (req.body !== undefined) {
    let value;
    try { value = parseJsonValue(req.body); }
    catch (e) { return Promise.reject(httpError(400, 'Invalid JSON body.', 'BAD_JSON')); }
    let encoded;
    try { encoded = JSON.stringify(value); }
    catch (e) { return Promise.reject(httpError(400, 'Invalid JSON body.', 'BAD_JSON')); }
    if (Buffer.byteLength(encoded) > limit) {
      return Promise.reject(httpError(413, 'Request body is too large.', 'BODY_TOO_LARGE'));
    }
    return Promise.resolve(value);
  }
  return new Promise(function (resolve, reject) {
    let size = 0;
    const chunks = [];
    let settled = false;
    req.on('data', function (chunk) {
      if (settled) return;
      size += chunk.length;
      if (size > limit) {
        settled = true;
        reject(httpError(413, 'Request body is too large.', 'BODY_TOO_LARGE'));
        if (typeof req.resume === 'function') req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', function () {
      if (settled) return;
      settled = true;
      try {
        resolve(parseJsonValue(Buffer.concat(chunks).toString('utf8')));
      } catch (e) {
        reject(httpError(400, 'Invalid JSON body.', 'BAD_JSON'));
      }
    });
    req.on('error', function (err) {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

function queryParam(req, name) {
  try {
    const url = new URL(req.url || '/', 'http://localhost');
    return url.searchParams.get(name) || '';
  } catch (e) {
    return '';
  }
}

function bearerToken(req) {
  const raw = req.headers && (req.headers.authorization || req.headers.Authorization);
  const value = Array.isArray(raw) ? raw[0] : String(raw || '');
  const match = /^Bearer\s+(.+)$/i.exec(value.trim());
  return match ? match[1].trim() : '';
}

module.exports = {
  DEFAULT_BODY_BYTES,
  setCors,
  sendJson,
  sendOptions,
  httpError,
  cleanLine,
  cleanEmail,
  isEmail,
  isUuid,
  readJsonBody,
  queryParam,
  bearerToken
};
