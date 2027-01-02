/* =====================================================================
   Interview scheduler + interviewer directory.
   Database-backed through /api/candidates, /api/interviewers, /api/interviews,
   /api/send-due and /api/status. Scheduling is disabled until the server
   reports that both the database and Google Calendar are configured.
   ===================================================================== */
(function (global) {
  'use strict';

  var IS_LOCAL = !global.location || global.location.protocol === 'file:';
  var API = IS_LOCAL ? 'http://127.0.0.1:8787' : '';

  if (typeof document === 'undefined') return;

  var $ = function (id) { return document.getElementById(id); };
  var STATUS_LABEL = {
    pending: 'Pending',
    sending: 'Sending',
    sent: 'Sent',
    failed: 'Failed',
    cancelled: 'Cancelled'
  };

  var state = {
    loaded: false,
    loading: false,
    loadError: '',
    loadPromise: null,
    refreshSeq: 0,
    candidates: [],
    summary: { selected: 0, scheduled: 0, waiting: 0, interviewed: 0 },
    interviewers: [],
    interviews: [],
    status: null,
    statusLoaded: false,
    statusLoading: false,
    statusError: '',
    statusPromise: null,
    selectedCandidateId: null,
    pendingOpenCandidateId: null,
    scheduling: false,
    manualCandidateBusy: false,
    savingInterviewer: false,
    editingInterviewerId: '',
    interviewerBusyId: '',
    cancelBusyId: '',
    retryBusyId: '',
    scheduleDefaultsSet: false
  };

  /* ------------------------------------------------------------------
     escape, toasts, fetch helpers
     ------------------------------------------------------------------ */

  function esc(value) {
    if (global.ATS_APP && typeof global.ATS_APP.esc === 'function') return global.ATS_APP.esc(value);
    return String(value === null || value === undefined ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function toast(message, kind) {
    if (global.ATS_APP && typeof global.ATS_APP.toast === 'function') {
      global.ATS_APP.toast(message, kind);
    }
  }

  function request(path, options) {
    var opts = Object.assign({ cache: 'no-store' }, options || {});
    opts.headers = Object.assign({ Accept: 'application/json' }, opts.headers || {});
    if (opts.body && !opts.headers['Content-Type']) opts.headers['Content-Type'] = 'application/json';
    var controller = null;
    var timer = null;
    var timedOut = false;
    if (global.AbortController) {
      controller = new global.AbortController();
      opts.signal = controller.signal;
      timer = setTimeout(function () { timedOut = true; controller.abort(); }, 30000);
    }
    function cleanup() { if (timer) { clearTimeout(timer); timer = null; } }
    return fetch(API + path, opts).then(function (response) {
      return response.text().then(function (text) {
        var body = {};
        if (text) { try { body = JSON.parse(text); } catch (e) { body = {}; } }
        if (!response.ok) {
          var err = new Error((body && body.error) || ('Request failed (HTTP ' + response.status + ').'));
          err.status = response.status;
          err.code = body && body.code;
          err.body = body;
          throw err;
        }
        return body || {};
      });
    }).catch(function (err) {
      if (err && err.name === 'AbortError') {
        throw new Error(timedOut ? 'The request timed out. Check your connection and try again.' : 'The request was cancelled.');
      }
      throw err;
    }).then(function (value) { cleanup(); return value; }, function (err) { cleanup(); throw err; });
  }

  function isEmail(value) {
    return /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]{2,}$/.test(String(value || '').trim());
  }

  function setButtonBusy(button, busy, label) {
    if (!button) return;
    if (busy) {
      if (!button.getAttribute('data-label')) button.setAttribute('data-label', button.textContent);
      button.disabled = true;
      if (label) button.textContent = label;
    } else {
      var old = button.getAttribute('data-label');
      button.disabled = false;
      if (old) button.textContent = old;
      button.removeAttribute('data-label');
    }
  }

  function setInlineMessage(el, message, kind) {
    if (!el) return;
    el.className = 'iv-inline-status' + (kind ? ' ' + kind : '');
    el.textContent = message || '';
  }

  function errorBox(message) {
    return '<div class="issue high" role="alert"><span class="dot"></span><div><h5>Could not complete that request</h5><p>'
      + esc(message || 'Something went wrong.') + '</p></div></div>';
  }

  function copyText(text, button) {
    var original = button ? button.textContent : '';
    function done() {
      if (!button) return;
      button.textContent = 'Copied';
      setTimeout(function () { button.textContent = original; }, 1400);
    }
    function fallback() {
      try {
        var area = document.createElement('textarea');
        area.value = text;
        area.setAttribute('readonly', '');
        area.style.position = 'fixed';
        area.style.opacity = '0';
        document.body.appendChild(area);
        area.select();
        document.execCommand('copy');
        area.remove();
        done();
      } catch (e) { /* ignore */ }
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done).catch(fallback);
    } else fallback();
  }

  /* ------------------------------------------------------------------
     time-zone helpers
     ------------------------------------------------------------------ */

  function validTimeZone(tz) {
    if (!tz || typeof tz !== 'string' || tz.length > 80) return false;
    try { new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(new Date()); return true; }
    catch (e) { return false; }
  }

  function browserTimeZone() {
    try {
      var tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      return validTimeZone(tz) ? tz : 'UTC';
    } catch (e) { return 'UTC'; }
  }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function localDateValue(date) {
    return date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate());
  }

  function localTimeValue(date) {
    return pad2(date.getHours()) + ':' + pad2(date.getMinutes());
  }

  function tomorrowLocalDate() {
    var d = new Date();
    d.setDate(d.getDate() + 1);
    return localDateValue(d);
  }

  function partsInZone(date, timeZone) {
    var formatter = new Intl.DateTimeFormat('en-GB', {
      timeZone: timeZone,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
      hourCycle: 'h23'
    });
    var parts = formatter.formatToParts(date);
    var out = {};
    for (var i = 0; i < parts.length; i++) {
      if (parts[i].type !== 'literal') out[parts[i].type] = Number(parts[i].value);
    }
    return out;
  }

  /* Convert a wall-clock date + time in an IANA time zone to a real instant.
     Rejects times skipped by a daylight-saving transition. */
  function zonedDateTimeToDate(dateValue, timeValue, timeZone) {
    var dm = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(dateValue || ''));
    var tm = /^(\d{2}):(\d{2})$/.exec(String(timeValue || ''));
    if (!dm || !tm) throw new Error('Choose a valid date and time.');
    var year = Number(dm[1]), month = Number(dm[2]), day = Number(dm[3]);
    var hour = Number(tm[1]), minute = Number(tm[2]);
    var check = new Date(Date.UTC(year, month - 1, day));
    if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day || hour > 23 || minute > 59) {
      throw new Error('Choose a valid date and time.');
    }
    var desired = Date.UTC(year, month - 1, day, hour, minute, 0);
    var guess = desired;
    for (var i = 0; i < 4; i++) {
      var p = partsInZone(new Date(guess), timeZone);
      var wall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
      var next = desired - (wall - guess);
      if (next === guess) break;
      guess = next;
    }
    var finalParts = partsInZone(new Date(guess), timeZone);
    if (finalParts.year !== year || finalParts.month !== month || finalParts.day !== day ||
        finalParts.hour !== hour || finalParts.minute !== minute) {
      throw new Error('That local time does not exist in ' + timeZone + ' because of a daylight-saving change. Choose another time.');
    }
    return new Date(guess);
  }

  function formatInZone(iso, timeZone) {
    if (!iso) return '—';
    var d = new Date(iso);
    if (!Number.isFinite(d.getTime())) return String(iso);
    var tz = validTimeZone(timeZone) ? timeZone : 'UTC';
    try {
      return new Intl.DateTimeFormat('en-US', {
        timeZone: tz, weekday: 'short', month: 'short', day: 'numeric', year: 'numeric',
        hour: 'numeric', minute: '2-digit'
      }).format(d) + ' (' + tz + ')';
    } catch (e) {
      return d.toISOString();
    }
  }

  function durationMinutes(iv) {
    var start = new Date(iv.startsAt).getTime();
    var end = new Date(iv.endsAt).getTime();
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return null;
    return Math.round((end - start) / 60000);
  }

  /* ------------------------------------------------------------------
     status + data loading
     ------------------------------------------------------------------ */

  function isDbReady() {
    return !!(state.status && !state.statusError && state.status.database && state.status.database.status === 'connected');
  }

  function isGoogleReady() {
    return !!(state.status && !state.statusError && state.status.google && state.status.google.configured === true);
  }

  function googleReason() {
    if (state.statusError) return 'Could not verify Google Calendar configuration: ' + state.statusError;
    if (!state.status) return state.statusLoading || !state.statusLoaded ? 'Checking Google Calendar configuration…' : 'Google Calendar configuration has not been checked.';
    var google = state.status.google || {};
    if (google.configured) return '';
    return google.message || 'Google Calendar is not configured. Add Google OAuth credentials in the deployment environment.';
  }

  function databaseReason() {
    if (state.statusError) return 'Could not verify database configuration: ' + state.statusError;
    if (!state.status) return state.statusLoading || !state.statusLoaded ? 'Checking database configuration…' : 'Database configuration has not been checked.';
    var database = state.status.database || {};
    if (database.status === 'connected') return '';
    return database.message || 'The PostgreSQL database is not connected.';
  }

  function loadStatus(force) {
    if (state.statusPromise) return state.statusPromise;
    if (!force && state.statusLoaded) return Promise.resolve(state.status);
    state.statusLoading = true;
    if (state.loaded) renderConfig();
    var p = request('/api/status').then(function (body) {
      state.status = body;
      state.statusError = '';
    }).catch(function (err) {
      state.statusError = (err && err.message) || 'Could not reach the server.';
    }).then(function () {
      state.statusLoading = false;
      state.statusLoaded = true;
      state.statusPromise = null;
      renderAll();
      return state.status;
    });
    state.statusPromise = p;
    return p;
  }

  function refreshData(options) {
    options = options || {};
    if (state.loadPromise) {
      if (options.queue) {
        return state.loadPromise.then(function () { return refreshData({ silent: options.silent, queue: false }); });
      }
      return state.loadPromise;
    }
    var seq = ++state.refreshSeq;
    state.loading = true;
    state.loadError = '';
    if (!options.silent) renderAll();
    else renderCandidateList();
    var p = Promise.all([
      request('/api/candidates'),
      request('/api/interviewers'),
      request('/api/interviews')
    ]).then(function (results) {
      if (seq !== state.refreshSeq) return;
      var candidateBody = results[0] || {};
      var interviewerBody = results[1] || {};
      var interviewBody = results[2] || {};
      state.candidates = Array.isArray(candidateBody.candidates) ? candidateBody.candidates : [];
      state.summary = candidateBody.summary || { selected: 0, scheduled: 0, waiting: 0, interviewed: 0 };
      state.interviewers = Array.isArray(interviewerBody.interviewers) ? interviewerBody.interviewers : [];
      state.interviews = Array.isArray(interviewBody.interviews) ? interviewBody.interviews : [];
      state.loaded = true;
      state.loadError = '';
    }).catch(function (err) {
      if (seq !== state.refreshSeq) return;
      state.loadError = (err && err.message) || 'Could not load scheduler data.';
    }).then(function () {
      if (seq !== state.refreshSeq) return;
      state.loading = false;
      state.loadPromise = null;
      if (state.selectedCandidateId && !findCandidate(state.selectedCandidateId)) closeSchedulePanel(true);
      renderAll();
      if (state.loadError) {
        if (state.pendingOpenCandidateId) {
          state.pendingOpenCandidateId = null;
          toast(state.loadError, 'bad');
        }
      } else {
        tryOpenPending();
      }
      return !state.loadError;
    });
    state.loadPromise = p;
    return p;
  }

  function refreshIfVisible() {
    if (!isInterviewsVisible()) return Promise.resolve(false);
    return refreshData({ silent: true, queue: true });
  }

  function isInterviewsVisible() {
    var view = $('view-interviews');
    return !!(view && !view.hidden);
  }

  function findCandidate(id) {
    for (var i = 0; i < state.candidates.length; i++) {
      if (state.candidates[i].id === id) return state.candidates[i];
    }
    return null;
  }

  function findInterviewer(id) {
    for (var i = 0; i < state.interviewers.length; i++) {
      if (state.interviewers[i].id === id) return state.interviewers[i];
    }
    return null;
  }

  function findInterview(id) {
    for (var i = 0; i < state.interviews.length; i++) {
      if (state.interviews[i].id === id) return state.interviews[i];
    }
    return null;
  }

  /* ------------------------------------------------------------------
     rendering: status, stats, waiting candidates
     ------------------------------------------------------------------ */

  function configRow(label, text) {
    return '<div><b>' + esc(label) + '</b><span>' + esc(text) + '</span></div>';
  }

  function renderConfig() {
    var box = $('ivConfigStatus');
    var warn = $('ivGoogleWarning');
    if (box) {
      var html = '';
      if (state.statusError && !state.status) {
        html = configRow('Server status', 'Could not check database and Google Calendar configuration: ' + state.statusError);
      } else if (!state.status) {
        html = configRow('Workspace', state.statusLoading || !state.statusLoaded
          ? 'Checking database and Google Calendar configuration…'
          : 'Configuration has not been checked yet.');
      } else {
        var db = state.status.database || {};
        var google = state.status.google || {};
        html += configRow('Database', db.message || (db.status === 'connected' ? 'Connected to PostgreSQL.' : 'Database is not connected.'));
        html += configRow('Google Calendar', google.configured
          ? 'Connected — Google Meet links and calendar invitations are ready.'
          : (google.message || 'Google Calendar is not configured.'));
        var cronOk = !!(state.status.cron && state.status.cron.configured);
        html += configRow('Scheduled sending', cronOk
          ? 'CRON_SECRET is configured. Pending invitations are sent when /api/send-due runs.'
          : 'CRON_SECRET is not configured on the server. Pending invitations will not send automatically.');
      }
      box.innerHTML = html;
    }
    if (!warn) return;
    var message = '';
    if (state.statusError) {
      message = 'Could not verify Google Calendar configuration: ' + state.statusError + ' Scheduling is disabled until the server status can be checked.';
    } else if (!state.status) {
      if (!state.statusLoaded || state.statusLoading) {
        warn.hidden = true;
        warn.innerHTML = '';
        return;
      }
      message = 'Google Calendar configuration has not been checked. Scheduling is disabled.';
    } else if (!(state.status.google && state.status.google.configured)) {
      var google = state.status.google || {};
      var missing = Array.isArray(google.missing) && google.missing.length ? ' Missing: ' + google.missing.join(', ') + '.' : '';
      message = 'Google Calendar is not configured, so scheduling is disabled. ' + (google.message || '') + missing
        + ' Add the missing variables in your deployment environment and redeploy.';
    }
    if (message) {
      warn.hidden = false;
      warn.innerHTML = '<div><strong>Google Meet scheduling is unavailable.</strong> ' + esc(message) + '</div>';
    } else {
      warn.hidden = true;
      warn.innerHTML = '';
    }
  }

  function renderStats() {
    var box = $('ivStats');
    var count = $('ivCount');
    if (count) {
      count.textContent = state.loadError && !state.loaded ? 'Unavailable' : state.summary.waiting + ' waiting';
    }
    if (!box) return;
    box.innerHTML = ''
      + '<div><b>' + esc(state.summary.waiting) + '</b><span>Waiting to schedule</span></div>'
      + '<div><b>' + esc(state.summary.scheduled) + '</b><span>Scheduled</span></div>'
      + '<div><b>' + esc(state.summary.interviewed) + '</b><span>Interviewed</span></div>';
  }

  function emptyBlock(message) {
    return '<div class="iv-empty-inline">' + message + '</div>';
  }

  function renderCandidateList() {
    var box = $('ivSchedulerList');
    if (!box) return;
    if (state.loading && !state.loaded) {
      box.innerHTML = emptyBlock('Loading selected candidates…');
      return;
    }
    if (state.loadError && !state.loaded) {
      box.innerHTML = emptyBlock('Could not load selected candidates. ' + esc(state.loadError));
      return;
    }
    if (!state.candidates.length) {
      box.innerHTML = emptyBlock('No selected candidates are waiting for an interview. Mark a candidate as <b>Selected</b> in Single check or Bulk screen, or add one manually below.');
      return;
    }
    var googleOk = isGoogleReady();
    var reason = googleOk ? '' : googleReason();
    var noInterviewers = !state.interviewers.length;
    var notice = state.loadError
      ? '<div class="iv-warning" role="status"><div><strong>Could not refresh the scheduler list.</strong> ' + esc(state.loadError) + ' Showing the last loaded data.</div></div>'
      : '';
    var cards = state.candidates.map(function (candidate) {
      var score = candidate.score === null || candidate.score === undefined || !Number.isFinite(Number(candidate.score))
        ? '—' : String(Math.round(Number(candidate.score)));
      var interviewed = candidate.status === 'interviewed';
      var kicker = interviewed ? 'Interviewed candidate' : 'Selected candidate';
      var statusChip = interviewed
        ? '<span class="mini-chip review">Previous interview completed</span>'
        : '<span class="mini-chip ai-chip ok">Waiting to schedule</span>';
      var action;
      if (noInterviewers) {
        action = '<button class="ghost" type="button" data-scheduler-action="add-interviewer">Add interviewer first</button>';
      } else {
        action = '<button class="primary iv-primary-btn" type="button" data-scheduler-action="schedule" data-candidate-id="' + esc(candidate.id) + '"'
          + (googleOk ? '' : ' disabled title="' + esc(reason) + '"')
          + '>' + (interviewed ? 'Schedule next interview' : 'Schedule interview') + '</button>';
      }
      return '<article class="iv-cand-card" data-candidate-id="' + esc(candidate.id) + '">'
        + '<div class="iv-cand-head">'
        + '<div class="iv-cand-copy">'
        + '<span class="iv-cand-kicker">' + esc(kicker) + '</span>'
        + '<h3>' + esc(candidate.name || 'Candidate') + '</h3>'
        + '<p>' + esc(candidate.email || '') + (candidate.role ? ' · ' + esc(candidate.role) : '') + '</p>'
        + '</div>'
        + '<div class="iv-cand-score"><b>' + esc(score) + '</b><span>AI score</span></div>'
        + '</div>'
        + '<div class="iv-cand-meta">' + statusChip + '</div>'
        + '<div class="iv-rail-actions">' + action + '</div>'
        + '</article>';
    }).join('');
    box.innerHTML = notice + '<div class="iv-cand-list">' + cards + '</div>';
  }

  /* ------------------------------------------------------------------
     rendering: interviewers + added interviews
     ------------------------------------------------------------------ */

  function renderInterviewers() {
    var box = $('interviewerList');
    var count = $('interviewerCount');
    var listStatus = $('interviewerListStatus');
    if (count) count.textContent = state.loaded ? state.interviewers.length + ' saved' : '0 saved';
    if (!box) return;
    if (state.loadError && !state.loaded) {
      if (listStatus) setInlineMessage(listStatus, '', '');
      box.innerHTML = emptyBlock('Could not load saved interviewers. ' + esc(state.loadError));
      return;
    }
    if (state.loading && !state.loaded) {
      box.innerHTML = emptyBlock('Loading saved interviewers…');
      return;
    }
    if (!state.interviewers.length) {
      box.innerHTML = emptyBlock('No saved interviewers yet. Add one on the left to make them available in the interview scheduler.');
      return;
    }
    var busy = state.interviewerBusyId;
    box.innerHTML = '<div class="iv-person-list">' + state.interviewers.map(function (person) {
      var isBusy = busy === person.id;
      return '<article class="iv-person-card" data-interviewer-id="' + esc(person.id) + '">'
        + '<div class="iv-person-copy"><h4>' + esc(person.name || 'Interviewer') + '</h4>'
        + '<p class="muted small">' + esc(person.role || '') + '</p>'
        + '<p class="small"><span class="addr">' + esc(person.email || '') + '</span></p></div>'
        + '<div class="iv-person-actions">'
        + '<button class="ghost" type="button" data-interviewer-action="edit" data-id="' + esc(person.id) + '"' + (isBusy ? ' disabled' : '') + '>Edit</button>'
        + '<button class="ghost" type="button" data-interviewer-action="delete" data-id="' + esc(person.id) + '"' + (isBusy ? ' disabled' : '') + '>' + (isBusy ? 'Deleting…' : 'Delete') + '</button>'
        + '</div></article>';
    }).join('') + '</div>';
  }

  function statusDescription(iv) {
    var status = iv.status || 'pending';
    if (status === 'pending') {
      var sendTime = new Date(iv.sendAt).getTime();
      if (Number.isFinite(sendTime) && sendTime > Date.now()) {
        return 'Scheduled to send ' + formatInZone(iv.sendAt, iv.timezone) + '.';
      }
      return 'Due to send — waiting for the scheduled sender or an immediate retry.';
    }
    if (status === 'sending') return 'The invitation is being sent now.';
    if (status === 'sent') return iv.sentAt ? 'Invitation sent ' + formatInZone(iv.sentAt, iv.timezone) + '.' : 'Invitation sent.';
    if (status === 'failed') return 'The invitation could not be sent. Check the error below and retry.';
    if (status === 'cancelled') return 'Interview cancelled and any calendar event removed.';
    return '';
  }

  function statusClass(status) {
    return status === 'sent' ? 'ok' : (status === 'failed' ? 'bad' : (status === 'cancelled' ? '' : 'warn'));
  }

  function renderInterviewList() {
    var box = $('ivInterviewList');
    var count = $('ivAddedCount');
    if (count) {
      count.textContent = state.loaded
        ? state.interviews.length + (state.interviews.length === 1 ? ' interview' : ' interviews')
        : '0 interviews';
    }
    if (!box) return;
    if (state.loadError && !state.loaded) {
      box.innerHTML = emptyBlock('Could not load interviews. ' + esc(state.loadError));
      return;
    }
    if (state.loading && !state.loaded) {
      box.innerHTML = emptyBlock('Loading interviews…');
      return;
    }
    if (!state.interviews.length) {
      box.innerHTML = emptyBlock('No interviews have been added yet. Schedule one from the selected candidates panel above.');
      return;
    }
    var cards = state.interviews.map(function (iv) {
      var status = iv.status || 'pending';
      var minutes = durationMinutes(iv);
      var cancelling = state.cancelBusyId === iv.id;
      var retrying = state.retryBusyId === iv.id;
      var busy = cancelling || retrying;
      var actions = '';
      if (iv.meetLink && status !== 'cancelled') {
        actions += '<a class="ghost" href="' + esc(iv.meetLink) + '" target="_blank" rel="noopener noreferrer">Open meeting</a>';
        actions += '<button class="ghost" type="button" data-interview-action="copy" data-id="' + esc(iv.id) + '">Copy link</button>';
      }
      if (status === 'failed') {
        actions += '<button class="primary iv-primary-btn" type="button" data-interview-action="retry" data-id="' + esc(iv.id) + '"'
          + (busy ? ' disabled' : '') + '>' + (retrying ? 'Retrying…' : 'Retry invite') + '</button>';
      }
      if (status === 'pending' || status === 'failed' || status === 'sent') {
        actions += '<button class="ghost" type="button" data-interview-action="cancel" data-id="' + esc(iv.id) + '"'
          + (busy ? ' disabled' : '') + '>' + (cancelling ? 'Cancelling…' : 'Cancel interview') + '</button>';
      } else if (status === 'sending') {
        actions += '<button class="ghost" type="button" disabled title="The invitation is currently being sent. Try again in a moment.">Cancel interview</button>';
      }
      return '<article class="iv-interview-card" data-interview-id="' + esc(iv.id) + '" data-status="' + esc(status) + '">'
        + '<div class="iv-interview-head">'
        + '<div><h3>' + esc(iv.round || 'Interview') + ' — ' + esc(iv.candidateName || 'Candidate') + '</h3>'
        + '<p class="iv-interview-sub">' + esc(iv.candidateEmail || '') + (iv.candidateRole ? ' · ' + esc(iv.candidateRole) : '') + '</p></div>'
        + '<span class="iv-status-pill" data-status="' + esc(status) + '">' + esc(STATUS_LABEL[status] || status) + '</span>'
        + '</div>'
        + '<div class="iv-interview-meta">'
        + '<div><b>When</b>' + esc(formatInZone(iv.startsAt, iv.timezone)) + (minutes ? ' · ' + esc(minutes) + ' minutes' : '') + '</div>'
        + '<div><b>Interviewer</b>' + esc(iv.interviewerName || 'Interviewer')
        + (iv.interviewerRole ? ' (' + esc(iv.interviewerRole) + ')' : '') + ' · ' + esc(iv.interviewerEmail || '') + '</div>'
        + '<div><b>Invitation status</b>' + esc(statusDescription(iv)) + '</div>'
        + '<div><b>Meeting provider</b>' + esc(iv.provider === 'jitsi' ? 'Jitsi Meet' : 'Google Meet') + '</div>'
        + '</div>'
        + (status === 'failed' && iv.error ? '<p class="iv-error-text">' + esc(iv.error) + '</p>' : '')
        + (actions ? '<div class="iv-interview-actions">' + actions + '</div>' : '')
        + '</article>';
    }).join('');
    box.innerHTML = '<div class="iv-interview-list">' + cards + '</div>';
  }

  function renderAll() {
    renderConfig();
    renderStats();
    renderCandidateList();
    renderInterviewerSelect();
    renderInterviewers();
    renderInterviewList();
    updateScheduleButtonState();
  }

  /* ------------------------------------------------------------------
     schedule form
     ------------------------------------------------------------------ */

  function updateProviderHint() {
    var provider = $('ivSchedProvider');
    var hint = $('ivScheduleHint');
    if (!provider || !hint) return;
    hint.textContent = provider.value === 'jitsi'
      ? 'Jitsi Meet adds a generated room link to a Google Calendar event. The candidate and interviewer receive the invitation when it is sent.'
      : 'Google Meet creates a Google Calendar event with a Meet link. The candidate and interviewer receive the invitation when it is sent.';
  }

  function renderInterviewerSelect() {
    var select = $('ivSchedInterviewer');
    if (!select) return;
    var current = select.value;
    var options = '<option value="">Select interviewer</option>';
    for (var i = 0; i < state.interviewers.length; i++) {
      var p = state.interviewers[i];
      options += '<option value="' + esc(p.id) + '">'
        + esc((p.name || 'Interviewer') + (p.role ? ' — ' + p.role : '') + ' · ' + (p.email || '')) + '</option>';
    }
    select.innerHTML = options;
    if (current && findInterviewer(current)) select.value = current;
    else if (state.interviewers.length === 1) select.value = state.interviewers[0].id;
    else select.value = '';
    updateScheduleButtonState();
  }

  function resetScheduleForm() {
    var candidate = state.selectedCandidateId ? findCandidate(state.selectedCandidateId) : null;
    var candidateId = $('ivSchedCandidateId');
    var candidateInput = $('ivSchedCandidate');
    var round = $('ivSchedRound');
    var date = $('ivSchedDate');
    var time = $('ivSchedTime');
    var duration = $('ivSchedDuration');
    var timezone = $('ivSchedTimezone');
    var sendDate = $('ivSchedSendDate');
    var sendTime = $('ivSchedSendTime');
    var provider = $('ivSchedProvider');
    var error = $('ivSchedError');
    var select = $('ivSchedInterviewer');
    if (candidateId) candidateId.value = candidate ? candidate.id : '';
    if (candidateInput) candidateInput.value = candidate ? candidate.name + ' · ' + candidate.email : '';
    if (round) round.value = 'Interview';
    if (date) date.value = tomorrowLocalDate();
    if (time) time.value = '10:00';
    if (duration) duration.value = '60';
    if (timezone) timezone.value = browserTimeZone();
    var now = new Date();
    if (sendDate) sendDate.value = localDateValue(now);
    if (sendTime) sendTime.value = localTimeValue(now);
    if (provider) provider.value = 'google';
    if (error) { error.hidden = true; error.innerHTML = ''; }
    if (select) {
      if (state.interviewers.length === 1) select.value = state.interviewers[0].id;
      else select.value = '';
    }
    updateProviderHint();
    updateScheduleButtonState();
  }

  function updateScheduleButtonState() {
    var button = $('ivSchedSubmit');
    if (!button) return;
    var select = $('ivSchedInterviewer');
    var reason = '';
    if (!isDbReady()) reason = databaseReason() || 'The PostgreSQL database is not connected.';
    else if (!isGoogleReady()) reason = googleReason() || 'Google Calendar is not configured.';
    else if (!state.selectedCandidateId || !findCandidate(state.selectedCandidateId)) reason = 'This candidate is no longer waiting to be scheduled.';
    else if (!state.interviewers.length) reason = 'Add a saved interviewer before scheduling.';
    else if (select && !select.value) reason = 'Choose an interviewer.';
    button.disabled = !!reason || state.scheduling;
    button.title = reason || '';
    button.textContent = state.scheduling ? 'Scheduling…' : 'Schedule interview';
  }

  function openScheduleFor(candidate) {
    if (!candidate) return;
    if (!isDbReady()) {
      toast(databaseReason() || 'The PostgreSQL database is not connected.', 'warn');
      return;
    }
    if (!isGoogleReady()) {
      toast(googleReason() || 'Google Calendar is not configured.', 'warn');
      return;
    }
    if (!state.interviewers.length) {
      toast('Add a saved interviewer before scheduling an interview.', 'warn');
      if (typeof global.ATS_SHOW_VIEW === 'function') global.ATS_SHOW_VIEW('add-interview');
      return;
    }
    state.selectedCandidateId = candidate.id;
    var panel = $('ivSchedulePanel');
    if (!panel) return;
    resetScheduleForm();
    $('ivSchedCandidateId').value = candidate.id;
    $('ivSchedCandidate').value = candidate.name + ' · ' + candidate.email;
    panel.hidden = false;
    updateScheduleButtonState();
    panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
    setTimeout(function () {
      var select = $('ivSchedInterviewer');
      var target = select && !select.value ? select : $('ivSchedRound');
      if (target) try { target.focus(); } catch (e) { /* ignore */ }
    }, 250);
  }

  function closeSchedulePanel(silent) {
    var panel = $('ivSchedulePanel');
    var candidateId = state.selectedCandidateId;
    state.selectedCandidateId = null;
    state.scheduling = false;
    if (panel) panel.hidden = true;
    var error = $('ivSchedError');
    if (error) { error.hidden = true; error.innerHTML = ''; }
    updateScheduleButtonState();
    if (!silent && candidateId) {
      setTimeout(function () {
        var button = document.querySelector('#ivSchedulerList [data-scheduler-action="schedule"][data-candidate-id="' + candidateId + '"]');
        if (button) try { button.focus(); } catch (e) { /* ignore */ }
      }, 0);
    }
  }

  function tryOpenPending() {
    if (!state.pendingOpenCandidateId) return;
    var id = state.pendingOpenCandidateId;
    var candidate = findCandidate(id);
    state.pendingOpenCandidateId = null;
    if (candidate) openScheduleFor(candidate);
    else toast('That candidate is not waiting to be scheduled. Open the Interview scheduler to view current candidates.', 'warn');
  }

  function scheduleError(message, focus) {
    var error = $('ivSchedError');
    if (error) {
      error.hidden = false;
      error.innerHTML = errorBox(message);
      try { error.scrollIntoView({ block: 'nearest' }); } catch (e) { /* ignore */ }
    }
    if (focus) { try { focus.focus(); } catch (e) { /* ignore */ } }
  }

  function handleScheduleSubmit(event) {
    if (event) event.preventDefault();
    if (state.scheduling) return;
    var error = $('ivSchedError');
    if (error) { error.hidden = true; error.innerHTML = ''; }
    var candidateId = $('ivSchedCandidateId').value;
    var candidate = findCandidate(candidateId);
    if (!candidate) { scheduleError('Choose a selected candidate who is waiting to be scheduled.'); return; }
    if (!isDbReady()) { scheduleError(databaseReason() || 'The PostgreSQL database is not connected.'); return; }
    if (!isGoogleReady()) { scheduleError(googleReason() || 'Google Calendar is not configured.'); return; }
    var interviewerId = $('ivSchedInterviewer').value;
    if (!interviewerId || !findInterviewer(interviewerId)) {
      scheduleError('Choose a saved interviewer. You can add one in Add interviewer.', $('ivSchedInterviewer'));
      return;
    }
    var round = $('ivSchedRound').value.trim();
    if (!round) { scheduleError('Enter the interview round.', $('ivSchedRound')); return; }
    var dateValue = $('ivSchedDate').value;
    var timeValue = $('ivSchedTime').value;
    var timezone = $('ivSchedTimezone').value.trim();
    if (!validTimeZone(timezone)) {
      scheduleError('Enter a valid IANA time zone, for example Asia/Kolkata or UTC.', $('ivSchedTimezone'));
      return;
    }
    var duration = Number($('ivSchedDuration').value);
    if (!Number.isInteger(duration) || duration < 15 || duration > 180) {
      scheduleError('Choose a duration between 15 and 180 minutes.', $('ivSchedDuration'));
      return;
    }
    var startsAt, sendAt;
    try {
      startsAt = zonedDateTimeToDate(dateValue, timeValue, timezone);
    } catch (e) {
      scheduleError(e.message, $('ivSchedDate'));
      return;
    }
    if (startsAt.getTime() <= Date.now()) {
      scheduleError('Choose a future date and time for the interview.', $('ivSchedDate'));
      return;
    }
    try {
      sendAt = zonedDateTimeToDate($('ivSchedSendDate').value, $('ivSchedSendTime').value, timezone);
    } catch (e) {
      scheduleError('Invite send time: ' + e.message, $('ivSchedSendDate'));
      return;
    }
    if (sendAt.getTime() > startsAt.getTime()) {
      scheduleError('The invite send time cannot be after the interview start time.', $('ivSchedSendDate'));
      return;
    }
    var provider = $('ivSchedProvider').value === 'jitsi' ? 'jitsi' : 'google';
    var endsAt = new Date(startsAt.getTime() + duration * 60000);
    var payload = {
      candidateId: candidateId,
      interviewerId: interviewerId,
      round: round,
      startsAt: startsAt.toISOString(),
      endsAt: endsAt.toISOString(),
      sendAt: sendAt.toISOString(),
      durationMinutes: duration,
      timezone: timezone,
      provider: provider
    };
    state.scheduling = true;
    updateScheduleButtonState();
    request('/api/interviews', { method: 'POST', body: JSON.stringify(payload) }).then(function (body) {
      state.scheduling = false;
      var iv = body.interview || {};
      closeSchedulePanel(false);
      var kind = iv.status === 'failed' ? 'bad' : (iv.status === 'sent' ? 'ok' : 'warn');
      var message;
      if (iv.status === 'sent') {
        message = iv.round + ' scheduled — invitation sent to ' + iv.candidateEmail + ' and ' + iv.interviewerEmail + '.';
      } else if (iv.status === 'pending') {
        message = iv.round + ' scheduled for ' + candidate.name + '. Invitation sends ' + formatInZone(iv.sendAt, iv.timezone) + '.';
      } else if (iv.status === 'failed') {
        message = 'Interview created, but the invitation failed: ' + (iv.error || body.error || 'unknown error') + '. Retry it below.';
      } else {
        message = 'Interview scheduled for ' + candidate.name + '.';
      }
      toast(message, kind);
      refreshData({ queue: true, silent: true });
    }).catch(function (err) {
      state.scheduling = false;
      updateScheduleButtonState();
      scheduleError((err && err.message) || 'Could not schedule the interview.', $('ivSchedInterviewer'));
    });
  }

  /* ------------------------------------------------------------------
     cancel / retry
     ------------------------------------------------------------------ */

  function cancelInterview(id) {
    var iv = findInterview(id);
    if (!iv || state.cancelBusyId) return;
    var when = formatInZone(iv.startsAt, iv.timezone);
    if (!global.confirm('Cancel the ' + (iv.round || 'interview') + ' with ' + (iv.candidateName || 'this candidate') + ' on ' + when + '? Any Google Calendar event will also be removed.')) return;
    state.cancelBusyId = id;
    renderInterviewList();
    request('/api/interviews?id=' + encodeURIComponent(id), { method: 'DELETE' }).then(function () {
      state.cancelBusyId = '';
      toast('Interview cancelled' + (iv.meetLink ? ' and the calendar event was removed.' : '.'), 'ok');
      refreshData({ queue: true, silent: true });
    }).catch(function (err) {
      state.cancelBusyId = '';
      renderInterviewList();
      toast((err && err.message) || 'Could not cancel the interview.', 'bad');
    });
  }

  function retryInterview(id) {
    var iv = findInterview(id);
    if (!iv || state.retryBusyId) return;
    state.retryBusyId = id;
    renderInterviewList();
    request('/api/interviews?id=' + encodeURIComponent(id), {
      method: 'PATCH',
      body: JSON.stringify({ action: 'retry' })
    }).then(function (body) {
      state.retryBusyId = '';
      var updated = body.interview || {};
      if (updated.status === 'sent' || body.ok) {
        toast('Invitation sent to ' + (updated.candidateEmail || iv.candidateEmail) + ' and ' + (updated.interviewerEmail || iv.interviewerEmail) + '.', 'ok');
      } else {
        toast('The invitation could not be sent: ' + (body.error || updated.error || 'unknown error') + '.', 'bad');
      }
      refreshData({ queue: true, silent: true });
    }).catch(function (err) {
      state.retryBusyId = '';
      renderInterviewList();
      toast((err && err.message) || 'Could not retry the invitation.', 'bad');
    });
  }

  /* ------------------------------------------------------------------
     manual candidate + interviewer CRUD
     ------------------------------------------------------------------ */

  function handleManualCandidateSubmit(event) {
    if (event) event.preventDefault();
    if (state.manualCandidateBusy) return;
    var nameEl = $('manualCandidateName');
    var emailEl = $('manualCandidateEmail');
    var roleEl = $('manualCandidateRole');
    var statusEl = $('manualCandidateStatus');
    var button = $('btnManualCandidate');
    var name = nameEl.value.trim();
    var email = emailEl.value.trim().toLowerCase();
    var role = roleEl.value.trim();
    setInlineMessage(statusEl, '', '');
    if (!name) { setInlineMessage(statusEl, 'Enter the candidate name.', 'bad'); nameEl.focus(); return; }
    if (!isEmail(email)) { setInlineMessage(statusEl, 'Enter a valid candidate email address.', 'bad'); emailEl.focus(); return; }
    state.manualCandidateBusy = true;
    setButtonBusy(button, true, 'Adding…');
    request('/api/candidates', {
      method: 'POST',
      body: JSON.stringify({ name: name, email: email, role: role, status: 'selected', score: null })
    }).then(function (body) {
      state.manualCandidateBusy = false;
      setButtonBusy(button, false, '');
      var saved = body.candidate || {};
      nameEl.value = '';
      emailEl.value = '';
      roleEl.value = '';
      var note = saved.status === 'scheduled'
        ? 'Candidate updated, but they are already scheduled. Cancel the interview before scheduling another round.'
        : saved.status === 'interviewed'
          ? 'Candidate updated and already interviewed. They are available for another round.'
          : 'Candidate added to the scheduler waiting list.';
      setInlineMessage(statusEl, note, 'ok');
      toast(note, 'ok');
      refreshData({ queue: true, silent: true });
      nameEl.focus();
    }).catch(function (err) {
      state.manualCandidateBusy = false;
      setButtonBusy(button, false, '');
      setInlineMessage(statusEl, (err && err.message) || 'Could not add the candidate.', 'bad');
    });
  }

  function resetInterviewerForm() {
    var id = $('interviewerId');
    var name = $('interviewerName');
    var role = $('interviewerRole');
    var email = $('interviewerEmail');
    var button = $('btnSaveInterviewer');
    var cancel = $('btnCancelInterviewerEdit');
    if (id) id.value = '';
    if (name) name.value = '';
    if (role) role.value = '';
    if (email) email.value = '';
    state.editingInterviewerId = '';
    if (button) button.textContent = state.savingInterviewer ? 'Saving…' : 'Add interviewer';
    if (cancel) cancel.hidden = true;
    updateInterviewerFormState();
  }

  function updateInterviewerFormState() {
    var button = $('btnSaveInterviewer');
    if (!button) return;
    button.disabled = !!state.savingInterviewer;
    button.textContent = state.savingInterviewer ? 'Saving…' : (state.editingInterviewerId ? 'Save changes' : 'Add interviewer');
  }

  function startEditInterviewer(id) {
    var person = findInterviewer(id);
    if (!person) return;
    state.editingInterviewerId = id;
    $('interviewerId').value = id;
    $('interviewerName').value = person.name || '';
    $('interviewerRole').value = person.role || '';
    $('interviewerEmail').value = person.email || '';
    setInlineMessage($('interviewerFormStatus'), '', '');
    var cancel = $('btnCancelInterviewerEdit');
    if (cancel) cancel.hidden = false;
    updateInterviewerFormState();
    var form = $('interviewerForm');
    if (form && form.scrollIntoView) try { form.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) { /* ignore */ }
    setTimeout(function () { var n = $('interviewerName'); if (n) n.focus(); }, 50);
  }

  function handleInterviewerSubmit(event) {
    if (event) event.preventDefault();
    if (state.savingInterviewer) return;
    var id = $('interviewerId').value;
    var nameEl = $('interviewerName');
    var roleEl = $('interviewerRole');
    var emailEl = $('interviewerEmail');
    var statusEl = $('interviewerFormStatus');
    var name = nameEl.value.trim();
    var role = roleEl.value.trim();
    var email = emailEl.value.trim().toLowerCase();
    setInlineMessage(statusEl, '', '');
    if (!name) { setInlineMessage(statusEl, 'Enter the interviewer name.', 'bad'); nameEl.focus(); return; }
    if (!role) { setInlineMessage(statusEl, 'Enter the interviewer role.', 'bad'); roleEl.focus(); return; }
    if (!isEmail(email)) { setInlineMessage(statusEl, 'Enter a valid interviewer email address.', 'bad'); emailEl.focus(); return; }
    state.savingInterviewer = true;
    updateInterviewerFormState();
    var path = '/api/interviewers' + (id ? '?id=' + encodeURIComponent(id) : '');
    request(path, {
      method: id ? 'PATCH' : 'POST',
      body: JSON.stringify({ name: name, role: role, email: email })
    }).then(function (body) {
      state.savingInterviewer = false;
      var saved = body.interviewer || {};
      resetInterviewerForm();
      setInlineMessage($('interviewerFormStatus'), (id ? 'Saved changes to ' : 'Added ') + (saved.name || name) + '.', 'ok');
      toast((id ? 'Interviewer updated: ' : 'Interviewer added: ') + (saved.name || name), 'ok');
      refreshData({ queue: true, silent: true });
      var n = $('interviewerName');
      if (n) n.focus();
    }).catch(function (err) {
      state.savingInterviewer = false;
      updateInterviewerFormState();
      setInlineMessage($('interviewerFormStatus'), (err && err.message) || 'Could not save the interviewer.', 'bad');
    });
  }

  function handleInterviewerListClick(event) {
    var button = event.target.closest ? event.target.closest('[data-interviewer-action]') : null;
    if (!button) return;
    var action = button.getAttribute('data-interviewer-action');
    var id = button.getAttribute('data-id');
    if (!id) return;
    if (action === 'edit') {
      startEditInterviewer(id);
      return;
    }
    if (action === 'delete') {
      var person = findInterviewer(id);
      if (!person || state.interviewerBusyId) return;
      if (!global.confirm('Delete ' + (person.name || 'this interviewer') + '? Interviewers with upcoming interviews cannot be deleted.')) return;
      state.interviewerBusyId = id;
      renderInterviewers();
      request('/api/interviewers?id=' + encodeURIComponent(id), { method: 'DELETE' }).then(function () {
        state.interviewerBusyId = '';
        if (state.editingInterviewerId === id) {
          resetInterviewerForm();
          setInlineMessage($('interviewerFormStatus'), '', '');
        }
        toast('Interviewer deleted: ' + (person.name || person.email), 'ok');
        refreshData({ queue: true, silent: true });
      }).catch(function (err) {
        state.interviewerBusyId = '';
        renderInterviewers();
        toast((err && err.message) || 'Could not delete the interviewer.', 'bad');
      });
    }
  }

  /* ------------------------------------------------------------------
     event wiring
     ------------------------------------------------------------------ */

  function wireEvents() {
    var scheduleForm = $('ivScheduleForm');
    if (scheduleForm) scheduleForm.addEventListener('submit', handleScheduleSubmit);
    var provider = $('ivSchedProvider');
    if (provider) provider.addEventListener('change', updateProviderHint);
    var interviewerSelect = $('ivSchedInterviewer');
    if (interviewerSelect) interviewerSelect.addEventListener('change', updateScheduleButtonState);
    var closeButton = $('btnCloseSchedule');
    if (closeButton) closeButton.addEventListener('click', function () { closeSchedulePanel(false); });
    var cancelButton = $('ivSchedCancel');
    if (cancelButton) cancelButton.addEventListener('click', function () { closeSchedulePanel(false); });

    var manualForm = $('manualCandidateForm');
    if (manualForm) manualForm.addEventListener('submit', handleManualCandidateSubmit);

    var interviewerForm = $('interviewerForm');
    if (interviewerForm) interviewerForm.addEventListener('submit', handleInterviewerSubmit);
    var cancelEdit = $('btnCancelInterviewerEdit');
    if (cancelEdit) cancelEdit.addEventListener('click', function () {
      resetInterviewerForm();
      setInlineMessage($('interviewerFormStatus'), '', '');
    });

    var schedulerList = $('ivSchedulerList');
    if (schedulerList) schedulerList.addEventListener('click', function (event) {
      var button = event.target.closest ? event.target.closest('[data-scheduler-action]') : null;
      if (!button) return;
      var action = button.getAttribute('data-scheduler-action');
      if (action === 'add-interviewer') {
        if (typeof global.ATS_SHOW_VIEW === 'function') global.ATS_SHOW_VIEW('add-interview');
        setTimeout(function () { var n = $('interviewerName'); if (n) n.focus(); }, 80);
        return;
      }
      if (action === 'schedule' && !button.disabled) {
        openScheduleFor(findCandidate(button.getAttribute('data-candidate-id')));
      }
    });

    var interviewerList = $('interviewerList');
    if (interviewerList) interviewerList.addEventListener('click', handleInterviewerListClick);

    var interviewList = $('ivInterviewList');
    if (interviewList) interviewList.addEventListener('click', function (event) {
      var button = event.target.closest ? event.target.closest('[data-interview-action]') : null;
      if (!button) return;
      var action = button.getAttribute('data-interview-action');
      var id = button.getAttribute('data-id');
      if (!id) return;
      if (action === 'copy') {
        var iv = findInterview(id);
        if (iv && iv.meetLink) copyText(iv.meetLink, button);
      } else if (action === 'cancel') {
        cancelInterview(id);
      } else if (action === 'retry') {
        retryInterview(id);
      }
    });

    document.addEventListener('keydown', function (event) {
      if (event.key !== 'Escape') return;
      if (document.body.classList.contains('sidebar-open')) return;
      var panel = $('ivSchedulePanel');
      if (panel && !panel.hidden) closeSchedulePanel(false);
    });
  }

  /* ------------------------------------------------------------------
     public interface
     ------------------------------------------------------------------ */

  function onShow(viewName) {
    if (viewName !== 'interviews' && viewName !== 'add-interview') return;
    loadStatus(true);
    refreshData({ silent: state.loaded, queue: true });
  }

  function openCandidate(id) {
    if (!id) return;
    state.pendingOpenCandidateId = id;
    if (!isInterviewsVisible()) return;
    if (state.loaded && !state.loading) {
      tryOpenPending();
      return;
    }
    if (!state.loadPromise) refreshData({ silent: true });
  }

  var api = {
    onShow: onShow,
    refresh: refreshIfVisible,
    openCandidate: openCandidate,
    getInterviewers: function () { return state.interviewers.slice(); },
    getCandidates: function () { return state.candidates.slice(); },
    getInterviews: function () { return state.interviews.slice(); },
    _internals: {
      zonedDateTimeToDate: zonedDateTimeToDate,
      formatInZone: formatInZone,
      validTimeZone: validTimeZone,
      isEmail: isEmail,
      statusDescription: statusDescription
    }
  };

  wireEvents();
  global.ATS_SCHEDULER = api;

})(typeof window !== 'undefined' ? window : globalThis);
