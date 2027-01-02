/* Vercel serverless function: POST /api/interview
   Creates a meeting link (Jitsi Meet by default) and emails the candidate
   an interview invitation with an .ics calendar attachment.

   Environment:
     MEETING_PROVIDER=jitsi            (default; currently supported: jitsi)
     MEETING_BASE_URL=https://meet.jit.si  (optional self-hosted / custom base)
     Email is sent with the same provider settings as /api/send. */
'use strict';

const crypto = require('crypto');
const send = require('./send.js');
const SEND = send._internals;
const LIMITS = { bodyBytes: 64 * 1024 };

function cors(res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  res.setHeader('Cache-Control', 'no-store');
}

function sendJson(res, status, payload) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(payload));
}

function cleanLine(value, max) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

function cleanText(value, max) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/\r\n?/g, '\n')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
    .slice(0, max);
}

function isEmail(value) {
  return /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]{2,}$/.test(String(value || '').trim());
}

function readJsonBody(req) {
  if (req.body !== undefined) {
    const rawBody = req.body;
    let value = rawBody;
    if (Buffer.isBuffer(rawBody)) value = rawBody.toString('utf8');
    if (typeof value === 'string') {
      if (Buffer.byteLength(value) > LIMITS.bodyBytes) return Promise.reject(Object.assign(new Error('Request body is too large.'), { status: 413 }));
      try { value = JSON.parse(value); }
      catch (e) { return Promise.reject(Object.assign(new Error('Invalid JSON body.'), { status: 400 })); }
    }
    if (!value || typeof value !== 'object' || Array.isArray(value)) return Promise.reject(Object.assign(new Error('Invalid JSON body.'), { status: 400 }));
    let encoded;
    try { encoded = JSON.stringify(value); } catch (e) { return Promise.reject(Object.assign(new Error('Invalid JSON body.'), { status: 400 })); }
    if (Buffer.byteLength(encoded) > LIMITS.bodyBytes) return Promise.reject(Object.assign(new Error('Request body is too large.'), { status: 413 }));
    return Promise.resolve(value);
  }
  return new Promise(function (resolve, reject) {
    let size = 0;
    const chunks = [];
    req.on('data', function (chunk) {
      size += chunk.length;
      if (size > LIMITS.bodyBytes) {
        reject(Object.assign(new Error('Request body is too large.'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', function () {
      try {
        const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('bad shape');
        resolve(parsed);
      } catch (e) {
        reject(Object.assign(new Error('Invalid JSON body.'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

/* IANA timezone validation. */
function validTimeZone(tz) {
  if (!tz || typeof tz !== 'string' || tz.length > 80) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(new Date());
    return true;
  } catch (e) {
    return false;
  }
}

function localParts(date, timeZone) {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: timeZone,
    hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit'
  });
  const parts = {};
  fmt.formatToParts(date).forEach(function (p) { if (p.type !== 'literal') parts[p.type] = p.value; });
  return {
    year: Number(parts.year), month: Number(parts.month), day: Number(parts.day),
    hour: Number(parts.hour === '24' ? '0' : parts.hour), minute: Number(parts.minute), second: Number(parts.second)
  };
}

function timeZoneOffsetMs(date, timeZone) {
  const p = localParts(date, timeZone);
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - date.getTime();
}

/* Convert a wall-clock date/time in an IANA timezone to a UTC Date. */
function zonedLocalToUtc(dateStr, timeStr, timeZone) {
  const dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateStr || ''));
  const tm = /^(\d{2}):(\d{2})$/.exec(String(timeStr || ''));
  if (!dm || !tm || !validTimeZone(timeZone)) return null;
  const year = Number(dm[1]), month = Number(dm[2]), day = Number(dm[3]);
  const hour = Number(tm[1]), minute = Number(tm[2]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null;
  const guess = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  let offset = timeZoneOffsetMs(new Date(guess), timeZone);
  let ms = guess - offset;
  const offset2 = timeZoneOffsetMs(new Date(ms), timeZone);
  if (offset2 !== offset) ms = guess - offset2;
  const parsed = new Date(ms);
  if (!isFinite(parsed.getTime())) return null;
  const check = localParts(parsed, timeZone);
  if (check.year !== year || check.month !== month || check.day !== day || check.hour !== hour || check.minute !== minute) return null;
  return parsed;
}

function formatWhen(startUtc, timeZone) {
  try {
    return new Intl.DateTimeFormat('en-US', {
      timeZone: timeZone,
      weekday: 'long', year: 'numeric', month: 'long', day: 'numeric',
      hour: 'numeric', minute: '2-digit', timeZoneName: 'short'
    }).format(startUtc);
  } catch (e) {
    return startUtc.toISOString();
  }
}

function meetingStatus(env) {
  const provider = String((env && env.MEETING_PROVIDER) || 'jitsi').trim().toLowerCase() || 'jitsi';
  if (provider === 'jitsi') return { configured: true, provider: 'jitsi', label: 'Jitsi Meet' };
  return {
    configured: false,
    provider: provider,
    label: provider,
    message: 'MEETING_PROVIDER="' + provider + '" is not supported yet. Use "jitsi".'
  };
}

function meetingBaseUrl(env) {
  const raw = String((env && env.MEETING_BASE_URL) || '').trim() || 'https://meet.jit.si';
  let parsed;
  try { parsed = new URL(raw); } catch (e) { throw Object.assign(new Error('MEETING_BASE_URL is not a valid URL.'), { status: 503 }); }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw Object.assign(new Error('MEETING_BASE_URL must use https.'), { status: 503 });
  }
  if (parsed.protocol === 'http:' && !/^(localhost|127\.0\.0\.1)$/i.test(parsed.hostname)) {
    throw Object.assign(new Error('MEETING_BASE_URL must use https.'), { status: 503 });
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw Object.assign(new Error('MEETING_BASE_URL must not include credentials, a query, or a hash.'), { status: 503 });
  }
  return (parsed.origin + parsed.pathname).replace(/\/+$/, '');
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

function makeMeetingLink(env, token, opts) {
  const base = meetingBaseUrl(env);
  opts = opts || {};
  const interviewPart = roomSlug(opts.interviewName, 'interview', 36);
  const candidatePart = roomSlug(opts.candidateName, 'candidate', 32);
  const room = interviewPart + '-' + candidatePart + '-' + token;
  return { provider: 'jitsi', joinUrl: base + '/' + room, room: room };
}

function icsText(value) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,');
}

function foldIcsLine(line) {
  const out = [];
  let current = '';
  let bytes = 0;
  for (const ch of String(line)) {
    const chBytes = Buffer.byteLength(ch, 'utf8');
    if (bytes + chBytes > 75) {
      out.push(current);
      current = ' ';
      bytes = 1;
    }
    current += ch;
    bytes += chBytes;
  }
  out.push(current);
  return out.join('\r\n');
}

function icsUtc(date) {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

function buildIcs(opts) {
  const uid = opts.uid || (crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString('hex'));
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//The Hiring Desk//AI Resume Screening//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:REQUEST',
    'BEGIN:VEVENT',
    'UID:' + uid,
    'DTSTAMP:' + icsUtc(new Date()),
    'DTSTART:' + icsUtc(opts.startUtc),
    'DTEND:' + icsUtc(opts.endUtc),
    'SUMMARY:' + icsText((opts.interviewName || 'Interview') + ' — ' + (opts.candidateName || 'Candidate') + ' — ' + (opts.role || 'the advertised role')),
    'DESCRIPTION:' + icsText([
      'Interview: ' + (opts.interviewName || 'Interview'),
      'Role: ' + (opts.role || 'the advertised role'),
      'Candidate: ' + (opts.candidateName || 'Candidate'),
      opts.interviewerName ? 'Interviewer: ' + opts.interviewerName : '',
      'Meeting link: ' + opts.joinUrl,
      opts.notes ? 'Notes:\n' + opts.notes : ''
    ].filter(Boolean).join('\n')),
    'LOCATION:' + icsText(opts.joinUrl),
    'STATUS:CONFIRMED',
    'SEQUENCE:0',
    'TRANSP:OPAQUE'
  ];
  if (opts.organizerEmail && isEmail(opts.organizerEmail)) {
    lines.push('ORGANIZER;CN=' + icsText(opts.organizerName || 'Recruitment Team') + ':mailto:' + opts.organizerEmail);
  }
  lines.push('ATTENDEE;CN=' + icsText(opts.candidateName || 'Candidate') + ';ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:' + opts.candidateEmail);
  lines.push('END:VEVENT', 'END:VCALENDAR');
  return lines.map(foldIcsLine).join('\r\n') + '\r\n';
}

function senderInfo(env) {
  const raw = String(
    (env && (env.BREVO_SENDER_EMAIL || env.EMAIL_FROM || env.BREVO_FROM || env.SMTP_FROM || env.SMTP_USER)) || ''
  ).trim();
  const m = /^(.*?)<\s*([^\s>]+)\s*>$/.exec(raw);
  const email = m ? m[2].trim() : raw;
  const name = String((env && (env.BREVO_SENDER_NAME || env.SENDER_NAME)) || (m && m[1].trim()) || 'Recruitment Team').trim();
  return { email: isEmail(email) ? email : '', name: name || 'Recruitment Team' };
}

function buildInvite(opts) {
  const whenText = formatWhen(opts.startUtc, opts.timezone);
  const interviewName = opts.interviewName || 'Interview';
  const subject = (interviewName === 'Interview' ? 'Interview invitation' : interviewName + ' invitation')
    + ' — ' + (opts.role || 'the advertised role');
  const lines = [
    'Dear ' + (opts.candidateName || 'Candidate') + ',',
    '',
    'Your interview for ' + (opts.role || 'the advertised role') + ' has been scheduled.',
    '',
    'Interview: ' + interviewName,
    'When: ' + whenText,
    'Duration: ' + opts.durationMinutes + ' minutes',
    opts.interviewerName ? 'Interviewer: ' + opts.interviewerName : '',
    'Meeting link: ' + opts.joinUrl
  ];
  if (opts.notes) lines.push('', 'Notes:', opts.notes);
  lines.push(
    '',
    'Please reply to this email if you need to reschedule or have any questions.',
    '',
    'Warm regards,',
    opts.signatureName || 'Recruitment Team'
  );
  if (opts.company) lines.push(opts.company);
  return { subject: subject, body: lines.filter(function (line, i, arr) {
    return !(line === '' && arr[i - 1] === '');
  }).join('\n') };
}

function validatePayload(body) {
  const b = body && typeof body === 'object' ? body : {};
  const candidateName = cleanLine(b.candidateName, 120) || 'Candidate';
  const candidateEmail = cleanLine(b.candidateEmail, 254);
  if (!isEmail(candidateEmail)) throw Object.assign(new Error('Enter a valid candidate email address.'), { status: 400, code: 'BAD_EMAIL' });
  const date = cleanLine(b.date, 10);
  const time = cleanLine(b.time, 5);
  const timezone = cleanLine(b.timezone, 80);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^\d{2}:\d{2}$/.test(time)) {
    throw Object.assign(new Error('Enter a valid interview date and time.'), { status: 400, code: 'BAD_DATETIME' });
  }
  if (!validTimeZone(timezone)) throw Object.assign(new Error('Enter a valid IANA time zone (for example Asia/Kolkata).'), { status: 400, code: 'BAD_TIMEZONE' });
  const durationMinutes = b.durationMinutes === undefined || b.durationMinutes === '' ? 60 : Number(b.durationMinutes);
  if (!Number.isInteger(durationMinutes) || durationMinutes < 15 || durationMinutes > 180) {
    throw Object.assign(new Error('Interview duration must be between 15 and 180 minutes.'), { status: 400, code: 'BAD_DURATION' });
  }
  const startUtc = zonedLocalToUtc(date, time, timezone);
  if (!startUtc) throw Object.assign(new Error('That date and time is not valid in the selected time zone.'), { status: 400, code: 'BAD_DATETIME' });
  if (startUtc.getTime() <= Date.now() - 60 * 1000) {
    throw Object.assign(new Error('Choose a future date and time for the interview.'), { status: 400, code: 'PAST_DATETIME' });
  }
  return {
    candidateName: candidateName,
    candidateEmail: candidateEmail,
    date: date,
    time: time,
    timezone: timezone,
    durationMinutes: durationMinutes,
    startUtc: startUtc,
    endUtc: new Date(startUtc.getTime() + durationMinutes * 60 * 1000),
    interviewName: cleanLine(b.interviewName, 120) || 'Interview',
    role: cleanLine(b.role, 160) || 'the advertised role',
    interviewerName: cleanLine(b.interviewerName, 120),
    company: cleanLine(b.company, 160),
    notes: cleanText(b.notes, 2000)
  };
}

async function handler(req, res) {
  cors(res);
  if (req.method === 'OPTIONS') { res.statusCode = 204; res.end(); return; }
  if (req.method !== 'POST') { res.setHeader('Allow', 'POST, OPTIONS'); sendJson(res, 405, { error: 'POST only' }); return; }

  let body;
  try { body = await readJsonBody(req); }
  catch (e) { sendJson(res, e.status || 400, { error: e.message || 'Invalid JSON body.' }); return; }

  let input;
  try { input = validatePayload(body); }
  catch (e) { sendJson(res, e.status || 400, { error: e.message, code: e.code || 'BAD_REQUEST' }); return; }

  const status = meetingStatus(process.env);
  if (!status.configured) { sendJson(res, 503, { error: status.message, code: 'MEETING_NOT_CONFIGURED' }); return; }

  let link;
  try {
    link = makeMeetingLink(process.env, crypto.randomBytes(8).toString('hex'), {
      interviewName: input.interviewName,
      candidateName: input.candidateName
    });
  }
  catch (e) { sendJson(res, e.status || 503, { error: e.message, code: 'MEETING_NOT_CONFIGURED' }); return; }

  const sender = senderInfo(process.env);
  const uid = (crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString('hex')) + '@hiring-desk.interview';
  const ics = buildIcs({
    uid: uid,
    startUtc: input.startUtc,
    endUtc: input.endUtc,
    joinUrl: link.joinUrl,
    candidateName: input.candidateName,
    candidateEmail: input.candidateEmail,
    interviewName: input.interviewName,
    role: input.role,
    interviewerName: input.interviewerName,
    notes: input.notes,
    organizerEmail: sender.email,
    organizerName: sender.name
  });
  const signatureName = input.interviewerName || sender.name;
  const invite = buildInvite({
    candidateName: input.candidateName,
    interviewName: input.interviewName,
    role: input.role,
    startUtc: input.startUtc,
    timezone: input.timezone,
    durationMinutes: input.durationMinutes,
    interviewerName: input.interviewerName,
    joinUrl: link.joinUrl,
    notes: input.notes,
    signatureName: signatureName,
    company: input.company
  });
  const safeName = input.candidateName.replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'candidate';
  const icsName = 'interview-' + safeName + '.ics';

  const interview = {
    id: uid,
    provider: link.provider,
    joinUrl: link.joinUrl,
    startUtc: input.startUtc.toISOString(),
    endUtc: input.endUtc.toISOString(),
    date: input.date,
    time: input.time,
    timezone: input.timezone,
    durationMinutes: input.durationMinutes,
    whenText: formatWhen(input.startUtc, input.timezone),
    candidateName: input.candidateName,
    candidateEmail: input.candidateEmail,
    interviewName: input.interviewName,
    role: input.role,
    interviewerName: input.interviewerName,
    notes: input.notes
  };

  const dryRun = String(process.env.DRY_RUN || '').toLowerCase() === 'true';
  let emailResult;
  try {
    emailResult = await SEND.sendMessages([{
      to: input.candidateEmail,
      subject: invite.subject,
      body: invite.body,
      attachments: [{
        name: icsName,
        contentBase64: Buffer.from(ics, 'utf8').toString('base64'),
        contentType: 'text/calendar; charset=utf-8; method=REQUEST'
      }]
    }]);
  } catch (e) {
    const msg = (e && e.message) || String(e);
    sendJson(res, 502, {
      ok: false,
      error: 'Meeting link created, but the invite email could not be sent: ' + msg,
      code: 'EMAIL_FAILED',
      interview: interview,
      email: { sent: false, dryRun: dryRun, mode: '', to: input.candidateEmail, error: msg }
    });
    return;
  }

  const entry = (emailResult.log && emailResult.log[0]) || {};
  const sentOk = entry.ok !== false && Number(emailResult.sent) > 0;
  const email = {
    sent: sentOk && !dryRun,
    dryRun: dryRun,
    mode: emailResult.mode || '',
    to: input.candidateEmail,
    id: entry.id || '',
    error: sentOk ? (dryRun ? (entry.error || 'dry run - not sent') : '') : (entry.error || 'Email provider did not accept the message.')
  };
  if (!sentOk) {
    sendJson(res, 502, {
      ok: false,
      error: 'Meeting link created, but the invite email could not be sent: ' + (email.error || 'Email provider error'),
      code: 'EMAIL_FAILED',
      interview: interview,
      email: email
    });
    return;
  }

  sendJson(res, 200, {
    ok: true,
    message: dryRun
      ? 'Meeting link created. DRY_RUN is on, so the invite email was not sent.'
      : 'Meeting link created and invite email sent.',
    interview: interview,
    email: email,
    icsFileName: icsName
  });
}

module.exports = handler;
module.exports._internals = {
  LIMITS: LIMITS,
  meetingStatus: meetingStatus,
  meetingBaseUrl: meetingBaseUrl,
  roomSlug: roomSlug,
  makeMeetingLink: makeMeetingLink,
  validTimeZone: validTimeZone,
  zonedLocalToUtc: zonedLocalToUtc,
  formatWhen: formatWhen,
  buildIcs: buildIcs,
  buildInvite: buildInvite,
  validatePayload: validatePayload,
  senderInfo: senderInfo,
  isEmail: isEmail
};
