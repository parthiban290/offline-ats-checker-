/* Vercel serverless function: POST /api/interview
   Creates a meeting link (Jitsi Meet by default; Google Meet when configured),
   emails both the interviewer and candidate an invitation with an .ics
   calendar attachment, and optionally saves the record to Supabase.

   Environment:
     MEETING_PROVIDER=jitsi|google     (default: google when Google OAuth is configured, else jitsi)
     MEETING_BASE_URL=https://meet.jit.si  (optional self-hosted / custom base for Jitsi)
     GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GOOGLE_REFRESH_TOKEN
     GOOGLE_CALENDAR_ID=primary        (optional)
     SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY  (optional persistence)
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

function pad2(n) { return n < 10 ? '0' + n : String(n); }

function localDateTimeString(date, timeZone) {
  const p = localParts(date, timeZone);
  return p.year + '-' + pad2(p.month) + '-' + pad2(p.day) + 'T' + pad2(p.hour) + ':' + pad2(p.minute) + ':' + pad2(p.second);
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

function googleSettings(env) {
  env = env || {};
  const clientId = String(env.GOOGLE_CLIENT_ID || '').trim();
  const clientSecret = String(env.GOOGLE_CLIENT_SECRET || '').trim();
  const refreshToken = String(env.GOOGLE_REFRESH_TOKEN || '').trim();
  const calendarId = String(env.GOOGLE_CALENDAR_ID || '').trim() || 'primary';
  const missing = [];
  if (!clientId) missing.push('GOOGLE_CLIENT_ID');
  if (!clientSecret) missing.push('GOOGLE_CLIENT_SECRET');
  if (!refreshToken) missing.push('GOOGLE_REFRESH_TOKEN');
  return {
    configured: missing.length === 0,
    clientId: clientId,
    clientSecret: clientSecret,
    refreshToken: refreshToken,
    calendarId: calendarId,
    missing: missing
  };
}

function supabaseSettings(env) {
  env = env || {};
  const rawUrl = String(env.SUPABASE_URL || '').trim();
  const key = String(env.SUPABASE_SERVICE_ROLE_KEY || '').trim();
  const missing = [];
  if (!rawUrl) missing.push('SUPABASE_URL');
  if (!key) missing.push('SUPABASE_SERVICE_ROLE_KEY');
  if (missing.length) return { configured: false, url: '', key: key, missing: missing };
  let parsed;
  try { parsed = new URL(rawUrl); } catch (e) { return { configured: false, url: '', key: key, missing: [], error: 'SUPABASE_URL is not a valid URL.' }; }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    return { configured: false, url: '', key: key, missing: [], error: 'SUPABASE_URL must use https.' };
  }
  if (parsed.protocol === 'http:' && !/^(localhost|127\.0\.0\.1)$/i.test(parsed.hostname)) {
    return { configured: false, url: '', key: key, missing: [], error: 'SUPABASE_URL must use https.' };
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    return { configured: false, url: '', key: key, missing: [], error: 'SUPABASE_URL must not include credentials, a query, or a hash.' };
  }
  let base = (parsed.origin + parsed.pathname).replace(/\/+$/, '');
  base = base.replace(/\/rest\/v1$/i, '');
  return { configured: true, url: base, key: key, missing: [] };
}

function databaseStatus(env) {
  env = env || {};
  const s = supabaseSettings(env);
  if (s.configured) {
    return {
      configured: true,
      provider: 'supabase',
      label: 'Supabase',
      table: 'interviews',
      message: 'Scheduled interviews are saved to the Supabase interviews table.'
    };
  }
  return {
    configured: false,
    provider: 'supabase',
    label: 'Supabase',
    table: 'interviews',
    message: s.error || ('Optional: add ' + s.missing.join(' and ') + ' to save scheduled interviews. Without it, interviews stay in this browser session only.')
  };
}

function meetingStatus(env) {
  env = env || {};
  const google = googleSettings(env);
  const options = [
    { value: 'google', label: 'Google Meet', available: google.configured },
    { value: 'jitsi', label: 'Jitsi Meet', available: true }
  ];
  const raw = String(env.MEETING_PROVIDER || '').trim().toLowerCase();
  if (raw && raw !== 'jitsi' && raw !== 'google') {
    return {
      configured: false,
      provider: raw,
      label: raw,
      message: 'MEETING_PROVIDER="' + raw + '" is not supported. Use "google" or "jitsi".',
      options: options
    };
  }
  if (raw === 'google' || (!raw && google.configured)) {
    if (!google.configured) {
      return {
        configured: false,
        provider: 'google',
        label: 'Google Meet',
        message: 'Google Meet needs GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and GOOGLE_REFRESH_TOKEN in the deployment environment.',
        options: options
      };
    }
    return { configured: true, provider: 'google', label: 'Google Meet', options: options };
  }
  return { configured: true, provider: 'jitsi', label: 'Jitsi Meet', options: options };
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
      'Candidate: ' + (opts.candidateName || 'Candidate') + (opts.candidateEmail ? ' <' + opts.candidateEmail + '>' : ''),
      (opts.interviewerName || opts.interviewerEmail)
        ? 'Interviewer: ' + (opts.interviewerName || 'Interviewer') + (opts.interviewerRole ? ' (' + opts.interviewerRole + ')' : '') + (opts.interviewerEmail ? ' <' + opts.interviewerEmail + '>' : '')
        : '',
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
  if (opts.interviewerEmail && isEmail(opts.interviewerEmail)) {
    lines.push('ATTENDEE;CN=' + icsText(opts.interviewerName || 'Interviewer') + ';ROLE=REQ-PARTICIPANT;PARTSTAT=NEEDS-ACTION;RSVP=TRUE:mailto:' + opts.interviewerEmail);
  }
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
    (opts.interviewerName || opts.interviewerEmail)
      ? 'Interviewer: ' + (opts.interviewerName || 'Interviewer') + (opts.interviewerRole ? ' (' + opts.interviewerRole + ')' : '') + (opts.interviewerEmail ? ' <' + opts.interviewerEmail + '>' : '')
      : '',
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

function buildInterviewerInvite(opts) {
  const whenText = formatWhen(opts.startUtc, opts.timezone);
  const interviewName = opts.interviewName || 'Interview';
  const candidateName = opts.candidateName || 'Candidate';
  const subject = interviewName + ' scheduled — ' + candidateName + ' — ' + (opts.role || 'the advertised role');
  const lines = [
    'Hi ' + (opts.interviewerName || 'Interviewer') + ',',
    '',
    'You are scheduled to interview ' + candidateName + ' for ' + (opts.role || 'the advertised role') + '.',
    '',
    'Interview: ' + interviewName,
    'When: ' + whenText,
    'Duration: ' + opts.durationMinutes + ' minutes',
    'Candidate: ' + candidateName + ' <' + opts.candidateEmail + '>',
    'Meeting link: ' + opts.joinUrl
  ];
  if (opts.notes) lines.push('', 'Notes for the interview:', opts.notes);
  lines.push(
    '',
    'The calendar invitation is attached. The candidate has also been invited to the same meeting.',
    '',
    'Regards,',
    opts.signatureName || 'Recruitment Team'
  );
  if (opts.company) lines.push(opts.company);
  return { subject: subject, body: lines.filter(function (line, i, arr) {
    return !(line === '' && arr[i - 1] === '');
  }).join('\n') };
}

async function googleAccessToken(env) {
  const cfg = googleSettings(env);
  if (!cfg.configured) {
    throw Object.assign(new Error('Google Meet needs GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and GOOGLE_REFRESH_TOKEN in the deployment environment.'), { status: 503, code: 'MEETING_NOT_CONFIGURED' });
  }
  let response;
  try {
    response = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: cfg.clientId,
        client_secret: cfg.clientSecret,
        refresh_token: cfg.refreshToken,
        grant_type: 'refresh_token'
      }).toString()
    });
  } catch (e) {
    throw Object.assign(new Error('Could not reach Google OAuth: ' + ((e && e.message) || String(e))), { status: 502, code: 'MEETING_FAILED' });
  }
  const data = await response.json().catch(function () { return {}; });
  if (!response.ok || !data.access_token) {
    let detail = data && data.error ? (data.error_description || data.error) : ('HTTP ' + response.status);
    if (data && data.error === 'invalid_grant') detail = 'the refresh token is invalid or expired — generate a new GOOGLE_REFRESH_TOKEN';
    throw Object.assign(new Error('Google OAuth failed: ' + String(detail).slice(0, 220)), { status: 502, code: 'MEETING_FAILED' });
  }
  return data.access_token;
}

function buildGoogleCalendarEvent(input, uid, sender) {
  const attendees = [];
  function addAttendee(email, name) {
    if (!isEmail(email)) return;
    const key = email.toLowerCase();
    if (sender && sender.email && sender.email.toLowerCase() === key) return;
    if (attendees.some(function (a) { return a.email.toLowerCase() === key; })) return;
    attendees.push({ email: email, displayName: name || email, responseStatus: 'needsAction' });
  }
  addAttendee(input.candidateEmail, input.candidateName);
  addAttendee(input.interviewerEmail, input.interviewerName);
  const description = [
    'Interview: ' + input.interviewName,
    'Role: ' + input.role,
    'Candidate: ' + input.candidateName + ' <' + input.candidateEmail + '>',
    'Interviewer: ' + (input.interviewerName || 'Interviewer') + (input.interviewerRole ? ' (' + input.interviewerRole + ')' : '') + ' <' + input.interviewerEmail + '>',
    input.notes ? 'Notes:\n' + input.notes : ''
  ].filter(Boolean).join('\n');
  return {
    summary: input.interviewName + ' — ' + input.candidateName + ' — ' + input.role,
    description: description,
    start: { dateTime: localDateTimeString(input.startUtc, input.timezone), timeZone: input.timezone },
    end: { dateTime: localDateTimeString(input.endUtc, input.timezone), timeZone: input.timezone },
    attendees: attendees,
    conferenceData: {
      createRequest: {
        requestId: uid,
        conferenceSolutionKey: { type: 'hangoutsMeet' }
      }
    },
    reminders: { useDefault: true }
  };
}

function extractGoogleMeetLink(event) {
  if (!event || typeof event !== 'object') return '';
  if (typeof event.hangoutLink === 'string' && /^https:\/\/meet\.google\.com\//.test(event.hangoutLink)) return event.hangoutLink;
  const points = event.conferenceData && Array.isArray(event.conferenceData.entryPoints) ? event.conferenceData.entryPoints : [];
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    if (p && p.entryPointType === 'video' && typeof p.uri === 'string' && /^https:\/\/meet\.google\.com\//.test(p.uri)) return p.uri;
  }
  return '';
}

function googleMeetCode(joinUrl) {
  try {
    const parsed = new URL(joinUrl);
    return parsed.pathname.split('/').filter(Boolean).pop() || '';
  } catch (e) { return ''; }
}

async function googleJsonResponse(response, action) {
  const data = await response.json().catch(function () { return {}; });
  if (!response.ok) {
    const err = data && data.error;
    const detail = err && (err.message || err.status) || err || (data && data.message) || ('HTTP ' + response.status);
    throw Object.assign(new Error('Google Calendar could not ' + action + ': ' + String(detail).slice(0, 220)), { status: 502, code: 'MEETING_FAILED' });
  }
  return data || {};
}

async function createGoogleMeet(env, input, uid) {
  const cfg = googleSettings(env);
  if (!cfg.configured) {
    throw Object.assign(new Error('Google Meet needs GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and GOOGLE_REFRESH_TOKEN in the deployment environment.'), { status: 503, code: 'MEETING_NOT_CONFIGURED' });
  }
  const token = await googleAccessToken(env);
  const calendarId = encodeURIComponent(cfg.calendarId);
  const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
  const createUrl = 'https://www.googleapis.com/calendar/v3/calendars/' + calendarId + '/events?conferenceDataVersion=1&sendUpdates=none';
  let response;
  try {
    response = await fetch(createUrl, {
      method: 'POST',
      headers: headers,
      body: JSON.stringify(buildGoogleCalendarEvent(input, uid, senderInfo(env)))
    });
  } catch (e) {
    throw Object.assign(new Error('Could not reach Google Calendar: ' + ((e && e.message) || String(e))), { status: 502, code: 'MEETING_FAILED' });
  }
  let event = await googleJsonResponse(response, 'create the calendar event');
  let joinUrl = extractGoogleMeetLink(event);
  let attempts = 0;
  while (!joinUrl && event && event.id && attempts < 3) {
    const confStatus = event.conferenceData && event.conferenceData.createRequest && event.conferenceData.createRequest.status;
    if (confStatus && confStatus.statusCode && confStatus.statusCode !== 'pending' && confStatus.statusCode !== 'success') break;
    await new Promise(function (resolve) { setTimeout(resolve, 350); });
    attempts++;
    const getUrl = 'https://www.googleapis.com/calendar/v3/calendars/' + calendarId + '/events/' + encodeURIComponent(event.id) + '?conferenceDataVersion=1';
    try {
      response = await fetch(getUrl, { method: 'GET', headers: { Authorization: 'Bearer ' + token } });
    } catch (e) {
      throw Object.assign(new Error('Could not reach Google Calendar to read the created event: ' + ((e && e.message) || String(e))), { status: 502, code: 'MEETING_FAILED' });
    }
    event = await googleJsonResponse(response, 'read the created calendar event');
    joinUrl = extractGoogleMeetLink(event);
  }
  if (!joinUrl) {
    throw Object.assign(new Error('Google Calendar created the event but did not return a Google Meet link. Check that Google Meet is enabled for this Google account and calendar.'), { status: 502, code: 'MEETING_FAILED' });
  }
  return {
    provider: 'google',
    joinUrl: joinUrl,
    room: googleMeetCode(joinUrl),
    calendarEventId: event.id || '',
    calendarHtmlLink: event.htmlLink || ''
  };
}

function validatePayload(body) {
  const b = body && typeof body === 'object' ? body : {};
  const candidateName = cleanLine(b.candidateName, 120) || 'Candidate';
  const candidateEmail = cleanLine(b.candidateEmail, 254);
  if (!isEmail(candidateEmail)) throw Object.assign(new Error('Enter a valid candidate email address.'), { status: 400, code: 'BAD_EMAIL' });
  const interviewerEmail = cleanLine(b.interviewerEmail, 254);
  if (!isEmail(interviewerEmail)) throw Object.assign(new Error('Enter a valid interviewer email address.'), { status: 400, code: 'BAD_INTERVIEWER_EMAIL' });
  const providerRaw = cleanLine(b.meetingProvider, 20).toLowerCase();
  if (providerRaw && providerRaw !== 'jitsi' && providerRaw !== 'google') {
    throw Object.assign(new Error('Choose a valid meeting provider (Google Meet or Jitsi Meet).'), { status: 400, code: 'BAD_PROVIDER' });
  }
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
    interviewerEmail: interviewerEmail,
    meetingProvider: providerRaw,
    date: date,
    time: time,
    timezone: timezone,
    durationMinutes: durationMinutes,
    startUtc: startUtc,
    endUtc: new Date(startUtc.getTime() + durationMinutes * 60 * 1000),
    interviewName: cleanLine(b.interviewName, 120) || 'Interview',
    role: cleanLine(b.role, 160) || 'the advertised role',
    interviewerName: cleanLine(b.interviewerName, 120) || 'Interviewer',
    interviewerRole: cleanLine(b.interviewerRole, 120),
    company: cleanLine(b.company, 160),
    notes: cleanText(b.notes, 2000)
  };
}

async function saveInterviewRecord(env, record) {
  const settings = supabaseSettings(env);
  if (!settings.configured) return { configured: false, provider: 'supabase', saved: false };
  if (record && record.dryRun) {
    return { configured: true, provider: 'supabase', saved: false, dryRun: true, error: 'DRY_RUN is on, so the record was not saved.' };
  }
  const row = {
    event_uid: record.id,
    provider: record.provider,
    meet_link: record.joinUrl,
    calendar_event_id: record.calendarEventId || '',
    calendar_html_link: record.calendarHtmlLink || '',
    interview_name: record.interviewName,
    candidate_name: record.candidateName,
    candidate_email: record.candidateEmail,
    interviewer_name: record.interviewerName,
    interviewer_email: record.interviewerEmail,
    role: record.role,
    company: record.company || '',
    scheduled_start: record.startUtc,
    scheduled_end: record.endUtc,
    timezone: record.timezone,
    duration_minutes: record.durationMinutes,
    notes: record.notes || '',
    email_status: record.emailStatus || [],
    status: record.emailOk ? 'scheduled' : 'invite_failed'
  };
  try {
    const response = await fetch(settings.url + '/rest/v1/interviews', {
      method: 'POST',
      headers: {
        apikey: settings.key,
        Authorization: 'Bearer ' + settings.key,
        'Content-Type': 'application/json',
        Prefer: 'return=representation'
      },
      body: JSON.stringify(row)
    });
    const data = await response.json().catch(function () { return null; });
    if (!response.ok) {
      const detail = data && (data.message || data.error || data.hint || data.details) || ('HTTP ' + response.status);
      return { configured: true, provider: 'supabase', saved: false, error: String(detail).slice(0, 220) };
    }
    const saved = Array.isArray(data) ? data[0] : data;
    return { configured: true, provider: 'supabase', saved: true, recordId: saved && saved.id ? String(saved.id) : '' };
  } catch (e) {
    return { configured: true, provider: 'supabase', saved: false, error: ((e && e.message) || String(e)).slice(0, 220) };
  }
}

function emailStatusList(emailResult, dryRun, roster) {
  const log = Array.isArray(emailResult && emailResult.log) ? emailResult.log : [];
  return roster.map(function (r, i) {
    const entry = log[i] || {};
    const ok = log.length ? entry.ok === true : (Number(emailResult && emailResult.sent) > i);
    return {
      role: r.role,
      to: r.to,
      ok: ok,
      sent: ok && !dryRun,
      dryRun: dryRun,
      mode: (emailResult && emailResult.mode) || '',
      id: entry.id || '',
      error: ok ? (dryRun ? (entry.error || 'dry run - not sent') : '') : (entry.error || 'Email provider did not accept the message.')
    };
  });
}

function failedEmailStatusList(errorMessage, dryRun, roster) {
  return roster.map(function (r) {
    return {
      role: r.role,
      to: r.to,
      ok: false,
      sent: false,
      dryRun: dryRun,
      mode: '',
      id: '',
      error: errorMessage
    };
  });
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
  const requestedProvider = input.meetingProvider || status.provider;
  if (requestedProvider !== 'jitsi' && requestedProvider !== 'google') {
    sendJson(res, 503, { error: status.message || ('Meeting provider "' + requestedProvider + '" is not supported.'), code: 'MEETING_NOT_CONFIGURED' });
    return;
  }
  if (requestedProvider === 'google' && !googleSettings(process.env).configured) {
    sendJson(res, 503, {
      error: 'Google Meet needs GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and GOOGLE_REFRESH_TOKEN in the deployment environment.',
      code: 'MEETING_NOT_CONFIGURED',
      meeting: status
    });
    return;
  }

  const sender = senderInfo(process.env);
  const uid = (crypto.randomUUID ? crypto.randomUUID() : crypto.randomBytes(16).toString('hex')) + '@hiring-desk.interview';
  let link;
  try {
    if (requestedProvider === 'google') {
      link = await createGoogleMeet(process.env, input, uid);
    } else {
      link = makeMeetingLink(process.env, crypto.randomBytes(8).toString('hex'), {
        interviewName: input.interviewName,
        candidateName: input.candidateName
      });
    }
  } catch (e) {
    sendJson(res, e.status || 502, {
      error: e.message || 'Could not create the meeting link.',
      code: e.code || 'MEETING_FAILED'
    });
    return;
  }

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
    interviewerRole: input.interviewerRole,
    interviewerEmail: input.interviewerEmail,
    notes: input.notes,
    organizerEmail: sender.email,
    organizerName: sender.name
  });
  const invite = buildInvite({
    candidateName: input.candidateName,
    interviewName: input.interviewName,
    role: input.role,
    startUtc: input.startUtc,
    timezone: input.timezone,
    durationMinutes: input.durationMinutes,
    interviewerName: input.interviewerName,
    interviewerRole: input.interviewerRole,
    interviewerEmail: input.interviewerEmail,
    joinUrl: link.joinUrl,
    notes: input.notes,
    signatureName: input.interviewerName || sender.name,
    company: input.company
  });
  const interviewerInvite = buildInterviewerInvite({
    candidateName: input.candidateName,
    candidateEmail: input.candidateEmail,
    interviewName: input.interviewName,
    role: input.role,
    startUtc: input.startUtc,
    timezone: input.timezone,
    durationMinutes: input.durationMinutes,
    interviewerName: input.interviewerName,
    joinUrl: link.joinUrl,
    notes: input.notes,
    signatureName: sender.name,
    company: input.company
  });
  const safeName = input.candidateName.replace(/[^a-z0-9]+/gi, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'candidate';
  const icsName = 'interview-' + safeName + '.ics';
  const attachment = {
    name: icsName,
    contentBase64: Buffer.from(ics, 'utf8').toString('base64'),
    contentType: 'text/calendar; charset=utf-8; method=REQUEST'
  };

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
    interviewerName: input.interviewerName,
    interviewerRole: input.interviewerRole,
    interviewerEmail: input.interviewerEmail,
    interviewName: input.interviewName,
    role: input.role,
    company: input.company,
    calendarEventId: link.calendarEventId || '',
    calendarHtmlLink: link.calendarHtmlLink || '',
    notes: input.notes
  };

  const dryRun = String(process.env.DRY_RUN || '').toLowerCase() === 'true';
  const roster = [
    { role: 'candidate', to: input.candidateEmail },
    { role: 'interviewer', to: input.interviewerEmail }
  ];
  let emailResult;
  try {
    emailResult = await SEND.sendMessages([
      { to: input.candidateEmail, subject: invite.subject, body: invite.body, attachments: [attachment] },
      { to: input.interviewerEmail, subject: interviewerInvite.subject, body: interviewerInvite.body, attachments: [attachment] }
    ]);
  } catch (e) {
    const msg = (e && e.message) || String(e);
    const emails = failedEmailStatusList(msg, dryRun, roster);
    const database = await saveInterviewRecord(process.env, Object.assign({}, interview, {
      emailStatus: emails.map(function (x) { return { role: x.role, to: x.to, sent: x.sent, error: x.error }; }),
      emailOk: false,
      dryRun: dryRun
    }));
    sendJson(res, 502, {
      ok: false,
      error: 'Meeting link created, but the invite emails could not be sent: ' + msg,
      code: 'EMAIL_FAILED',
      interview: interview,
      email: emails[0],
      emails: emails,
      database: database
    });
    return;
  }

  const emails = emailStatusList(emailResult, dryRun, roster);
  const failed = emails.filter(function (x) { return !x.ok; });
  const email = emails[0];
  const database = await saveInterviewRecord(process.env, Object.assign({}, interview, {
    emailStatus: emails.map(function (x) { return { role: x.role, to: x.to, sent: x.sent, error: x.error }; }),
    emailOk: failed.length === 0,
    dryRun: dryRun
  }));

  if (failed.length) {
    sendJson(res, 502, {
      ok: false,
      error: 'Meeting link created, but the invite email could not be sent to ' +
        failed.map(function (x) { return x.role; }).join(' and ') + ': ' +
        failed.map(function (x) { return x.role + ' — ' + (x.error || 'Email provider error'); }).join('; '),
      code: 'EMAIL_FAILED',
      interview: interview,
      email: email,
      emails: emails,
      database: database
    });
    return;
  }

  sendJson(res, 200, {
    ok: true,
    message: dryRun
      ? 'Meeting link created. DRY_RUN is on, so the invite emails were not sent.'
      : 'Meeting link created and invite emails sent to candidate and interviewer.',
    interview: interview,
    email: email,
    emails: emails,
    database: database,
    icsFileName: icsName
  });
}

module.exports = handler;
module.exports._internals = {
  LIMITS: LIMITS,
  meetingStatus: meetingStatus,
  meetingBaseUrl: meetingBaseUrl,
  googleSettings: googleSettings,
  supabaseSettings: supabaseSettings,
  databaseStatus: databaseStatus,
  buildInterviewerInvite: buildInterviewerInvite,
  buildGoogleCalendarEvent: buildGoogleCalendarEvent,
  extractGoogleMeetLink: extractGoogleMeetLink,
  createGoogleMeet: createGoogleMeet,
  saveInterviewRecord: saveInterviewRecord,
  roomSlug: roomSlug,
  makeMeetingLink: makeMeetingLink,
  validTimeZone: validTimeZone,
  localDateTimeString: localDateTimeString,
  zonedLocalToUtc: zonedLocalToUtc,
  formatWhen: formatWhen,
  buildIcs: buildIcs,
  buildInvite: buildInvite,
  validatePayload: validatePayload,
  senderInfo: senderInfo,
  isEmail: isEmail
};
