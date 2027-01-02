/* Vercel serverless function: GET/POST/PATCH/DELETE /api/interviewers
   Database-backed interviewer directory used by the scheduler. */
'use strict';

const DB = require('../lib/db.js');
const Time = require('../lib/time.js');
const {
  setCors,
  sendJson,
  sendOptions,
  httpError,
  cleanLine,
  cleanEmail,
  isEmail,
  isUuid,
  readJsonBody,
  queryParam
} = require('../lib/http.js');

function serializeInterviewer(row) {
  if (!row) return null;
  return {
    id: row.id,
    name: row.name,
    role: row.role,
    email: row.email,
    createdAt: row.created_at ? new Date(row.created_at).toISOString() : null
  };
}

function validateInterviewer(body) {
  body = body && typeof body === 'object' ? body : {};
  const name = cleanLine(body.name, 120);
  const role = cleanLine(body.role, 120);
  const email = cleanEmail(body.email, 254);
  if (!name) throw httpError(400, 'Enter the interviewer name.', 'BAD_NAME');
  if (!role) throw httpError(400, 'Enter the interviewer role.', 'BAD_ROLE');
  if (!isEmail(email)) throw httpError(400, 'Enter a valid interviewer email address.', 'BAD_EMAIL');
  return { name: name, role: role, email: email };
}

function duplicateEmail() {
  return httpError(409, 'An interviewer with this email already exists.', 'DUPLICATE_EMAIL');
}

module.exports = async function handler(req, res) {
  setCors(res, 'GET, POST, PATCH, DELETE, OPTIONS');
  if (req.method === 'OPTIONS') { sendOptions(res, 'GET, POST, PATCH, DELETE, OPTIONS'); return; }
  if (['GET', 'POST', 'PATCH', 'DELETE'].indexOf(req.method) < 0) {
    res.setHeader('Allow', 'GET, POST, PATCH, DELETE, OPTIONS');
    sendJson(res, 405, { error: 'GET, POST, PATCH or DELETE only.' });
    return;
  }

  try {
    if (req.method === 'GET') {
      const result = await DB.query('SELECT id, name, role, email, created_at FROM public.interviewers ORDER BY name ASC, created_at ASC');
      sendJson(res, 200, { ok: true, interviewers: result.rows.map(serializeInterviewer) });
      return;
    }

    const id = queryParam(req, 'id');
    if (req.method === 'PATCH' || req.method === 'DELETE') {
      if (!isUuid(id)) throw httpError(400, 'Choose a valid interviewer.', 'BAD_ID');
    }

    if (req.method === 'POST') {
      const input = validateInterviewer(await readJsonBody(req));
      let row;
      try {
        const result = await DB.query(`
          INSERT INTO public.interviewers (name, role, email)
          VALUES ($1, $2, $3)
          RETURNING id, name, role, email, created_at
        `, [input.name, input.role, input.email]);
        row = result.rows[0];
      } catch (err) {
        if (err && err.code === '23505') throw duplicateEmail();
        throw err;
      }
      sendJson(res, 201, { ok: true, interviewer: serializeInterviewer(row) });
      return;
    }

    if (req.method === 'PATCH') {
      const input = validateInterviewer(await readJsonBody(req));
      let updated;
      try {
        updated = await DB.withTransaction(async function (client) {
          const existing = await client.query('SELECT id FROM public.interviewers WHERE id = $1 FOR UPDATE', [id]);
          if (!existing.rows.length) throw httpError(404, 'Interviewer not found.', 'NOT_FOUND');
          const result = await client.query(`
            UPDATE public.interviewers
               SET name = $2, role = $3, email = $4
             WHERE id = $1
             RETURNING id, name, role, email, created_at
          `, [id, input.name, input.role, input.email]);
          // Existing interviews (including pending invites) read the
          // interviewer snapshot stored on the row, so keep it in sync.
          await client.query(`
            UPDATE public.interviews
               SET interviewer_name = $2,
                   interviewer_role = $3,
                   interviewer_email = $4,
                   updated_at = now()
             WHERE interviewer_id = $1
          `, [id, input.name, input.role, input.email]);
          return result.rows[0];
        });
      } catch (err) {
        if (err && err.code === '23505') throw duplicateEmail();
        throw err;
      }
      sendJson(res, 200, { ok: true, interviewer: serializeInterviewer(updated) });
      return;
    }

    // DELETE: block only when an upcoming, non-cancelled interview still uses them.
    const deleted = await DB.withTransaction(async function (client) {
      const existing = await client.query('SELECT id, name, email FROM public.interviewers WHERE id = $1 FOR UPDATE', [id]);
      if (!existing.rows.length) throw httpError(404, 'Interviewer not found.', 'NOT_FOUND');
      const upcoming = await client.query(`
        SELECT id, round, starts_at
          FROM public.interviews
         WHERE interviewer_id = $1
           AND status <> 'cancelled'
           AND ends_at > now()
         ORDER BY starts_at ASC
         LIMIT 1
      `, [id]);
      if (upcoming.rows.length) {
        const row = upcoming.rows[0];
        const when = Time.formatInstant(row.starts_at, 'UTC');
        throw httpError(
          409,
          'Cannot delete ' + existing.rows[0].name + ' because they have an upcoming interview ('
            + (row.round || 'Interview') + ' on ' + when + '). Cancel that interview first.',
          'HAS_UPCOMING_INTERVIEW'
        );
      }
      await client.query('DELETE FROM public.interviewers WHERE id = $1', [id]);
      return true;
    });
    sendJson(res, 200, { ok: deleted, deletedId: id });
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
  serializeInterviewer: serializeInterviewer,
  validateInterviewer: validateInterviewer
};
