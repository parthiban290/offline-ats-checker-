/* Interview scheduling endpoint + Google Meet + dual invites + persistence checks.
   Run: node test/interview.test.js */
'use strict';

const interview = require('../api/interview.js');
const I = interview._internals;

let pass = 0, fail = 0;
function ok(cond, label, extra) {
  if (cond) { pass++; console.log('  PASS  ' + label); }
  else { fail++; console.log('  FAIL  ' + label + (extra !== undefined ? '  -> ' + JSON.stringify(extra) : '')); }
}

const TRACKED_ENV = [
  'BREVO_API_KEY', 'RESEND_API_KEY', 'BREVO_SENDER_EMAIL', 'BREVO_SENDER_NAME',
  'EMAIL_FROM', 'SENDER_NAME', 'BREVO_FROM', 'SMTP_HOST', 'SMTP_USER', 'SMTP_PASS', 'SMTP_FROM',
  'DRY_RUN', 'MEETING_PROVIDER', 'MEETING_BASE_URL',
  'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REFRESH_TOKEN', 'GOOGLE_CALENDAR_ID',
  'SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'
];

async function withEnv(vars, fn) {
  const saved = {};
  TRACKED_ENV.forEach(function (key) { saved[key] = process.env[key]; delete process.env[key]; });
  Object.keys(vars || {}).forEach(function (key) {
    if (vars[key] === undefined || vars[key] === null) delete process.env[key];
    else process.env[key] = vars[key];
  });
  const savedFetch = global.fetch;
  try { return await fn(); }
  finally {
    TRACKED_ENV.forEach(function (key) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    });
    global.fetch = savedFetch;
  }
}

function makeRes() {
  return {
    statusCode: 0,
    headers: {},
    body: '',
    setHeader: function (key, value) { this.headers[String(key).toLowerCase()] = value; },
    end: function (chunk) { this.body = chunk === undefined ? '' : String(chunk); }
  };
}

async function invoke(body, method) {
  const req = { method: method || 'POST', headers: {}, body: body };
  const res = makeRes();
  await interview(req, res);
  let parsed = null;
  try { parsed = res.body ? JSON.parse(res.body) : null; } catch (e) {}
  return { status: res.statusCode, headers: res.headers, raw: res.body, body: parsed };
}

function stubFetch(responder) {
  const calls = [];
  global.fetch = async function (url, options) {
    const call = { url: String(url), options: options || {}, json: null, form: '' };
    if (options && options.body) {
      if (typeof options.body === 'string') {
        try { call.json = JSON.parse(options.body); }
        catch (e) { call.form = options.body; }
      } else if (typeof options.body.toString === 'function') {
        call.form = options.body.toString();
      }
    }
    calls.push(call);
    return responder(call);
  };
  return calls;
}

function jsonResponse(data, status) {
  const code = status || 200;
  return {
    ok: code >= 200 && code < 300,
    status: code,
    json: async function () { return data; },
    text: async function () { return JSON.stringify(data); }
  };
}

function unfoldIcs(value) { return String(value || '').replace(/\r\n[ \t]/g, ''); }

function brevoOk() {
  return jsonResponse({ messageId: 'msg-123' }, 201);
}

function googleEvent(overrides) {
  return Object.assign({
    id: 'evt-123',
    htmlLink: 'https://www.google.com/calendar/event?eid=abc',
    hangoutLink: 'https://meet.google.com/abc-defg-hij',
    conferenceData: {
      conferenceId: 'abc-defg-hij',
      entryPoints: [{ entryPointType: 'video', uri: 'https://meet.google.com/abc-defg-hij' }]
    }
  }, overrides || {});
}

function googleResponder(event, opts) {
  opts = opts || {};
  return function (call) {
    if (call.url === 'https://oauth2.googleapis.com/token') {
      return Promise.resolve(opts.tokenResponse || jsonResponse({ access_token: 'ya29.test-token', expires_in: 3600 }));
    }
    if (call.url.indexOf('https://www.googleapis.com/calendar/v3/calendars/') === 0) {
      if (call.options.method === 'GET') return Promise.resolve(jsonResponse(opts.onGet || event));
      return Promise.resolve(jsonResponse(opts.onCreate || event));
    }
    if (call.url === 'https://api.brevo.com/v3/smtp/email') {
      if (typeof opts.brevo === 'function') return Promise.resolve(opts.brevo(call));
      return Promise.resolve(opts.brevo || brevoOk());
    }
    throw new Error('Unexpected fetch ' + call.url);
  };
}

function futureDate(days) {
  const d = new Date(Date.now() + (days || 2) * 86400000);
  return d.toISOString().slice(0, 10);
}

const BASE_ENV = {
  BREVO_API_KEY: 'brevo-test-key-not-real',
  BREVO_SENDER_EMAIL: 'hr@example.com',
  BREVO_SENDER_NAME: 'HR Team',
  DRY_RUN: 'false'
};

const GOOGLE_ENV = Object.assign({}, BASE_ENV, {
  GOOGLE_CLIENT_ID: 'client-id-test',
  GOOGLE_CLIENT_SECRET: 'client-secret-test',
  GOOGLE_REFRESH_TOKEN: 'refresh-token-test'
});

const SUPABASE_ENV = Object.assign({}, BASE_ENV, {
  SUPABASE_URL: 'https://demo.supabase.co',
  SUPABASE_SERVICE_ROLE_KEY: 'service-role-test-key'
});

const PAYLOAD = {
  candidateName: 'Jane Doe',
  candidateEmail: 'jane@example.com',
  interviewerName: 'Priya',
  interviewerRole: 'Engineering Manager',
  interviewerEmail: 'priya@example.com',
  interviewName: 'Technical Interview',
  date: futureDate(2),
  time: '10:00',
  timezone: 'Asia/Kolkata',
  durationMinutes: 45,
  role: 'Backend Engineer',
  company: 'Acme Pvt Ltd',
  notes: 'Bring your portfolio.'
};

(async function () {
  console.log('\n== meeting configuration ==');
  const defaultStatus = I.meetingStatus({});
  ok(defaultStatus.configured && defaultStatus.provider === 'jitsi', 'default meeting provider is Jitsi');
  ok(Array.isArray(defaultStatus.options) && defaultStatus.options.length === 2, 'meeting status lists provider options');
  ok(defaultStatus.options.some(function (o) { return o.value === 'google' && o.available === false; }), 'Google Meet option is shown as unavailable without credentials');
  const googleStatus = I.meetingStatus({ GOOGLE_CLIENT_ID: 'a', GOOGLE_CLIENT_SECRET: 'b', GOOGLE_REFRESH_TOKEN: 'c' });
  ok(googleStatus.configured && googleStatus.provider === 'google', 'Google Meet becomes the default when Google credentials exist');
  ok(googleStatus.options.some(function (o) { return o.value === 'google' && o.available === true; }), 'Google Meet option is available when configured');
  const forcedJitsi = I.meetingStatus({ MEETING_PROVIDER: 'jitsi', GOOGLE_CLIENT_ID: 'a', GOOGLE_CLIENT_SECRET: 'b', GOOGLE_REFRESH_TOKEN: 'c' });
  ok(forcedJitsi.configured && forcedJitsi.provider === 'jitsi', 'MEETING_PROVIDER=jitsi overrides Google credentials');
  const forcedGoogle = I.meetingStatus({ MEETING_PROVIDER: 'google' });
  ok(forcedGoogle.configured === false && /GOOGLE_CLIENT_ID/.test(forcedGoogle.message), 'MEETING_PROVIDER=google without credentials reports missing config');
  const badProviderStatus = I.meetingStatus({ MEETING_PROVIDER: 'zoom' });
  ok(badProviderStatus.configured === false && /not supported/.test(badProviderStatus.message), 'unsupported meeting provider is reported as not configured');
  const link = I.makeMeetingLink({}, 'abcdef0123456789abcdef01', { interviewName: 'Technical Interview', candidateName: 'Jane Doe' });
  ok(link.joinUrl === 'https://meet.jit.si/technical-interview-jane-doe-abcdef0123456789abcdef01', 'Jitsi link includes interview + candidate + random suffix', link);
  const defaultLink = I.makeMeetingLink({}, 'room123', {});
  ok(defaultLink.joinUrl === 'https://meet.jit.si/interview-candidate-room123', 'link falls back to interview + candidate labels', defaultLink);
  const custom = I.makeMeetingLink({ MEETING_BASE_URL: 'https://meet.example.com/' }, 'room123', { interviewName: 'HR Round', candidateName: 'Jane Doe' });
  ok(custom.joinUrl === 'https://meet.example.com/hr-round-jane-doe-room123', 'custom Jitsi base URL supported');
  const messy = I.makeMeetingLink({}, 'tok', { interviewName: 'Technical / Interview (Round 2)', candidateName: "Jane O'Neil, CPA" });
  ok(messy.joinUrl === 'https://meet.jit.si/technical-interview-round-2-jane-o-neil-cpa-tok', 'room names are sanitized for URL safety', messy);
  let insecureErr = '';
  try { I.meetingBaseUrl({ MEETING_BASE_URL: 'http://meet.example.com' }); } catch (e) { insecureErr = e.message; }
  ok(/https/.test(insecureErr), 'non-local http meeting base URL rejected');

  console.log('\n== database configuration ==');
  const dbOff = I.databaseStatus({});
  ok(dbOff.configured === false && /SUPABASE_URL/.test(dbOff.message), 'database status is off without Supabase env');
  const dbOn = I.databaseStatus({ SUPABASE_URL: 'https://demo.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'service-role-test-key' });
  ok(dbOn.configured === true && dbOn.provider === 'supabase' && dbOn.table === 'interviews', 'database status is ready with Supabase env');
  ok(!JSON.stringify(dbOn).includes('service-role-test-key'), 'database status never exposes the service role key');
  ok(I.supabaseSettings({ SUPABASE_URL: 'https://demo.supabase.co/rest/v1/', SUPABASE_SERVICE_ROLE_KEY: 'x' }).url === 'https://demo.supabase.co', 'Supabase REST base expands from project URL');
  ok(I.supabaseSettings({ SUPABASE_URL: 'http://demo.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'x' }).configured === false, 'non-local insecure Supabase URL rejected');

  console.log('\n== timezone conversion ==');
  ok(I.zonedLocalToUtc('2027-01-15', '10:00', 'Asia/Kolkata').toISOString() === '2027-01-15T04:30:00.000Z', 'IST +5:30 conversion');
  ok(I.zonedLocalToUtc('2027-07-15', '10:00', 'America/New_York').toISOString() === '2027-07-15T14:00:00.000Z', 'New York summer DST conversion');
  ok(I.zonedLocalToUtc('2027-01-15', '10:00', 'America/New_York').toISOString() === '2027-01-15T15:00:00.000Z', 'New York winter conversion');
  ok(I.zonedLocalToUtc('2027-02-30', '10:00', 'UTC') === null, 'invalid calendar date rejected');
  ok(I.zonedLocalToUtc('2027-01-15', '10:00', 'Not/AZone') === null, 'invalid timezone rejected');
  ok(I.zonedLocalToUtc('2027-03-14', '02:30', 'America/New_York') === null, 'DST spring-forward gap rejected');
  ok(I.validTimeZone('Asia/Kolkata') && !I.validTimeZone(''), 'timezone validation helper');

  console.log('\n== ICS builder ==');
  const start = new Date('2027-01-15T04:30:00Z');
  const end = new Date('2027-01-15T05:15:00Z');
  const ics = I.buildIcs({
    uid: 'uid-1@hiring-desk.interview',
    startUtc: start,
    endUtc: end,
    joinUrl: 'https://meet.jit.si/hiring-desk-test',
    candidateName: 'Jane Doe',
    candidateEmail: 'jane@example.com',
    interviewName: 'Technical Interview',
    role: 'Backend Engineer, Platform',
    interviewerName: 'Priya; HR',
    interviewerRole: 'Hiring Manager',
    interviewerEmail: 'priya@example.com',
    notes: 'Bring portfolio, ID.\nSecond line',
    organizerEmail: 'hr@example.com',
    organizerName: 'HR Team'
  });
  ok(ics.startsWith('BEGIN:VCALENDAR\r\n') && ics.endsWith('END:VCALENDAR\r\n'), 'ICS has CRLF VCALENDAR wrapper');
  ok(ics.includes('METHOD:REQUEST') && ics.includes('STATUS:CONFIRMED'), 'ICS is a confirmed meeting request');
  ok(ics.includes('DTSTART:20270115T043000Z') && ics.includes('DTEND:20270115T051500Z'), 'ICS uses UTC DTSTART / DTEND');
  ok(ics.includes('UID:uid-1@hiring-desk.interview'), 'ICS has stable UID');
  ok(unfoldIcs(ics).includes('SUMMARY:Technical Interview — Jane Doe — Backend Engineer\\, Platform'), 'ICS summary includes interview, candidate and role');
  ok(unfoldIcs(ics).includes('Interview: Technical Interview') && unfoldIcs(ics).includes('Candidate: Jane Doe <jane@example.com>'), 'ICS description includes interview and candidate email');
  ok(unfoldIcs(ics).includes('Interviewer: Priya\\; HR (Hiring Manager) <priya@example.com>'), 'ICS description includes interviewer, role and email');
  ok(ics.includes('ORGANIZER;CN=HR Team:mailto:hr@example.com'), 'ICS organizer is sender');
  const attendeeLines = ics.split('\r\n').filter(function (l) { return l.indexOf('ATTENDEE') === 0; });
  ok(attendeeLines.length === 2, 'ICS has exactly two attendees', attendeeLines);
  const unfoldedAttendees = unfoldIcs(ics).split('\r\n').filter(function (l) { return l.indexOf('ATTENDEE') === 0; });
  ok(unfoldedAttendees.some(function (l) { return l.indexOf('mailto:jane@example.com') >= 0; }), 'candidate is an ICS attendee');
  ok(unfoldedAttendees.some(function (l) { return l.indexOf('mailto:priya@example.com') >= 0; }), 'interviewer is an ICS attendee');
  ok(unfoldedAttendees.filter(function (l) { return l.indexOf('mailto:jane@example.com') >= 0; }).length === 1, 'candidate attendee is not duplicated');
  ok(ics.includes('Backend Engineer\\, Platform') && ics.includes('Priya\\; HR') && ics.includes('Bring portfolio\\, ID.\\nSecond line'), 'ICS text escaping works');
  const physical = ics.split('\r\n').filter(Boolean);
  ok(physical.every(function (line) { return Buffer.byteLength(line, 'utf8') <= 75; }), 'every ICS line is folded to 75 octets or less', physical.reduce(function (m, l) { return Math.max(m, Buffer.byteLength(l, 'utf8')); }, 0));
  ok(/\r\n [^\r\n]/.test(ics), 'long ICS lines use folded continuation lines');

  console.log('\n== invite emails ==');
  const invite = I.buildInvite({
    candidateName: 'Jane Doe', interviewName: 'Technical Interview', role: 'Backend Engineer', startUtc: start, timezone: 'Asia/Kolkata',
    durationMinutes: 45, interviewerName: 'Priya', interviewerRole: 'Engineering Manager', interviewerEmail: 'priya@example.com', joinUrl: 'https://meet.jit.si/technical-interview-jane-doe-test',
    notes: 'Bring portfolio.', signatureName: 'Priya', company: 'Acme Pvt Ltd'
  });
  ok(invite.subject === 'Technical Interview invitation — Backend Engineer', 'candidate invite subject includes interview name and role', invite.subject);
  ok(invite.body.includes('https://meet.jit.si/technical-interview-jane-doe-test') && invite.body.includes('45 minutes') && invite.body.includes('Bring portfolio.'), 'candidate invite body includes link, duration and notes');
  ok(invite.body.includes('Interview: Technical Interview'), 'candidate invite body includes interview name');
  ok(invite.body.includes('Interviewer: Priya (Engineering Manager) <priya@example.com>'), 'candidate invite body includes interviewer role and email');
  const defaultInvite = I.buildInvite({
    candidateName: 'Jane Doe', role: 'Backend Engineer', startUtc: start, timezone: 'Asia/Kolkata',
    durationMinutes: 30, joinUrl: 'https://meet.jit.si/interview-jane-doe-test'
  });
  ok(defaultInvite.subject === 'Interview invitation — Backend Engineer' && defaultInvite.body.includes('Interview: Interview'), 'default invite still reads naturally');
  ok(/January 15, 2027/.test(invite.body) && /10:00/.test(invite.body), 'invite body shows local time in chosen timezone', invite.body);
  ok(invite.body.includes('Priya') && invite.body.includes('Acme Pvt Ltd'), 'invite body includes interviewer signature and company');
  const interviewerInvite = I.buildInterviewerInvite({
    candidateName: 'Jane Doe', candidateEmail: 'jane@example.com', interviewName: 'Technical Interview', role: 'Backend Engineer',
    startUtc: start, timezone: 'Asia/Kolkata', durationMinutes: 45, interviewerName: 'Priya',
    joinUrl: 'https://meet.jit.si/technical-interview-jane-doe-test', notes: 'Bring portfolio.', signatureName: 'HR Team', company: 'Acme Pvt Ltd'
  });
  ok(interviewerInvite.subject === 'Technical Interview scheduled — Jane Doe — Backend Engineer', 'interviewer invite subject includes interview, candidate and role', interviewerInvite.subject);
  ok(interviewerInvite.body.includes('Hi Priya') && interviewerInvite.body.includes('jane@example.com') && interviewerInvite.body.includes('https://meet.jit.si/technical-interview-jane-doe-test'), 'interviewer invite includes interviewer, candidate and link');
  ok(interviewerInvite.body.includes('Bring portfolio.') && interviewerInvite.body.includes('Acme Pvt Ltd') && /candidate has also been invited/i.test(interviewerInvite.body), 'interviewer invite includes notes, company and both-recipient note');

  console.log('\n== Google Meet helpers ==');
  const parsedInput = I.validatePayload(PAYLOAD);
  const gEvent = I.buildGoogleCalendarEvent(parsedInput, 'uid-google@test', { email: 'hr@example.com', name: 'HR Team' });
  ok(gEvent.summary === 'Technical Interview — Jane Doe — Backend Engineer', 'Google Calendar event summary is set', gEvent.summary);
  ok(gEvent.conferenceData.createRequest.requestId === 'uid-google@test' && gEvent.conferenceData.createRequest.conferenceSolutionKey.type === 'hangoutsMeet', 'Google event requests a Meet conference', gEvent.conferenceData);
  ok(gEvent.attendees.length === 2 && gEvent.attendees.some(function (a) { return a.email === 'jane@example.com'; }) && gEvent.attendees.some(function (a) { return a.email === 'priya@example.com'; }), 'Google event includes candidate and interviewer as attendees', gEvent.attendees);
  ok(gEvent.start.dateTime === PAYLOAD.date + 'T10:00:00' && gEvent.end.dateTime === PAYLOAD.date + 'T10:45:00' && gEvent.start.timeZone === 'Asia/Kolkata' && gEvent.end.timeZone === 'Asia/Kolkata', 'Google event uses unambiguous local wall-clock time plus IANA timezone', gEvent.start);
  ok(I.localDateTimeString(new Date('2027-01-15T04:30:00Z'), 'Asia/Kolkata') === '2027-01-15T10:00:00' && I.localDateTimeString(new Date('2027-01-15T04:30:00Z'), 'UTC') === '2027-01-15T04:30:00', 'localDateTimeString formats wall-clock time in the chosen timezone');
  ok(gEvent.description.includes('Interviewer: Priya (Engineering Manager) <priya@example.com>') && gEvent.description.includes('Candidate: Jane Doe <jane@example.com>'), 'Google event description includes both participants and interviewer role');
  const organizerEvent = I.buildGoogleCalendarEvent(Object.assign({}, parsedInput, { interviewerEmail: 'hr@example.com' }), 'uid-x', { email: 'hr@example.com', name: 'HR Team' });
  ok(organizerEvent.attendees.length === 1 && organizerEvent.attendees[0].email === 'jane@example.com', 'organizer is not duplicated as an attendee', organizerEvent.attendees);
  ok(I.extractGoogleMeetLink({ hangoutLink: 'https://meet.google.com/abc-defg-hij' }) === 'https://meet.google.com/abc-defg-hij', 'Meet link extracted from hangoutLink');
  ok(I.extractGoogleMeetLink({ conferenceData: { entryPoints: [{ entryPointType: 'video', uri: 'https://meet.google.com/xyz-1234-abc' }] } }) === 'https://meet.google.com/xyz-1234-abc', 'Meet link extracted from conference entry point');
  ok(I.extractGoogleMeetLink({ hangoutLink: 'https://evil.example/meet' }) === '', 'non-Google Meet link is rejected');

  console.log('\n== endpoint: successful Jitsi schedule with both emails ==');
  await withEnv(BASE_ENV, async function () {
    const calls = stubFetch(function () { return Promise.resolve(brevoOk()); });
    const r = await invoke(PAYLOAD);
    ok(r.status === 200 && r.body.ok === true, 'POST /api/interview returns 200', r.body);
    ok(r.body.interview && /^https:\/\/meet\.jit\.si\/technical-interview-jane-doe-[a-f0-9]{16}$/.test(r.body.interview.joinUrl), 'response has generated Jitsi link with interview + candidate', r.body.interview);
    ok(r.body.interview.provider === 'jitsi' && r.body.interview.durationMinutes === 45, 'response includes provider and duration');
    ok(r.body.interview.interviewName === 'Technical Interview' && r.body.interview.candidateName === 'Jane Doe', 'response includes interview and candidate names');
    ok(r.body.interview.interviewerEmail === 'priya@example.com' && r.body.interview.interviewerName === 'Priya' && r.body.interview.interviewerRole === 'Engineering Manager', 'response includes interviewer name, role and email');
    ok(r.body.interview.startUtc === I.zonedLocalToUtc(PAYLOAD.date, '10:00', 'Asia/Kolkata').toISOString(), 'response startUtc matches selected date/time/timezone');
    ok(r.body.email && r.body.email.sent === true && r.body.email.mode === 'brevo' && r.body.email.to === 'jane@example.com', 'response reports candidate invite sent', r.body.email);
    ok(Array.isArray(r.body.emails) && r.body.emails.length === 2 && r.body.emails[1].role === 'interviewer' && r.body.emails[1].to === 'priya@example.com' && r.body.emails[1].sent === true, 'response reports interviewer invite sent too', r.body.emails);
    ok(r.body.email.role === 'candidate', 'primary email result remains the candidate for compatibility');
    ok(r.body.message && /invite emails sent/i.test(r.body.message), 'response message confirms both emails sent', r.body.message);
    ok(r.body.database && r.body.database.configured === false && r.body.database.saved === false, 'database status is reported as not configured');
    ok(calls.length === 2 && calls[0].url === 'https://api.brevo.com/v3/smtp/email' && calls[1].url === 'https://api.brevo.com/v3/smtp/email', 'Brevo transactional API called once per recipient');
    const payload = calls[0].json;
    ok(payload.sender.email === 'hr@example.com' && payload.sender.name === 'HR Team', 'Brevo sender comes from environment');
    ok(payload.to[0].email === 'jane@example.com' && payload.subject === 'Technical Interview invitation — Backend Engineer', 'candidate recipient and subject set');
    ok(payload.textContent.includes(r.body.interview.joinUrl) && payload.textContent.includes('45 minutes') && payload.textContent.includes('Interview: Technical Interview') && payload.textContent.includes('Priya (Engineering Manager) <priya@example.com>'), 'candidate email carries link, interview and interviewer role details');
    ok(Array.isArray(payload.attachment) && payload.attachment.length === 1, 'candidate payload includes one attachment', payload.attachment);
    ok(payload.attachment[0].name === 'interview-Jane-Doe.ics', 'attachment filename is candidate specific', payload.attachment[0].name);
    const icsMail = Buffer.from(payload.attachment[0].content, 'base64').toString('utf8');
    const icsUnfolded = unfoldIcs(icsMail);
    ok(icsUnfolded.includes('BEGIN:VCALENDAR') && icsUnfolded.includes('METHOD:REQUEST') && icsUnfolded.includes('mailto:jane@example.com'), 'attached ICS is a valid calendar request for candidate');
    ok(icsUnfolded.includes('mailto:priya@example.com'), 'attached ICS also invites the interviewer');
    ok(icsUnfolded.includes('SUMMARY:Technical Interview — Jane Doe — Backend Engineer'), 'attached ICS includes interview, candidate and role');
    ok(icsMail.includes('ORGANIZER;CN=HR Team:mailto:hr@example.com'), 'attached ICS includes organizer');
    const ipayload = calls[1].json;
    ok(ipayload.to[0].email === 'priya@example.com' && ipayload.subject === 'Technical Interview scheduled — Jane Doe — Backend Engineer', 'interviewer recipient and subject set', ipayload.subject);
    ok(ipayload.textContent.includes(r.body.interview.joinUrl) && ipayload.textContent.includes('jane@example.com') && ipayload.textContent.includes('45 minutes'), 'interviewer email carries candidate, link and duration');
    ok(Array.isArray(ipayload.attachment) && ipayload.attachment.length === 1 && ipayload.attachment[0].name === 'interview-Jane-Doe.ics', 'interviewer payload includes the same ICS attachment');
    ok(!r.raw.includes(BASE_ENV.BREVO_API_KEY), 'API key is not echoed in response');
    ok(calls[0].options.headers['api-key'] === BASE_ENV.BREVO_API_KEY && calls[1].options.headers['api-key'] === BASE_ENV.BREVO_API_KEY, 'Brevo key used only in server-side header');
  });

  console.log('\n== endpoint: defaults ==');
  await withEnv(BASE_ENV, async function () {
    stubFetch(function () { return Promise.resolve(brevoOk()); });
    const r = await invoke(Object.assign({}, PAYLOAD, { interviewName: '   ', interviewerName: '   ' }));
    ok(r.status === 200 && r.body.interview.interviewName === 'Interview', 'blank interview name defaults to Interview', r.body.interview);
    ok(/\/interview-jane-doe-[a-f0-9]{16}$/.test(r.body.interview.joinUrl), 'default interview name appears in link', r.body.interview.joinUrl);
    ok(r.body.interview.interviewerName === 'Interviewer', 'blank interviewer name defaults to Interviewer', r.body.interview);
  });

  console.log('\n== endpoint: validation ==');
  await withEnv(BASE_ENV, async function () {
    const calls = stubFetch(function () { return Promise.resolve(brevoOk()); });
    const badEmail = await invoke(Object.assign({}, PAYLOAD, { candidateEmail: 'not-an-email' }));
    ok(badEmail.status === 400 && badEmail.body.code === 'BAD_EMAIL', 'invalid candidate email returns 400', badEmail.body);
    const missingInterviewer = await invoke(Object.assign({}, PAYLOAD, { interviewerEmail: '' }));
    ok(missingInterviewer.status === 400 && missingInterviewer.body.code === 'BAD_INTERVIEWER_EMAIL', 'missing interviewer email returns 400', missingInterviewer.body);
    const badInterviewer = await invoke(Object.assign({}, PAYLOAD, { interviewerEmail: 'not-an-email' }));
    ok(badInterviewer.status === 400 && badInterviewer.body.code === 'BAD_INTERVIEWER_EMAIL', 'invalid interviewer email returns 400', badInterviewer.body);
    const badProvider = await invoke(Object.assign({}, PAYLOAD, { meetingProvider: 'zoom' }));
    ok(badProvider.status === 400 && badProvider.body.code === 'BAD_PROVIDER', 'invalid per-interview meeting provider returns 400', badProvider.body);
    const badTz = await invoke(Object.assign({}, PAYLOAD, { timezone: 'Mars/Olympus' }));
    ok(badTz.status === 400 && badTz.body.code === 'BAD_TIMEZONE', 'invalid timezone returns 400', badTz.body);
    const badDuration = await invoke(Object.assign({}, PAYLOAD, { durationMinutes: 5 }));
    ok(badDuration.status === 400 && badDuration.body.code === 'BAD_DURATION', 'invalid duration returns 400', badDuration.body);
    const past = await invoke(Object.assign({}, PAYLOAD, { date: '2020-01-02', time: '10:00' }));
    ok(past.status === 400 && past.body.code === 'PAST_DATETIME', 'past date returns 400', past.body);
    const badMethod = await invoke(PAYLOAD, 'GET');
    ok(badMethod.status === 405, 'non-POST method returns 405');
    ok(calls.length === 0, 'invalid requests never call the email or meeting provider');
  });

  console.log('\n== endpoint: Google Meet full flow ==');
  await withEnv(GOOGLE_ENV, async function () {
    const calls = stubFetch(googleResponder(googleEvent()));
    const r = await invoke(PAYLOAD);
    ok(r.status === 200 && r.body.ok === true, 'Google Meet schedule returns 200', r.body);
    ok(r.body.interview.provider === 'google' && r.body.interview.joinUrl === 'https://meet.google.com/abc-defg-hij', 'response contains generated Google Meet link', r.body.interview);
    ok(r.body.interview.calendarEventId === 'evt-123' && r.body.interview.calendarHtmlLink === 'https://www.google.com/calendar/event?eid=abc', 'response contains Google Calendar event references', r.body.interview);
    ok(r.body.emails.length === 2 && r.body.emails[0].sent && r.body.emails[1].sent, 'both candidate and interviewer emails sent for Google Meet');
    ok(calls.length === 4, 'Google flow calls OAuth, Calendar insert, and two Brevo sends', calls.map(function (c) { return c.url; }));
    ok(calls[0].url === 'https://oauth2.googleapis.com/token' && calls[0].form.includes('grant_type=refresh_token') && calls[0].form.includes('client_id=client-id-test') && calls[0].form.includes('refresh_token=refresh-token-test'), 'OAuth refresh token exchange uses env credentials', calls[0].form);
    ok(calls[1].url === 'https://www.googleapis.com/calendar/v3/calendars/primary/events?conferenceDataVersion=1&sendUpdates=none', 'Calendar insert uses primary calendar and sends no duplicate Google invite');
    ok(calls[1].options.method === 'POST' && calls[1].options.headers.Authorization === 'Bearer ya29.test-token', 'Calendar insert is authenticated with access token');
    const cal = calls[1].json;
    ok(cal.conferenceData && cal.conferenceData.createRequest && cal.conferenceData.createRequest.conferenceSolutionKey.type === 'hangoutsMeet', 'Calendar insert asks Google to create a Meet conference');
    ok(cal.attendees.length === 2 && cal.attendees.some(function (a) { return a.email === 'jane@example.com'; }) && cal.attendees.some(function (a) { return a.email === 'priya@example.com'; }), 'Calendar event contains candidate and interviewer attendees');
    ok(calls[2].json.to[0].email === 'jane@example.com' && calls[3].json.to[0].email === 'priya@example.com', 'emails go to candidate and interviewer');
    ok(calls[2].json.textContent.includes('https://meet.google.com/abc-defg-hij') && calls[3].json.textContent.includes('https://meet.google.com/abc-defg-hij'), 'both emails carry the Google Meet link');
    const calIcs = unfoldIcs(Buffer.from(calls[2].json.attachment[0].content, 'base64').toString('utf8'));
    ok(calIcs.includes('mailto:jane@example.com') && calIcs.includes('mailto:priya@example.com'), 'attached ICS for Google Meet includes both attendees');
    ok(!r.raw.includes('client-secret-test') && !r.raw.includes('refresh-token-test') && !r.raw.includes('ya29.test-token'), 'no Google credentials or access token echoed in response');
  });

  await withEnv(GOOGLE_ENV, async function () {
    const calls = stubFetch(function (call) {
      if (call.url === 'https://api.brevo.com/v3/smtp/email') return Promise.resolve(brevoOk());
      throw new Error('Unexpected fetch ' + call.url);
    });
    const r = await invoke(Object.assign({}, PAYLOAD, { meetingProvider: 'jitsi' }));
    ok(r.status === 200 && r.body.interview.provider === 'jitsi' && /^https:\/\/meet\.jit\.si\//.test(r.body.interview.joinUrl), 'explicit Jitsi option overrides configured Google Meet', r.body.interview);
    ok(calls.length === 2 && calls.every(function (c) { return c.url === 'https://api.brevo.com/v3/smtp/email'; }), 'explicit Jitsi sends only the two emails');
  });

  await withEnv(Object.assign({}, GOOGLE_ENV, { MEETING_PROVIDER: 'jitsi' }), async function () {
    const calls = stubFetch(function (call) {
      if (call.url === 'https://api.brevo.com/v3/smtp/email') return Promise.resolve(brevoOk());
      throw new Error('Unexpected fetch ' + call.url);
    });
    const r = await invoke(PAYLOAD);
    ok(r.status === 200 && r.body.interview.provider === 'jitsi', 'MEETING_PROVIDER=jitsi ignores Google credentials');
    ok(calls.length === 2, 'no Google requests when provider is forced to Jitsi');
  });

  await withEnv(GOOGLE_ENV, async function () {
    const pendingCreate = { id: 'evt-pending', conferenceData: { createRequest: { status: { statusCode: 'pending' } } } };
    const pendingGet = googleEvent({ id: 'evt-pending', hangoutLink: 'https://meet.google.com/pending-link' });
    const calls = stubFetch(googleResponder(googleEvent(), { onCreate: pendingCreate, onGet: pendingGet }));
    const r = await invoke(PAYLOAD);
    ok(r.status === 200 && r.body.interview.joinUrl === 'https://meet.google.com/pending-link', 'pending Google Meet conference is polled until the link appears', r.body.interview);
    ok(calls.length === 5 && calls[2].options.method === 'GET' && /\/events\/evt-pending\?conferenceDataVersion=1$/.test(calls[2].url), 'pending conference triggers one Calendar event read', calls.map(function (c) { return c.options.method + ' ' + c.url; }));
  });

  console.log('\n== endpoint: Google Meet failures ==');
  await withEnv(BASE_ENV, async function () {
    const calls = stubFetch(function () { return Promise.resolve(brevoOk()); });
    const r = await invoke(Object.assign({}, PAYLOAD, { meetingProvider: 'google' }));
    ok(r.status === 503 && r.body.code === 'MEETING_NOT_CONFIGURED' && /GOOGLE_CLIENT_ID/.test(r.body.error), 'Google Meet without credentials returns 503', r.body);
    ok(calls.length === 0, 'unconfigured Google Meet sends no email');
  });

  await withEnv(GOOGLE_ENV, async function () {
    const calls = stubFetch(function (call) {
      if (call.url === 'https://oauth2.googleapis.com/token') {
        return Promise.resolve(jsonResponse({ error: 'invalid_grant', error_description: 'Token has been expired or revoked.' }, 400));
      }
      throw new Error('Unexpected fetch ' + call.url);
    });
    const r = await invoke(PAYLOAD);
    ok(r.status === 502 && r.body.code === 'MEETING_FAILED' && /refresh token/i.test(r.body.error), 'invalid Google refresh token returns 502 with actionable message', r.body);
    ok(calls.length === 1, 'invalid Google credentials send no calendar request or email');
    ok(!r.raw.includes('client-secret-test') && !r.raw.includes('refresh-token-test'), 'Google secrets are not echoed on OAuth failure');
  });

  await withEnv(GOOGLE_ENV, async function () {
    const calls = stubFetch(googleResponder(googleEvent(), { onCreate: { id: '', summary: 'No Meet link' } }));
    const r = await invoke(PAYLOAD);
    ok(r.status === 502 && r.body.code === 'MEETING_FAILED' && /Google Meet link/i.test(r.body.error), 'Google event without a Meet link returns 502', r.body);
    ok(calls.length === 2 && calls.every(function (c) { return c.url.indexOf('https://api.brevo.com') !== 0; }), 'missing Meet link sends no email');
  });

  console.log('\n== endpoint: provider + email failures ==');
  await withEnv(Object.assign({}, BASE_ENV, { MEETING_PROVIDER: 'zoom' }), async function () {
    const calls = stubFetch(function () { return Promise.resolve(brevoOk()); });
    const r = await invoke(PAYLOAD);
    ok(r.status === 503 && r.body.code === 'MEETING_NOT_CONFIGURED', 'unsupported meeting provider returns 503', r.body);
    ok(calls.length === 0, 'unsupported meeting provider sends no email');
  });

  await withEnv(BASE_ENV, async function () {
    stubFetch(function () { return Promise.resolve(jsonResponse({ message: 'Sender rejected' }, 500)); });
    const r = await invoke(PAYLOAD);
    ok(r.status === 502 && r.body.ok === false && r.body.code === 'EMAIL_FAILED', 'email provider failure returns 502', r.body);
    ok(r.body.interview && /^https:\/\/meet\.jit\.si\//.test(r.body.interview.joinUrl), 'meeting link still returned when emails fail');
    ok(r.body.emails.length === 2 && r.body.emails.every(function (x) { return x.sent === false; }), 'both recipient emails reported as not sent');
    ok(r.body.email && r.body.email.sent === false && /Sender rejected/.test(r.body.email.error), 'email failure details reported');
  });

  await withEnv(BASE_ENV, async function () {
    const calls = stubFetch(function (call) {
      if (call.json && call.json.to && call.json.to[0].email === 'priya@example.com') {
        return Promise.resolve(jsonResponse({ message: 'Mailbox unavailable' }, 500));
      }
      return Promise.resolve(brevoOk());
    });
    const r = await invoke(PAYLOAD);
    ok(r.status === 502 && r.body.code === 'EMAIL_FAILED', 'one failed recipient still returns 502', r.body);
    ok(r.body.emails[0].sent === true && r.body.emails[1].sent === false && /Mailbox unavailable/.test(r.body.emails[1].error), 'candidate sent and interviewer failure reported separately', r.body.emails);
    ok(/interviewer/i.test(r.body.error) && !/candidate/.test(r.body.error), 'error names only the failed recipient role');
    ok(r.body.interview && r.body.interview.joinUrl, 'meeting link returned after partial email failure');
    ok(calls.length === 2, 'both recipient emails were attempted');
  });

  await withEnv(BASE_ENV, async function () {
    const calls = stubFetch(function () { return Promise.reject(new TypeError('network down')); });
    const r = await invoke(PAYLOAD);
    ok(r.status === 502 && r.body.ok === false && r.body.interview && r.body.email.sent === false, 'email network error still returns meeting link', r.body);
    ok(r.body.emails.every(function (x) { return /network down/.test(x.error); }), 'network error reported for both recipients');
    ok(calls.length === 2, 'both email sends attempted on network error');
  });

  console.log('\n== endpoint: DRY_RUN ==');
  await withEnv(Object.assign({}, BASE_ENV, { DRY_RUN: 'true' }), async function () {
    const calls = stubFetch(function () { return Promise.resolve(brevoOk()); });
    const r = await invoke(PAYLOAD);
    ok(r.status === 200 && r.body.ok === true && r.body.email.dryRun === true, 'DRY_RUN returns success with dryRun flag', r.body);
    ok(r.body.email.sent === false && /DRY_RUN/.test(r.body.message), 'DRY_RUN clearly marks email as not sent');
    ok(r.body.emails.length === 2 && r.body.emails.every(function (x) { return x.dryRun && !x.sent; }), 'DRY_RUN marks both recipient emails as not sent');
    ok(calls.length === 0, 'DRY_RUN does not call Brevo');
    ok(r.body.interview && !!r.body.interview.joinUrl, 'DRY_RUN still generates meeting link');
  });

  await withEnv({}, async function () {
    const calls = stubFetch(function () { return Promise.resolve(brevoOk()); });
    const r = await invoke(PAYLOAD);
    ok(r.status === 502 && r.body.ok === false && r.body.interview, 'missing email configuration returns link + error', r.body);
    ok(r.body.emails && r.body.emails.length === 2 && r.body.emails.every(function (x) { return !x.sent; }), 'missing email config reports both recipients not sent');
    ok(calls.length === 0, 'no provider request without configuration');
  });

  console.log('\n== endpoint: Supabase persistence ==');
  await withEnv(SUPABASE_ENV, async function () {
    const calls = stubFetch(function (call) {
      if (call.url === 'https://api.brevo.com/v3/smtp/email') return Promise.resolve(brevoOk());
      if (call.url === 'https://demo.supabase.co/rest/v1/interviews') return Promise.resolve(jsonResponse([{ id: 42 }], 201));
      throw new Error('Unexpected fetch ' + call.url);
    });
    const r = await invoke(PAYLOAD);
    ok(r.status === 200 && r.body.ok === true, 'schedule with Supabase succeeds', r.body);
    ok(r.body.database && r.body.database.configured === true && r.body.database.saved === true && r.body.database.recordId === '42', 'response reports Supabase record saved', r.body.database);
    ok(calls.length === 3, 'Supabase flow adds one persistence request', calls.map(function (c) { return c.url; }));
    const dbCall = calls[2];
    ok(dbCall.url === 'https://demo.supabase.co/rest/v1/interviews' && dbCall.options.method === 'POST', 'Supabase REST insert called');
    ok(dbCall.options.headers.apikey === 'service-role-test-key' && dbCall.options.headers.Authorization === 'Bearer service-role-test-key' && dbCall.options.headers.Prefer === 'return=representation', 'Supabase insert uses service role headers server-side');
    ok(dbCall.json.event_uid === r.body.interview.id && dbCall.json.meet_link === r.body.interview.joinUrl && dbCall.json.provider === 'jitsi', 'saved row contains event id, link and provider');
    ok(dbCall.json.candidate_name === 'Jane Doe' && dbCall.json.candidate_email === 'jane@example.com' && dbCall.json.interviewer_name === 'Priya' && dbCall.json.interviewer_email === 'priya@example.com', 'saved row contains candidate and interviewer details');
    ok(dbCall.json.interview_name === 'Technical Interview' && dbCall.json.status === 'scheduled' && Array.isArray(dbCall.json.email_status) && dbCall.json.email_status.length === 2, 'saved row contains interview status and per-recipient email status');
    ok(dbCall.json.scheduled_start === r.body.interview.startUtc && dbCall.json.scheduled_end === r.body.interview.endUtc && dbCall.json.duration_minutes === 45, 'saved row contains schedule timing');
    ok(!r.raw.includes('service-role-test-key'), 'Supabase service key is not echoed in response');
  });

  await withEnv(SUPABASE_ENV, async function () {
    const calls = stubFetch(function (call) {
      if (call.url === 'https://api.brevo.com/v3/smtp/email') return Promise.resolve(brevoOk());
      if (call.url === 'https://demo.supabase.co/rest/v1/interviews') return Promise.resolve(jsonResponse({ code: '42501', message: 'permission denied for table interviews' }, 403));
      throw new Error('Unexpected fetch ' + call.url);
    });
    const r = await invoke(PAYLOAD);
    ok(r.status === 200 && r.body.ok === true && r.body.emails.every(function (x) { return x.sent; }), 'database failure does not fail a sent schedule');
    ok(r.body.database && r.body.database.configured === true && r.body.database.saved === false && /permission denied/.test(r.body.database.error), 'database failure is reported without hiding email success', r.body.database);
    ok(calls.length === 3, 'database insert was attempted');
  });

  await withEnv(SUPABASE_ENV, async function () {
    const calls = stubFetch(function (call) {
      if (call.url === 'https://demo.supabase.co/rest/v1/interviews') return Promise.resolve(jsonResponse([{ id: 77 }], 201));
      if (call.url === 'https://api.brevo.com/v3/smtp/email' && call.json && call.json.to && call.json.to[0].email === 'priya@example.com') {
        return Promise.resolve(jsonResponse({ message: 'Mailbox unavailable' }, 500));
      }
      if (call.url === 'https://api.brevo.com/v3/smtp/email') return Promise.resolve(brevoOk());
      throw new Error('Unexpected fetch ' + call.url);
    });
    const r = await invoke(PAYLOAD);
    ok(r.status === 502 && r.body.code === 'EMAIL_FAILED', 'partial email failure with Supabase still returns 502');
    ok(r.body.database && r.body.database.saved === true && r.body.database.recordId === '77', 'failed invite is still recorded in Supabase', r.body.database);
    const dbCall = calls.filter(function (c) { return c.url === 'https://demo.supabase.co/rest/v1/interviews'; })[0];
    ok(dbCall && dbCall.json.status === 'invite_failed' && dbCall.json.email_status[0].sent === true && dbCall.json.email_status[1].sent === false, 'saved row marks invite_failed with per-recipient status', dbCall && dbCall.json);
  });

  await withEnv(Object.assign({}, SUPABASE_ENV, { DRY_RUN: 'true' }), async function () {
    const calls = stubFetch(function () { return Promise.resolve(brevoOk()); });
    const r = await invoke(PAYLOAD);
    ok(r.status === 200 && r.body.database.configured === true && r.body.database.saved === false && r.body.database.dryRun === true, 'DRY_RUN skips database persistence', r.body.database);
    ok(calls.length === 0, 'DRY_RUN makes no email or database requests');
  });

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch(function (err) {
  console.error(err && err.stack || err);
  process.exit(1);
});
