/* Vercel serverless function: GET/POST/PATCH/DELETE /api/interviews
   POST creates a pending interview and sends immediately only when send_at is due.
   PATCH ?id=... {action:'retry'} retries a failed invitation.
   DELETE ?id=... removes the Calendar event and marks the interview cancelled. */
'use strict';

const DB = require('../lib/db.js');
const Google = require('../lib/google.js');
const Pipeline = require('../lib/interview-pipeline.js');
const Time = require('../lib/time.js');
const {
  setCors,
  sendJson,
  sendOptions,
  httpError,
  cleanLine,
  isUuid,
  readJsonBody,
  queryParam
} = require('../lib/http.js');

function validateCreate(body) {
  body = body && typeof body === 'object' ? body : {};
  const candidateId = cleanLine(body.candidateId, 64);
  const interviewerId = cleanLine(body.interviewerId, 64);
  if (!isUuid(candidateId)) throw httpError(400, 'Choose a candidate to schedule.', 'BAD_CANDIDATE');
  if (!isUuid(interviewerId)) throw httpError(400, 'Choose a saved interviewer.', 'BAD_INTERVIEWER');
  const round = cleanLine(body.round, 120);
  if (!round) throw httpError(400, 'Enter the interview round.', 'BAD_ROUND');
  const timezone = cleanLine(body.timezone, 80);
  if (!Time.validTimeZone(timezone)) throw httpError(400, 'Enter a valid IANA time zone, for example Asia/Kolkata or UTC.', 'BAD_TIMEZONE');
  const startsAt = Time.parseInstant(body.startsAt);
  if (!startsAt) throw httpError(400, 'Enter a valid interview start date and time.', 'BAD_START');
  if (startsAt.getTime() <= Date.now()) throw httpError(400, 'Choose a future date and time for the interview.', 'PAST_START');
  const durationMinutes = body.durationMinutes === undefined || body.durationMinutes === '' ? 60 : Number(body.durationMinutes);
  if (!Number.isInteger(durationMinutes) || durationMinutes < 15 || durationMinutes > 180) {
    throw httpError(400, 'Interview duration must be between 15 and 180 minutes.', 'BAD_DURATION');
  }
  const endsAt = new Date(startsAt.getTime() + durationMinutes * 60 * 1000);
  const sendAt = Time.parseInstant(body.sendAt);
  if (!sendAt) throw httpError(400, 'Enter a valid invite send date and time.', 'BAD_SEND_AT');
  if (sendAt.getTime() > startsAt.getTime()) {
    throw httpError(400, 'The invite send time cannot be after the interview start time.', 'SEND_AFTER_START');
  }
  const provider = cleanLine(body.provider, 20).toLowerCase() || 'google';
  if (provider !== 'google' && provider !== 'jitsi') {
    throw httpError(400, 'Choose Google Meet or Jitsi Meet.', 'BAD_PROVIDER');
  }
  return {
    candidateId: candidateId,
    interviewerId: interviewerId,
    round: round,
    startsAt: startsAt,
    endsAt: endsAt,
    durationMinutes: durationMinutes,
    sendAt: sendAt,
    timezone: timezone,
    provider: provider
  };
}

function overlapMessage(kind, label, row) {
  const window = Time.formatRange(row.starts_at, row.ends_at, 'UTC');
  return (kind === 'interviewer' ? 'Interviewer ' : 'Candidate ') + label
    + ' already has an interview (' + (row.round || 'Interview') + ') overlapping ' + window + '.';
}

async function createInterview(input) {
  const saved = await DB.withTransaction(async function (client) {
    await Pipeline.refreshCandidateStatuses(client);
    const candidateResult = await client.query(
      'SELECT id, name, email, role, score, status FROM public.candidates WHERE id = $1 FOR UPDATE',
      [input.candidateId]
    );
    if (!candidateResult.rows.length) throw httpError(404, 'Candidate not found.', 'CANDIDATE_NOT_FOUND');
    const candidate = candidateResult.rows[0];
    if (candidate.status === 'rejected') {
      throw httpError(409, 'Rejected candidates cannot be scheduled.', 'CANDIDATE_REJECTED');
    }
    if (candidate.status === 'scheduled') {
      throw httpError(409, 'This candidate is already scheduled. Complete or cancel the current interview before scheduling another round.', 'CANDIDATE_SCHEDULED');
    }

    const interviewerResult = await client.query(
      'SELECT id, name, role, email FROM public.interviewers WHERE id = $1 FOR UPDATE',
      [input.interviewerId]
    );
    if (!interviewerResult.rows.length) throw httpError(404, 'Interviewer not found. Add them again.', 'INTERVIEWER_NOT_FOUND');
    const interviewer = interviewerResult.rows[0];
    if (String(candidate.email).toLowerCase() === String(interviewer.email).toLowerCase()) {
      throw httpError(400, 'Candidate and interviewer must have different email addresses.', 'SAME_EMAIL');
    }

    const candidateOverlap = await client.query(`
      SELECT id, round, starts_at, ends_at
        FROM public.interviews
       WHERE candidate_id = $1
         AND status <> 'cancelled'
         AND starts_at < $2
         AND ends_at > $3
       ORDER BY starts_at ASC
       LIMIT 1
    `, [input.candidateId, input.endsAt, input.startsAt]);
    if (candidateOverlap.rows.length) {
      throw httpError(409, overlapMessage('candidate', candidate.name, candidateOverlap.rows[0]), 'CANDIDATE_OVERLAP');
    }

    const interviewerOverlap = await client.query(`
      SELECT id, round, starts_at, ends_at
        FROM public.interviews
       WHERE interviewer_id = $1
         AND status <> 'cancelled'
         AND starts_at < $2
         AND ends_at > $3
       ORDER BY starts_at ASC
       LIMIT 1
    `, [input.interviewerId, input.endsAt, input.startsAt]);
    if (interviewerOverlap.rows.length) {
      throw httpError(409, overlapMessage('interviewer', interviewer.name, interviewerOverlap.rows[0]), 'INTERVIEWER_OVERLAP');
    }

    const inserted = await client.query(`
      INSERT INTO public.interviews (
        candidate_id, interviewer_id, interviewer_name, interviewer_email, interviewer_role,
        round, starts_at, ends_at, send_at, timezone, provider, status
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'pending')
      RETURNING id
    `, [
      input.candidateId, input.interviewerId, interviewer.name, interviewer.email, interviewer.role || '',
      input.round, input.startsAt, input.endsAt, input.sendAt, input.timezone, input.provider
    ]);

    await client.query("UPDATE public.candidates SET status = 'scheduled' WHERE id = $1", [input.candidateId]);
    return Pipeline.getInterviewById(client, inserted.rows[0].id);
  });
  return saved;
}

async function retryInterview(id) {
  await DB.withTransaction(async function (client) {
    const existing = await client.query('SELECT id, status FROM public.interviews WHERE id = $1 FOR UPDATE', [id]);
    if (!existing.rows.length) throw httpError(404, 'Interview not found.', 'NOT_FOUND');
    if (existing.rows[0].status !== 'failed') {
      throw httpError(409, 'Only failed invitations can be retried.', 'NOT_FAILED');
    }
    await client.query(`
      UPDATE public.interviews
         SET status = 'pending',
             error = NULL,
             send_at = LEAST(send_at, now()),
             updated_at = now()
       WHERE id = $1
    `, [id]);
  });
  const result = await Pipeline.processOneById(id, process.env);
  const interview = result && result.interview ? result.interview : await Pipeline.getInterviewById(null, id);
  return { interview: interview, error: result ? result.error : '' };
}

async function cancelInterview(id) {
  return DB.withTransaction(async function (client) {
    const existing = await client.query('SELECT * FROM public.interviews WHERE id = $1 FOR UPDATE', [id]);
    if (!existing.rows.length) throw httpError(404, 'Interview not found.', 'NOT_FOUND');
    const row = existing.rows[0];
    if (row.status === 'cancelled') return Pipeline.getInterviewById(client, id);
    if (row.status === 'sending') {
      const updated = new Date(row.updated_at || row.created_at || 0).getTime();
      if (Date.now() - updated < 10 * 60 * 1000) {
        throw httpError(409, 'The invitation is currently being sent. Try cancelling again in a moment.', 'INVITE_SENDING');
      }
    }
    if (row.google_event_id) {
      await Google.deleteCalendarEvent(process.env, row.google_event_id);
    }
    await client.query(`
      UPDATE public.interviews
         SET status = 'cancelled',
             error = NULL,
             updated_at = now()
       WHERE id = $1
    `, [id]);
    await Pipeline.refreshCandidateStatuses(client);
    return Pipeline.getInterviewById(client, id);
  });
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
      const id = queryParam(req, 'id');
      if (id) {
        if (!isUuid(id)) throw httpError(400, 'Choose a valid interview.', 'BAD_ID');
        const interview = await Pipeline.getInterviewById(null, id);
        if (!interview) throw httpError(404, 'Interview not found.', 'NOT_FOUND');
        sendJson(res, 200, { ok: true, interview: interview });
        return;
      }
      await Pipeline.refreshCandidateStatuses(null);
      const interviews = await Pipeline.listInterviews(null, queryParam(req, 'limit'));
      sendJson(res, 200, { ok: true, interviews: interviews });
      return;
    }

    if (req.method === 'POST') {
      const google = Google.googleSettings(process.env);
      if (!google.configured) {
        throw httpError(503, 'Google Calendar is not configured. Add ' + google.missing.join(', ') + ' before scheduling.', 'GOOGLE_NOT_CONFIGURED');
      }
      const input = validateCreate(await readJsonBody(req));
      let interview = await createInterview(input);
      let immediate = null;
      if (input.sendAt.getTime() <= Date.now()) {
        try {
          const result = await Pipeline.processOneById(interview.id, process.env);
          if (result) {
            immediate = { sent: !!result.ok, error: result.error || '' };
            if (result.interview) interview = result.interview;
          }
        } catch (err) {
          immediate = { sent: false, error: 'The interview was created, but the invitation could not be sent immediately. It will be retried by the scheduled sender.' };
        }
      }
      sendJson(res, 201, { ok: true, interview: interview, immediate: immediate });
      return;
    }

    const id = queryParam(req, 'id');
    if (!isUuid(id)) throw httpError(400, 'Choose a valid interview.', 'BAD_ID');

    if (req.method === 'PATCH') {
      const body = await readJsonBody(req);
      const action = cleanLine(body.action, 20).toLowerCase();
      if (action !== 'retry') throw httpError(400, 'Unsupported interview action.', 'BAD_ACTION');
      const google = Google.googleSettings(process.env);
      if (!google.configured) {
        throw httpError(503, 'Google Calendar is not configured. Add ' + google.missing.join(', ') + ' before retrying.', 'GOOGLE_NOT_CONFIGURED');
      }
      const result = await retryInterview(id);
      sendJson(res, 200, {
        ok: result.interview && result.interview.status === 'sent',
        interview: result.interview,
        error: result.error || (result.interview && result.interview.error) || ''
      });
      return;
    }

    const interview = await cancelInterview(id);
    sendJson(res, 200, { ok: true, interview: interview });
  } catch (err) {
    if (err && err.status && err.status < 500) {
      sendJson(res, err.status, { error: err.message, code: err.code || 'BAD_REQUEST' });
      return;
    }
    if (err && (err.code === 'GOOGLE_NOT_CONFIGURED' || err.code === 'GOOGLE_AUTH_FAILED' || err.code === 'GOOGLE_CALENDAR_FAILED')) {
      sendJson(res, 503, { error: err.message, code: err.code });
      return;
    }
    const mapped = DB.publicDbError(err);
    sendJson(res, mapped.status, { error: mapped.error, code: mapped.code });
  }
};

module.exports._internals = {
  validateCreate: validateCreate,
  overlapMessage: overlapMessage,
  createInterview: createInterview,
  retryInterview: retryInterview,
  cancelInterview: cancelInterview
};
