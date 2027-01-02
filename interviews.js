/* =====================================================================
   Interview scheduler section.
   Shows Selected candidates from the Single check and Bulk screen only.
   Scheduling uses the shared interview modal + /api/interview endpoint.
   ===================================================================== */
(function (global) {
  'use strict';

  if (typeof document === 'undefined') return;

  var E = global.ATS_APP;

  function $(sel) { return document.querySelector(sel); }
  function esc(v) { return E && E.esc ? E.esc(v) : String(v === undefined || v === null ? '' : v); }

  function gradeFor(score) {
    if (typeof score !== 'number' || !isFinite(score)) return '';
    return score >= 90 ? 'A' : score >= 80 ? 'B+' : score >= 70 ? 'B' : score >= 60 ? 'C' : score >= 45 ? 'D' : 'F';
  }

  function selectedCandidates() {
    var list = [];
    if (global.ATS_BULK && typeof global.ATS_BULK.getSelectedCandidates === 'function') {
      list = list.concat(global.ATS_BULK.getSelectedCandidates());
    }
    if (E && typeof E.getSingleSelectedCandidate === 'function') {
      var single = E.getSingleSelectedCandidate();
      if (single) list.push(single);
    }
    return list;
  }

  function whenText(iv) {
    return iv.whenText || ((iv.date || '') + ' at ' + (iv.time || '') + ' (' + (iv.timezone || '') + ')');
  }

  function copyLink(url, btn) {
    var original = btn ? btn.textContent : '';
    function done() {
      if (!btn) return;
      btn.textContent = 'Copied';
      setTimeout(function () { btn.textContent = original; }, 1400);
    }
    function fallback() {
      try {
        var ta = document.createElement('textarea');
        ta.value = url;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
        done();
      } catch (e) {}
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(url).then(done).catch(fallback);
    } else fallback();
  }

  function providerLabel(value) {
    if (value === 'google') return 'Google Meet';
    if (value === 'jitsi') return 'Jitsi Meet';
    return value || 'Meeting link';
  }

  function configStatusHtml() {
    var B = global.ATS_BULK;
    var m = B && typeof B.getMeetingStatus === 'function' ? B.getMeetingStatus() : null;
    var d = B && typeof B.getDatabaseStatus === 'function' ? B.getDatabaseStatus() : null;
    if (!m && !d) return '';
    var meetingText = 'Jitsi Meet';
    if (m) {
      meetingText = m.label || providerLabel(m.provider);
      if (m.configured === false) {
        meetingText += ' — not configured';
      } else {
        var options = Array.isArray(m.options) ? m.options : [];
        var google = options.filter(function (o) { return o && o.value === 'google'; })[0];
        if (genProvider(m.provider) !== 'google' && google) {
          meetingText += google.available ? ' · Google Meet ready' : ' · Google Meet not configured';
        }
      }
    }
    var dbText = d && d.configured ? 'Supabase ready' : 'Session only (not persisted)';
    return '<div><b>Meeting provider</b><span>' + esc(meetingText) + '</span></div>'
      + '<div><b>Database</b><span>' + esc(dbText) + '</span></div>';
  }

  function genProvider(value) { return value === 'google' ? 'google' : value === 'jitsi' ? 'jitsi' : value; }

  var MANUAL_KEY = 'ats.manualInterviews.v1';
  var INTERVIEWER_KEY = 'ats.interviewers.v1';
  var manualCache = null;
  var interviewerCache = null;

  function loadManual() {
    if (manualCache) return manualCache;
    var list = [];
    try {
      var raw = global.localStorage && global.localStorage.getItem(MANUAL_KEY);
      var parsed = raw ? JSON.parse(raw) : [];
      if (Array.isArray(parsed)) {
        list = parsed.filter(function (iv) { return iv && typeof iv === 'object' && iv.joinUrl; });
      }
    } catch (e) {}
    manualCache = list;
    return list;
  }

  function saveManual(list) {
    manualCache = list;
    try {
      if (global.localStorage) global.localStorage.setItem(MANUAL_KEY, JSON.stringify(list));
    } catch (e) {}
  }

  function loadInterviewers() {
    if (interviewerCache) return interviewerCache;
    var list = [];
    try {
      var raw = global.localStorage && global.localStorage.getItem(INTERVIEWER_KEY);
      var parsed = raw ? JSON.parse(raw) : [];
      if (Array.isArray(parsed)) {
        list = parsed.filter(function (p) { return p && typeof p === 'object' && p.name && p.email; }).map(function (p) {
          return { id: p.id || ('int-' + p.email), name: String(p.name), role: String(p.role || ''), email: String(p.email) };
        });
      }
    } catch (e) {}
    interviewerCache = list;
    return list;
  }

  function saveInterviewers(list) {
    interviewerCache = list;
    try {
      if (global.localStorage) global.localStorage.setItem(INTERVIEWER_KEY, JSON.stringify(list));
    } catch (e) {}
  }

  function newInterviewerId() {
    return 'int-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
  }

  function isEmailLoose(email) {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(email || ''));
  }

  function interviewerByEmail(email) {
    email = String(email || '').toLowerCase();
    if (!email) return null;
    var list = loadInterviewers();
    for (var i = 0; i < list.length; i++) {
      if (String(list[i].email || '').toLowerCase() === email) return list[i];
    }
    return null;
  }

  function interviewerLabel(p) {
    return (p.name || 'Interviewer') + (p.role ? ' (' + p.role + ')' : '') + ' · ' + p.email;
  }

  function selectedOptionValue(item, idx) {
    if (item && item.source === 'single') return 'single';
    if (item && item.source === 'bulk' && item.id) return 'bulk:' + item.id;
    return 'selected:' + idx;
  }

  function findSelectedByValue(value, list) {
    var arr = list || selectedCandidates();
    for (var i = 0; i < arr.length; i++) {
      if (selectedOptionValue(arr[i], i) === value) return arr[i];
    }
    return null;
  }

  function savedPickerState() {
    var list = loadInterviewers();
    var btn = $('#btnAddInterview');
    var hint = $('#manualPickerHint');
    var sel = $('#manualInterviewerSelect');
    if (sel) sel.disabled = !list.length;
    if (btn) btn.disabled = !list.length;
    if (hint) {
      hint.textContent = list.length
        ? 'Pick a candidate and a saved interviewer, then schedule. The next dialog lets you confirm the round, time, and details.'
        : 'Add an interviewer first, then choose a candidate to schedule.';
    }
  }

  function renderInterviewerSelect() {
    var select = $('#manualInterviewerSelect');
    if (!select) return;
    var list = loadInterviewers();
    var current = select.value;
    if (!list.length) {
      select.innerHTML = '<option value="">Add an interviewer first</option>';
      select.disabled = true;
    } else {
      select.disabled = false;
      select.innerHTML = list.map(function (p) {
        return '<option value="' + esc(p.id) + '">' + esc(interviewerLabel(p)) + '</option>';
      }).join('');
      var keep = false;
      for (var i = 0; i < list.length; i++) if (list[i].id === current) keep = true;
      select.value = keep ? current : list[0].id;
    }
    savedPickerState();
  }

  function renderInterviewers() {
    var host = $('#interviewerList');
    var list = loadInterviewers();
    var count = $('#interviewerCount');
    if (count) count.textContent = list.length + ' saved';
    if (!host) { renderInterviewerSelect(); return; }
    if (!list.length) {
      host.innerHTML = '<div class="iv-person-empty" data-interviewer-empty="1">No interviewers saved yet. Add a name, role, and email above.</div>';
    } else {
      host.innerHTML = '<div class="iv-person-list">' + list.map(function (p, index) {
        return '<article class="iv-person-card" data-interviewer-index="' + index + '">'
          + '<div class="iv-person-copy"><h4>' + esc(p.name) + '</h4>'
          + '<p class="muted small">' + esc(p.role || 'Interviewer') + ' · ' + esc(p.email) + '</p></div>'
          + '<button class="ghost" type="button" data-interviewer-act="remove">Remove</button></article>';
      }).join('') + '</div>';
    }
    renderInterviewerSelect();
  }

  function syncManualCandidateFields() {
    var select = $('#manualCandidateSelect');
    var manual = !!select && select.value === 'manual';
    ['manualCandidateNameWrap', 'manualCandidateEmailWrap', 'manualCandidateRoleWrap'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.hidden = !manual;
    });
  }

  function renderCandidateSelect() {
    var select = $('#manualCandidateSelect');
    if (!select) return;
    var current = select.value;
    var list = selectedCandidates();
    var html = '<option value="">Choose a candidate…</option>';
    list.forEach(function (item, idx) {
      var source = item.source === 'single' ? 'Single check' : 'Bulk screen';
      var email = item.email ? ' — ' + item.email : '';
      html += '<option value="' + esc(selectedOptionValue(item, idx)) + '">' + esc((item.name || 'Candidate') + email + ' · ' + source) + '</option>';
    });
    html += '<option value="manual">Enter candidate manually</option>';
    select.innerHTML = html;
    var keep = current === 'manual' || !!findSelectedByValue(current, list);
    select.value = keep ? current : '';
    syncManualCandidateFields();
  }

  function setInterviewerStatus(message, ok) {
    var el = $('#interviewerFormStatus');
    if (!el) return;
    el.textContent = message || '';
    el.className = 'iv-inline-status' + (message ? (ok ? ' ok' : ' bad') : '');
  }

  function manualCardHtml(iv, index) {
    var provider = providerLabel(iv.provider);
    var interviewer = iv.interviewerName || iv.interviewerEmail
      ? '<p class="muted small">' + esc(provider) + ' · Interviewer: ' + esc(iv.interviewerName || 'Interviewer')
        + (iv.interviewerRole ? ' (' + esc(iv.interviewerRole) + ')' : '')
        + (iv.interviewerEmail ? ' · ' + esc(iv.interviewerEmail) : '') + '</p>'
      : '<p class="muted small">' + esc(provider) + '</p>';
    return '<article class="iv-cand-card" data-manual-index="' + index + '" data-manual-card="1">'
      + '<div class="iv-cand-head"><div class="iv-cand-copy">'
      + '<span class="iv-cand-kicker">Manual schedule · ' + esc(provider) + '</span>'
      + '<h3>' + esc(iv.candidateName || 'Candidate') + '</h3>'
      + '<p class="muted small">' + esc(iv.candidateEmail || '') + ' · ' + esc(iv.role || 'the advertised role') + '</p>'
      + '</div></div>'
      + '<div class="iv-result" data-manual-scheduled="1">'
      + '<h4>' + esc(iv.interviewName || 'Interview') + ' scheduled</h4>'
      + '<p>' + esc(whenText(iv)) + ' · ' + esc(iv.durationMinutes) + ' minutes</p>'
      + interviewer
      + '<div class="iv-link-row">'
      + '<input class="inp iv-manual-link" readonly value="' + esc(iv.joinUrl) + '" aria-label="Meeting link">'
      + '<button class="ghost" type="button" data-manual-act="copy">Copy link</button>'
      + '<a class="ghost" href="' + esc(iv.joinUrl) + '" target="_blank" rel="noopener noreferrer">Open link</a>'
      + '</div>'
      + '<div class="iv-actions"><button class="ghost" type="button" data-manual-act="schedule">Reschedule interview</button>'
      + '<button class="ghost" type="button" data-manual-act="remove">Remove</button></div>'
      + '</div></article>';
  }

  function renderAddedInterviews() {
    var list = loadManual();
    var count = $('#manualCount');
    if (count) count.textContent = list.length + ' added';
    var host = $('#manualInterviewList');
    if (!host) return;
    if (!list.length) {
      host.innerHTML = '<div class="empty iv-empty" data-manual-empty="1">'
        + '<span class="empty-kicker">No manual interviews</span>'
        + '<span class="empty-icon">'
        + '<svg viewBox="0 0 24 24" width="32" height="32" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">'
        + '<rect x="3" y="4" width="18" height="17" rx="2"/><path d="M8 2v4M16 2v4M3 10h18"/><path d="M12 13v5M9.5 15.5h5"/></svg>'
        + '</span>'
        + '<h3>No interviews added yet</h3>'
        + '<p class="muted">Add an interviewer, choose a candidate, and click <strong>Schedule interview</strong>. Both the candidate and interviewer receive the meeting link and calendar invitation.</p>'
        + '</div>';
      return;
    }
    host.innerHTML = '<div class="iv-cand-list">' + list.map(manualCardHtml).join('') + '</div>';
  }

  function renderManual() {
    var root = $('#view-add-interview');
    if (!root) return;
    var config = $('#manualConfigStatus');
    if (config) config.innerHTML = configStatusHtml();
    renderInterviewers();
    renderCandidateSelect();
    renderAddedInterviews();
  }

  function saveManualEntry(existingEntry, iv) {
    var list = loadManual().slice();
    var replaced = false;
    if (existingEntry) {
      for (var i = 0; i < list.length; i++) {
        if (list[i] === existingEntry || (existingEntry.id && list[i].id === existingEntry.id && list[i].joinUrl === existingEntry.joinUrl)) {
          list[i] = iv;
          replaced = true;
          break;
        }
      }
    }
    if (!replaced) list.unshift(iv);
    saveManual(list);
    renderAddedInterviews();
  }

  function resetManualPicker() {
    var select = $('#manualCandidateSelect');
    if (select) select.value = '';
    ['manualCandidateName', 'manualCandidateEmail', 'manualCandidateRole'].forEach(function (id) {
      var el = document.getElementById(id);
      if (el) el.value = '';
    });
    syncManualCandidateFields();
    var err = $('#manualPickerError');
    if (err) { err.hidden = true; err.innerHTML = ''; }
  }

  function openManualInterview(existing) {
    var B = global.ATS_BULK;
    if (!B || typeof B.openScheduleInterview !== 'function') return;
    var entry = existing && existing.joinUrl ? existing : null;
    var profile = entry && entry.interviewerEmail ? interviewerByEmail(entry.interviewerEmail) : null;
    var candidate = {
      name: entry ? (entry.candidateName || '') : '',
      email: entry ? (entry.candidateEmail || '') : '',
      interview: entry
    };
    var opts = {
      role: entry ? (entry.role || '') : '',
      interviewName: entry ? (entry.interviewName || 'Interview') : 'Interview',
      interviewerId: profile ? profile.id : '',
      render: false,
      onScheduled: function (iv) {
        saveManualEntry(entry, iv);
        entry = iv;
      }
    };
    B.openScheduleInterview(candidate, opts);
  }

  function openPickedInterview() {
    var B = global.ATS_BULK;
    if (!B || typeof B.openScheduleInterview !== 'function') return;
    var errEl = $('#manualPickerError');
    function fail(message, focusEl) {
      if (errEl) {
        errEl.hidden = false;
        errEl.innerHTML = '<div class="issue high" role="alert"><span class="dot"></span><div><h5>Could not open schedule dialog</h5><p>' + esc(message) + '</p></div></div>';
        errEl.scrollIntoView({ block: 'nearest' });
      }
      if (focusEl && focusEl.focus) focusEl.focus();
    }
    if (errEl) { errEl.hidden = true; errEl.innerHTML = ''; }
    var list = loadInterviewers();
    if (!list.length) { fail('Add an interviewer first.'); return; }
    var ivSelect = $('#manualInterviewerSelect');
    var interviewerId = ivSelect ? ivSelect.value : '';
    var interviewer = null;
    for (var i = 0; i < list.length; i++) if (list[i].id === interviewerId) interviewer = list[i];
    if (!interviewer) interviewer = list[0];
    var candSelect = $('#manualCandidateSelect');
    var value = candSelect ? candSelect.value : '';
    if (!value) { fail('Choose a candidate to schedule.', candSelect); return; }
    var item = null;
    var candidate = null;
    var role = '';
    if (value === 'manual') {
      var nameEl = $('#manualCandidateName');
      var emailEl = $('#manualCandidateEmail');
      var roleEl = $('#manualCandidateRole');
      var name = nameEl ? nameEl.value.trim() : '';
      var email = emailEl ? emailEl.value.trim() : '';
      role = roleEl ? roleEl.value.trim() : '';
      if (!name) { fail('Enter the candidate name.', nameEl); return; }
      if (!isEmailLoose(email)) { fail('Enter a valid candidate email address.', emailEl); return; }
      candidate = { name: name, email: email, interview: null };
    } else {
      item = findSelectedByValue(value, selectedCandidates());
      if (!item) { fail('That candidate is no longer in the Selected list. Choose another candidate.', candSelect); return; }
      candidate = item.candidate || { name: item.name || '', email: item.email || '', interview: item.interview || null };
      role = item.role || '';
      if (!candidate.email) { fail('This candidate has no email address. Choose another candidate or enter the candidate manually.', candSelect); return; }
    }
    var sourceItem = item;
    var opts = {
      source: item ? item.source : '',
      role: role,
      interviewName: (item && item.interview && item.interview.interviewName) || 'Interview',
      interview: item ? (item.interview || null) : null,
      interviewerId: interviewer.id,
      render: false,
      onScheduled: function (iv) {
        if (sourceItem && sourceItem.source === 'single' && E && typeof E.updateSingleInterview === 'function') E.updateSingleInterview(iv);
        if (sourceItem && sourceItem.source === 'bulk' && B && typeof B.refresh === 'function') B.refresh();
        saveManualEntry(null, iv);
        resetManualPicker();
        renderManual();
      }
    };
    B.openScheduleInterview(candidate, opts);
  }

  function cardHtml(item, index) {
    var iv = item.interview;
    var scheduled = !!(iv && iv.joinUrl);
    var score = (typeof item.score === 'number' && isFinite(item.score)) ? Math.round(item.score) : null;
    var grade = item.grade || gradeFor(score);
    var email = item.email || 'No email found';
    var role = item.role || 'the advertised role';
    var sourceLabel = item.source === 'single' ? 'Single check' : 'Bulk screen';
    var html = '<article class="iv-cand-card" data-iv-cand="1" data-iv-index="' + index + '" data-source="' + esc(item.source) + '">'
      + '<div class="iv-cand-head">'
      + '<div class="iv-cand-copy">'
      + '<span class="iv-cand-kicker">' + esc(sourceLabel) + ' · AI selected</span>'
      + '<h3>' + esc(item.name || 'Candidate') + '</h3>'
      + '<p class="muted small">' + esc(email) + ' · ' + esc(role) + '</p>'
      + '</div>'
      + '<div class="iv-cand-score"><b>' + (score === null ? '—' : score) + '</b><span>AI score' + (grade ? ' · ' + esc(grade) : '') + '</span></div>'
      + '</div>';
    if (scheduled) {
      html += '<div class="iv-result" data-iv-scheduled="1">'
        + '<h4>' + esc(iv.interviewName || 'Interview') + ' scheduled</h4>'
        + '<p>' + esc(whenText(iv)) + ' · ' + esc(iv.durationMinutes) + ' minutes</p>'
        + '<p class="muted small">' + esc(providerLabel(iv.provider))
        + (iv.interviewerName || iv.interviewerEmail
          ? ' · Interviewer: ' + esc(iv.interviewerName || 'Interviewer') + (iv.interviewerRole ? ' (' + esc(iv.interviewerRole) + ')' : '') + (iv.interviewerEmail ? ' · ' + esc(iv.interviewerEmail) : '')
          : '') + '</p>'
        + '<div class="iv-link-row">'
        + '<input class="inp iv-cand-link" readonly value="' + esc(iv.joinUrl) + '" aria-label="Meeting link">'
        + '<button class="ghost" type="button" data-iv-act="copy">Copy link</button>'
        + '<a class="ghost" href="' + esc(iv.joinUrl) + '" target="_blank" rel="noopener noreferrer">Open link</a>'
        + '</div>'
        + '<div class="iv-actions"><button class="ghost" type="button" data-iv-act="schedule">Reschedule interview</button></div>'
        + '</div>';
    } else {
      html += '<div class="iv-cand-waiting">'
        + '<p class="muted small">No interview scheduled yet. Choose the time and details when you are ready.</p>'
        + '<div class="iv-actions"><button class="primary" type="button" data-iv-act="schedule">Schedule interview</button></div>'
        + '</div>';
    }
    html += '</article>';
    return html;
  }

  function openSchedule(item) {
    var B = global.ATS_BULK;
    if (!B || typeof B.openScheduleInterview !== 'function') return;
    var opts = {
      source: item.source,
      role: item.role || '',
      interviewName: (item.interview && item.interview.interviewName) || 'Interview',
      interview: item.interview || null
    };
    if (item.source === 'single') {
      opts.onScheduled = function (iv) {
        if (E && typeof E.updateSingleInterview === 'function') E.updateSingleInterview(iv);
        render();
      };
      B.openScheduleInterview({ name: item.name, email: item.email, interview: item.interview || null }, opts);
    } else if (item.candidate) {
      opts.onScheduled = function () {
        if (typeof B.refresh === 'function') B.refresh();
        render();
      };
      B.openScheduleInterview(item.candidate, opts);
    }
  }

  function render() {
    var root = $('#view-interviews');
    if (!root) return;
    var list = selectedCandidates();
    var scheduledCount = list.filter(function (item) { return item.interview && item.interview.joinUrl; }).length;
    var stats = $('#ivStats');
    if (stats) {
      stats.innerHTML = ''
        + '<div><b>' + list.length + '</b><span>Selected</span></div>'
        + '<div><b>' + scheduledCount + '</b><span>Scheduled</span></div>'
        + '<div><b>' + (list.length - scheduledCount) + '</b><span>Waiting</span></div>';
    }
    var count = $('#ivCount');
    if (count) count.textContent = list.length + ' selected';
    var config = $('#ivConfigStatus');
    if (config) config.innerHTML = configStatusHtml();
    var host = $('#ivSchedulerList');
    if (!host) return;
    if (!list.length) {
      host.innerHTML = '<div class="empty iv-empty" data-iv-empty="1">'
        + '<span class="empty-kicker">No selected candidates</span>'
        + '<span class="empty-icon">'
        + '<svg viewBox="0 0 24 24" width="32" height="32" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round">'
        + '<rect x="3" y="4" width="18" height="17" rx="2"/><path d="M8 2v4M16 2v4M3 10h18"/><path d="M8 15h8M8 18h5"/>'
        + '</svg></span>'
        + '<h3>No selected candidates yet</h3>'
        + '<p class="muted">Run AI screening in <strong>Single check</strong> or <strong>Bulk screen &amp; email</strong>. Only candidates whose AI decision is <strong>Selected</strong> (or moved to Selected) appear here, ready to schedule.</p>'
        + '</div>';
      return;
    }
    var ordered = list.map(function (item, idx) { return { item: item, idx: idx }; }).sort(function (a, b) {
      var as = a.item.interview && a.item.interview.joinUrl ? 0 : 1;
      var bs = b.item.interview && b.item.interview.joinUrl ? 0 : 1;
      if (as !== bs) return as - bs;
      var ax = typeof a.item.score === 'number' ? a.item.score : -1;
      var bx = typeof b.item.score === 'number' ? b.item.score : -1;
      return bx - ax;
    });
    host.innerHTML = '<div class="iv-cand-list">' + ordered.map(function (entry) { return cardHtml(entry.item, entry.idx); }).join('') + '</div>';
  }

  function refresh() {
    var root = $('#view-interviews');
    if (root && !root.hidden) render();
    var addRoot = $('#view-add-interview');
    if (addRoot && !addRoot.hidden) renderManual();
  }

  function bind() {
    var singleBtn = $('#btnGoSingle');
    if (singleBtn) singleBtn.addEventListener('click', function () { if (global.ATS_SHOW_VIEW) global.ATS_SHOW_VIEW('single'); });
    var bulkBtn = $('#btnGoBulk');
    if (bulkBtn) bulkBtn.addEventListener('click', function () { if (global.ATS_SHOW_VIEW) global.ATS_SHOW_VIEW('bulk'); });
    var addBtn = $('#btnAddInterview');
    if (addBtn) addBtn.addEventListener('click', function () { openPickedInterview(); });
    var interviewerForm = $('#interviewerForm');
    if (interviewerForm) {
      interviewerForm.addEventListener('submit', function (e) {
        e.preventDefault();
        var nameEl = $('#interviewerName');
        var roleEl = $('#interviewerRole');
        var emailEl = $('#interviewerEmail');
        var name = nameEl ? nameEl.value.trim() : '';
        var role = roleEl ? roleEl.value.trim() : '';
        var email = (emailEl ? emailEl.value.trim() : '').toLowerCase();
        if (!name) { setInterviewerStatus('Enter the interviewer name.', false); if (nameEl) nameEl.focus(); return; }
        if (!role) { setInterviewerStatus('Enter the interviewer role.', false); if (roleEl) roleEl.focus(); return; }
        if (!isEmailLoose(email)) { setInterviewerStatus('Enter a valid interviewer email address.', false); if (emailEl) emailEl.focus(); return; }
        var list = loadInterviewers().slice();
        var existingIndex = -1;
        for (var i = 0; i < list.length; i++) {
          if (String(list[i].email || '').toLowerCase() === email.toLowerCase()) { existingIndex = i; break; }
        }
        var entry = {
          id: existingIndex >= 0 ? list[existingIndex].id : newInterviewerId(),
          name: name,
          role: role,
          email: email
        };
        if (existingIndex >= 0) list[existingIndex] = entry;
        else list.unshift(entry);
        saveInterviewers(list);
        renderInterviewers();
        var select = $('#manualInterviewerSelect');
        if (select) select.value = entry.id;
        savedPickerState();
        interviewerForm.reset();
        setInterviewerStatus(existingIndex >= 0 ? 'Interviewer updated. Choose a candidate to schedule.' : 'Interviewer added. Choose a candidate to schedule.', true);
      });
    }
    var interviewerHost = $('#interviewerList');
    if (interviewerHost) {
      interviewerHost.addEventListener('click', function (e) {
        var btn = e.target && e.target.closest ? e.target.closest('button[data-interviewer-act="remove"]') : null;
        if (!btn) return;
        var card = btn.closest('[data-interviewer-index]');
        if (!card) return;
        var index = Number(card.getAttribute('data-interviewer-index'));
        var list = loadInterviewers().slice();
        if (index < 0 || index >= list.length) return;
        list.splice(index, 1);
        saveInterviewers(list);
        renderInterviewers();
        setInterviewerStatus('Interviewer removed.', true);
      });
    }
    var candidateSelect = $('#manualCandidateSelect');
    if (candidateSelect) {
      candidateSelect.addEventListener('change', function () {
        syncManualCandidateFields();
        var err = $('#manualPickerError');
        if (err) { err.hidden = true; err.innerHTML = ''; }
      });
    }
    var interviewerSelect = $('#manualInterviewerSelect');
    if (interviewerSelect) {
      interviewerSelect.addEventListener('change', function () {
        var err = $('#manualPickerError');
        if (err) { err.hidden = true; err.innerHTML = ''; }
      });
    }
    var manualHost = $('#manualInterviewList');
    if (manualHost) {
      manualHost.addEventListener('click', function (e) {
        var btn = e.target && e.target.closest ? e.target.closest('button[data-manual-act]') : null;
        if (!btn) return;
        var card = btn.closest('[data-manual-index]');
        if (!card) return;
        var index = Number(card.getAttribute('data-manual-index'));
        var list = loadManual();
        var entry = list[index];
        if (!entry) return;
        var act = btn.getAttribute('data-manual-act');
        if (act === 'copy') {
          var input = card.querySelector('.iv-manual-link');
          if (input) copyLink(input.value, btn);
        } else if (act === 'schedule') {
          openManualInterview(entry);
        } else if (act === 'remove') {
          var next = list.slice();
          next.splice(index, 1);
          saveManual(next);
          renderAddedInterviews();
        }
      });
    }
    var host = $('#ivSchedulerList');
    if (!host) return;
    host.addEventListener('click', function (e) {
      var btn = e.target && e.target.closest ? e.target.closest('button[data-iv-act]') : null;
      if (!btn) return;
      var card = btn.closest('[data-iv-cand]');
      if (!card) return;
      var index = Number(card.getAttribute('data-iv-index'));
      var item = selectedCandidates()[index];
      if (!item) return;
      var act = btn.getAttribute('data-iv-act');
      if (act === 'copy') {
        var input = card.querySelector('.iv-cand-link');
        if (input) copyLink(input.value, btn);
      } else if (act === 'schedule') {
        openSchedule(item);
      }
    });
  }

  bind();

  global.ATS_SCHEDULER = {
    render: render,
    renderManual: renderManual,
    refresh: refresh,
    onShow: function (name) {
      if (name === 'add-interview') renderManual();
      else render();
    },
    getSelected: selectedCandidates,
    getManualInterviews: loadManual,
    getInterviewers: loadInterviewers
  };
})(typeof window !== 'undefined' ? window : globalThis);
