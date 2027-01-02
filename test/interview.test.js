/* Interview scheduling endpoint + ICS + timezone checks.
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
  'DRY_RUN', 'MEETING_PROVIDER', 'MEETING_BASE_URL'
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
    const call = { url: url, options: options || {}, json: null };
    if (options && options.body) call.json = JSON.parse(options.body);
    calls.push(call);
    return responder(call);
  };
  return calls;
}

function unfoldIcs(value) { return String(value || '').replace(/\r\n[ \t]/g, ''); }

function brevoOk() {
  return { ok: true, status: 201, json: async function () { return { messageId: 'msg-123' }; } };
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

const PAYLOAD = {
  candidateName: 'Jane Doe',
  candidateEmail: 'jane@example.com',
  interviewName: 'Technical Interview',
  date: futureDate(2),
  time: '10:00',
  timezone: 'Asia/Kolkata',
  durationMinutes: 45,
  role: 'Backend Engineer',
  interviewerName: 'Priya',
  company: 'Acme Pvt Ltd',
  notes: 'Bring your portfolio.'
};

(async function () {
  console.log('\n== meeting configuration ==');
  ok(I.meetingStatus({}).configured && I.meetingStatus({}).provider === 'jitsi', 'default meeting provider is Jitsi');
  ok(I.meetingStatus({ MEETING_PROVIDER: 'zoom' }).configured === false, 'unsupported meeting provider is reported as not configured');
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
    notes: 'Bring portfolio, ID.\nSecond line',
    organizerEmail: 'hr@example.com',
    organizerName: 'HR Team'
  });
  ok(ics.startsWith('BEGIN:VCALENDAR\r\n') && ics.endsWith('END:VCALENDAR\r\n'), 'ICS has CRLF VCALENDAR wrapper');
  ok(ics.includes('METHOD:REQUEST') && ics.includes('STATUS:CONFIRMED'), 'ICS is a confirmed meeting request');
  ok(ics.includes('DTSTART:20270115T043000Z') && ics.includes('DTEND:20270115T051500Z'), 'ICS uses UTC DTSTART / DTEND');
  ok(ics.includes('UID:uid-1@hiring-desk.interview'), 'ICS has stable UID');
  ok(unfoldIcs(ics).includes('SUMMARY:Technical Interview — Jane Doe — Backend Engineer\\, Platform'), 'ICS summary includes interview, candidate and role');
  ok(unfoldIcs(ics).includes('Interview: Technical Interview') && unfoldIcs(ics).includes('Candidate: Jane Doe'), 'ICS description includes interview and candidate');
  ok(ics.includes('ORGANIZER;CN=HR Team:mailto:hr@example.com'), 'ICS organizer is sender');
  ok(unfoldIcs(ics).includes('ATTENDEE;CN=Jane Doe;ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:jane@example.com'), 'ICS attendee is candidate');
  ok(ics.includes('Backend Engineer\\, Platform') && ics.includes('Priya\\; HR') && ics.includes('Bring portfolio\\, ID.\\nSecond line'), 'ICS text escaping works');
  const physical = ics.split('\r\n').filter(Boolean);
  ok(physical.every(function (line) { return Buffer.byteLength(line, 'utf8') <= 75; }), 'every ICS line is folded to 75 octets or less', physical.reduce(function (m, l) { return Math.max(m, Buffer.byteLength(l, 'utf8')); }, 0));
  ok(/\r\n [^\r\n]/.test(ics), 'long ICS lines use folded continuation lines');

  console.log('\n== invite email ==');
  const invite = I.buildInvite({
    candidateName: 'Jane Doe', interviewName: 'Technical Interview', role: 'Backend Engineer', startUtc: start, timezone: 'Asia/Kolkata',
    durationMinutes: 45, interviewerName: 'Priya', joinUrl: 'https://meet.jit.si/technical-interview-jane-doe-test',
    notes: 'Bring portfolio.', signatureName: 'Priya', company: 'Acme Pvt Ltd'
  });
  ok(invite.subject === 'Technical Interview invitation — Backend Engineer', 'invite subject includes interview name and role', invite.subject);
  ok(invite.body.includes('https://meet.jit.si/technical-interview-jane-doe-test') && invite.body.includes('45 minutes') && invite.body.includes('Bring portfolio.'), 'invite body includes link, duration and notes');
  ok(invite.body.includes('Interview: Technical Interview'), 'invite body includes interview name');
  const defaultInvite = I.buildInvite({
    candidateName: 'Jane Doe', role: 'Backend Engineer', startUtc: start, timezone: 'Asia/Kolkata',
    durationMinutes: 30, joinUrl: 'https://meet.jit.si/interview-jane-doe-test'
  });
  ok(defaultInvite.subject === 'Interview invitation — Backend Engineer' && defaultInvite.body.includes('Interview: Interview'), 'default invite still reads naturally');
  ok(/January 15, 2027/.test(invite.body) && /10:00/.test(invite.body), 'invite body shows local time in chosen timezone', invite.body);
  ok(invite.body.includes('Priya') && invite.body.includes('Acme Pvt Ltd'), 'invite body includes interviewer signature and company');

  console.log('\n== endpoint: successful schedule ==');
  await withEnv(BASE_ENV, async function () {
    const calls = stubFetch(function () { return Promise.resolve(brevoOk()); });
    const r = await invoke(PAYLOAD);
    ok(r.status === 200 && r.body.ok === true, 'POST /api/interview returns 200', r.body);
    ok(r.body.interview && /^https:\/\/meet\.jit\.si\/technical-interview-jane-doe-[a-f0-9]{16}$/.test(r.body.interview.joinUrl), 'response has generated Jitsi link with interview + candidate', r.body.interview);
    ok(r.body.interview.provider === 'jitsi' && r.body.interview.durationMinutes === 45, 'response includes provider and duration');
    ok(r.body.interview.interviewName === 'Technical Interview' && r.body.interview.candidateName === 'Jane Doe', 'response includes interview and candidate names');
    ok(r.body.interview.startUtc === I.zonedLocalToUtc(PAYLOAD.date, '10:00', 'Asia/Kolkata').toISOString(), 'response startUtc matches selected date/time/timezone');
    ok(r.body.email && r.body.email.sent === true && r.body.email.mode === 'brevo' && r.body.email.to === 'jane@example.com', 'response reports invite email sent', r.body.email);
    ok(r.body.message && /invite email sent/i.test(r.body.message), 'response message confirms email sent', r.body.message);
    ok(calls.length === 1 && calls[0].url === 'https://api.brevo.com/v3/smtp/email', 'Brevo transactional API called once');
    const payload = calls[0].json;
    ok(payload.sender.email === 'hr@example.com' && payload.sender.name === 'HR Team', 'Brevo sender comes from environment');
    ok(payload.to[0].email === 'jane@example.com' && payload.subject === 'Technical Interview invitation — Backend Engineer', 'Brevo recipient and subject set');
    ok(payload.textContent.includes(r.body.interview.joinUrl) && payload.textContent.includes('45 minutes') && payload.textContent.includes('Interview: Technical Interview'), 'email body carries same meeting link and interview name');
    ok(Array.isArray(payload.attachment) && payload.attachment.length === 1, 'Brevo payload includes one attachment', payload.attachment);
    ok(payload.attachment[0].name === 'interview-Jane-Doe.ics', 'attachment filename is candidate specific', payload.attachment[0].name);
    const icsMail = Buffer.from(payload.attachment[0].content, 'base64').toString('utf8');
    const icsUnfolded = unfoldIcs(icsMail);
    ok(icsUnfolded.includes('BEGIN:VCALENDAR') && icsUnfolded.includes('METHOD:REQUEST') && icsUnfolded.includes('mailto:jane@example.com'), 'attached ICS is a valid calendar request for candidate');
    ok(icsUnfolded.includes('SUMMARY:Technical Interview — Jane Doe — Backend Engineer'), 'attached ICS includes interview, candidate and role');
    ok(icsMail.includes('ORGANIZER;CN=HR Team:mailto:hr@example.com'), 'attached ICS includes organizer');
    ok(!r.raw.includes(BASE_ENV.BREVO_API_KEY), 'API key is not echoed in response');
    ok(calls[0].options.headers['api-key'] === BASE_ENV.BREVO_API_KEY, 'Brevo key used only in server-side header');
  });

  console.log('\n== endpoint: default interview name ==');
  await withEnv(BASE_ENV, async function () {
    stubFetch(function () { return Promise.resolve(brevoOk()); });
    const r = await invoke(Object.assign({}, PAYLOAD, { interviewName: '   ' }));
    ok(r.status === 200 && r.body.interview.interviewName === 'Interview', 'blank interview name defaults to Interview', r.body.interview);
    ok(/\/interview-jane-doe-[a-f0-9]{16}$/.test(r.body.interview.joinUrl), 'default interview name appears in link', r.body.interview.joinUrl);
  });

  console.log('\n== endpoint: validation ==');
  await withEnv(BASE_ENV, async function () {
    const calls = stubFetch(function () { return Promise.resolve(brevoOk()); });
    const badEmail = await invoke(Object.assign({}, PAYLOAD, { candidateEmail: 'not-an-email' }));
    ok(badEmail.status === 400 && badEmail.body.code === 'BAD_EMAIL', 'invalid candidate email returns 400', badEmail.body);
    const badTz = await invoke(Object.assign({}, PAYLOAD, { timezone: 'Mars/Olympus' }));
    ok(badTz.status === 400 && badTz.body.code === 'BAD_TIMEZONE', 'invalid timezone returns 400', badTz.body);
    const badDuration = await invoke(Object.assign({}, PAYLOAD, { durationMinutes: 5 }));
    ok(badDuration.status === 400 && badDuration.body.code === 'BAD_DURATION', 'invalid duration returns 400', badDuration.body);
    const past = await invoke(Object.assign({}, PAYLOAD, { date: '2020-01-02', time: '10:00' }));
    ok(past.status === 400 && past.body.code === 'PAST_DATETIME', 'past date returns 400', past.body);
    const badMethod = await invoke(PAYLOAD, 'GET');
    ok(badMethod.status === 405, 'non-POST method returns 405');
    ok(calls.length === 0, 'invalid requests never call the email provider');
  });

  console.log('\n== endpoint: provider + email failures ==');
  await withEnv(Object.assign({}, BASE_ENV, { MEETING_PROVIDER: 'zoom' }), async function () {
    const calls = stubFetch(function () { return Promise.resolve(brevoOk()); });
    const r = await invoke(PAYLOAD);
    ok(r.status === 503 && r.body.code === 'MEETING_NOT_CONFIGURED', 'unsupported meeting provider returns 503', r.body);
    ok(calls.length === 0, 'unsupported meeting provider sends no email');
  });

  await withEnv(BASE_ENV, async function () {
    stubFetch(function () { return Promise.resolve({ ok: false, status: 500, json: async function () { return { message: 'Sender rejected' }; } }); });
    const r = await invoke(PAYLOAD);
    ok(r.status === 502 && r.body.ok === false && r.body.code === 'EMAIL_FAILED', 'email provider failure returns 502', r.body);
    ok(r.body.interview && /^https:\/\/meet\.jit\.si\//.test(r.body.interview.joinUrl), 'meeting link still returned when email fails');
    ok(r.body.email && r.body.email.sent === false && /Sender rejected/.test(r.body.email.error), 'email failure details reported');
  });

  await withEnv(BASE_ENV, async function () {
    stubFetch(function () { return Promise.reject(new TypeError('network down')); });
    const r = await invoke(PAYLOAD);
    ok(r.status === 502 && r.body.ok === false && r.body.interview && r.body.email.sent === false, 'email network error still returns meeting link', r.body);
  });

  console.log('\n== endpoint: DRY_RUN ==');
  await withEnv(Object.assign({}, BASE_ENV, { DRY_RUN: 'true' }), async function () {
    const calls = stubFetch(function () { return Promise.resolve(brevoOk()); });
    const r = await invoke(PAYLOAD);
    ok(r.status === 200 && r.body.ok === true && r.body.email.dryRun === true, 'DRY_RUN returns success with dryRun flag', r.body);
    ok(r.body.email.sent === false && /DRY_RUN/.test(r.body.message), 'DRY_RUN clearly marks email as not sent');
    ok(calls.length === 0, 'DRY_RUN does not call Brevo');
    ok(r.body.interview && !!r.body.interview.joinUrl, 'DRY_RUN still generates meeting link');
  });

  await withEnv({}, async function () {
    const calls = stubFetch(function () { return Promise.resolve(brevoOk()); });
    const r = await invoke(PAYLOAD);
    ok(r.status === 502 && r.body.ok === false && r.body.interview, 'missing email configuration returns link + error', r.body);
    ok(calls.length === 0, 'no provider request without configuration');
  });

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch(function (err) {
  console.error(err && err.stack || err);
  process.exit(1);
});
