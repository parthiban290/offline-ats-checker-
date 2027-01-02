/* Vercel serverless function: GET/POST /api/candidates
   GET  -> database-backed selected/waiting candidates + scheduler counts
   POST -> upsert a candidate by email from Single/Bulk decisions or manual entry */
'use strict';

const DB = require('../lib/db.js');
const Pipeline = require('../lib/interview-pipeline.js');
const {
  setCors,
  sendJson,
  sendOptions,
  httpError,
  cleanLine,
  cleanEmail,
  isEmail,
  readJsonBody
} = require('../lib/http.js');

function serializeCandidate(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name || 'Candidate',
    email: row.email || '',
    role: row.role || '',
    score: row.score === null || row.score === undefined ? null : Number(row.score),
    status: row.status,
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : null
  };
}

function validateCandidate(body) {
  body = body && typeof body === 'object' ? body : {};
  const email = cleanEmail(body.email, 254);
  if (!isEmail(email)) throw httpError(400, 'Enter a valid candidate email address.', 'BAD_EMAIL');
  const name = cleanLine(body.name, 120) || 'Candidate';
  const role = cleanLine(body.role, 160);
  const status = cleanLine(body.status, 20).toLowerCase();
  if (status !== 'selected' && status !== 'rejected') {
    throw httpError(400, 'Candidate status must be selected or rejected.', 'BAD_STATUS');
  }
  let score = null;
  if (body.score !== undefined && body.score !== null && body.score !== '') {
    score = Number(body.score);
    if (!Number.isFinite(score) || score < 0 || score > 100) {
      throw httpError(400, 'Candidate score must be between 0 and 100.', 'BAD_SCORE');
    }
    score = Math.round(score);
  }
  return { name: name, email: email, role: role, score: score, status: status };
}

async function upsertCandidate(input) {
  return DB.withTransaction(async function (client) {
    const result = await client.query(`
      INSERT INTO public.candidates (name, email, role, score, status)
      VALUES ($1, $2, $3, $4, $5)
      ON CONFLICT (email) DO UPDATE
         SET name = CASE
               WHEN EXCLUDED.name <> '' AND EXCLUDED.name <> 'Candidate' THEN EXCLUDED.name
               ELSE public.candidates.name
             END,
             role = CASE WHEN EXCLUDED.role <> '' THEN EXCLUDED.role ELSE public.candidates.role END,
             score = COALESCE(EXCLUDED.score, public.candidates.score),
             status = CASE
               WHEN EXCLUDED.status = 'rejected' THEN 'rejected'
               WHEN public.candidates.status IN ('selected', 'rejected') THEN 'selected'
               ELSE public.candidates.status
             END
      RETURNING id, name, email, role, score, status, created_at
    `, [input.name, input.email, input.role, input.score, input.status]);
    const saved = result.rows[0];
    // A re-selected candidate may still have an upcoming or past interview;
    // derive scheduled/interviewed again without touching rejected rows.
    const refreshed = await Pipeline.refreshCandidateStatus(client, saved.id);
    return serializeCandidate(refreshed || saved);
  });
}

module.exports = async function handler(req, res) {
  setCors(res, 'GET, POST, OPTIONS');
  if (req.method === 'OPTIONS') { sendOptions(res, 'GET, POST, OPTIONS'); return; }
  if (req.method !== 'GET' && req.method !== 'POST') {
    res.setHeader('Allow', 'GET, POST, OPTIONS');
    sendJson(res, 405, { error: 'GET or POST only.' });
    return;
  }

  try {
    if (req.method === 'GET') {
      const data = await DB.withTransaction(async function (client) {
        await Pipeline.refreshCandidateStatuses(client);
        const candidates = await Pipeline.listWaitingCandidates(client);
        const summary = await Pipeline.candidateSummary(client);
        return { candidates: candidates, summary: summary };
      });
      sendJson(res, 200, { ok: true, candidates: data.candidates, summary: data.summary });
      return;
    }

    const input = validateCandidate(await readJsonBody(req));
    const candidate = await upsertCandidate(input);
    sendJson(res, 200, { ok: true, candidate: candidate });
  } catch (err) {
    if (err && err.status && err.status < 500) {
      sendJson(res, err.status, { error: err.message, code: err.code || 'BAD_REQUEST' });
      return;
    }
    const mapped = DB.publicDbError(err);
    sendJson(res, mapped.status, { error: mapped.error, code: mapped.code });
  }
};

module.exports._internals = {
  serializeCandidate: serializeCandidate,
  validateCandidate: validateCandidate,
  upsertCandidate: upsertCandidate
};
