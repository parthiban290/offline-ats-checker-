/* Google Calendar API client for interview scheduling.
   Creates one event with a Google Meet conference and sends invitations to
   both attendees. All credentials stay server-side. */
'use strict';

const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const CALENDAR_BASE = 'https://www.googleapis.com/calendar/v3/calendars/';
const MEET_URL = /^https:\/\/meet\.google\.com\/[A-Za-z0-9-]+/;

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

function googleStatus(env) {
  const cfg = googleSettings(env);
  if (cfg.configured) {
    return {
      configured: true,
      label: 'Google Meet',
      missing: [],
      message: 'Google Calendar is configured. Invitations are sent by Google when the event is created.'
    };
  }
  return {
    configured: false,
    label: 'Google Meet',
    missing: cfg.missing,
    message: 'Add GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and GOOGLE_REFRESH_TOKEN to enable scheduling.'
  };
}

function googleError(message, code, status) {
  const err = new Error(message);
  err.status = status || 502;
  err.code = code || 'GOOGLE_CALENDAR_FAILED';
  return err;
}

async function getAccessToken(env) {
  const cfg = googleSettings(env);
  if (!cfg.configured) {
    throw googleError('Google Calendar is not configured. Add ' + cfg.missing.join(', ') + '.', 'GOOGLE_NOT_CONFIGURED', 503);
  }
  let response;
  try {
    response = await fetch(TOKEN_URL, {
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
    throw googleError('Could not reach Google OAuth: ' + ((e && e.message) || String(e)));
  }
  const data = await response.json().catch(function () { return {}; });
  if (!response.ok || !data.access_token) {
    let detail = data && data.error ? (data.error_description || data.error) : ('HTTP ' + response.status);
    if (data && data.error === 'invalid_grant') detail = 'the refresh token is invalid or expired — generate a new GOOGLE_REFRESH_TOKEN';
    throw googleError('Google OAuth failed: ' + String(detail).slice(0, 220), 'GOOGLE_AUTH_FAILED');
  }
  return data.access_token;
}

function calendarUrl(cfg, suffix) {
  return CALENDAR_BASE + encodeURIComponent(cfg.calendarId) + suffix;
}

async function googleJson(response, action) {
  const text = await response.text().catch(function () { return ''; });
  let data = {};
  if (text) {
    try { data = JSON.parse(text); } catch (e) { data = {}; }
  }
  if (!response.ok) {
    const err = data && data.error;
    const detail = err && (err.message || err.status) || (data && data.message) || ('HTTP ' + response.status);
    throw googleError('Google Calendar could not ' + action + ': ' + String(detail).slice(0, 220));
  }
  return data;
}

function buildCalendarEvent(input) {
  const provider = input.provider === 'jitsi' ? 'jitsi' : 'google';
  const attendees = [];
  function addAttendee(email, name) {
    if (!email) return;
    const key = String(email).toLowerCase();
    if (!key || attendees.some(function (a) { return a.email.toLowerCase() === key; })) return;
    attendees.push({ email: email, displayName: name || email });
  }
  addAttendee(input.candidateEmail, input.candidateName);
  addAttendee(input.interviewerEmail, input.interviewerName);

  const summary = (input.round || 'Interview')
    + ' — ' + (input.candidateName || 'Candidate')
    + (input.candidateRole ? ' — ' + input.candidateRole : '');
  const description = [
    'Interview: ' + (input.round || 'Interview'),
    input.candidateRole ? 'Role: ' + input.candidateRole : '',
    'Candidate: ' + (input.candidateName || 'Candidate') + ' <' + input.candidateEmail + '>',
    'Interviewer: ' + (input.interviewerName || 'Interviewer')
      + (input.interviewerRole ? ' (' + input.interviewerRole + ')' : '')
      + ' <' + input.interviewerEmail + '>',
    provider === 'jitsi' && input.joinUrl ? 'Meeting link: ' + input.joinUrl : '',
    input.notes ? 'Notes:\n' + input.notes : ''
  ].filter(Boolean).join('\n');

  const event = {
    summary: summary,
    description: description,
    start: { dateTime: input.startsAt, timeZone: input.timezone },
    end: { dateTime: input.endsAt, timeZone: input.timezone },
    attendees: attendees,
    reminders: { useDefault: true }
  };

  if (provider === 'google') {
    event.conferenceData = {
      createRequest: {
        requestId: 'meet-' + input.id,
        conferenceSolutionKey: { type: 'hangoutsMeet' }
      }
    };
  } else {
    event.location = input.joinUrl || '';
  }
  return event;
}

function extractMeetLink(event) {
  if (!event || typeof event !== 'object') return '';
  if (typeof event.hangoutLink === 'string' && MEET_URL.test(event.hangoutLink)) return event.hangoutLink;
  const points = event.conferenceData && Array.isArray(event.conferenceData.entryPoints)
    ? event.conferenceData.entryPoints : [];
  for (let i = 0; i < points.length; i++) {
    const point = points[i];
    if (point && point.entryPointType === 'video' && typeof point.uri === 'string' && MEET_URL.test(point.uri)) {
      return point.uri;
    }
  }
  return '';
}

async function fetchEvent(token, cfg, eventId) {
  let response;
  try {
    response = await fetch(calendarUrl(cfg, '/events/' + encodeURIComponent(eventId) + '?conferenceDataVersion=1'), {
      method: 'GET',
      headers: { Authorization: 'Bearer ' + token }
    });
  } catch (e) {
    throw googleError('Could not reach Google Calendar: ' + ((e && e.message) || String(e)));
  }
  return googleJson(response, 'read the calendar event');
}

async function createCalendarEvent(env, input) {
  const cfg = googleSettings(env);
  if (!cfg.configured) {
    throw googleError('Google Calendar is not configured. Add ' + cfg.missing.join(', ') + '.', 'GOOGLE_NOT_CONFIGURED', 503);
  }
  const token = await getAccessToken(env);
  let response;
  try {
    response = await fetch(calendarUrl(cfg, '/events?conferenceDataVersion=1&sendUpdates=all'), {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(buildCalendarEvent(input))
    });
  } catch (e) {
    throw googleError('Could not reach Google Calendar: ' + ((e && e.message) || String(e)));
  }
  let event = await googleJson(response, 'create the calendar event');
  let meetLink = input.provider === 'jitsi' ? (input.joinUrl || '') : extractMeetLink(event);
  let attempts = 0;
  while (input.provider !== 'jitsi' && !meetLink && event && event.id && attempts < 3) {
    const status = event.conferenceData && event.conferenceData.createRequest && event.conferenceData.createRequest.status;
    if (status && status.statusCode && status.statusCode !== 'pending' && status.statusCode !== 'success') break;
    await new Promise(function (resolve) { setTimeout(resolve, 350); });
    attempts++;
    try {
      event = await fetchEvent(token, cfg, event.id);
    } catch (err) {
      // Keep the event id so a retry updates this event instead of creating another.
      if (event && event.id) err.calendarEventId = event.id;
      throw err;
    }
    meetLink = extractMeetLink(event);
  }
  if (input.provider !== 'jitsi' && !meetLink) {
    const err = googleError('Google Calendar created the event but did not return a Google Meet link. Check that Google Meet is enabled for this calendar.');
    err.calendarEventId = event && event.id ? event.id : '';
    throw err;
  }
  return { event: event, eventId: (event && event.id) || '', meetLink: meetLink, calendarHtmlLink: (event && event.htmlLink) || '' };
}

async function updateCalendarEvent(env, eventId, input) {
  const cfg = googleSettings(env);
  if (!cfg.configured) {
    throw googleError('Google Calendar is not configured. Add ' + cfg.missing.join(', ') + '.', 'GOOGLE_NOT_CONFIGURED', 503);
  }
  const token = await getAccessToken(env);
  const payload = buildCalendarEvent(input);
  // The event already exists; never attach a second conference create request.
  delete payload.conferenceData;
  if (input.provider === 'google' && input.joinUrl) {
    payload.description = (payload.description ? payload.description + '\n' : '') + 'Meeting link: ' + input.joinUrl;
  }
  let response;
  try {
    response = await fetch(calendarUrl(cfg, '/events/' + encodeURIComponent(eventId) + '?conferenceDataVersion=1&sendUpdates=all'), {
      method: 'PATCH',
      headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload)
    });
  } catch (e) {
    throw googleError('Could not reach Google Calendar: ' + ((e && e.message) || String(e)));
  }
  const event = await googleJson(response, 'update the calendar event');
  const meetLink = input.provider === 'jitsi' ? (input.joinUrl || '') : (extractMeetLink(event) || input.joinUrl || '');
  return { event: event, eventId: event.id || eventId, meetLink: meetLink, calendarHtmlLink: event.htmlLink || '' };
}

async function getCalendarEvent(env, eventId) {
  const cfg = googleSettings(env);
  if (!cfg.configured) {
    throw googleError('Google Calendar is not configured. Add ' + cfg.missing.join(', ') + '.', 'GOOGLE_NOT_CONFIGURED', 503);
  }
  const token = await getAccessToken(env);
  const event = await fetchEvent(token, cfg, eventId);
  return { event: event, eventId: event.id || eventId, meetLink: extractMeetLink(event), calendarHtmlLink: event.htmlLink || '' };
}

async function deleteCalendarEvent(env, eventId) {
  const cfg = googleSettings(env);
  if (!cfg.configured) {
    throw googleError('Google Calendar is not configured. Add ' + cfg.missing.join(', ') + '.', 'GOOGLE_NOT_CONFIGURED', 503);
  }
  const token = await getAccessToken(env);
  let response;
  try {
    response = await fetch(calendarUrl(cfg, '/events/' + encodeURIComponent(eventId) + '?sendUpdates=all'), {
      method: 'DELETE',
      headers: { Authorization: 'Bearer ' + token }
    });
  } catch (e) {
    throw googleError('Could not reach Google Calendar: ' + ((e && e.message) || String(e)));
  }
  if (response.status === 404 || response.status === 410) return { deleted: true, alreadyMissing: true };
  if (!response.ok) {
    const text = await response.text().catch(function () { return ''; });
    let data = {};
    try { data = text ? JSON.parse(text) : {}; } catch (e) { data = {}; }
    const detail = data && data.error && (data.error.message || data.error.status) || ('HTTP ' + response.status);
    throw googleError('Google Calendar could not delete the calendar event: ' + String(detail).slice(0, 220));
  }
  return { deleted: true, alreadyMissing: false };
}

module.exports = {
  googleSettings,
  googleStatus,
  getAccessToken,
  buildCalendarEvent,
  extractMeetLink,
  createCalendarEvent,
  updateCalendarEvent,
  getCalendarEvent,
  deleteCalendarEvent
};
