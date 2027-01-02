/* Interview sending pipeline: candidate status transitions, atomic claiming,
   Google Calendar delivery, and duplicate-event protection. */
'use strict';

const DB = require('./db.js');
const Google = require('./google.js');
const Time = require('./time.js');

function toIso(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
}

const INTERVIEW_SELECT = `
  SELECT i.*, c.name AS candidate_name, c.email AS candidate_email,
         c.role AS candidate_role
    FROM public.interviews i
    JOIN public.candidates c ON c.id = i.candidate_id`;

function serializeInterview(row) {
  if (!row) return null;
  return {
    id: row.id,
    candidateId: row.candidate_id,
    candidateName: row.candidate_name || 'Candidate',
    candidateEmail: row.candidate_email || '',
    candidateRole: row.candidate_role || '',
    interviewerId: row.interviewer_id || null,
    interviewerName: row.interviewer_name || 'Interviewer',
    interviewerEmail: row.interviewer_email || '',
    interviewerRole: row.interviewer_role || '',
    round: row.round || 'Interview',
    startsAt: toIso(row.starts_at),
    endsAt: toIso(row.ends_at),
    sendAt: toIso(row.send_at),
    timezone: row.timezone || 'UTC',
    provider: row.provider || 'google',
    status: row.status || 'pending',
    meetLink: row.meet_link || '',
    googleEventId: row.google_event_id || '',
    error: row.error || '',
    sentAt: toIso(row.sent_at),
    createdAt: toIso(row.created_at)
  };
}

/* Move scheduled/interviewed candidates forward based on their interviews.
   Rejected candidates are never changed. */
async function refreshCandidateStatuses(db) {
  const runner = db || { query: function (text, params) { return DB.query(text, params); } };
  await runner.query(`
    UPDATE public.candidates c
       SET status = s.next_status
      FROM (
        SELECT c2.id,
               CASE
                 WHEN EXISTS (
                   SELECT 1 FROM public.interviews i
                    WHERE i.candidate_id = c2.id
                      AND i.status <> 'cancelled'
                      AND i.ends_at > now()
                 ) THEN 'scheduled'
                 WHEN EXISTS (
                   SELECT 1 FROM public.interviews i
                    WHERE i.candidate_id = c2.id
                      AND i.status <> 'cancelled'
                      AND i.ends_at <= now()
                 ) THEN 'interviewed'
                 ELSE 'selected'
               END AS next_status
          FROM public.candidates c2
         WHERE c2.status IN ('scheduled', 'interviewed')
      ) s
     WHERE c.id = s.id
       AND c.status <> s.next_status
  `);
}

/* Recompute one candidate's derived status after an upsert. Rejected
   candidates are left untouched, and only the target row is locked. */
async function refreshCandidateStatus(db, candidateId) {
  const runner = db || { query: function (text, params) { return DB.query(text, params); } };
  const result = await runner.query(`
    UPDATE public.candidates c
       SET status = CASE
         WHEN EXISTS (
           SELECT 1 FROM public.interviews i
            WHERE i.candidate_id = c.id
              AND i.status <> 'cancelled'
              AND i.ends_at > now()
         ) THEN 'scheduled'
         WHEN EXISTS (
           SELECT 1 FROM public.interviews i
            WHERE i.candidate_id = c.id
              AND i.status <> 'cancelled'
              AND i.ends_at <= now()
         ) THEN 'interviewed'
         ELSE 'selected'
       END
     WHERE c.id = $1
       AND c.status IN ('selected', 'interviewed')
     RETURNING id, name, email, role, score, status, created_at
  `, [candidateId]);
  return result.rows[0] || null;
}

async function candidateSummary(db) {
  const runner = db || { query: function (text, params) { return DB.query(text, params); } };
  const result = await runner.query(`
    SELECT
      COUNT(*) FILTER (WHERE status <> 'rejected')::int AS selected,
      COUNT(*) FILTER (WHERE status = 'scheduled')::int AS scheduled,
      COUNT(*) FILTER (WHERE status IN ('selected', 'interviewed'))::int AS waiting,
      COUNT(*) FILTER (WHERE status = 'interviewed')::int AS interviewed
    FROM public.candidates
  `);
  const row = result.rows[0] || {};
  return {
    selected: Number(row.selected || 0),
    scheduled: Number(row.scheduled || 0),
    waiting: Number(row.waiting || 0),
    interviewed: Number(row.interviewed || 0)
  };
}

async function listWaitingCandidates(db) {
  const runner = db || { query: function (text, params) { return DB.query(text, params); } };
  const result = await runner.query(`
    SELECT id, name, email, role, score, status, created_at
      FROM public.candidates
     WHERE status IN ('selected', 'interviewed')
     ORDER BY score DESC NULLS LAST, created_at ASC
  `);
  return result.rows.map(function (row) {
    return {
      id: row.id,
      name: row.name,
      email: row.email,
      role: row.role || '',
      score: row.score === null || row.score === undefined ? null : Number(row.score),
      status: row.status,
      createdAt: toIso(row.created_at)
    };
  });
}

async function listInterviews(db, limit) {
  const runner = db || { query: function (text, params) { return DB.query(text, params); } };
  const max = Math.max(1, Math.min(500, Number(limit) || 200));
  const result = await runner.query(INTERVIEW_SELECT + ' ORDER BY i.created_at DESC LIMIT $1', [max]);
  return result.rows.map(serializeInterview);
}

async function getInterviewById(db, id) {
  const runner = db || { query: function (text, params) { return DB.query(text, params); } };
  const result = await runner.query(INTERVIEW_SELECT + ' WHERE i.id = $1', [id]);
  return result.rows[0] ? serializeInterview(result.rows[0]) : null;
}

function roomSlug(value, fallback, max) {
  const slug = String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max || 32)
    .replace(/-+$/g, '');
  return slug || fallback;
}

function jitsiBaseUrl(env) {
  const raw = String((env && env.MEETING_BASE_URL) || '').trim() || 'https://meet.jit.si';
  let parsed;
  try { parsed = new URL(raw); } catch (e) {
    throw Object.assign(new Error('MEETING_BASE_URL is not a valid URL.'), { code: 'GOOGLE_CALENDAR_FAILED' });
  }
  const localHttp = parsed.protocol === 'http:' && /^(localhost|127\.0\.0\.1)$/i.test(parsed.hostname);
  if ((parsed.protocol !== 'https:' && !localHttp) || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw Object.assign(new Error('MEETING_BASE_URL must be an https URL without credentials, query, or hash.'), { code: 'GOOGLE_CALENDAR_FAILED' });
  }
  return (parsed.origin + parsed.pathname).replace(/\/+$/, '');
}

function jitsiLinkFor(row, env) {
  const base = jitsiBaseUrl(env);
  const room = [
    roomSlug(row.round, 'interview', 28),
    roomSlug(row.candidate_name, 'candidate', 26),
    String(row.id || '').replace(/[^a-z0-9]/gi, '').slice(0, 8)
  ].filter(Boolean).join('-');
  return base + '/' + room;
}

function calendarInput(row, joinUrl) {
  return {
    id: row.id,
    round: row.round || 'Interview',
    candidateName: row.candidate_name || 'Candidate',
    candidateEmail: row.candidate_email,
    candidateRole: row.candidate_role || '',
    interviewerName: row.interviewer_name || 'Interviewer',
    interviewerEmail: row.interviewer_email,
    interviewerRole: row.interviewer_role || '',
    startsAt: toIso(row.starts_at),
    endsAt: toIso(row.ends_at),
    timezone: row.timezone,
    provider: row.provider || 'google',
    joinUrl: joinUrl || ''
  };
}

/* Create or update the single Google Calendar event for an interview.
   An existing google_event_id is updated, never re-created. */
async function deliverInterview(row, env) {
  const startsAt = new Date(row.starts_at);
  if (!Number.isFinite(startsAt.getTime()) || startsAt.getTime() <= Date.now()) {
    throw Object.assign(new Error('The interview start time has already passed. Cancel it and schedule a new time.'), {
      code: 'INTERVIEW_STARTED'
    });
  }
  const provider = row.provider === 'jitsi' ? 'jitsi' : 'google';
  const jitsiLink = provider === 'jitsi' ? (row.meet_link || jitsiLinkFor(row, env)) : '';
  const eventId = row.google_event_id || '';
  let meetLink = row.meet_link || jitsiLink || '';

  if (eventId) {
    if (provider === 'google' && !meetLink) {
      const existing = await Google.getCalendarEvent(env, eventId);
      meetLink = existing.meetLink || '';
      if (!meetLink) {
        const err = Object.assign(new Error('The existing Google Calendar event has no Google Meet link.'), { code: 'GOOGLE_CALENDAR_FAILED' });
        err.calendarEventId = eventId;
        throw err;
      }
    }
    const updated = await Google.updateCalendarEvent(env, eventId, calendarInput(row, meetLink));
    return {
      googleEventId: updated.eventId || eventId,
      meetLink: meetLink || updated.meetLink || jitsiLink,
      created: false
    };
  }

  const created = await Google.createCalendarEvent(env, calendarInput(row, jitsiLink));
  return {
    googleEventId: created.eventId,
    meetLink: provider === 'jitsi' ? jitsiLink : created.meetLink,
    created: true
  };
}

async function markSent(id, result) {
  const response = await DB.query(`
    UPDATE public.interviews
       SET status = 'sent',
           meet_link = $2,
           google_event_id = $3,
           error = NULL,
           sent_at = now(),
           updated_at = now()
     WHERE id = $1
       AND status = 'sending'
     RETURNING id
  `, [id, result.meetLink || null, result.googleEventId || null]);
  if (!response.rows.length) return getInterviewById(null, id);
  return getInterviewById(null, id);
}

async function markFailed(id, err) {
  const message = String((err && err.message) || err || 'Could not send the calendar invitation.').slice(0, 1000);
  const eventId = (err && err.calendarEventId) || null;
  const meetLink = (err && err.meetLink) || null;
  await DB.query(`
    UPDATE public.interviews
       SET status = 'failed',
           error = $2,
           google_event_id = COALESCE(NULLIF($3, ''), google_event_id),
           meet_link = COALESCE(NULLIF($4, ''), meet_link),
           updated_at = now()
     WHERE id = $1
       AND status = 'sending'
  `, [id, message, eventId, meetLink]);
  return getInterviewById(null, id);
}

async function sendClaimedInterview(row, env) {
  let result;
  try {
    result = await deliverInterview(row, env);
  } catch (err) {
    const failed = await markFailed(row.id, err);
    return { ok: false, interview: failed, error: String((err && err.message) || err) };
  }
  try {
    const sent = await markSent(row.id, result);
    return { ok: true, interview: sent, error: '' };
  } catch (err) {
    const failed = await markFailed(row.id, err);
    return { ok: false, interview: failed, error: String((err && err.message) || err) };
  }
}

async function claimDue(client, limit) {
  const response = await client.query(`
    WITH due AS (
      SELECT id
        FROM public.interviews
       WHERE (status = 'pending' AND send_at <= now())
          OR (status = 'sending' AND updated_at < now() - interval '10 minutes')
       ORDER BY send_at ASC, created_at ASC
       FOR UPDATE SKIP LOCKED
       LIMIT $1
    )
    UPDATE public.interviews i
       SET status = 'sending',
           error = NULL,
           updated_at = now()
      FROM due
     WHERE i.id = due.id
    RETURNING i.id
  `, [limit]);
  const ids = response.rows.map(function (r) { return r.id; });
  if (!ids.length) return [];
  const rows = await client.query(INTERVIEW_SELECT + ' WHERE i.id = ANY($1::uuid[]) ORDER BY i.send_at ASC, i.created_at ASC', [ids]);
  return rows.rows;
}

async function claimOne(client, id) {
  const response = await client.query(`
    WITH target AS (
      SELECT id
        FROM public.interviews
       WHERE id = $1
         AND status = 'pending'
         AND send_at <= now()
       FOR UPDATE SKIP LOCKED
    )
    UPDATE public.interviews i
       SET status = 'sending',
           error = NULL,
           updated_at = now()
      FROM target
     WHERE i.id = target.id
    RETURNING i.id
  `, [id]);
  if (!response.rows.length) return null;
  const rows = await client.query(INTERVIEW_SELECT + ' WHERE i.id = $1', [id]);
  return rows.rows[0] || null;
}

async function processDue(env, limit) {
  const max = Math.max(1, Math.min(5, Number(limit) || 5));
  const claimed = await DB.withTransaction(function (client) { return claimDue(client, max); }, env);
  const results = [];
  for (let i = 0; i < claimed.length; i++) {
    results.push(await sendClaimedInterview(claimed[i], env || process.env));
  }
  return {
    processed: results.length,
    sent: results.filter(function (r) { return r.ok; }).length,
    failed: results.filter(function (r) { return !r.ok; }).length,
    results: results
  };
}

/* Claim and send one specific pending interview immediately. Rows whose
   send_at is still in the future are left untouched. */
async function processOneById(id, env) {
  const row = await DB.withTransaction(function (client) { return claimOne(client, id); }, env);
  if (!row) return null;
  return sendClaimedInterview(row, env || process.env);
}

module.exports = {
  INTERVIEW_SELECT,
  serializeInterview,
  refreshCandidateStatuses,
  refreshCandidateStatus,
  candidateSummary,
  listWaitingCandidates,
  listInterviews,
  getInterviewById,
  jitsiBaseUrl,
  jitsiLinkFor,
  deliverInterview,
  processDue,
  processOneById
};
