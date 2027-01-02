/* Backend contract checks for the Postgres/Google Calendar interview pipeline.
   Run: node test/interview.test.js
   No live database or Google account is required: DB calls and fetch are stubbed. */
'use strict';

const fs = require('fs');
const path = require('path');

const http = require('../lib/http.js');
const Time = require('../lib/time.js');
const Google = require('../lib/google.js');
const DB = require('../lib/db.js');
const Pipeline = require('../lib/interview-pipeline.js');
const candidatesApi = require('../api/candidates.js');
const interviewersApi = require('../api/interviewers.js');
const interviewsApi = require('../api/interviews.js');
const sendDueApi = require('../api/send-due.js');
const statusApi = require('../api/status.js');

const ROOT = path.join(__dirname, '..');
let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
  } catch (err) {
    failed++;
    console.error('FAIL: ' + name + '\n  ' + (err && err.stack ? err.stack.split('\n').slice(0, 4).join('\n  ') : err));
  }
}

function ok(cond, label, extra) {
  if (!cond) {
    const err = new Error(label + (extra !== undefined ? ' -> ' + JSON.stringify(extra) : ''));
    err.stack = 'AssertionError: ' + err.message + '\n' + String(err.stack || '').split('\n').slice(1).join('\n');
    throw err;
  }
}

function read(rel) { return fs.readFileSync(path.join(ROOT, rel), 'utf8'); }
function norm(value) { return String(value || '').replace(/\s+/g, ' ').trim(); }

const ENV_KEYS = [
  'DATABASE_URL', 'CRON_SECRET', 'DRY_RUN',
  'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REFRESH_TOKEN', 'GOOGLE_CALENDAR_ID',
  'MEETING_BASE_URL'
];

async function withEnv(vars, fn) {
  const keys = Array.from(new Set(ENV_KEYS.concat(Object.keys(vars || {}))));
  const saved = {};
  keys.forEach(function (key) { saved[key] = process.env[key]; delete process.env[key]; });
  Object.keys(vars || {}).forEach(function (key) {
    if (vars[key] === undefined || vars[key] === null) delete process.env[key];
    else process.env[key] = vars[key];
  });
  const savedFetch = global.fetch;
  try { return await fn(); }
  finally {
    keys.forEach(function (key) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    });
    global.fetch = savedFetch;
  }
}

async function withPatches(target, patches, fn) {
  const saved = {};
  Object.keys(patches).forEach(function (key) { saved[key] = target[key]; target[key] = patches[key]; });
  try { return await fn(); }
  finally { Object.keys(patches).forEach(function (key) { target[key] = saved[key]; }); }
}

function makeRes() {
  return {
    statusCode: 0,
    headers: {},
    headersSent: false,
    body: '',
    setHeader: function (key, value) { this.headers[String(key).toLowerCase()] = value; },
    end: function (chunk) {
      this.headersSent = true;
      this.body = chunk === undefined ? '' : String(chunk);
    }
  };
}

async function invoke(handler, opts) {
  opts = opts || {};
  const headers = {};
  Object.keys(opts.headers || {}).forEach(function (key) { headers[key.toLowerCase()] = opts.headers[key]; });
  const req = { method: opts.method || 'GET', url: opts.url || '/', headers: headers };
  if (Object.prototype.hasOwnProperty.call(opts, 'body')) req.body = opts.body;
  const res = makeRes();
  await handler(req, res);
  let body = null;
  try { body = res.body ? JSON.parse(res.body) : null; } catch (e) { body = null; }
  return { status: res.statusCode, headers: res.headers, raw: res.body, body: body };
}

function jsonResponse(data, status) {
  const code = status || 200;
  return {
    ok: code >= 200 && code < 300,
    status: code,
    json: async function () { return data; },
    text: async function () { return data === undefined ? '' : JSON.stringify(data); }
  };
}

function emptyResponse(status) {
  return {
    ok: status >= 200 && status < 300,
    status: status,
    json: async function () { return {}; },
    text: async function () { return ''; }
  };
}

function stubFetch(responder) {
  const calls = [];
  global.fetch = async function (url, options) {
    const call = { url: String(url), options: options || {} };
    try { call.json = options && options.body ? JSON.parse(options.body) : null; } catch (e) { call.json = null; }
    calls.push(call);
    return responder(call);
  };
  return calls;
}

const GOOGLE_ENV = {
  GOOGLE_CLIENT_ID: 'client-id-test',
  GOOGLE_CLIENT_SECRET: 'client-secret-test',
  GOOGLE_REFRESH_TOKEN: 'refresh-token-test',
  GOOGLE_CALENDAR_ID: 'primary'
};

const CAND_ID = '22222222-2222-4222-8222-222222222222';
const INT_ID = '33333333-3333-4333-8333-333333333333';
const INTERVIEW_ID = '11111111-1111-4111-8111-111111111111';

function validPayload(overrides) {
  const start = new Date(Date.now() + 3 * 3600 * 1000);
  const send = new Date(Date.now() + 60 * 1000);
  return Object.assign({
    candidateId: CAND_ID,
    interviewerId: INT_ID,
    round: 'Technical Interview',
    startsAt: start.toISOString(),
    sendAt: send.toISOString(),
    durationMinutes: 45,
    timezone: 'Asia/Kolkata',
    provider: 'google'
  }, overrides || {});
}

function interviewRow(overrides) {
  const starts = new Date(Date.now() + 3 * 3600 * 1000);
  return Object.assign({
    id: INTERVIEW_ID,
    candidate_id: CAND_ID,
    candidate_name: 'Jane Doe',
    candidate_email: 'jane@example.com',
    candidate_role: 'Backend Engineer',
    interviewer_id: INT_ID,
    interviewer_name: 'Priya',
    interviewer_email: 'priya@example.com',
    interviewer_role: 'Engineering Manager',
    round: 'Technical Interview',
    starts_at: starts,
    ends_at: new Date(starts.getTime() + 45 * 60 * 1000),
    send_at: new Date(Date.now() - 60 * 1000),
    timezone: 'Asia/Kolkata',
    provider: 'google',
    status: 'pending',
    meet_link: null,
    google_event_id: null,
    error: null,
    sent_at: null,
    created_at: new Date(),
    updated_at: new Date()
  }, overrides || {});
}

function createInterviewClient(opts) {
  opts = opts || {};
  const state = {
    calls: [],
    candidate: Object.assign({
      id: CAND_ID, name: 'Jane Doe', email: 'jane@example.com', role: 'Backend Engineer', score: 84, status: 'selected'
    }, opts.candidate || {}),
    interviewer: Object.assign({
      id: INT_ID, name: 'Priya', role: 'Engineering Manager', email: 'priya@example.com'
    }, opts.interviewer || {}),
    candidateOverlap: opts.candidateOverlap || null,
    interviewerOverlap: opts.interviewerOverlap || null,
    inserted: null,
    insertedId: opts.interviewId || INTERVIEW_ID,
    interview: null
  };
  const client = {
    state: state,
    query: async function (text, params) {
      const q = norm(text);
      const p = params || [];
      state.calls.push({ sql: q, params: p });
      if (q.startsWith('UPDATE public.candidates c')) return { rows: [] };
      if (q.includes('SELECT id, name, email, role, score, status FROM public.candidates WHERE id = $1')) {
        return { rows: state.candidate ? [state.candidate] : [] };
      }
      if (q.includes('SELECT id, name, role, email FROM public.interviewers WHERE id = $1')) {
        return { rows: state.interviewer ? [state.interviewer] : [] };
      }
      if (q.includes('FROM public.interviews') && q.includes('WHERE candidate_id = $1')) {
        return { rows: state.candidateOverlap ? [state.candidateOverlap] : [] };
      }
      if (q.includes('FROM public.interviews') && q.includes('WHERE interviewer_id = $1')) {
        return { rows: state.interviewerOverlap ? [state.interviewerOverlap] : [] };
      }
      if (q.startsWith('INSERT INTO public.interviews')) {
        state.inserted = p;
        return { rows: [{ id: state.insertedId }] };
      }
      if (q === "UPDATE public.candidates SET status = 'scheduled' WHERE id = $1") return { rows: [] };
      if (q.includes('FROM public.interviews i') && q.includes('WHERE i.id = $1')) {
        if (!state.interview && state.inserted) {
          state.interview = interviewRow({
            id: state.insertedId,
            candidate_id: state.inserted[0],
            interviewer_id: state.inserted[1],
            interviewer_name: state.inserted[2],
            interviewer_email: state.inserted[3],
            interviewer_role: state.inserted[4],
            round: state.inserted[5],
            starts_at: state.inserted[6],
            ends_at: state.inserted[7],
            send_at: state.inserted[8],
            timezone: state.inserted[9],
            provider: state.inserted[10],
            status: 'pending',
            candidate_name: state.candidate ? state.candidate.name : 'Jane Doe',
            candidate_email: state.candidate ? state.candidate.email : 'jane@example.com',
            candidate_role: state.candidate ? state.candidate.role : ''
          });
        }
        return { rows: state.interview ? [state.interview] : [] };
      }
      throw new Error('Unexpected SQL in createInterview test: ' + q.slice(0, 140));
    }
  };
  return client;
}

async function withCreateClient(opts, fn) {
  const client = createInterviewClient(opts);
  const calls = { count: 0 };
  await withPatches(DB, {
    withTransaction: async function (work) { calls.count++; return work(client); }
  }, async function () { return fn(client, calls); });
}

async function expectHttpError(fn, status, code) {
  let caught = null;
  try { await fn(); } catch (err) { caught = err; }
  ok(caught && caught.status === status && caught.code === code,
    'expected HTTP error ' + status + ' ' + code, caught && { status: caught.status, code: caught.code, message: caught.message });
  return caught;
}

(async function main() {
  await test('http helpers validate emails, UUIDs, lines and bearer tokens', async () => {
    ok(http.isEmail('jane@example.com'), 'valid email');
    ok(!http.isEmail('jane@example'), 'missing TLD rejected');
    ok(!http.isEmail('a@b.c, d@e.fg'), 'comma rejected');
    ok(!http.isEmail('x'.repeat(250) + '@example.com'), 'overlong email rejected');
    ok(http.isUuid(CAND_ID) && !http.isUuid('not-a-uuid'), 'UUID validation');
    ok(http.cleanLine('  Jane\u0000   Doe  ', 100) === 'Jane Doe', 'cleanLine strips controls and collapses whitespace');
    ok(http.cleanEmail('  Jane.Doe@Example.COM ') === 'jane.doe@example.com', 'cleanEmail lowercases');
    ok(http.bearerToken({ headers: { authorization: 'Bearer abc123' } }) === 'abc123', 'bearer extraction');
    ok(http.bearerToken({ headers: { Authorization: 'bearer token' } }) === 'token', 'bearer case-insensitive');
    ok(http.bearerToken({ headers: { authorization: 'Basic xyz' } }) === '', 'non-bearer ignored');
    ok(http.queryParam({ url: '/api/interviews?id=' + INTERVIEW_ID + '&x=1' }, 'id') === INTERVIEW_ID, 'query param');
  });

  await test('readJsonBody enforces JSON shape and body limits', async () => {
    await withPatches(DB, {
      withTransaction: async function () { return { candidates: [], summary: { selected: 0, scheduled: 0, waiting: 0, interviewed: 0 } }; }
    }, async function () {
      const tooBig = await invoke(candidatesApi, { method: 'POST', body: { status: 'selected', email: 'a@example.com', padding: 'x'.repeat(70 * 1024) } });
      ok(tooBig.status === 413 && tooBig.body.code === 'BODY_TOO_LARGE', 'oversized JSON rejected', tooBig.body);
      const bad = await invoke(candidatesApi, { method: 'POST', body: '{bad json' });
      ok(bad.status === 400 && bad.body.code === 'BAD_JSON', 'bad JSON rejected', bad.body);
    });
  });

  await test('time helpers parse strict ISO instants and reject impossible dates', async () => {
    ok(Time.validTimeZone('Asia/Kolkata') && !Time.validTimeZone('Mars/Olympus'), 'IANA timezone validation');
    ok(Time.parseInstant('2027-01-15T04:30:00.000Z').toISOString() === '2027-01-15T04:30:00.000Z', 'UTC ISO parsed');
    ok(Time.parseInstant('2027-01-15T10:00:00+05:30').toISOString() === '2027-01-15T04:30:00.000Z', 'offset ISO parsed');
    ok(Time.parseInstant('2027-02-30T10:00:00Z') === null, 'impossible calendar day rejected');
    ok(Time.parseInstant('2027-01-15T24:00:00Z') === null, 'impossible hour rejected');
    ok(Time.parseInstant('2027-01-15T10:00:00') === null, 'missing timezone offset rejected');
    ok(Time.parseInstant('not-a-date') === null, 'garbage rejected');
    const formatted = Time.formatRange(new Date('2027-01-15T04:30:00Z'), new Date('2027-01-15T05:15:00Z'), 'UTC');
    ok(/Jan 15, 2027/.test(formatted) && formatted.includes('UTC'), 'range formatting', formatted);
  });

  await test('DB error mapping is safe and schema-aware', async () => {
    const missing = DB.publicDbError({ code: '42P01' });
    ok(missing.status === 503 && missing.code === 'DATABASE_SCHEMA_MISSING', 'missing table maps to 503', missing);
    const duplicate = DB.publicDbError({ code: '23505' });
    ok(duplicate.status === 409 && duplicate.code === 'DUPLICATE', 'unique violation maps to 409', duplicate);
    const fk = DB.publicDbError({ code: '23503' });
    ok(fk.status === 409 && fk.code === 'REFERENCE_ERROR', 'foreign key maps to 409', fk);
    const check = DB.publicDbError({ code: '23514' });
    ok(check.status === 400 && check.code === 'CHECK_VIOLATION', 'check violation maps to 400', check);
    const down = DB.publicDbError({ code: 'ECONNREFUSED' });
    ok(down.status === 503 && down.code === 'DATABASE_UNAVAILABLE', 'connection failure maps to 503', down);
    const notConfigured = DB.publicDbError(Object.assign(new Error('x'), { code: 'DATABASE_NOT_CONFIGURED' }));
    ok(notConfigured.status === 503 && notConfigured.code === 'DATABASE_NOT_CONFIGURED', 'not configured maps to 503', notConfigured);
    const generic = DB.publicDbError(new Error('secret detail'));
    ok(generic.status === 500 && !generic.error.includes('secret detail'), 'unexpected error is not leaked', generic);
  });

  await test('schema has Postgres tables, constraints, indexes and RLS', async () => {
    const schema = read('db/schema.sql');
    ['public.candidates', 'public.interviewers', 'public.interviews'].forEach(function (t) {
      ok(schema.includes('create table if not exists ' + t), 'table ' + t);
      ok(schema.includes('alter table ' + t + ' enable row level security'), 'RLS ' + t);
    });
    ok(!/resume_text|resume_content|file_content/i.test(schema), 'resume text is never stored');
    ok(schema.includes("status in ('selected', 'scheduled', 'interviewed', 'rejected')"), 'candidate status check');
    ok(schema.includes("status in ('pending', 'sending', 'sent', 'failed', 'cancelled')"), 'interview status check');
    ok(schema.includes("check (status in ('pending', 'sending', 'sent', 'failed', 'cancelled'))"), 'status constraint');
    ok(schema.includes('interviews_time_order check (ends_at > starts_at)'), 'time order check');
    ok(schema.includes('interviews_send_before_start check (send_at <= starts_at)'), 'send before start check');
    ok(schema.includes('create unique index if not exists interviews_google_event_uidx'), 'calendar event uniqueness index');
    ok(schema.includes('where google_event_id is not null'), 'partial event index');
    ok(schema.includes('on public.interviews (send_at)'), 'due index');
    ok(schema.includes('on delete restrict'), 'candidate delete restrict');
    ok(schema.includes('on delete set null'), 'interviewer delete set null');
    ok(!/create policy/i.test(schema), 'no public RLS policies');
    ok(!fs.existsSync(path.join(ROOT, 'api/interview.js')), 'legacy interview endpoint removed');
  });

  await test('Google settings/status expose only safe configuration state', async () => {
    const off = Google.googleSettings({});
    ok(off.configured === false && off.missing.join(',') === 'GOOGLE_CLIENT_ID,GOOGLE_CLIENT_SECRET,GOOGLE_REFRESH_TOKEN', 'missing Google keys listed', off);
    const offStatus = Google.googleStatus({ GOOGLE_CLIENT_ID: 'id' });
    ok(offStatus.configured === false && offStatus.missing.length === 2, 'status reports missing keys', offStatus);
    const on = Google.googleStatus(GOOGLE_ENV);
    ok(on.configured === true && on.label === 'Google Meet', 'Google status ready');
    ok(!JSON.stringify(on).includes('client-id-test') && !JSON.stringify(on).includes('client-secret-test') && !JSON.stringify(on).includes('refresh-token-test'), 'Google status contains no secrets');
    ok(Google.googleSettings({ GOOGLE_CLIENT_ID: 'a', GOOGLE_CLIENT_SECRET: 'b', GOOGLE_REFRESH_TOKEN: 'c' }).calendarId === 'primary', 'calendar defaults to primary');
  });

  await test('Google Calendar event includes both attendees, Meet conference and timezone', async () => {
    const input = {
      id: INTERVIEW_ID,
      round: 'Technical Interview',
      candidateName: 'Jane Doe',
      candidateEmail: 'jane@example.com',
      candidateRole: 'Backend Engineer',
      interviewerName: 'Priya',
      interviewerEmail: 'priya@example.com',
      interviewerRole: 'Engineering Manager',
      startsAt: '2027-01-15T04:30:00.000Z',
      endsAt: '2027-01-15T05:15:00.000Z',
      timezone: 'Asia/Kolkata',
      provider: 'google',
      joinUrl: ''
    };
    const event = Google.buildCalendarEvent(input);
    ok(event.summary === 'Technical Interview — Jane Doe — Backend Engineer', 'event summary', event.summary);
    ok(event.start.dateTime === input.startsAt && event.end.dateTime === input.endsAt, 'event times');
    ok(event.start.timeZone === 'Asia/Kolkata' && event.end.timeZone === 'Asia/Kolkata', 'event timezone');
    ok(event.attendees.length === 2, 'two attendees', event.attendees);
    ok(event.attendees.some(function (a) { return a.email === 'jane@example.com'; }) && event.attendees.some(function (a) { return a.email === 'priya@example.com'; }), 'candidate and interviewer attendees');
    ok(event.description.includes('Candidate: Jane Doe <jane@example.com>') && event.description.includes('Interviewer: Priya (Engineering Manager) <priya@example.com>'), 'event description identifies both parties', event.description);
    ok(event.conferenceData.createRequest.requestId === 'meet-' + INTERVIEW_ID && event.conferenceData.createRequest.conferenceSolutionKey.type === 'hangoutsMeet', 'Meet request created');
    ok(!('location' in event), 'Google Meet event does not use a manual location');

    const deduped = Google.buildCalendarEvent(Object.assign({}, input, { interviewerEmail: 'JANE@example.com' }));
    ok(deduped.attendees.length === 1, 'duplicate attendee removed case-insensitively', deduped.attendees);

    const jitsi = Google.buildCalendarEvent(Object.assign({}, input, { provider: 'jitsi', joinUrl: 'https://meet.jit.si/test-room' }));
    ok(jitsi.location === 'https://meet.jit.si/test-room' && !jitsi.conferenceData, 'Jitsi event has location and no Meet conference');
    ok(jitsi.description.includes('Meeting link: https://meet.jit.si/test-room'), 'Jitsi link in description');
  });

  await test('Google Meet link extraction only trusts Meet links', async () => {
    ok(Google.extractMeetLink({ hangoutLink: 'https://meet.google.com/abc-defg-hij' }) === 'https://meet.google.com/abc-defg-hij', 'hangoutLink extracted');
    ok(Google.extractMeetLink({ conferenceData: { entryPoints: [{ entryPointType: 'video', uri: 'https://meet.google.com/xyz-1234-abc' }] } }) === 'https://meet.google.com/xyz-1234-abc', 'video entry point extracted');
    ok(Google.extractMeetLink({ hangoutLink: 'https://evil.example/meet' }) === '', 'non-Google link rejected');
    ok(Google.extractMeetLink({ conferenceData: { entryPoints: [{ entryPointType: 'phone', uri: 'https://meet.google.com/abc' }] } }) === '', 'non-video entry point rejected');
    ok(Google.extractMeetLink(null) === '', 'missing event returns empty');
  });

  await test('Google createCalendarEvent sends conference request and polls a pending Meet link', async () => {
    await withEnv(GOOGLE_ENV, async function () {
      const pending = { id: 'evt-pending', conferenceData: { createRequest: { status: { statusCode: 'pending' } } } };
      const ready = {
        id: 'evt-pending',
        htmlLink: 'https://calendar.google.com/event?eid=1',
        hangoutLink: 'https://meet.google.com/abc-defg-hij'
      };
      const calls = stubFetch(function (call) {
        if (call.url === 'https://oauth2.googleapis.com/token') return jsonResponse({ access_token: 'ya29.test', expires_in: 3600 });
        if (call.options.method === 'POST') return jsonResponse(pending);
        if (call.options.method === 'GET') return jsonResponse(ready);
        throw new Error('Unexpected fetch ' + call.url);
      });
      const out = await Google.createCalendarEvent(GOOGLE_ENV, {
        id: INTERVIEW_ID, round: 'Technical Interview', candidateName: 'Jane Doe', candidateEmail: 'jane@example.com',
        candidateRole: '', interviewerName: 'Priya', interviewerEmail: 'priya@example.com', interviewerRole: '',
        startsAt: '2027-01-15T04:30:00.000Z', endsAt: '2027-01-15T05:15:00.000Z', timezone: 'Asia/Kolkata', provider: 'google'
      });
      ok(out.eventId === 'evt-pending' && out.meetLink === 'https://meet.google.com/abc-defg-hij', 'polls until Meet link appears', out);
      ok(calls.length === 3, 'OAuth, insert, read', calls.map(function (c) { return c.url; }));
      const tokenCall = calls[0];
      ok(tokenCall.options.body.includes('grant_type=refresh_token') && tokenCall.options.body.includes('client_id=client-id-test') && tokenCall.options.body.includes('refresh_token=refresh-token-test'), 'refresh token exchange uses env values');
      const insert = calls[1];
      ok(insert.url === 'https://www.googleapis.com/calendar/v3/calendars/primary/events?conferenceDataVersion=1&sendUpdates=all', 'Calendar insert URL sends Google updates', insert.url);
      ok(insert.options.method === 'POST' && insert.options.headers.Authorization === 'Bearer ya29.test', 'Calendar insert authorized');
      ok(insert.json.conferenceData.createRequest.conferenceSolutionKey.type === 'hangoutsMeet', 'Calendar insert asks for Meet');
      ok(insert.json.attendees.length === 2, 'Calendar insert invites both attendees');
      const read = calls[2];
      ok(read.url === 'https://www.googleapis.com/calendar/v3/calendars/primary/events/evt-pending?conferenceDataVersion=1' && read.options.method === 'GET', 'pending conference read', read.url);
    });
  });

  await test('Google createCalendarEvent reports missing Meet links and auth errors safely', async () => {
    await withEnv(GOOGLE_ENV, async function () {
      stubFetch(function (call) {
        if (call.url === 'https://oauth2.googleapis.com/token') return jsonResponse({ access_token: 'ya29.test' });
        return jsonResponse({ id: 'evt-no-link', htmlLink: 'https://calendar.google.com/event?eid=2' });
      });
      let caught = null;
      try {
        await Google.createCalendarEvent(GOOGLE_ENV, {
          id: INTERVIEW_ID, round: 'Interview', candidateName: 'Jane Doe', candidateEmail: 'jane@example.com',
          interviewerName: 'Priya', interviewerEmail: 'priya@example.com', startsAt: '2027-01-15T04:30:00.000Z',
          endsAt: '2027-01-15T05:15:00.000Z', timezone: 'UTC', provider: 'google'
        });
      } catch (err) { caught = err; }
      ok(caught && caught.calendarEventId === 'evt-no-link' && /Google Meet link/.test(caught.message), 'missing Meet link carries calendar event id', caught && caught.message);
    });
    await withEnv(GOOGLE_ENV, async function () {
      stubFetch(function (call) {
        if (call.url === 'https://oauth2.googleapis.com/token') return jsonResponse({ access_token: 'ya29.test' });
        if (call.options.method === 'POST') return jsonResponse({ id: 'evt-poll-fail', conferenceData: { createRequest: { status: { statusCode: 'pending' } } } });
        throw new Error('network down during poll');
      });
      let caught = null;
      try {
        await Google.createCalendarEvent(GOOGLE_ENV, {
          id: INTERVIEW_ID, round: 'Interview', candidateName: 'Jane Doe', candidateEmail: 'jane@example.com',
          interviewerName: 'Priya', interviewerEmail: 'priya@example.com', startsAt: '2027-01-15T04:30:00.000Z',
          endsAt: '2027-01-15T05:15:00.000Z', timezone: 'UTC', provider: 'google'
        });
      } catch (err) { caught = err; }
      ok(caught && caught.calendarEventId === 'evt-poll-fail', 'polling failure after create keeps calendar event id', caught && caught.message);
    });
    await withEnv(GOOGLE_ENV, async function () {
      stubFetch(function () {
        return jsonResponse({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }, 400);
      });
      let caught = null;
      try { await Google.getAccessToken(GOOGLE_ENV); } catch (err) { caught = err; }
      ok(caught && caught.code === 'GOOGLE_AUTH_FAILED' && /refresh token/i.test(caught.message), 'invalid refresh token is actionable', caught && caught.message);
      ok(!caught.message.includes('client-secret-test') && !caught.message.includes('refresh-token-test'), 'auth error does not expose secrets');
    });
  });

  await test('Google updateCalendarEvent never duplicates the conference and removes on delete', async () => {
    await withEnv(GOOGLE_ENV, async function () {
      const calls = stubFetch(function (call) {
        if (call.url === 'https://oauth2.googleapis.com/token') return jsonResponse({ access_token: 'ya29.test' });
        if (call.options.method === 'PATCH') {
          return jsonResponse({ id: 'evt-1', hangoutLink: 'https://meet.google.com/abc-defg-hij', htmlLink: 'https://calendar.google.com/event?eid=1' });
        }
        if (call.options.method === 'DELETE') return emptyResponse(204);
        throw new Error('Unexpected fetch ' + call.url);
      });
      const out = await Google.updateCalendarEvent(GOOGLE_ENV, 'evt-1', {
        id: INTERVIEW_ID, round: 'Technical Interview', candidateName: 'Jane Doe', candidateEmail: 'jane@example.com',
        candidateRole: '', interviewerName: 'Priya', interviewerEmail: 'priya@example.com', interviewerRole: '',
        startsAt: '2027-01-15T04:30:00.000Z', endsAt: '2027-01-15T05:15:00.000Z', timezone: 'UTC', provider: 'google',
        joinUrl: 'https://meet.google.com/abc-defg-hij'
      });
      ok(out.eventId === 'evt-1' && out.meetLink === 'https://meet.google.com/abc-defg-hij', 'update returns existing Meet link');
      const patch = calls.filter(function (c) { return c.options.method === 'PATCH'; })[0];
      ok(patch && !patch.json.conferenceData, 'update payload omits conference create request', patch && patch.json);
      ok(patch.url.indexOf('/events/evt-1?conferenceDataVersion=1&sendUpdates=all') > 0, 'update sends Google updates', patch.url);
      const deleted = await Google.deleteCalendarEvent(GOOGLE_ENV, 'evt-1');
      ok(deleted.deleted === true && deleted.alreadyMissing === false, 'delete calls Calendar API');
      const del = calls.filter(function (c) { return c.options.method === 'DELETE'; })[0];
      ok(del.url.indexOf('/events/evt-1?sendUpdates=all') > 0, 'delete sends Google updates', del.url);
    });
    await withEnv(GOOGLE_ENV, async function () {
      stubFetch(function (call) {
        if (call.url === 'https://oauth2.googleapis.com/token') return jsonResponse({ access_token: 'ya29.test' });
        return emptyResponse(404);
      });
      const out = await Google.deleteCalendarEvent(GOOGLE_ENV, 'evt-gone');
      ok(out.deleted === true && out.alreadyMissing === true, '404 delete is treated as already removed');
    });
  });

  await test('pipeline serialization and Jitsi links are deterministic and safe', async () => {
    const row = interviewRow({ status: 'sent', meet_link: 'https://meet.google.com/abc', google_event_id: 'evt-1', sent_at: new Date() });
    const out = Pipeline.serializeInterview(row);
    ok(out.id === INTERVIEW_ID && out.candidateName === 'Jane Doe' && out.interviewerName === 'Priya', 'serialized identity');
    ok(out.startsAt === row.starts_at.toISOString() && out.endsAt === row.ends_at.toISOString(), 'serialized ISO times');
    ok(out.provider === 'google' && out.status === 'sent' && out.meetLink === 'https://meet.google.com/abc', 'serialized delivery fields');
    ok(Pipeline.serializeInterview(null) === null, 'null row safe');

    ok(Pipeline.jitsiBaseUrl({}) === 'https://meet.jit.si', 'Jitsi default base');
    ok(Pipeline.jitsiBaseUrl({ MEETING_BASE_URL: 'https://meet.example.com/' }) === 'https://meet.example.com', 'custom Jitsi base trimmed');
    let insecure = '';
    try { Pipeline.jitsiBaseUrl({ MEETING_BASE_URL: 'http://meet.example.com' }); } catch (e) { insecure = e.message; }
    ok(/https/.test(insecure), 'insecure remote Jitsi base rejected');
    let creds = '';
    try { Pipeline.jitsiBaseUrl({ MEETING_BASE_URL: 'https://user:pass@meet.example.com' }); } catch (e) { creds = e.message; }
    ok(/credentials/.test(creds), 'Jitsi URL credentials rejected');
    ok(Pipeline.jitsiBaseUrl({ MEETING_BASE_URL: 'http://127.0.0.1:8080/' }) === 'http://127.0.0.1:8080', 'local http Jitsi base allowed');
    const link = Pipeline.jitsiLinkFor({
      id: INTERVIEW_ID, round: 'Technical / Interview (Round 2)', candidate_name: "Jane O'Neil, CPA"
    }, {});
    ok(link === 'https://meet.jit.si/technical-interview-round-2-jane-o-neil-cpa-11111111', 'Jitsi room is deterministic and sanitized', link);
  });

  await test('deliverInterview rejects past starts and updates existing events instead of recreating', async () => {
    const past = interviewRow({
      starts_at: new Date(Date.now() - 3600 * 1000), ends_at: new Date(Date.now() - 1800 * 1000)
    });
    let started = null;
    try { await Pipeline.deliverInterview(past, GOOGLE_ENV); } catch (err) { started = err; }
    ok(started && started.code === 'INTERVIEW_STARTED', 'past interview rejected', started && started.code);

    await withEnv(GOOGLE_ENV, async function () {
      const updates = [];
      await withPatches(Pipeline, {
        // No-op marker: deliverInterview calls the Google module directly, so stub fetch below.
      }, async function () {
        const calls = stubFetch(function (call) {
          if (call.url === 'https://oauth2.googleapis.com/token') return jsonResponse({ access_token: 'ya29.test' });
          if (call.options.method === 'PATCH') {
            updates.push(call);
            return jsonResponse({ id: 'evt-existing', hangoutLink: 'https://meet.google.com/abc-defg-hij', htmlLink: 'https://calendar.google.com/event?eid=9' });
          }
          throw new Error('Unexpected fetch ' + call.url);
        });
        const row = interviewRow({
          status: 'sending', google_event_id: 'evt-existing', meet_link: 'https://meet.google.com/abc-defg-hij'
        });
        const result = await Pipeline.deliverInterview(row, GOOGLE_ENV);
        ok(result.created === false && result.googleEventId === 'evt-existing' && result.meetLink === 'https://meet.google.com/abc-defg-hij', 'existing event updated', result);
        ok(calls.filter(function (c) { return c.options.method === 'POST' && c.url.indexOf('/calendar/v3/') > 0; }).length === 0, 'no new Calendar event created');
        ok(updates.length === 1 && updates[0].json.attendees.length === 2, 'existing event updated with both attendees');
      });
    });
  });

  await test('deliverInterview creates a Google Meet event once and a Jitsi event with a room location', async () => {
    await withEnv(GOOGLE_ENV, async function () {
      const calls = stubFetch(function (call) {
        if (call.url === 'https://oauth2.googleapis.com/token') return jsonResponse({ access_token: 'ya29.test' });
        if (call.options.method === 'POST') {
          return jsonResponse({ id: 'evt-new', hangoutLink: 'https://meet.google.com/new-link', htmlLink: 'https://calendar.google.com/event?eid=10' });
        }
        throw new Error('Unexpected fetch ' + call.url);
      });
      const result = await Pipeline.deliverInterview(interviewRow({ status: 'sending' }), GOOGLE_ENV);
      ok(result.created === true && result.googleEventId === 'evt-new' && result.meetLink === 'https://meet.google.com/new-link', 'Google event created', result);
      const post = calls.filter(function (c) { return c.options.method === 'POST' && c.url.indexOf('/calendar/v3/') > 0; })[0];
      ok(post && post.json.conferenceData.createRequest.requestId === 'meet-' + INTERVIEW_ID, 'requestId is stable per interview');
    });
    await withEnv(GOOGLE_ENV, async function () {
      let posted = null;
      stubFetch(function (call) {
        if (call.url === 'https://oauth2.googleapis.com/token') return jsonResponse({ access_token: 'ya29.test' });
        if (call.options.method === 'POST' && call.url.indexOf('/calendar/v3/') > 0) {
          posted = call;
          return jsonResponse({ id: 'evt-jitsi', htmlLink: 'https://calendar.google.com/event?eid=11' });
        }
        throw new Error('Unexpected fetch ' + call.url);
      });
      const row = interviewRow({ status: 'sending', provider: 'jitsi', round: 'HR Interview' });
      const result = await Pipeline.deliverInterview(row, GOOGLE_ENV);
      ok(result.created === true && /^https:\/\/meet\.jit\.si\/hr-interview-jane-doe-11111111$/.test(result.meetLink), 'Jitsi link generated for row', result);
      ok(posted && posted.json.location === result.meetLink && !posted.json.conferenceData, 'Jitsi event records location without Meet conference', posted && posted.json);
    });
  });

  await test('pipeline processOneById and processDue claim only due work and persist outcomes', async () => {
    await withEnv(GOOGLE_ENV, async function () {
      let claimed = false;
      await withPatches(DB, {
        withTransaction: async function (work) {
          return work({
            query: async function (text) {
              const q = norm(text);
              if (q.includes('WITH target AS')) {
                if (claimed) return { rows: [] };
                claimed = true;
                return { rows: [{ id: INTERVIEW_ID }] };
              }
              if (q.includes('FROM public.interviews i') && q.includes('WHERE i.id = $1')) return { rows: [interviewRow({ status: 'sending' })] };
              throw new Error('Unexpected transaction SQL: ' + q.slice(0, 100));
            }
          });
        }
      }, async function () {
        stubFetch(function (call) {
          if (call.url === 'https://oauth2.googleapis.com/token') return jsonResponse({ access_token: 'ya29.test' });
          return jsonResponse({ id: 'evt-claimed', hangoutLink: 'https://meet.google.com/abc-defg-hij' });
        });
        const markCalls = [];
        await withPatches(DB, {
          query: async function (text, params) {
            const q = norm(text);
            markCalls.push({ q: q, params: params });
            if (q.startsWith("UPDATE public.interviews SET status = 'sent'")) return { rows: [{ id: INTERVIEW_ID }] };
            if (q.includes('FROM public.interviews i') && q.includes('WHERE i.id = $1')) {
              return { rows: [interviewRow({ status: 'sent', meet_link: 'https://meet.google.com/abc-defg-hij', google_event_id: 'evt-claimed', sent_at: new Date() })] };
            }
            throw new Error('Unexpected DB SQL: ' + q.slice(0, 100));
          }
        }, async function () {
          const result = await Pipeline.processOneById(INTERVIEW_ID, process.env);
          ok(result.ok === true && result.interview.status === 'sent', 'interview marked sent', result);
          const update = markCalls.filter(function (c) { return c.q.startsWith("UPDATE public.interviews SET status = 'sent'"); })[0];
          ok(update && update.params[0] === INTERVIEW_ID && update.params[1] === 'https://meet.google.com/abc-defg-hij' && update.params[2] === 'evt-claimed', 'sent update carries link and event id', update && update.params);
        });
        const second = await Pipeline.processOneById(INTERVIEW_ID, process.env);
        ok(second === null, 'already claimed row is not processed twice');
      });
    });
  });

  await test('candidate API validates, upserts by lowercase email, and lists scheduler candidates', async () => {
    const V = candidatesApi._internals.validateCandidate;
    ok(V({ name: ' Jane Doe ', email: ' JANE@Example.com ', role: ' Dev ', score: '84.6', status: 'SELECTED' }).email === 'jane@example.com', 'candidate email normalized');
    ok(V({ email: 'jane@example.com', status: 'selected' }).name === 'Candidate', 'blank name defaults');
    ok(V({ email: 'jane@example.com', status: 'selected', score: 84.6 }).score === 85, 'score rounded');
    await expectHttpError(async function () { V({ email: 'nope', status: 'selected' }); }, 400, 'BAD_EMAIL');
    await expectHttpError(async function () { V({ email: 'jane@example.com', status: 'scheduled' }); }, 400, 'BAD_STATUS');
    await expectHttpError(async function () { V({ email: 'jane@example.com', status: 'selected', score: 101 }); }, 400, 'BAD_SCORE');

    const queries = [];
    await withEnv({}, async function () {
      const client = {
        query: async function (text, params) {
          const q = norm(text);
          queries.push({ sql: q, params: params });
          const row = { id: CAND_ID, name: 'Jane Doe', email: 'jane@example.com', role: 'Backend Engineer', score: 84, status: 'selected', created_at: new Date() };
          if (q.includes('ON CONFLICT (email) DO UPDATE')) return { rows: [row] };
          if (q.startsWith('UPDATE public.candidates c') && q.includes('AND c.status IN')) return { rows: [row] };
          throw new Error('Unexpected SQL: ' + q.slice(0, 120));
        }
      };
      await withPatches(DB, {
        withTransaction: async function (work) { return work(client); }
      }, async function () {
        const res = await invoke(candidatesApi, { method: 'POST', body: { name: 'Jane Doe', email: 'JANE@example.com', role: 'Backend Engineer', score: 84, status: 'selected' } });
        ok(res.status === 200 && res.body.ok && res.body.candidate.id === CAND_ID, 'candidate POST succeeds', res.body);
        ok(queries.length === 2 && queries[0].sql.includes('ON CONFLICT (email) DO UPDATE'), 'candidate upsert uses email conflict key', queries[0]);
        ok(queries[0].params[1] === 'jane@example.com', 'stored email is lowercase', queries[0].params);
        ok(queries[1].sql.startsWith('UPDATE public.candidates c') && queries[1].params[0] === CAND_ID && queries[1].sql.includes('i.ends_at > now()'), 'candidate status is recomputed after upsert', queries[1]);
      });
    });

    await withEnv({}, async function () {
      const client = {
        query: async function (text) {
          const q = norm(text);
          if (q.startsWith('UPDATE public.candidates c')) return { rows: [] };
          if (q.includes('FROM public.candidates WHERE status IN')) {
            return { rows: [{ id: CAND_ID, name: 'Jane Doe', email: 'jane@example.com', role: 'Backend Engineer', score: 84, status: 'interviewed', created_at: new Date() }] };
          }
          if (q.includes('COUNT(*) FILTER')) {
            return { rows: [{ selected: 7, scheduled: 2, waiting: 4, interviewed: 1 }] };
          }
          throw new Error('Unexpected SQL: ' + q.slice(0, 100));
        }
      };
      await withPatches(DB, { withTransaction: async function (work) { return work(client); } }, async function () {
        const res = await invoke(candidatesApi, { method: 'GET', url: '/api/candidates' });
        ok(res.status === 200 && res.body.ok, 'candidate GET succeeds', res.body);
        ok(res.body.candidates.length === 1 && res.body.candidates[0].status === 'interviewed', 'scheduler candidates returned');
        ok(res.body.summary.waiting === 4 && res.body.summary.scheduled === 2 && res.body.summary.interviewed === 1, 'summary counts returned', res.body.summary);
      });
    });

    const badMethod = await invoke(candidatesApi, { method: 'DELETE' });
    ok(badMethod.status === 405, 'unsupported candidate method returns 405');
    await withPatches(DB, {
      withTransaction: async function () { throw Object.assign(new Error('down'), { code: 'ECONNREFUSED' }); }
    }, async function () {
      const res = await invoke(candidatesApi, { method: 'GET' });
      ok(res.status === 503 && res.body.code === 'DATABASE_UNAVAILABLE', 'database outage maps cleanly', res.body);
    });
  });

  await test('interviewer API validates CRUD and blocks deleting upcoming interviewers', async () => {
    const V = interviewersApi._internals.validateInterviewer;
    ok(V({ name: ' Priya ', role: ' Manager ', email: ' PRIYA@Example.com ' }).email === 'priya@example.com', 'interviewer email normalized');
    await expectHttpError(async function () { V({ name: '', role: 'Manager', email: 'p@example.com' }); }, 400, 'BAD_NAME');
    await expectHttpError(async function () { V({ name: 'Priya', role: '', email: 'p@example.com' }); }, 400, 'BAD_ROLE');
    await expectHttpError(async function () { V({ name: 'Priya', role: 'Manager', email: 'nope' }); }, 400, 'BAD_EMAIL');

    await withPatches(DB, {
      query: async function () {
        return { rows: [{ id: INT_ID, name: 'Priya', role: 'Engineering Manager', email: 'priya@example.com', created_at: new Date() }] };
      }
    }, async function () {
      const list = await invoke(interviewersApi, { method: 'GET', url: '/api/interviewers' });
      ok(list.status === 200 && list.body.interviewers.length === 1 && list.body.interviewers[0].email === 'priya@example.com', 'interviewer list', list.body);
    });

    await withPatches(DB, {
      query: async function () { return { rows: [{ id: INT_ID, name: 'Priya', role: 'Manager', email: 'priya@example.com', created_at: new Date() }] }; }
    }, async function () {
      const created = await invoke(interviewersApi, { method: 'POST', body: { name: 'Priya', role: 'Manager', email: 'PRIYA@example.com' } });
      ok(created.status === 201 && created.body.interviewer.id === INT_ID, 'interviewer POST returns 201', created.body);
    });

    await withPatches(DB, {
      query: async function () { throw Object.assign(new Error('dupe'), { code: '23505' }); }
    }, async function () {
      const dup = await invoke(interviewersApi, { method: 'POST', body: { name: 'Priya', role: 'Manager', email: 'priya@example.com' } });
      ok(dup.status === 409 && dup.body.code === 'DUPLICATE_EMAIL', 'duplicate interviewer maps to 409', dup.body);
    });

    const badId = await invoke(interviewersApi, { method: 'PATCH', url: '/api/interviewers?id=nope', body: { name: 'A', role: 'B', email: 'a@example.com' } });
    ok(badId.status === 400 && badId.body.code === 'BAD_ID', 'invalid interviewer id rejected');

    const patchCalls = [];
    const patchClient = {
      query: async function (text, params) {
        const q = norm(text);
        patchCalls.push({ q: q, params: params });
        if (q.startsWith('SELECT id FROM public.interviewers')) return { rows: [{ id: INT_ID }] };
        if (q.startsWith('UPDATE public.interviewers')) {
          return { rows: [{ id: INT_ID, name: 'Priya', role: 'Director', email: 'priya@example.com', created_at: new Date() }] };
        }
        if (q.startsWith('UPDATE public.interviews')) return { rows: [] };
        throw new Error('Unexpected SQL: ' + q.slice(0, 120));
      }
    };
    await withPatches(DB, { withTransaction: async function (work) { return work(patchClient); } }, async function () {
      const res = await invoke(interviewersApi, { method: 'PATCH', url: '/api/interviewers?id=' + INT_ID, body: { name: 'Priya', role: 'Director', email: 'PRIYA@example.com' } });
      ok(res.status === 200 && res.body.interviewer.role === 'Director', 'interviewer PATCH succeeds', res.body);
      const sync = patchCalls.filter(function (c) { return c.q.startsWith('UPDATE public.interviews'); })[0];
      ok(!!sync && sync.q.includes('interviewer_name = $2') && sync.q.includes('interviewer_role = $3') && sync.q.includes('interviewer_email = $4'), 'interviewer PATCH syncs interview snapshots', sync);
      ok(!!sync && sync.params[0] === INT_ID && sync.params[1] === 'Priya' && sync.params[2] === 'Director' && sync.params[3] === 'priya@example.com', 'snapshot update carries normalized interviewer values', sync && sync.params);
    });

    const blockedCalls = [];
    const blockedClient = {
      query: async function (text, params) {
        const q = norm(text);
        blockedCalls.push({ q: q, params: params });
        if (q.startsWith('SELECT id, name, email FROM public.interviewers')) return { rows: [{ id: INT_ID, name: 'Priya', email: 'priya@example.com' }] };
        if (q.includes('FROM public.interviews') && q.includes('ends_at > now()')) {
          return { rows: [{ id: INTERVIEW_ID, round: 'Technical Interview', starts_at: new Date('2027-01-15T04:30:00Z') }] };
        }
        throw new Error('Unexpected SQL: ' + q.slice(0, 100));
      }
    };
    await withPatches(DB, { withTransaction: async function (work) { return work(blockedClient); } }, async function () {
      const res = await invoke(interviewersApi, { method: 'DELETE', url: '/api/interviewers?id=' + INT_ID });
      ok(res.status === 409 && res.body.code === 'HAS_UPCOMING_INTERVIEW', 'upcoming interview blocks interviewer deletion', res.body);
      ok(!blockedCalls.some(function (c) { return c.q.startsWith('DELETE FROM public.interviewers'); }), 'blocked deletion did not run DELETE');
    });

    const deleteCalls = [];
    const deleteClient = {
      query: async function (text, params) {
        const q = norm(text);
        deleteCalls.push({ q: q, params: params });
        if (q.startsWith('SELECT id, name, email FROM public.interviewers')) return { rows: [{ id: INT_ID, name: 'Priya', email: 'priya@example.com' }] };
        if (q.includes('FROM public.interviews') && q.includes('ends_at > now()')) return { rows: [] };
        if (q.startsWith('DELETE FROM public.interviewers')) return { rows: [] };
        throw new Error('Unexpected SQL: ' + q.slice(0, 100));
      }
    };
    await withPatches(DB, { withTransaction: async function (work) { return work(deleteClient); } }, async function () {
      const res = await invoke(interviewersApi, { method: 'DELETE', url: '/api/interviewers?id=' + INT_ID });
      ok(res.status === 200 && res.body.ok === true && res.body.deletedId === INT_ID, 'interviewer deletion succeeds', res.body);
      ok(deleteCalls.some(function (c) { return c.q.startsWith('DELETE FROM public.interviewers'); }), 'DELETE query ran');
    });
  });

  await test('interview validation enforces candidate, interviewer, duration, timezone and send ordering', async () => {
    const V = interviewsApi._internals.validateCreate;
    const valid = V(validPayload());
    ok(valid.candidateId === CAND_ID && valid.durationMinutes === 45 && valid.provider === 'google', 'valid payload parsed', valid);
    ok(valid.endsAt.getTime() - valid.startsAt.getTime() === 45 * 60 * 1000, 'endsAt computed from duration');
    await expectHttpError(async function () { V(validPayload({ candidateId: 'nope' })); }, 400, 'BAD_CANDIDATE');
    await expectHttpError(async function () { V(validPayload({ interviewerId: 'nope' })); }, 400, 'BAD_INTERVIEWER');
    await expectHttpError(async function () { V(validPayload({ round: '   ' })); }, 400, 'BAD_ROUND');
    await expectHttpError(async function () { V(validPayload({ timezone: 'Mars/Olympus' })); }, 400, 'BAD_TIMEZONE');
    await expectHttpError(async function () { V(validPayload({ startsAt: '2027-02-30T10:00:00Z' })); }, 400, 'BAD_START');
    await expectHttpError(async function () { V(validPayload({ durationMinutes: 5 })); }, 400, 'BAD_DURATION');
    await expectHttpError(async function () { V(validPayload({ durationMinutes: 181 })); }, 400, 'BAD_DURATION');
    await expectHttpError(async function () { V(validPayload({ provider: 'zoom' })); }, 400, 'BAD_PROVIDER');
    await expectHttpError(async function () { V(validPayload({ startsAt: new Date(Date.now() - 3600000).toISOString() })); }, 400, 'PAST_START');
    await expectHttpError(async function () {
      const start = new Date(Date.now() + 3600000);
      V(validPayload({ startsAt: start.toISOString(), sendAt: new Date(start.getTime() + 60000).toISOString() }));
    }, 400, 'SEND_AFTER_START');
    const defaultDuration = V(validPayload({ durationMinutes: undefined, sendAt: new Date(Date.now() + 60000).toISOString() }));
    ok(defaultDuration.durationMinutes === 60, 'duration defaults to 60 minutes', defaultDuration.durationMinutes);
    ok(defaultDuration.endsAt.getTime() - defaultDuration.startsAt.getTime() === 60 * 60 * 1000, 'default end time computed');
  });

  await test('createInterview inserts pending row, sets scheduled, rejects invalid candidate states and overlaps', async () => {
    await withEnv({}, async function () {
      const client = createInterviewClient();
      await withPatches(DB, { withTransaction: async function (work) { return work(client); } }, async function () {
        const input = interviewsApi._internals.validateCreate(validPayload());
        const interview = await interviewsApi._internals.createInterview(input);
        ok(interview.id === INTERVIEW_ID && interview.status === 'pending' && interview.candidateName === 'Jane Doe', 'created interview serialized', interview);
        ok(interview.provider === 'google' && interview.timezone === 'Asia/Kolkata', 'provider and timezone stored');
        const insert = client.state.calls.filter(function (c) { return c.sql.startsWith('INSERT INTO public.interviews'); })[0];
        ok(insert.params.length === 11 && insert.params[0] === CAND_ID && insert.params[1] === INT_ID && insert.params[8] === input.sendAt, 'insert carries candidate, interviewer, sendAt', insert.params);
        ok(client.state.calls.some(function (c) { return c.sql === "UPDATE public.candidates SET status = 'scheduled' WHERE id = $1"; }), 'candidate marked scheduled');
        ok(client.state.calls.some(function (c) { return c.sql.includes('FOR UPDATE') && c.sql.includes('FROM public.candidates') }), 'candidate row locked');
        ok(client.state.calls.some(function (c) { return c.sql.includes('FOR UPDATE') && c.sql.includes('FROM public.interviewers') }), 'interviewer row locked');
      });
    });

    await withEnv({}, async function () {
      const rejected = createInterviewClient({ candidate: { status: 'rejected' } });
      await withPatches(DB, { withTransaction: async function (work) { return work(rejected); } }, async function () {
        await expectHttpError(async function () {
          await interviewsApi._internals.createInterview(interviewsApi._internals.validateCreate(validPayload()));
        }, 409, 'CANDIDATE_REJECTED');
      });
      const scheduled = createInterviewClient({ candidate: { status: 'scheduled' } });
      await withPatches(DB, { withTransaction: async function (work) { return work(scheduled); } }, async function () {
        await expectHttpError(async function () {
          await interviewsApi._internals.createInterview(interviewsApi._internals.validateCreate(validPayload()));
        }, 409, 'CANDIDATE_SCHEDULED');
      });
      const same = createInterviewClient({ interviewer: { email: 'JANE@example.com' } });
      await withPatches(DB, { withTransaction: async function (work) { return work(same); } }, async function () {
        await expectHttpError(async function () {
          await interviewsApi._internals.createInterview(interviewsApi._internals.validateCreate(validPayload()));
        }, 400, 'SAME_EMAIL');
      });
      const cOverlap = createInterviewClient({ candidateOverlap: { id: '44444444-4444-4444-8444-444444444444', round: 'HR Interview', starts_at: new Date(), ends_at: new Date(Date.now() + 1800000) } });
      await withPatches(DB, { withTransaction: async function (work) { return work(cOverlap); } }, async function () {
        const err = await expectHttpError(async function () {
          await interviewsApi._internals.createInterview(interviewsApi._internals.validateCreate(validPayload()));
        }, 409, 'CANDIDATE_OVERLAP');
        ok(/Candidate Jane Doe/.test(err.message) && !/UTC UTC/.test(err.message), 'overlap message names candidate without duplicate UTC', err.message);
      });
      const iOverlap = createInterviewClient({ interviewerOverlap: { id: '44444444-4444-4444-8444-444444444444', round: 'HR Interview', starts_at: new Date(), ends_at: new Date(Date.now() + 1800000) } });
      await withPatches(DB, { withTransaction: async function (work) { return work(iOverlap); } }, async function () {
        const err = await expectHttpError(async function () {
          await interviewsApi._internals.createInterview(interviewsApi._internals.validateCreate(validPayload()));
        }, 409, 'INTERVIEWER_OVERLAP');
        ok(/Interviewer Priya/.test(err.message), 'overlap message names interviewer', err.message);
      });
    });
  });

  await test('interviews API POST requires Google, creates future pending rows, and sends due rows immediately', async () => {
    const noGoogle = await withEnv({}, async function () {
      return invoke(interviewsApi, { method: 'POST', body: validPayload() });
    });
    ok(noGoogle.status === 503 && noGoogle.body.code === 'GOOGLE_NOT_CONFIGURED', 'POST without Google config returns 503', noGoogle.body);

    await withEnv(GOOGLE_ENV, async function () {
      const client = createInterviewClient();
      let processCalls = 0;
      await withPatches(DB, {
        withTransaction: async function (work) { return work(client); }
      }, async function () {
        await withPatches(Pipeline, {
          processOneById: async function () { processCalls++; return null; }
        }, async function () {
          const future = await invoke(interviewsApi, { method: 'POST', body: validPayload() });
          ok(future.status === 201 && future.body.ok === true && future.body.interview.status === 'pending' && future.body.immediate === null, 'future sendAt creates pending row', future.body);
          ok(processCalls === 0, 'future row is not sent immediately');
        });
      });
    });

    await withEnv(GOOGLE_ENV, async function () {
      const client = createInterviewClient();
      let processCalls = 0;
      await withPatches(DB, {
        withTransaction: async function (work) { return work(client); }
      }, async function () {
        await withPatches(Pipeline, {
          processOneById: async function (id) {
            processCalls++;
            return { ok: true, interview: Pipeline.serializeInterview(interviewRow({ id: id, status: 'sent', meet_link: 'https://meet.google.com/abc-defg-hij', google_event_id: 'evt-1', sent_at: new Date() })), error: '' };
          }
        }, async function () {
          const due = await invoke(interviewsApi, { method: 'POST', body: validPayload({ sendAt: new Date(Date.now() - 60000).toISOString() }) });
          ok(due.status === 201 && due.body.ok === true && due.body.immediate && due.body.immediate.sent === true, 'due row is sent immediately', due.body);
          ok(processCalls === 1 && due.body.interview.status === 'sent', 'immediate result merged into response', due.body.interview);
        });
      });
    });
  });

  await test('interviews API GET, retry and cancel enforce state and clean up Calendar events', async () => {
    await withEnv({}, async function () {
      await withPatches(DB, {
        query: async function (text) {
          const q = norm(text);
          if (q.startsWith('UPDATE public.candidates c')) return { rows: [] };
          if (q.includes('FROM public.interviews i') && q.includes('ORDER BY i.created_at DESC')) return { rows: [interviewRow({ status: 'sent', meet_link: 'https://meet.google.com/abc-defg-hij', google_event_id: 'evt-1' })] };
          throw new Error('Unexpected SQL: ' + q.slice(0, 100));
        }
      }, async function () {
        const list = await invoke(interviewsApi, { method: 'GET', url: '/api/interviews' });
        ok(list.status === 200 && list.body.interviews.length === 1 && list.body.interviews[0].status === 'sent', 'GET interviews lists serialized rows', list.body);
        const bad = await invoke(interviewsApi, { method: 'GET', url: '/api/interviews?id=nope' });
        ok(bad.status === 400 && bad.body.code === 'BAD_ID', 'invalid GET id rejected');
      });
    });

    await withEnv({}, async function () {
      await withPatches(DB, {
        query: async function () { return { rows: [] }; }
      }, async function () {
        const missing = await invoke(interviewsApi, { method: 'GET', url: '/api/interviews?id=' + INTERVIEW_ID });
        ok(missing.status === 404 && missing.body.code === 'NOT_FOUND', 'unknown interview returns 404');
      });
    });

    const retryClient = function (status) {
      return {
        query: async function (text) {
          const q = norm(text);
          if (q.startsWith('SELECT id, status FROM public.interviews WHERE id = $1 FOR UPDATE')) return { rows: [{ id: INTERVIEW_ID, status: status }] };
          if (q.startsWith("UPDATE public.interviews SET status = 'pending'")) return { rows: [] };
          throw new Error('Unexpected SQL: ' + q.slice(0, 100));
        }
      };
    };
    await withEnv(GOOGLE_ENV, async function () {
      await withPatches(DB, { withTransaction: async function (work) { return work(retryClient('sent')); } }, async function () {
        const res = await invoke(interviewsApi, { method: 'PATCH', url: '/api/interviews?id=' + INTERVIEW_ID, body: { action: 'retry' } });
        ok(res.status === 409 && res.body.code === 'NOT_FAILED', 'only failed interviews can be retried', res.body);
      });
      await withPatches(DB, { withTransaction: async function (work) { return work(retryClient('failed')); } }, async function () {
        await withPatches(Pipeline, {
          processOneById: async function (id) {
            return { ok: true, interview: Pipeline.serializeInterview(interviewRow({ id: id, status: 'sent', sent_at: new Date(), meet_link: 'https://meet.google.com/abc-defg-hij', google_event_id: 'evt-1' })), error: '' };
          }
        }, async function () {
          const res = await invoke(interviewsApi, { method: 'PATCH', url: '/api/interviews?id=' + INTERVIEW_ID, body: { action: 'retry' } });
          ok(res.status === 200 && res.body.ok === true && res.body.interview.status === 'sent', 'failed interview retry succeeds', res.body);
        });
      });
      const badAction = await invoke(interviewsApi, { method: 'PATCH', url: '/api/interviews?id=' + INTERVIEW_ID, body: { action: 'send' } });
      ok(badAction.status === 400 && badAction.body.code === 'BAD_ACTION', 'unknown retry action rejected');
    });

    const sendingClient = {
      query: async function (text) {
        const q = norm(text);
        if (q.startsWith('SELECT * FROM public.interviews WHERE id = $1 FOR UPDATE')) {
          return { rows: [interviewRow({ status: 'sending', updated_at: new Date() })] };
        }
        throw new Error('Unexpected SQL: ' + q.slice(0, 100));
      }
    };
    await withEnv(GOOGLE_ENV, async function () {
      await withPatches(DB, { withTransaction: async function (work) { return work(sendingClient); } }, async function () {
        const res = await invoke(interviewsApi, { method: 'DELETE', url: '/api/interviews?id=' + INTERVIEW_ID });
        ok(res.status === 409 && res.body.code === 'INVITE_SENDING', 'fresh sending invite cannot be cancelled', res.body);
      });
    });

    const cancelState = { rows: {} };
    const cancelClient = {
      query: async function (text, params) {
        const q = norm(text);
        if (q.startsWith('SELECT * FROM public.interviews WHERE id = $1 FOR UPDATE')) {
          if (!cancelState.row) cancelState.row = interviewRow({ status: 'pending', google_event_id: 'evt-cancel', meet_link: 'https://meet.google.com/abc-defg-hij' });
          return { rows: [cancelState.row] };
        }
        if (q.startsWith("UPDATE public.interviews SET status = 'cancelled'")) {
          cancelState.row = Object.assign({}, cancelState.row, { status: 'cancelled' });
          return { rows: [] };
        }
        if (q.startsWith('UPDATE public.candidates c')) return { rows: [] };
        if (q.includes('FROM public.interviews i') && q.includes('WHERE i.id = $1')) return { rows: [cancelState.row] };
        throw new Error('Unexpected SQL: ' + q.slice(0, 100));
      }
    };
    await withEnv(GOOGLE_ENV, async function () {
      const calls = stubFetch(function (call) {
        if (call.url === 'https://oauth2.googleapis.com/token') return jsonResponse({ access_token: 'ya29.test' });
        if (call.options.method === 'DELETE') return emptyResponse(204);
        throw new Error('Unexpected fetch ' + call.url);
      });
      await withPatches(DB, { withTransaction: async function (work) { return work(cancelClient); } }, async function () {
        const res = await invoke(interviewsApi, { method: 'DELETE', url: '/api/interviews?id=' + INTERVIEW_ID });
        ok(res.status === 200 && res.body.ok === true && res.body.interview.status === 'cancelled', 'cancel marks interview cancelled', res.body);
        ok(calls.some(function (c) { return c.options.method === 'DELETE' && c.url.indexOf('/events/evt-cancel?sendUpdates=all') > 0; }), 'cancel deletes Google Calendar event');
      });
    });
  });

  await test('send-due requires CRON_SECRET, Google, and processes due interviews safely', async () => {
    const notConfigured = await withEnv({}, async function () {
      return invoke(sendDueApi, { method: 'GET', url: '/api/send-due' });
    });
    ok(notConfigured.status === 503 && notConfigured.body.code === 'CRON_NOT_CONFIGURED', 'missing CRON_SECRET returns 503', notConfigured.body);

    const unauthorized = await withEnv({ CRON_SECRET: 'test-cron-secret' }, async function () {
      return invoke(sendDueApi, { method: 'GET', url: '/api/send-due', headers: { authorization: 'Bearer wrong' } });
    });
    ok(unauthorized.status === 401 && unauthorized.body.code === 'UNAUTHORIZED', 'wrong bearer token returns 401', unauthorized.body);

    const noGoogle = await withEnv({ CRON_SECRET: 'test-cron-secret' }, async function () {
      return invoke(sendDueApi, { method: 'GET', url: '/api/send-due', headers: { authorization: 'Bearer test-cron-secret' } });
    });
    ok(noGoogle.status === 503 && noGoogle.body.code === 'GOOGLE_NOT_CONFIGURED', 'missing Google config returns 503 for cron', noGoogle.body);

    const safe = sendDueApi._internals.safeEqual;
    ok(safe('same', 'same') === true && safe('same', 'different') === false && safe('', '') === false, 'constant-time comparison helper');

    await withEnv(Object.assign({ CRON_SECRET: 'test-cron-secret' }, GOOGLE_ENV), async function () {
      await withPatches(Pipeline, {
        processDue: async function (env, limit) {
          ok(limit === 5, 'cron processes at most five rows');
          return { processed: 3, sent: 2, failed: 1, results: [] };
        }
      }, async function () {
        const res = await invoke(sendDueApi, { method: 'POST', url: '/api/send-due', headers: { authorization: 'Bearer test-cron-secret' } });
        ok(res.status === 200 && res.body.processed === 3 && res.body.sent === 2 && res.body.failed === 1 && res.body.ok === false, 'cron response reports counts', res.body);
      });
      await withPatches(Pipeline, {
        processDue: async function () { throw Object.assign(new Error('down'), { code: 'ECONNREFUSED' }); }
      }, async function () {
        const res = await invoke(sendDueApi, { method: 'GET', url: '/api/send-due', headers: { authorization: 'Bearer test-cron-secret' } });
        ok(res.status === 503 && res.body.code === 'DATABASE_UNAVAILABLE', 'cron database outage maps to 503', res.body);
      });
    });
    const badMethod = await invoke(sendDueApi, { method: 'PUT' });
    ok(badMethod.status === 405, 'cron rejects unsupported methods');
  });

  await test('status API reports safe configuration without secrets', async () => {
    await withEnv({
      DATABASE_URL: 'postgresql://secret-user:secret-pass@db.example.com/app',
      GOOGLE_CLIENT_ID: 'secret-client-id',
      GOOGLE_CLIENT_SECRET: 'secret-client-secret',
      GOOGLE_REFRESH_TOKEN: 'secret-refresh-token',
      CRON_SECRET: 'secret-cron-token'
    }, async function () {
      await withPatches(DB, {
        status: async function () { return { configured: true, status: 'connected', label: 'Database', message: 'Connected to PostgreSQL.' }; }
      }, async function () {
        const res = await invoke(statusApi, { method: 'GET', url: '/api/status' });
        ok(res.status === 200 && res.body.google.configured === true, 'status reports Google configured', res.body);
        ok(res.body.database.status === 'connected' && res.body.meeting.provider === 'google', 'status includes database and meeting provider');
        ok(res.body.meeting.options.some(function (o) { return o.value === 'jitsi' && o.available === true; }), 'Jitsi option remains available');
        ok(res.body.cron.configured === true, 'cron status reported');
        ok(!JSON.stringify(res.body).includes('secret-'), 'status never echoes secret values');
      });
    });

    await withEnv({}, async function () {
      await withPatches(DB, {
        status: async function () { return { configured: false, status: 'not_configured', label: 'Database', message: 'Add DATABASE_URL.' }; }
      }, async function () {
        const res = await invoke(statusApi, { method: 'GET', url: '/api/status' });
        ok(res.status === 200 && res.body.google.configured === false && res.body.google.missing.length === 3, 'unconfigured Google reported', res.body.google);
        ok(res.body.meeting.options[0].available === false && res.body.cron.configured === false, 'unavailable options reported');
        ok(res.headers['cache-control'] === 'no-store', 'status is not cached');
      });
    });
    const badMethod = await invoke(statusApi, { method: 'POST' });
    ok(badMethod.status === 405, 'status rejects POST');
  });

  console.log(passed + ' passed, ' + failed + ' failed');
  process.exit(failed ? 1 : 0);
})().catch(function (err) {
  console.error(err && err.stack || err);
  process.exit(1);
});
