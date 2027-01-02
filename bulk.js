/* =====================================================================
   Bulk screening: ZIP in -> read resumes in the browser -> AI analysis ->
   Selected / Rejected / Pending lanes -> outcome emails and CSV.
   Uses shared helpers exposed as window.ATS_APP by app.js. No local ATS
   scoring fallback: every score and lane decision comes from the AI review.
   ===================================================================== */
(function (global) {
  'use strict';

  // On Vercel / any hosted URL, call same-origin serverless functions at /api/*.
  // On file:// (local double-click), fall back to the local server.js bridge.
  var IS_LOCAL = !global.location || global.location.protocol === 'file:';
  var API = IS_LOCAL ? 'http://127.0.0.1:8787' : '';

  if (typeof document === 'undefined') return;

  var E = global.ATS_APP;
  var fflate = global.fflate;
  var $ = function (s) { return document.querySelector(s); };

  var LS = {
    jd: 'ats.bulk.jd',
    tplSel: 'ats.bulk.tpl.selected',
    tplRej: 'ats.bulk.tpl.rejected',
    meta: 'ats.bulk.meta'
  };

  var DEFAULT_SELECTED = [
    'Subject: Interview invitation — {{role}}',
    '',
    'Dear {{name}},',
    '',
    'Thank you for applying for the {{role}} position. We reviewed your profile against the role and would like to move you forward to the next round.',
    '',
    'Our team will contact you within 2 working days to confirm a time. If you have any questions in the meantime, simply reply to this email.',
    '',
    'Warm regards,',
    '{{sender}}',
    '{{company}}'
  ].join('\n');

  var DEFAULT_REJECTED = [
    'Subject: Update on your application — {{role}}',
    '',
    'Dear {{name}},',
    '',
    'Thank you for taking the time to apply for the {{role}} position and for sharing your experience with us.',
    '',
    'After careful review we have decided to move forward with candidates whose profiles are closer to this specific requirement. This is not a reflection of your ability — we will keep your details on file and reach out when a suitable role opens.',
    '',
    'We wish you the very best in your search.',
    '',
    'Warm regards,',
    '{{sender}}',
    '{{company}}'
  ].join('\n');

  var state = {
    zipFile: null,
    candidates: [],
    screened: false,
    screenedJd: '',
    skippedUnsupported: 0,
    extracting: false,
    smtp: { configured: false, checked: false, message: '', from: '', mode: '', dryRun: false },
    ai: { configured: false, checked: false, checking: false, provider: '', label: '', model: '', message: '' },
    meeting: {
      checked: false,
      provider: 'jitsi',
      label: 'Jitsi Meet',
      options: [
        { value: 'google', label: 'Google Meet', available: false },
        { value: 'jitsi', label: 'Jitsi Meet', available: true }
      ]
    },
    database: { configured: false, provider: 'supabase', message: '' },
    statusPromise: null,
    aiBatch: null,
    aiBatchSeq: 0,
    sending: false
  };

  var INTERVIEW_TYPES = [
    'Screening Interview',
    'HR Interview',
    'Technical Interview',
    'System Design Interview',
    'Managerial Interview',
    'Final Interview'
  ];

  var AI_CONCURRENCY = 3;
  var AI_REQUEST_TIMEOUT_MS = 65000;
  var JD_MIN = 20, JD_MAX = 12000, RESUME_MIN = 40, RESUME_MAX = 16000;
  var progressHideTimer = null;

  /* ------------------------------------------------------------------
     utilities
     ------------------------------------------------------------------ */

  function esc(s) { return E.esc(s); }

  function loadLS(key, fallback) {
    try { var v = localStorage.getItem(key); return v === null ? fallback : v; } catch (e) { return fallback; }
  }
  function saveLS(key, val) { try { localStorage.setItem(key, val); } catch (e) {} }

  function bytesToB64(bytes) {
    var bin = '', CH = 0x8000;
    for (var i = 0; i < bytes.length; i += CH) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + CH));
    }
    return btoa(bin);
  }

  function utf8B64(str) { return bytesToB64(new TextEncoder().encode(str)); }

  function encodeHeader(str) {
    if (/^[\x20-\x7E]*$/.test(str)) return str;
    return '=?UTF-8?B?' + utf8B64(str) + '?=';
  }

  function wrap76(b64) {
    var out = [];
    for (var i = 0; i < b64.length; i += 76) out.push(b64.slice(i, i + 76));
    return out.join('\r\n');
  }

  function buildEml(to, subject, body) {
    return [
      'X-Unsent: 1',
      'To: ' + to,
      'Subject: ' + encodeHeader(subject),
      'MIME-Version: 1.0',
      'Content-Type: text/plain; charset="utf-8"',
      'Content-Transfer-Encoding: base64',
      '',
      wrap76(utf8B64(body))
    ].join('\r\n');
  }

  function safeFile(s) {
    return String(s || 'candidate').replace(/[\\/:*?"<>|]+/g, '-').replace(/\s+/g, ' ').trim().slice(0, 90);
  }

  function isEmail(s) { return /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]{2,}$/.test(String(s || '').trim()); }

  function scoreClass(score) { return score >= 75 ? 's-hi' : score >= 55 ? 's-mid' : 's-low'; }

  function downloadBlob(name, blob) {
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
  }

  function downloadZip(name, files) {
    var zipped = fflate.zipSync(files, { level: 6 });
    downloadBlob(name, new Blob([zipped], { type: 'application/zip' }));
  }

  function baseName(p) {
    var s = String(p).replace(/\\/g, '/');
    var parts = s.split('/');
    return parts[parts.length - 1] || s;
  }

  function ext(p) {
    var m = /\.([a-z0-9]+)$/i.exec(String(p));
    return m ? m[1].toLowerCase() : '';
  }

  /* ------------------------------------------------------------------
     candidate fields
     ------------------------------------------------------------------ */

  function guessName(text, fileName) {
    var lines = String(text || '').split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean).slice(0, 8);
    for (var i = 0; i < lines.length; i++) {
      var l = lines[i].replace(/[|,]+$/, '').trim();
      if (l.length < 3 || l.length > 42) continue;
      if (/@|\d{3,}|resume|curriculum|vitae|\bCV\b/i.test(l)) continue;
      if (/^(summary|objective|profile|experience|education|skills)$/i.test(l)) continue;
      var w = l.split(/\s+/);
      if (w.length > 4 || w.length < 1) continue;
      if (!/^[A-Za-z][A-Za-z.' -]*$/.test(l)) continue;
      var letters = (l.match(/[A-Za-z]/g) || []).length;
      if (letters < l.length * 0.7) continue;
      return l.replace(/\s+/g, ' ').replace(/\b([a-z])/g, function (m) { return m.toUpperCase(); })
        .replace(/\b([A-Z])([A-Z]+)\b/g, function (m, a, b) { return a + b.toLowerCase(); });
    }
    var base = baseName(fileName).replace(/\.[a-z0-9]+$/i, '');
    base = base.replace(/[_+.]+/g, ' ').replace(/\b(resume|cv|final|updated|new|copy|v\d+)\b/gi, ' ').replace(/\s+/g, ' ').trim();
    if (!base) return 'Candidate';
    return base.replace(/\b[a-z]/g, function (m) { return m.toUpperCase(); });
  }

  function guessEmail(text) {
    var m = String(text || '').match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
    return m ? m[0] : '';
  }

  /* ------------------------------------------------------------------
     screening status + gate
     ------------------------------------------------------------------ */

  function setProgress(p, label) {
    var bar = $('#zipProgress'), wrap = $('#zipBar');
    if (!bar) return;
    if (progressHideTimer) { clearTimeout(progressHideTimer); progressHideTimer = null; }
    bar.hidden = false;
    wrap.style.width = Math.round(Math.max(0, Math.min(1, p)) * 100) + '%';
    if (label) $('#zipMeta').textContent = label;
  }

  function hideProgressLater(ms) {
    if (progressHideTimer) clearTimeout(progressHideTimer);
    progressHideTimer = setTimeout(function () {
      progressHideTimer = null;
      var bar = $('#zipProgress');
      if (bar) bar.hidden = true;
    }, ms || 900);
  }

  function aiFeatureEnabled() {
    return !IS_LOCAL && !!global.ATS_PRIVACY;
  }

  function aiBatchRunning() {
    return !!(state.aiBatch && state.aiBatch.running);
  }

  function aiConfigured() {
    return !!(state.ai && state.ai.configured);
  }

  function aiDone(c) {
    return !!(c && c.ai && c.ai.status === 'done');
  }

  function aiHasScore(c) {
    return aiDone(c) && typeof c.ai.score === 'number' && isFinite(c.ai.score);
  }

  function displayScore(c) {
    if (!aiHasScore(c)) return null;
    return Math.max(0, Math.min(100, Math.round(c.ai.score)));
  }

  function displayGrade(c) {
    var s = displayScore(c);
    if (s === null) return '';
    return s >= 90 ? 'A' : s >= 80 ? 'B+' : s >= 70 ? 'B' : s >= 60 ? 'C' : s >= 45 ? 'D' : 'F';
  }

  // Every finished candidate has an AI decision. Manual moves override it.
  function decisionOf(c) {
    if (!aiDone(c)) return null;
    if (c.decision === 'select' || c.decision === 'reject') return c.decision;
    if (c.ai.decision === 'select' || c.ai.decision === 'reject') return c.ai.decision;
    var s = displayScore(c);
    return s === null ? null : (s >= 70 ? 'select' : 'reject');
  }

  function readable(c) {
    return !!(c && !c.error && String(c.text || '').trim());
  }

  function candidateStatus(c) {
    if (c.error) return 'unreadable';
    if (aiDone(c)) return 'analyzed';
    if (c.ai && c.ai.code === 'RESUME_LIMIT') return 'skipped-length';
    if (c.ai && c.ai.status === 'error') return 'failed';
    if (c.ai && c.ai.status === 'pending') return 'analyzing';
    return 'queued';
  }

  function isRetryableAi(c) {
    if (!c || c.error || aiDone(c) || !readable(c)) return false;
    if (!c.ai || c.ai.status !== 'error') return false;
    if (c.ai.code === 'RESUME_LIMIT' || c.ai.code === 'EXTRACT_ERROR') return false;
    var len = String(c.text || '').trim().length;
    return len >= RESUME_MIN && len <= RESUME_MAX;
  }

  function retryableAiCount() {
    return state.candidates.filter(isRetryableAi).length;
  }

  function findCandidate(id) {
    for (var i = 0; i < state.candidates.length; i++) {
      if (state.candidates[i].id === id) return state.candidates[i];
    }
    return null;
  }

  function jdText() { return String($('#bulkJd').value || ''); }
  function jdTrimmedLength() { return jdText().trim().length; }
  function jdIsValid() { var n = jdTrimmedLength(); return n >= JD_MIN && n <= JD_MAX; }

  function refreshGate() {
    var btn = $('#btnScreen');
    if (!btn) return;
    var running = aiBatchRunning();
    var aiReady = !!(aiFeatureEnabled() && state.ai.checked && state.ai.configured);
    var gate = jdIsValid() && aiReady && !!state.zipFile && !state.extracting && !running;
    btn.disabled = !gate;
    btn.textContent = running ? 'AI analyzing…' : (state.extracting ? 'Reading ZIP…' : 'Screen all resumes');
  }

  function idleHint() {
    if (!aiFeatureEnabled()) {
      return state.ai.message || 'AI analysis needs the hosted web app.';
    }
    if (state.ai.checking || !state.ai.checked) return 'Checking AI configuration…';
    if (!state.ai.configured) {
      return state.ai.message || 'AI analysis is not configured. Add AI_API_KEY in your deployment environment, then reload.';
    }
    var n = jdTrimmedLength();
    if (!n) return 'Add the job description and a ZIP of resumes.';
    if (n < JD_MIN) return 'The job description must be at least ' + JD_MIN + ' characters.';
    if (n > JD_MAX) return 'The job description is longer than ' + JD_MAX.toLocaleString() + ' characters. Shorten it before screening.';
    if (!state.zipFile) return 'Add a ZIP of resumes.';
    if (state.extracting) return 'Reading the ZIP…';
    if (!state.screened) return 'Ready — ' + (state.ai.label || 'AI') + ' will analyze each resume in the ZIP.';
    return 'Click “Screen all resumes” to analyze the ZIP with AI.';
  }

  function showIdleHint() {
    if (state.extracting || aiBatchRunning()) return;
    var el = $('#bulkHint');
    if (el) el.textContent = idleHint();
  }

  function paintAiUi() {
    var stop = $('#btnStopAi'), retry = $('#btnRetryAi');
    var running = aiBatchRunning();
    if (stop) stop.hidden = !running;
    var n = retryableAiCount();
    var sameJd = !!(state.screened && state.screenedJd === jdText());
    var showRetry = !!(state.screened && !running && sameJd && n > 0 && aiConfigured() && aiFeatureEnabled());
    if (retry) {
      retry.hidden = !showRetry;
      retry.textContent = n > 0 ? 'Retry failed AI (' + n + ')' : 'Retry failed AI';
    }
    var actions = stop ? stop.parentNode : null;
    if (actions && actions.classList && actions.classList.contains('bulk-ai-actions')) {
      actions.hidden = !!(stop && stop.hidden) && !!(!retry || retry.hidden);
    }
    refreshGate();
  }

  function checkAiStatus(force) {
    if (!aiFeatureEnabled()) {
      var localMessage = (global.location && global.location.protocol === 'file:')
        ? 'AI analysis needs the hosted web app — opening index.html directly has no AI service. Use your deployed URL or run the server.'
        : 'AI analysis is unavailable on this page.';
      state.ai = { checked: true, checking: false, configured: false, provider: '', label: '', model: '', message: localMessage };
      state.statusPromise = Promise.resolve(state.ai);
      paintAiUi();
      if (!state.screened) showIdleHint();
      return state.statusPromise;
    }
    if (!force && state.statusPromise) return state.statusPromise;

    state.ai.checking = true;
    paintAiUi();
    if (!state.screened) {
      var hint = $('#bulkHint');
      if (hint) hint.textContent = 'Checking AI configuration…';
    }

    var p = fetch(API + '/api/status', { method: 'GET', cache: 'no-store' })
      .then(function (r) {
        return r.json().catch(function () { return null; }).then(function (j) { return { ok: r.ok, body: j }; });
      })
      .then(function (res) {
        if (res.body && typeof res.body === 'object') {
          if (res.body.meeting && typeof res.body.meeting === 'object') {
            state.meeting = Object.assign({ checked: true }, res.body.meeting);
          }
          if (res.body.database && typeof res.body.database === 'object') {
            state.database = res.body.database;
          }
          if (res.body.from) state.smtp.from = res.body.from;
        }
        var ai = res.body && res.body.ai;
        if (!res.ok || !ai || typeof ai !== 'object') throw new Error('AI status missing');
        return {
          checked: true, checking: false,
          configured: !!ai.configured,
          provider: ai.provider || '', label: ai.label || '', model: ai.model || '',
          message: ai.message || ''
        };
      })
      .catch(function () {
        return {
          checked: true, checking: false, configured: false,
          provider: '', label: '', model: '',
          message: 'Could not check AI configuration. Check the connection or deployment settings, then reload.'
        };
      })
      .then(function (ai) {
        if (state.statusPromise === p) {
          state.ai = ai;
          paintAiUi();
          if (!state.screened && !state.extracting) showIdleHint();
          if (global.ATS_SCHEDULER && typeof global.ATS_SCHEDULER.refresh === 'function') global.ATS_SCHEDULER.refresh();
        }
        return ai;
      });
    state.statusPromise = p;
    return p;
  }

  function readZip(file) {
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onload = function () { resolve(new Uint8Array(fr.result)); };
      fr.onerror = function () { reject(new Error('Could not read the ZIP file.')); };
      fr.readAsArrayBuffer(file);
    });
  }

  function screenZip(file) {
    var jd = jdText();
    if (jd.trim().length < JD_MIN) {
      $('#bulkHint').textContent = 'Paste the job description first — every resume is analyzed against it.';
      return;
    }
    if (jd.trim().length > JD_MAX) {
      $('#bulkHint').textContent = 'The job description is longer than 12,000 characters. Shorten it before screening.';
      return;
    }
    if (!fflate) { $('#bulkHint').textContent = 'fflate.js is missing from vendor/ — cannot read ZIP files.'; return; }
    if (!aiFeatureEnabled() || !aiConfigured()) { showIdleHint(); return; }

    cancelAiBatch();
    state.screened = false;
    state.screenedJd = '';
    state.candidates = [];
    state.skippedUnsupported = 0;
    state.extracting = true;
    render();
    updateMailState();
    paintAiUi();
    setProgress(0.02, 'Opening ' + file.name + '…');
    $('#bulkHint').textContent = 'Reading resumes from ' + file.name + '…';

    readZip(file).then(function (bytes) {
      var entries;
      try {
        entries = fflate.unzipSync(bytes, {
          filter: function (f) { return !/(^|\/)__MACOSX\//.test(f.name) && !/\/$/.test(f.name); }
        });
      } catch (err) {
        throw new Error('This ZIP could not be opened. Re-zip the folder (right click → Send to → Compressed folder) and try again.');
      }

      var names = Object.keys(entries).filter(function (n) {
        return !/(^|\/)\./.test(n) && /\.(pdf|docx|txt|md|doc|rtf|odt|png|jpe?g)$/i.test(n);
      }).sort();

      if (!names.length) throw new Error('No PDF, DOCX or TXT files were found inside the ZIP.');

      var skipped = [];
      var supported = names.filter(function (n) {
        if (/\.(pdf|docx|txt|md)$/i.test(n)) return true;
        skipped.push(baseName(n));
        return false;
      });

      if (!supported.length) throw new Error('The ZIP contains no readable resumes (found: ' + skipped.slice(0, 6).join(', ') + ').');

      var i = 0;
      var results = [];

      function next() {
        if (i >= supported.length) return Promise.resolve();
        var idx = i;
        var path = supported[i];
        var name = baseName(path);
        setProgress(0.05 + (i / supported.length) * 0.9, 'Reading ' + (i + 1) + ' of ' + supported.length + ' — ' + name);
        var f = new File([entries[path]], name, { type: /\.pdf$/i.test(name) ? 'application/pdf' : 'application/octet-stream' });
        return E.extractFile(f)
          .then(function (res) {
            var text = String((res && res.text) || '');
            results.push({
              id: 'c' + idx,
              fileName: name,
              name: guessName(text, name),
              email: guessEmail(text),
              text: text,
              words: (text.match(/\S+/g) || []).length,
              error: null,
              ai: null,
              decision: null,
              locked: false
            });
          })
          .catch(function (err) {
            results.push({
              id: 'c' + idx,
              fileName: name,
              name: guessName('', name),
              email: '',
              text: '',
              words: 0,
              error: (err && err.message) ? err.message : 'Unreadable file',
              ai: null,
              decision: null,
              locked: false
            });
          })
          .then(function () { i++; return next(); });
      }

      return next().then(function () {
        state.candidates = results;
        state.screened = true;
        state.screenedJd = jd;
        state.zipFile = file;
        state.skippedUnsupported = skipped.length;
        state.extracting = false;
        render();
        updateMailState();
        paintAiUi();
        startBulkAi(jd, skipped.length);
      });
    }).catch(function (err) {
      state.extracting = false;
      state.screened = false;
      state.screenedJd = '';
      state.candidates = [];
      state.skippedUnsupported = 0;
      render();
      updateMailState();
      paintAiUi();
      setProgress(0, '');
      if (progressHideTimer) { clearTimeout(progressHideTimer); progressHideTimer = null; }
      var prog = $('#zipProgress'); if (prog) prog.hidden = true;
      $('#zipName').textContent = file.name;
      $('#zipMeta').textContent = 'Failed.';
      $('#bulkHint').textContent = err.message || String(err);
      refreshGate();
    });
  }

  /* ------------------------------------------------------------------
     AI batch (server-side key via /api/analyze)
     ------------------------------------------------------------------ */

  var AI_FATAL_CODES = {
    AI_NOT_CONFIGURED: 1,
    AI_AUTH_FAILED: 1,
    AI_RATE_LIMITED: 1,
    JD_TOO_SHORT: 1,
    JD_TOO_LONG: 1,
    CROSS_ORIGIN: 1,
    CONSENT_REQUIRED: 1
  };

  function abortAiControllers(batch) {
    var controllers = (batch && batch.controllers) || {};
    Object.keys(controllers).forEach(function (id) {
      try { controllers[id].abort(); } catch (e) {}
    });
    if (batch) batch.controllers = {};
  }

  // Invalidate any in-flight screening/retry. Completed AI results and manual
  // overrides are kept; unfinished candidates move to an explicit stopped error.
  function cancelAiBatch(reason) {
    state.aiBatchSeq++;
    var batch = state.aiBatch;
    state.aiBatch = null;
    if (batch) {
      batch.running = false;
      abortAiControllers(batch);
    }
    var message = reason || 'AI analysis stopped before this resume was analyzed.';
    state.candidates.forEach(function (c) {
      if (!readable(c) || aiDone(c)) return;
      if (c.ai && c.ai.status === 'error') return;
      c.ai = { status: 'error', code: 'AI_STOPPED', error: message, score: null, decision: '' };
    });
    paintAiUi();
  }

  function paintAiProgress(batch, done) {
    if (!batch.total) return;
    var n = Math.min(batch.total, Math.max(0, done));
    setProgress(Math.min(1, n / batch.total), 'AI analysis ' + n + ' of ' + batch.total + ' done');
  }

  function startBulkAi(jd, skippedCount) {
    if (!aiFeatureEnabled()) { paintAiUi(); showIdleHint(); return; }
    var readableCandidates = state.candidates.filter(readable);
    if (!readableCandidates.length) {
      paintAiUi();
      $('#bulkHint').textContent = 'No readable resumes to analyze with AI — check the files inside the ZIP.';
      setProgress(0, '');
      hideProgressLater(800);
      return;
    }

    var jdCheck = String(jd || '').trim();
    if (jdCheck.length < JD_MIN || jdCheck.length > JD_MAX) {
      state.candidates.forEach(function (c) {
        if (readable(c) && !aiDone(c)) {
          c.ai = {
            status: 'error',
            code: jdCheck.length < JD_MIN ? 'JD_TOO_SHORT' : 'JD_TOO_LONG',
            error: 'Job description must be 20–12,000 characters.'
          };
        }
      });
      render();
      updateMailState();
      paintAiUi();
      $('#bulkHint').textContent = 'AI skipped: job description must be 20–12,000 characters.';
      return;
    }

    var runId = ++state.aiBatchSeq;
    var batch = {
      id: runId,
      jd: jd,
      running: true,
      phase: 'status',
      cursor: 0,
      active: 0,
      finished: 0,
      total: 0,
      ok: 0,
      fail: 0,
      queue: [],
      controllers: {},
      fatal: null,
      skipped: skippedCount || 0
    };
    state.aiBatch = batch;
    paintAiUi();
    setProgress(0.03, 'Checking AI configuration…');
    $('#bulkHint').textContent = 'Checking AI configuration…';

    checkAiStatus(false).then(function (ai) {
      if (runId !== state.aiBatchSeq || state.aiBatch !== batch || !batch.running) return;

      if (!ai || !ai.configured) {
        state.aiBatch = null;
        var why = (ai && ai.message) || 'AI analysis is not configured.';
        state.candidates.forEach(function (c) {
          if (readable(c) && !aiDone(c)) {
            c.ai = { status: 'error', code: 'AI_NOT_CONFIGURED', error: why };
          }
        });
        render();
        updateMailState();
        paintAiUi();
        setProgress(0, '');
        hideProgressLater(800);
        $('#bulkHint').textContent = why;
        return;
      }

      var queue = [];
      state.candidates.forEach(function (c) {
        if (!readable(c) || aiDone(c)) return;
        var len = String(c.text || '').trim().length;
        if (len < RESUME_MIN || len > RESUME_MAX) {
          c.ai = {
            status: 'error',
            code: 'RESUME_LIMIT',
            error: 'Resume text is ' + len + ' characters; AI analysis needs 40–16,000 characters.',
            score: null,
            decision: ''
          };
        } else {
          c.ai = { status: 'pending', score: null, decision: '', review: null };
          c.decision = null;
          c.locked = false;
          queue.push(c);
        }
      });

      batch.queue = queue;
      batch.total = queue.length;
      batch.cursor = 0;
      batch.phase = 'run';
      if (!queue.length) {
        state.aiBatch = null;
        render();
        updateMailState();
        paintAiUi();
        setProgress(1, 'AI analysis skipped');
        hideProgressLater(1200);
        $('#bulkHint').textContent = 'AI skipped: no readable resume is inside the 40–16,000 character AI limit.'
          + (batch.skipped ? ' Skipped ' + batch.skipped + ' unsupported file(s).' : '');
        return;
      }

      render();
      updateMailState();
      paintAiUi();
      setProgress(0, 'AI analyzing ' + queue.length + ' resume(s)…');
      $('#bulkHint').textContent = 'AI is analyzing ' + queue.length + ' resume(s)…';
      pumpAiBatch(batch);
    }).catch(function (err) {
      if (runId !== state.aiBatchSeq || state.aiBatch !== batch) return;
      batch.running = false;
      state.aiBatch = null;
      render();
      updateMailState();
      paintAiUi();
      setProgress(0, '');
      var p = $('#zipProgress'); if (p) p.hidden = true;
      $('#bulkHint').textContent = 'AI analysis could not start: ' + ((err && err.message) || 'unknown error');
    });
  }

  function retryFailedAi() {
    if (!state.screened || aiBatchRunning() || !aiFeatureEnabled() || !aiConfigured()) return;
    if (state.screenedJd !== jdText()) return;
    var n = 0;
    state.candidates.forEach(function (c) {
      if (isRetryableAi(c)) {
        c.ai = null;
        c.decision = null;
        c.locked = false;
        n++;
      }
    });
    if (!n) return;
    render();
    updateMailState();
    paintAiUi();
    startBulkAi(state.screenedJd, state.skippedUnsupported);
  }

  function pumpAiBatch(batch) {
    if (state.aiBatch !== batch || !batch.running || batch.fatal) return;
    while (batch.active < AI_CONCURRENCY && batch.cursor < batch.queue.length) {
      launchAiRequest(batch, batch.queue[batch.cursor++]);
    }
    if (batch.active === 0 && batch.finished >= batch.total) finishAiBatch(batch);
  }

  function launchAiRequest(batch, c) {
    if (state.aiBatch !== batch || !batch.running || batch.fatal) return;
    batch.active++;
    c.ai = { status: 'pending', score: null, decision: '', review: null };

    var controller = null;
    try { controller = new AbortController(); } catch (e) {}
    if (controller) batch.controllers[c.id] = controller;

    var timedOut = false;
    var timeoutId = setTimeout(function () {
      timedOut = true;
      if (controller) { try { controller.abort(); } catch (e) {} }
    }, AI_REQUEST_TIMEOUT_MS);

    function isCurrent() {
      return state.aiBatch === batch && batch.running && batch.id === state.aiBatchSeq;
    }
    function settle() {
      clearTimeout(timeoutId);
      delete batch.controllers[c.id];
      if (!isCurrent()) return;
      batch.active = Math.max(0, batch.active - 1);
      batch.finished++;
      pumpAiBatch(batch);
    }

    var payload;
    try {
      if (!global.ATS_PRIVACY || typeof global.ATS_PRIVACY.redactBundle !== 'function') {
        throw new Error('Privacy redaction is not available, so nothing was sent.');
      }
      var redacted = global.ATS_PRIVACY.redactBundle(batch.jd, c.text);
      payload = {
        jobDescription: redacted.jobDescription,
        resumeText: redacted.resumeText,
        consent: true
      };
    } catch (e) {
      c.ai = { status: 'error', code: 'CLIENT_ERROR', error: (e && e.message) || 'Could not prepare a redacted request.', score: null, decision: '' };
      batch.fail++;
      batch.finished++;
      batch.active = Math.max(0, batch.active - 1);
      delete batch.controllers[c.id];
      clearTimeout(timeoutId);
      paintAiProgress(batch, batch.finished);
      render();
      updateMailState();
      paintAiUi();
      pumpAiBatch(batch);
      return;
    }

    fetch(API + '/api/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller ? controller.signal : undefined
    }).then(function (res) {
      return res.json().catch(function () { return null; }).then(function (body) {
        if (!res.ok) {
          var err = new Error((body && body.error) || ('AI analysis failed (HTTP ' + res.status + ').'));
          err.code = body && body.code;
          err.status = res.status;
          throw err;
        }
        if (!body || !body.review) {
          var bad = new Error('AI analysis returned an incomplete review.');
          bad.code = 'AI_BAD_RESPONSE';
          throw bad;
        }
        return body;
      });
    }).then(function (data) {
      if (!isCurrent()) return;
      var review = data.review || {};
      var score = (typeof review.score === 'number' && isFinite(review.score))
        ? Math.max(0, Math.min(100, Math.round(review.score))) : null;
      var decision = (review.decision === 'select' || review.decision === 'reject') ? review.decision : '';
      if (score === null || !decision) {
        var incomplete = new Error('AI analysis returned an incomplete review.');
        incomplete.code = 'AI_BAD_RESPONSE';
        throw incomplete;
      }
      c.ai = {
        status: 'done',
        score: score,
        decision: decision,
        review: review,
        model: data.model || '',
        routedVia: data.routedVia || ''
      };
      c.decision = decision;
      c.locked = false;
      batch.ok++;
      paintAiProgress(batch, batch.finished + 1);
      render();
      updateMailState();
      paintAiUi();
    }).catch(function (err) {
      if (!isCurrent()) return;
      var code = timedOut ? 'AI_TIMEOUT'
        : ((err && err.code) || (err && err.name === 'AbortError' ? 'AI_ABORTED' : 'AI_ERROR'));
      var message = timedOut
        ? 'AI analysis timed out after ' + Math.round(AI_REQUEST_TIMEOUT_MS / 1000) + ' seconds.'
        : ((err && err.message) || 'AI analysis failed.');
      c.ai = { status: 'error', code: code, error: message, score: null, decision: '' };

      if (AI_FATAL_CODES[code]) {
        // Auth/config/rate-limit problems would affect every remaining request.
        batch.fatal = { code: code, message: message };
        batch.fail++;
        state.candidates.forEach(function (other) {
          if (other !== c && other.ai && other.ai.status === 'pending') {
            other.ai = { status: 'error', code: code, error: message + ' AI stopped before this resume was analyzed.', score: null, decision: '' };
          }
        });
        abortAiControllers(batch);
        batch.running = false;
        if (state.aiBatch === batch) state.aiBatch = null;
        finishAiBatch(batch);
        return;
      }

      batch.fail++;
      paintAiProgress(batch, batch.finished + 1);
      render();
      updateMailState();
      paintAiUi();
    }).then(settle, settle);
  }

  function finishAiBatch(batch) {
    batch.running = false;
    batch.controllers = {};
    if (state.aiBatch === batch) state.aiBatch = null;
    render();
    updateMailState();
    paintAiUi();

    var skippedLen = state.candidates.filter(function (c) { return c.ai && c.ai.code === 'RESUME_LIMIT'; }).length;
    var unreadable = state.candidates.filter(function (c) { return !!c.error; }).length;
    var retry = retryableAiCount();
    var tail = [];
    if (retry && !batch.fatal) tail.push(retry + ' failed — use Retry failed AI');
    if (skippedLen) tail.push(skippedLen + ' skipped by length');
    if (unreadable) tail.push(unreadable + ' unreadable');
    if (batch.skipped) tail.push(batch.skipped + ' unsupported file(s) ignored');
    var extra = tail.length ? ' (' + tail.join('; ') + ').' : '.';
    var hint;
    if (batch.fatal) {
      setProgress(1, 'AI analysis stopped');
      hint = 'AI stopped: ' + batch.fatal.message + ' '
        + batch.ok + ' of ' + batch.total + ' resume(s) analyzed before stopping.'
        + (retry ? ' Fix the problem, then click Retry failed AI.' : '')
        + extra;
    } else {
      setProgress(1, 'AI analysis complete');
      hint = 'AI analysis finished for ' + batch.ok + ' of ' + batch.total + ' resume(s)' + extra;
    }
    var el = $('#bulkHint');
    if (el) el.textContent = hint;
    hideProgressLater(1400);
  }

  /* ------------------------------------------------------------------
     decision + rendering
     ------------------------------------------------------------------ */

  function sortedByScore(list) {
    return list.slice().sort(function (a, b) {
      var d = (displayScore(b) || 0) - (displayScore(a) || 0);
      return d || String(a.name).localeCompare(String(b.name));
    });
  }

  function pendingRank(c) {
    if (c.error) return 0;
    if (c.ai && c.ai.status === 'error') return 1;
    if (c.ai && c.ai.status === 'pending') return 2;
    return 3;
  }

  function sortedPending(list) {
    return list.slice().sort(function (a, b) {
      return (pendingRank(a) - pendingRank(b)) || String(a.name).localeCompare(String(b.name));
    });
  }

  function partitionCandidates() {
    var sel = [], rej = [], pend = [];
    state.candidates.forEach(function (c) {
      if (!aiDone(c)) pend.push(c);
      else if (decisionOf(c) === 'select') sel.push(c);
      else if (decisionOf(c) === 'reject') rej.push(c);
      else pend.push(c);
    });
    return { sel: sortedByScore(sel), rej: sortedByScore(rej), pend: sortedPending(pend) };
  }

  function updateCounts(pend, sel, rej) {
    var pe = $('#countPending'), se = $('#countSelect'), re = $('#countReject');
    if (pe) pe.textContent = pend;
    if (se) se.textContent = sel;
    if (re) re.textContent = rej;
  }

  function move(c, decision) {
    if (!aiDone(c)) return;
    if (decision !== 'select' && decision !== 'reject') return;
    if (decisionOf(c) === decision) return;
    c.decision = decision;
    c.locked = true;
    render();
    updateMailState();
  }

  function cardHtml(c) {
    var meta = [];
    if (c.email) meta.push('<span class="addr">' + esc(c.email) + '</span>');
    else meta.push('<span class="mini-chip bad">no email found</span>');
    if (c.words) meta.push('<span class="mini-chip">' + c.words + ' words</span>');
    if (c.error) meta.push('<span class="mini-chip bad" title="' + esc(c.error) + '">unreadable</span>');

    if (aiDone(c)) {
      var d = decisionOf(c);
      meta.push('<span class="mini-chip ai-chip ' + (d === 'select' ? 'ok' : 'bad') + '">AI ' + (d === 'select' ? 'selected' : 'rejected') + '</span>');
    } else if (c.ai && c.ai.status === 'pending') {
      meta.push('<span class="mini-chip ai-chip">AI analyzing</span>');
    } else if (c.ai && c.ai.status === 'error') {
      var aiLabel = c.ai.code === 'RESUME_LIMIT' ? 'AI skipped: length' : 'AI failed';
      meta.push('<span class="mini-chip ai-chip bad" title="' + esc(c.ai.error || '') + '">' + aiLabel + '</span>');
    } else if (!c.error) {
      meta.push('<span class="mini-chip ai-chip">AI queued</span>');
    }
    if (c.locked && aiDone(c)) meta.push('<span class="mini-chip">manual</span>');
    if (c.interview && c.interview.joinUrl) {
      meta.push('<span class="mini-chip ai-chip ok" title="' + esc((c.interview.interviewName || 'Interview') + ' · ' + (c.interview.whenText || (c.interview.date + ' ' + c.interview.time + ' ' + c.interview.timezone))) + '">Interview scheduled</span>');
    }

    var sc = displayScore(c);
    var scoreLabel = sc !== null ? 'AI score' : ((c.error || (c.ai && c.ai.status === 'error')) ? 'No AI score' : 'AI pending');
    var missing = [];
    if (aiDone(c) && c.ai.review && Array.isArray(c.ai.review.missing_requirements)) {
      missing = c.ai.review.missing_requirements.slice(0, 3).map(function (m) { return m && m.requirement; }).filter(Boolean);
    }

    var actions = '';
    if (aiDone(c) && decisionOf(c) === 'select') {
      actions += '<button class="ghost" type="button" data-act="schedule">' + (c.interview ? 'Reschedule' : 'Schedule interview') + '</button>';
    }
    if (aiDone(c)) {
      actions += '<button class="ghost" type="button" data-act="move">' + (decisionOf(c) === 'select' ? 'Move to rejected' : 'Move to selected') + '</button>';
    }
    actions += '<button class="ghost" type="button" data-act="details">Details</button>';
    if (aiDone(c)) {
      actions += '<button class="ghost" type="button" data-act="mail"' + (isEmail(c.email) ? '' : ' disabled') + '>Email preview</button>';
    }

    return '<div class="card" draggable="' + (aiDone(c) ? 'true' : 'false') + '" data-id="' + esc(c.id) + '">'
      + '<div class="card-top">'
      + '<div><div class="card-name">' + esc(c.name) + '</div><div class="card-sub">' + esc(c.fileName) + '</div></div>'
      + '<div class="score-wrap' + (sc !== null ? ' ai' : ' muted') + '">'
      + '<span class="score-src">' + scoreLabel + '</span>'
      + '<span class="score-badge ' + (sc !== null ? scoreClass(sc) : 'pending') + '">' + (sc !== null ? sc : '—') + '</span>'
      + '</div>'
      + '</div>'
      + '<div class="card-meta">' + meta.join('') + '</div>'
      + (missing.length ? '<div class="card-meta">' + missing.map(function (m) { return '<span class="mini-chip bad">' + esc(m) + '</span>'; }).join('') + '</div>' : '')
      + '<div class="card-actions">' + actions + '</div>'
      + '</div>';
  }

  function render() {
    var board = $('#bulkBoard');
    var lanePend = $('#lanePending'), laneSel = $('#laneSelect'), laneRej = $('#laneReject');
    if (!state.screened) {
      board.hidden = true;
      $('#bulkEmpty').hidden = false;
      $('#bulkSummary').hidden = true;
      lanePend.innerHTML = '<div class="lane-empty">Screen resumes to start AI analysis.</div>';
      laneSel.innerHTML = '<div class="lane-empty">Screen resumes to start AI analysis.</div>';
      laneRej.innerHTML = '<div class="lane-empty">Screen resumes to start AI analysis.</div>';
      updateCounts(0, 0, 0);
      paintAiUi();
      notifyScheduler();
      return;
    }

    board.hidden = false;
    $('#bulkEmpty').hidden = true;
    var parts = partitionCandidates();
    var sel = parts.sel, rej = parts.rej, pend = parts.pend;

    lanePend.innerHTML = pend.length ? pend.map(cardHtml).join('')
      : '<div class="lane-empty">Nothing pending — every resume has an AI score and decision.</div>';
    laneSel.innerHTML = sel.length ? sel.map(cardHtml).join('')
      : '<div class="lane-empty">No AI-selected candidates yet. Move an analyzed card here or use its button.</div>';
    laneRej.innerHTML = rej.length ? rej.map(cardHtml).join('')
      : '<div class="lane-empty">No AI-rejected candidates yet.</div>';
    updateCounts(pend.length, sel.length, rej.length);

    var scored = state.candidates.filter(aiHasScore);
    var avg = scored.length
      ? Math.round(scored.reduce(function (a, c) { return a + displayScore(c); }, 0) / scored.length)
      : null;
    var noMail = state.candidates.filter(function (c) { return !isEmail(c.email); }).length;
    var sum = $('#bulkSummary');
    sum.hidden = false;
    sum.innerHTML = ''
      + '<div title="Resumes in this screening"><b>' + state.candidates.length + '</b><span>Resumes</span></div>'
      + '<div><b>' + sel.length + '</b><span>Selected</span></div>'
      + '<div><b>' + rej.length + '</b><span>Rejected</span></div>'
      + '<div><b>' + pend.length + '</b><span>Pending</span></div>'
      + '<div title="Average AI score across analyzed resumes"><b>' + (avg === null ? '—' : avg) + '</b><span>Avg AI score</span></div>'
      + '<div><b>' + noMail + '</b><span>No email</span></div>';
    paintAiUi();
    notifyScheduler();
  }

  function notifyScheduler() {
    if (global.ATS_SCHEDULER && typeof global.ATS_SCHEDULER.refresh === 'function') global.ATS_SCHEDULER.refresh();
  }

  function listSelectedCandidates() {
    var role = meta().role || defaultRole();
    return state.candidates
      .filter(function (c) { return aiDone(c) && decisionOf(c) === 'select'; })
      .map(function (c) {
        return {
          source: 'bulk',
          id: c.id,
          name: c.name || 'Candidate',
          email: c.email || '',
          role: (c.interview && c.interview.role) || role,
          score: displayScore(c),
          grade: displayGrade(c),
          interview: c.interview || null,
          candidate: c
        };
      });
  }

  /* ------------------------------------------------------------------
     templates
     ------------------------------------------------------------------ */

  function meta() {
    try { return JSON.parse(loadLS(LS.meta, '{}')) || {}; } catch (e) { return {}; }
  }
  function saveMeta(m) { saveLS(LS.meta, JSON.stringify(m)); }

  function defaultRole() {
    var jd = $('#bulkJd').value || '';
    var first = (jd.split(/\r?\n/).find(function (l) { return l.trim().length > 3; }) || '').trim();
    first = first.replace(/^[#*\-\s]+/, '').split(/[—–|·:]/)[0].trim();
    return first.slice(0, 70) || 'the advertised role';
  }

  function fillTemplate(tpl, c) {
    var m = meta();
    var name = c ? c.name : 'Candidate';
    var vars = {
      name: name,
      first_name: name.split(/\s+/)[0] || name,
      role: m.role || defaultRole(),
      company: m.company || '',
      sender: m.sender || 'Recruitment Team',
      hr_email: m.email || '',
      score: c ? (displayScore(c) === null ? '' : String(displayScore(c))) : '',
      grade: c ? displayGrade(c) : ''
    };
    return String(tpl).replace(/\{\{\s*([a-z_]+)\s*\}\}/gi, function (all, key) {
      var k = key.toLowerCase();
      return vars.hasOwnProperty(k) ? vars[k] : all;
    });
  }

  function splitTemplate(tpl) {
    var lines = String(tpl).replace(/\r\n/g, '\n').split('\n');
    var subject = 'Application update';
    var idx = -1;
    for (var i = 0; i < lines.length; i++) {
      if (/^subject\s*:/i.test(lines[i])) { subject = lines[i].replace(/^subject\s*:/i, '').trim(); idx = i; break; }
    }
    var body = idx >= 0 ? lines.slice(idx + 1).join('\n').replace(/^\n+/, '') : lines.join('\n');
    return { subject: subject, body: body };
  }

  function mailFor(c, decision) {
    var tpl = loadLS(decision === 'select' ? LS.tplSel : LS.tplRej, decision === 'select' ? DEFAULT_SELECTED : DEFAULT_REJECTED);
    var parts = splitTemplate(fillTemplate(tpl, c));
    parts.body = parts.body.replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n').trim();
    return { to: c.email, subject: parts.subject, body: parts.body };
  }

  /* ------------------------------------------------------------------
     modals
     ------------------------------------------------------------------ */

  function openModal(html) {
    var root = $('#modalRoot');
    root.innerHTML = '<div class="modal-back"><div class="modal">'
      + '<button class="ghost small modal-close" type="button" data-close="1">Close</button>'
      + html + '</div></div>';
    root.querySelector('.modal-back').addEventListener('click', function (e) {
      if (e.target.classList.contains('modal-back')) closeModal();
    });
    Array.prototype.forEach.call(root.querySelectorAll('[data-close]'), function (b) {
      b.addEventListener('click', closeModal);
    });
    return root.querySelector('.modal');
  }
  function closeModal() { $('#modalRoot').innerHTML = ''; }

  function candidateAiHtml(c) {
    if (c.error) {
      return '<div class="ai-review" data-ai-error="1" role="alert">'
        + '<div class="ai-review-head"><div><span class="ai-badge">AI analysis</span><h3>Could not read this file</h3></div><span class="muted tiny">Not scored</span></div>'
        + '<p class="ai-error">' + esc(c.error) + '</p>'
        + '<p class="muted small">This file could not be converted to text, so it has no AI score or decision.</p></div>';
    }
    if (!c.ai) {
      return '<div class="ai-review" data-ai-pending="1" role="status" aria-live="polite">'
        + '<div class="ai-review-head"><div><span class="ai-badge">AI analysis</span><h3>AI analysis queued…</h3></div><span class="muted tiny">Waiting</span></div>'
        + '<p class="ai-review-summary">This resume is waiting for the AI provider. No score or decision has been assigned yet.</p></div>';
    }
    if (c.ai.status === 'pending') {
      return '<div class="ai-review" data-ai-pending="1" role="status" aria-live="polite">'
        + '<div class="ai-review-head"><div><span class="ai-badge">AI analysis</span><h3>AI analysis in progress…</h3></div><span class="muted tiny">Working…</span></div>'
        + '<p class="ai-review-summary">Waiting for the configured AI provider. You can close this window — the card updates when the result arrives.</p></div>';
    }
    if (c.ai.status === 'error') {
      var note = c.ai.code === 'RESUME_LIMIT'
        ? 'This resume is outside the 40–16,000 character limit, so no AI score or decision will be assigned.'
        : 'This resume has no AI score or decision. Use Retry failed AI after fixing the issue.';
      return '<div class="ai-review" data-ai-error="1" role="alert">'
        + '<div class="ai-review-head"><div><span class="ai-badge">AI analysis</span><h3>AI analysis not available</h3></div><span class="muted tiny">Not scored</span></div>'
        + '<p class="ai-error">' + esc(c.ai.error || 'AI analysis failed.') + '</p>'
        + '<p class="muted small">' + esc(note) + '</p></div>';
    }
    if (c.ai.status === 'done' && E && typeof E.renderAiReview === 'function') {
      return E.renderAiReview({ review: c.ai.review, model: c.ai.model, routedVia: c.ai.routedVia });
    }
    return '';
  }

  function openDetails(c) {
    var aiHtml = candidateAiHtml(c);
    var html = '<h3>' + esc(c.name) + '</h3>'
      + '<p class="muted small" style="margin-bottom:14px">' + esc(c.fileName) + ' · ' + esc(c.email || 'no email') + '</p>';
    if (c.interview && c.interview.joinUrl) {
      var iv = c.interview;
      html += '<div class="iv-details-card" data-interview-details="1">'
        + '<h4>' + esc(iv.interviewName || 'Interview') + ' scheduled</h4>'
        + '<p>' + esc(iv.whenText || (iv.date + ' at ' + iv.time + ' (' + iv.timezone + ')')) + ' · ' + esc(iv.durationMinutes) + ' minutes'
        + (iv.role ? ' · ' + esc(iv.role) : '') + (iv.interviewerName ? ' · ' + esc(iv.interviewerName) : '') + '</p>'
        + '<div class="iv-link-row">'
        + '<input class="inp" id="ivDetailsLink" readonly value="' + esc(iv.joinUrl) + '" aria-label="Meeting link">'
        + '<button class="ghost" type="button" id="ivDetailsCopy">Copy link</button>'
        + '<a class="ghost" href="' + esc(iv.joinUrl) + '" target="_blank" rel="noopener noreferrer">Open link</a>'
        + '</div>'
        + '<div style="margin-top:10px"><button class="ghost" type="button" id="ivDetailsReschedule">Reschedule interview</button></div>'
        + '</div>';
    }
    if (aiHtml) html += '<div style="margin-bottom:16px">' + aiHtml + '</div>';
    if (c.text) {
      var text = c.text.length > 12000 ? c.text.slice(0, 12000) + '\n\n… (truncated for preview)' : c.text;
      html += '<div class="block"><h4>Extracted resume text <span class="rule"></span></h4>'
        + '<div class="parse-preview" style="max-height:300px;white-space:pre-wrap">' + esc(text) + '</div></div>';
    }
    var modal = openModal(html);
    var copyBtn = modal.querySelector('#ivDetailsCopy');
    if (copyBtn) copyBtn.addEventListener('click', function () { copyInterviewLink(c.interview.joinUrl, copyBtn); });
    var rescheduleBtn = modal.querySelector('#ivDetailsReschedule');
    if (rescheduleBtn) rescheduleBtn.addEventListener('click', function () {
      openScheduleInterview(c, { role: meta().role || defaultRole() });
    });
  }

  function openMailPreview(c) {
    if (!aiDone(c)) return;
    var dec = decisionOf(c);
    if (dec !== 'select' && dec !== 'reject') return;
    var msg = mailFor(c, dec);
    openModal(
      '<h3>Email preview — ' + esc(c.name) + '</h3>'
      + '<p class="muted small" style="margin-bottom:12px">Outcome: <b>' + (dec === 'select' ? 'Selected' : 'Rejected') + '</b> · to ' + esc(msg.to || 'MISSING EMAIL') + '</p>'
      + '<div class="block"><h4>Subject</h4><div class="parse-preview" style="max-height:none">' + esc(msg.subject) + '</div></div>'
      + '<div class="block"><h4>Body</h4><div class="parse-preview" style="max-height:260px">' + esc(msg.body) + '</div></div>'
    );
  }

  /* ------------------------------------------------------------------
     interview scheduling (Selected candidates only)
     ------------------------------------------------------------------ */

  var INTERVIEW_TIMEZONES = [
    'UTC', 'Asia/Kolkata', 'Asia/Dubai', 'Asia/Singapore', 'Asia/Tokyo',
    'Europe/London', 'Europe/Berlin', 'Europe/Paris',
    'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles',
    'Australia/Sydney'
  ];

  function browserTimeZone() {
    try {
      var tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
      return tz || 'UTC';
    } catch (e) { return 'UTC'; }
  }

  function validTimeZone(tz) {
    if (!tz || typeof tz !== 'string' || tz.length > 80) return false;
    try { new Intl.DateTimeFormat('en-US', { timeZone: tz }).format(new Date()); return true; }
    catch (e) { return false; }
  }

  function pad2(n) { return (n < 10 ? '0' : '') + n; }

  function defaultInterviewDate() {
    var d = new Date();
    d.setDate(d.getDate() + 1);
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function todayLocalDate() {
    var d = new Date();
    return d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
  }

  function copyInterviewLink(url, button) {
    var original = button ? button.textContent : '';
    function done() {
      if (!button) return;
      button.textContent = 'Copied';
      setTimeout(function () { button.textContent = original; }, 1400);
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

  function getMeetingOptions() {
    var m = state.meeting || {};
    var list = Array.isArray(m.options) && m.options.length ? m.options.slice() : [];
    function norm(o) {
      return {
        value: String((o && o.value) || ''),
        label: String((o && o.label) || providerLabel(o && o.value)),
        available: !o || o.available !== false
      };
    }
    list = list.filter(function (o) { return o && (o.value === 'google' || o.value === 'jitsi'); }).map(norm);
    if (!list.some(function (o) { return o.value === 'google'; })) list.unshift({ value: 'google', label: 'Google Meet', available: false });
    if (!list.some(function (o) { return o.value === 'jitsi'; })) list.push({ value: 'jitsi', label: 'Jitsi Meet', available: true });
    return list;
  }

  function providerDescription(provider) {
    if (provider === 'google') {
      return 'Google Meet creates a new event on your connected Google Calendar and emails both people the Meet link and .ics invitation.';
    }
    return 'Jitsi Meet creates a room that includes the interview and candidate name, with no account needed. Both people receive the link and .ics invitation by email.';
  }

  function interviewResultHtml(iv, body) {
    var ok = !!(body && body.ok);
    var email = (body && body.email) || {};
    var emails = (body && Array.isArray(body.emails) && body.emails.length) ? body.emails : [email];
    var dryRun = !!email.dryRun || emails.some(function (x) { return x && x.dryRun; });
    var statusText = ok
      ? (dryRun
        ? 'Meeting link created. Email is in DRY_RUN mode, so no invite was sent.'
        : 'Meeting link created and invite emails sent to ' + (iv.candidateEmail || 'the candidate') + ' and ' + (iv.interviewerEmail || 'the interviewer') + '.')
      : ((body && body.error) || 'Meeting link created, but the invite email could not be sent.');
    var emailSummary = emails.map(function (x) {
      var role = x.role === 'interviewer' ? 'Interviewer' : x.role === 'candidate' ? 'Candidate' : (x.to || 'Recipient');
      var label = x.dryRun ? 'not sent (DRY_RUN)' : ((x.ok || x.sent) ? 'sent' : 'not sent');
      return role + ': ' + label;
    }).join(' · ');
    var database = (body && body.database) || null;
    var dbLabel = 'Session only';
    if (database && database.configured) {
      if (database.saved) dbLabel = 'Saved to Supabase' + (database.recordId ? ' #' + database.recordId : '');
      else if (database.dryRun) dbLabel = 'Not saved (DRY_RUN)';
      else if (database.error) dbLabel = 'Not saved — ' + database.error;
      else dbLabel = 'Not saved';
    }
    var html = '<h3>Interview scheduled — ' + esc(iv.candidateName) + '</h3>'
      + '<p class="muted small" style="margin-bottom:12px">' + esc(iv.role || 'the advertised role') + '</p>'
      + '<div class="iv-result' + (ok ? '' : ' bad') + '" data-interview-result="1">'
      + '<h4>' + (ok ? 'Interview invite ready' : 'Interview link created — email not sent') + '</h4>'
      + '<p>' + esc(statusText) + '</p>'
      + '<div class="iv-detail-grid">'
      + '<div><b>Interview</b>' + esc(iv.interviewName || 'Interview') + '</div>'
      + '<div><b>Role</b>' + esc(iv.role || 'the advertised role') + '</div>'
      + '<div><b>When</b>' + esc(iv.whenText || ((iv.date || '') + ' at ' + (iv.time || '') + ' (' + (iv.timezone || '') + ')')) + '</div>'
      + '<div><b>Duration</b>' + esc(iv.durationMinutes) + ' minutes</div>'
      + '<div><b>Candidate</b>' + esc(iv.candidateName || 'Candidate') + ' · ' + esc(iv.candidateEmail || '') + '</div>'
      + '<div><b>Interviewer</b>' + esc(iv.interviewerName || 'Interviewer') + (iv.interviewerRole ? ' (' + esc(iv.interviewerRole) + ')' : '') + (iv.interviewerEmail ? ' · ' + esc(iv.interviewerEmail) : '') + '</div>'
      + '<div><b>Invite emails</b>' + esc(emailSummary) + '</div>'
      + '<div><b>Meeting provider</b>' + esc(providerLabel(iv.provider)) + '</div>'
      + '<div><b>Database</b>' + esc(dbLabel) + '</div>'
      + '</div>'
      + '<div class="iv-link-row">'
      + '<input class="inp" id="ivResultLink" readonly value="' + esc(iv.joinUrl) + '" aria-label="Meeting link">'
      + '<button class="ghost" type="button" id="ivCopyLink">Copy link</button>'
      + '<a class="ghost" href="' + esc(iv.joinUrl) + '" target="_blank" rel="noopener noreferrer">Open link</a>'
      + '</div>'
      + (iv.notes ? '<div class="block" style="margin-top:12px"><h4>Notes sent in both invitations</h4><div class="parse-preview" style="max-height:140px">' + esc(iv.notes) + '</div></div>' : '')
      + '</div>'
      + '<div class="iv-actions">'
      + '<button class="ghost" type="button" data-close="1">Close</button>'
      + '<button class="ghost" type="button" id="ivScheduleAgain">Reschedule interview</button>'
      + '</div>';
    return html;
  }

  function showInterviewResult(c, iv, body, opts) {
    var modal = openModal(interviewResultHtml(iv, body));
    var copyBtn = modal.querySelector('#ivCopyLink');
    if (copyBtn) copyBtn.addEventListener('click', function () { copyInterviewLink(iv.joinUrl, copyBtn); });
    var again = modal.querySelector('#ivScheduleAgain');
    if (again) again.addEventListener('click', function () { openScheduleInterview(c, opts); });
  }

  function openScheduleInterview(c, opts) {
    if (!c) return;
    opts = opts || {};
    var m = meta();
    var existing = c.interview || opts.interview || null;
    var meetingOpts = getMeetingOptions();
    var savedInterviewers = (global.ATS_SCHEDULER && typeof global.ATS_SCHEDULER.getInterviewers === 'function') ? global.ATS_SCHEDULER.getInterviewers() : [];
    function findInterviewer(id, email) {
      for (var i = 0; i < savedInterviewers.length; i++) {
        if (id && savedInterviewers[i].id === id) return savedInterviewers[i];
      }
      if (email) {
        for (var j = 0; j < savedInterviewers.length; j++) {
          if (String(savedInterviewers[j].email || '').toLowerCase() === String(email).toLowerCase()) return savedInterviewers[j];
        }
      }
      return null;
    }
    var interviewerProfile = findInterviewer(opts.interviewerId || '', existing && existing.interviewerEmail);
    if (!interviewerProfile && !existing && !opts.interviewerId && savedInterviewers.length) interviewerProfile = savedInterviewers[0];
    var selectedInterviewerId = interviewerProfile ? interviewerProfile.id : '__manual__';
    var providerDefault = (existing && existing.provider) || (state.meeting && state.meeting.provider) || 'jitsi';
    if (!meetingOpts.some(function (o) { return o.value === providerDefault && o.available; })) {
      var firstAvailable = meetingOpts.filter(function (o) { return o.available; })[0];
      providerDefault = firstAvailable ? firstAvailable.value : 'jitsi';
    }
    var tzDefault = (existing && existing.timezone) || browserTimeZone();
    var dateDefault = (existing && existing.date) || defaultInterviewDate();
    var timeDefault = (existing && existing.time) || '10:00';
    var durationDefault = (existing && existing.durationMinutes) || 60;
    var interviewNameDefault = (existing && existing.interviewName) || opts.interviewName || 'Interview';
    var roleDefault = (existing && existing.role) || opts.role || m.role || defaultRole();
    var interviewerDefault = (existing && existing.interviewerName) || m.sender || '';
    var interviewerEmailDefault = (existing && existing.interviewerEmail) || m.replyTo || state.smtp.from || '';
    var interviewerRoleDefault = (existing && existing.interviewerRole) || '';
    if (interviewerProfile) {
      interviewerDefault = interviewerProfile.name || interviewerDefault;
      interviewerEmailDefault = interviewerProfile.email || interviewerEmailDefault;
      interviewerRoleDefault = interviewerProfile.role || interviewerRoleDefault;
    }
    var nameDefault = (existing && existing.candidateName) || c.name || '';
    var emailDefault = (existing && existing.candidateEmail) || c.email || '';
    var notesDefault = (existing && existing.notes) || '';
    var durationChoices = [30, 45, 60, 90];
    if (durationChoices.indexOf(Number(durationDefault)) < 0) durationChoices.push(Number(durationDefault));
    durationChoices.sort(function (a, b) { return a - b; });
    var tzChoices = INTERVIEW_TIMEZONES.slice();
    if (tzChoices.indexOf(tzDefault) < 0) tzChoices.unshift(tzDefault);
    var titleAction = existing ? 'Reschedule interview' : 'Schedule interview';
    var providerOptionsHtml = meetingOpts.map(function (o) {
      return '<option value="' + esc(o.value) + '"' + (o.value === providerDefault ? ' selected' : '') + (o.available ? '' : ' disabled') + '>'
        + esc(providerLabel(o.value)) + (o.available ? '' : ' — not configured') + '</option>';
    }).join('');
    var interviewerSelectHtml = '';
    if (savedInterviewers.length) {
      interviewerSelectHtml = '<label class="note full">Select interviewer<select class="inp" id="ivInterviewerSelect">'
        + '<option value="__manual__"' + (selectedInterviewerId === '__manual__' ? ' selected' : '') + '>Enter interviewer manually</option>'
        + savedInterviewers.map(function (p) {
          return '<option value="' + esc(p.id) + '"' + (p.id === selectedInterviewerId ? ' selected' : '') + '>' + esc((p.name || 'Interviewer') + (p.role ? ' — ' + p.role : '') + ' · ' + p.email) + '</option>';
        }).join('')
        + '</select></label>';
    }
    var html = '<form id="ivForm" data-interview-form="1">'
      + '<h3>' + titleAction + ' — ' + esc(nameDefault || 'Candidate') + '</h3>'
      + '<p class="muted small" style="margin-bottom:12px">Choose the interview round or type, time and interviewer details. On submit we generate a unique meeting link, email both the candidate and interviewer with an .ics calendar invitation, and save the record when Supabase is configured.</p>'
      + '<div class="iv-grid">'
      + '<label class="note">Candidate name<input class="inp" id="ivName" type="text" maxlength="120" value="' + esc(nameDefault) + '" placeholder="Candidate name"></label>'
      + '<label class="note">Candidate email<input class="inp" id="ivEmail" type="email" maxlength="254" value="' + esc(emailDefault) + '" placeholder="candidate@example.com" required></label>'
      + '<label class="note">Interview type / round<input class="inp" id="ivInterviewName" type="text" list="ivInterviewTypeList" maxlength="120" value="' + esc(interviewNameDefault) + '" placeholder="e.g. Technical Interview" required></label>'
      + '<datalist id="ivInterviewTypeList">' + INTERVIEW_TYPES.map(function (name) { return '<option value="' + esc(name) + '"></option>'; }).join('') + '</datalist>'
      + '<label class="note">Role / position<input class="inp" id="ivRole" type="text" maxlength="160" value="' + esc(roleDefault) + '" placeholder="e.g. Backend Engineer"></label>'
      + '<label class="note">Interview date<input class="inp" id="ivDate" type="date" min="' + esc(todayLocalDate()) + '" value="' + esc(dateDefault) + '" required></label>'
      + '<label class="note">Interview time<input class="inp" id="ivTime" type="time" value="' + esc(timeDefault) + '" required></label>'
      + '<label class="note">Time zone<input class="inp" id="ivTimezone" type="text" list="ivTzList" maxlength="80" value="' + esc(tzDefault) + '" placeholder="Asia/Kolkata" required></label>'
      + '<datalist id="ivTzList">' + tzChoices.map(function (tz) { return '<option value="' + esc(tz) + '"></option>'; }).join('') + '</datalist>'
      + '<label class="note">Duration<select class="inp" id="ivDuration">' + durationChoices.map(function (n) {
        return '<option value="' + n + '"' + (Number(n) === Number(durationDefault) ? ' selected' : '') + '>' + n + ' minutes</option>';
      }).join('') + '</select></label>'
      + interviewerSelectHtml
      + '<label class="note">Interviewer name<input class="inp" id="ivInterviewer" type="text" maxlength="120" value="' + esc(interviewerDefault) + '" placeholder="Hiring manager name"></label>'
      + '<label class="note">Interviewer role<input class="inp" id="ivInterviewerRole" type="text" maxlength="120" value="' + esc(interviewerRoleDefault) + '" placeholder="e.g. Engineering Manager"></label>'
      + '<label class="note">Interviewer email<input class="inp" id="ivInterviewerEmail" type="email" maxlength="254" value="' + esc(interviewerEmailDefault) + '" placeholder="interviewer@company.com" required></label>'
      + '<label class="note full">Meeting provider<select class="inp" id="ivProvider">' + providerOptionsHtml + '</select></label>'
      + '<label class="note full">Notes for both invitations (optional)<textarea class="inp" id="ivNotes" maxlength="2000" placeholder="Agenda, documents to bring, or joining instructions">' + esc(notesDefault) + '</textarea></label>'
      + '</div>'
      + '<p class="muted tiny" id="ivProviderHint">' + esc(providerDescription(providerDefault)) + '</p>'
      + '<div id="ivError" class="iv-inline-error" hidden></div>'
      + '<div class="iv-actions">'
      + '<button class="ghost" type="button" data-close="1">Cancel</button>'
      + '<button class="primary" id="ivSubmit" type="submit">' + (existing ? 'Generate new link & send updates' : 'Generate meeting link & send invites') + '</button>'
      + '</div></form>';
    var modal = openModal(html);
    var form = modal.querySelector('#ivForm');
    var errEl = modal.querySelector('#ivError');
    var providerSelect = modal.querySelector('#ivProvider');
    var providerHint = modal.querySelector('#ivProviderHint');
    if (providerSelect && providerHint) {
      providerSelect.addEventListener('change', function () {
        providerHint.textContent = providerDescription(providerSelect.value);
      });
    }
    var ivSelect = modal.querySelector('#ivInterviewerSelect');
    if (ivSelect) {
      ivSelect.addEventListener('change', function () {
        var chosen = findInterviewer(ivSelect.value, '');
        if (!chosen) return;
        modal.querySelector('#ivInterviewer').value = chosen.name || '';
        modal.querySelector('#ivInterviewerRole').value = chosen.role || '';
        modal.querySelector('#ivInterviewerEmail').value = chosen.email || '';
      });
    }
    function showError(message) {
      errEl.hidden = false;
      errEl.innerHTML = '<div class="issue high" role="alert"><span class="dot"></span><div><h5>Could not schedule interview</h5><p>' + esc(message) + '</p></div></div>';
      errEl.scrollIntoView({ block: 'nearest' });
    }
    function field(id) { return modal.querySelector('#' + id); }
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      errEl.hidden = true;
      var name = field('ivName').value.trim() || 'Candidate';
      var email = field('ivEmail').value.trim();
      var interviewName = field('ivInterviewName').value.trim() || 'Interview';
      var date = field('ivDate').value;
      var time = field('ivTime').value;
      var timezone = field('ivTimezone').value.trim();
      var duration = Number(field('ivDuration').value);
      var role = field('ivRole').value.trim() || 'the advertised role';
      var interviewer = field('ivInterviewer').value.trim() || 'Interviewer';
      var interviewerRole = field('ivInterviewerRole').value.trim();
      var interviewerEmail = field('ivInterviewerEmail').value.trim();
      var meetingProvider = field('ivProvider').value;
      var notes = field('ivNotes').value.trim();
      if (!isEmail(email)) { showError('Enter a valid candidate email address.'); field('ivEmail').focus(); return; }
      if (!isEmail(interviewerEmail)) { showError('Enter a valid interviewer email address.'); field('ivInterviewerEmail').focus(); return; }
      if (meetingProvider !== 'google' && meetingProvider !== 'jitsi') { showError('Choose Google Meet or Jitsi Meet.'); field('ivProvider').focus(); return; }
      if (!date || !time) { showError('Choose the interview date and time.'); field('ivDate').focus(); return; }
      if (!validTimeZone(timezone)) { showError('Enter a valid IANA time zone, for example Asia/Kolkata or UTC.'); field('ivTimezone').focus(); return; }
      if (!Number.isInteger(duration) || duration < 15 || duration > 180) { showError('Choose a valid interview duration.'); return; }
      var btn = field('ivSubmit');
      var oldLabel = btn.textContent;
      btn.disabled = true;
      btn.textContent = 'Creating link & sending…';
      fetch(API + '/api/interview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          candidateName: name,
          candidateEmail: email,
          interviewName: interviewName,
          date: date,
          time: time,
          timezone: timezone,
          durationMinutes: duration,
          role: role,
          interviewerName: interviewer,
          interviewerRole: interviewerRole,
          interviewerEmail: interviewerEmail,
          meetingProvider: meetingProvider,
          company: m.company || '',
          notes: notes
        })
      }).then(function (r) {
        return r.json().catch(function () { return null; }).then(function (j) { return { ok: r.ok, status: r.status, body: j || {} }; });
      }).then(function (res) {
        btn.disabled = false;
        btn.textContent = oldLabel;
        if (res.body && res.body.interview) {
          if (!res.body.interview.interviewerRole && interviewerRole) res.body.interview.interviewerRole = interviewerRole;
          c.interview = res.body.interview;
          if (typeof opts.onScheduled === 'function') {
            try { opts.onScheduled(c.interview); } catch (err) {}
          } else if (opts.render !== false) {
            render();
          }
          showInterviewResult(c, res.body.interview, res.body, opts);
        } else {
          showError((res.body && res.body.error) || ('Could not schedule interview (HTTP ' + res.status + ').'));
        }
      }).catch(function (err) {
        btn.disabled = false;
        btn.textContent = oldLabel;
        showError((err && err.message) ? err.message : 'Could not reach the server to schedule the interview.');
      });
    });
  }

  function openTemplates() {
    var m = meta();
    var modal = openModal(
      '<h3>Email templates</h3>'
      + '<p class="muted small" style="margin-bottom:14px">First line must be <code>Subject: …</code>. Placeholders: '
      + '<code>{{name}}</code> <code>{{first_name}}</code> <code>{{role}}</code> <code>{{company}}</code> <code>{{sender}}</code> <code>{{score}}</code> <code>{{grade}}</code> '
      + '(<code>{{score}}</code> and <code>{{grade}}</code> use the AI score).</p>'
      + '<div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;margin-bottom:12px">'
      + '<label class="note">Company<input class="inp" id="tplCompany" value="' + esc(m.company || '') + '" placeholder="Acme Pvt Ltd"></label>'
      + '<label class="note">Sender name<input class="inp" id="tplSender" value="' + esc(m.sender || '') + '" placeholder="Priya — HR"></label>'
      + '<label class="note">Role / job title<input class="inp" id="tplRole" value="' + esc(m.role || defaultRole()) + '"></label>'
      + '<label class="note">Reply-to (optional)<input class="inp" id="tplReply" value="' + esc(m.replyTo || '') + '" placeholder="hr@company.com"></label>'
      + '</div>'
      + '<div class="block"><h4>Selected template</h4><textarea id="tplSel" style="min-height:150px">' + esc(loadLS(LS.tplSel, DEFAULT_SELECTED)) + '</textarea></div>'
      + '<div class="block"><h4>Rejected template</h4><textarea id="tplRej" style="min-height:150px">' + esc(loadLS(LS.tplRej, DEFAULT_REJECTED)) + '</textarea></div>'
      + '<div style="display:flex;gap:8px;justify-content:flex-end">'
      + '<button class="ghost" type="button" id="tplReset">Restore defaults</button>'
      + '<button class="primary" style="width:auto;margin:0" type="button" id="tplSave">Save templates</button></div>'
    );
    modal.querySelector('#tplReset').addEventListener('click', function () {
      modal.querySelector('#tplSel').value = DEFAULT_SELECTED;
      modal.querySelector('#tplRej').value = DEFAULT_REJECTED;
    });
    modal.querySelector('#tplSave').addEventListener('click', function () {
      saveLS(LS.tplSel, modal.querySelector('#tplSel').value);
      saveLS(LS.tplRej, modal.querySelector('#tplRej').value);
      saveMeta({
        company: modal.querySelector('#tplCompany').value.trim(),
        sender: modal.querySelector('#tplSender').value.trim(),
        role: modal.querySelector('#tplRole').value.trim(),
        replyTo: modal.querySelector('#tplReply').value.trim()
      });
      closeModal();
      updateMailState();
    });
  }

  /* ------------------------------------------------------------------
     email output + CSV
     ------------------------------------------------------------------ */

  var CSV_HEADERS = [
    'status', 'decision', 'name', 'email', 'file', 'words',
    'ai_status', 'ai_score', 'ai_grade', 'ai_decision', 'manual_override',
    'ai_model', 'ai_error_code', 'ai_error',
    'summary', 'matched_requirements', 'missing_requirements', 'strengths', 'concerns', 'suggested_edits'
  ];

  function csvLine(cells) {
    return cells.map(function (v) {
      return '"' + String(v === null || v === undefined ? '' : v).replace(/"/g, '""') + '"';
    }).join(',');
  }

  function csvCells(c) {
    var done = aiDone(c);
    var r = (done && c.ai && c.ai.review && typeof c.ai.review === 'object') ? c.ai.review : {};
    function arr(v) { return Array.isArray(v) ? JSON.stringify(v) : ''; }
    return [
      candidateStatus(c),
      decisionOf(c) || '',
      c.name || '',
      c.email || '',
      c.fileName || '',
      c.words || 0,
      c.error ? 'not-run' : (c.ai ? c.ai.status : 'queued'),
      aiHasScore(c) ? displayScore(c) : '',
      done ? displayGrade(c) : '',
      done ? (c.ai.decision || '') : '',
      (done && c.locked) ? 'yes' : 'no',
      (c.ai && c.ai.model) || '',
      (c.ai && c.ai.code) || '',
      (c.ai && c.ai.error) || c.error || '',
      done && r.summary ? r.summary : '',
      done ? arr(r.matched_requirements) : '',
      done ? arr(r.missing_requirements) : '',
      done ? arr(r.strengths) : '',
      done ? arr(r.concerns) : '',
      done ? arr(r.suggested_edits) : ''
    ];
  }

  function buildQueue() {
    var out = [];
    state.candidates.forEach(function (c) {
      var dec = decisionOf(c);
      if (dec !== 'select' && dec !== 'reject') return;
      var msg = mailFor(c, dec);
      out.push({ candidate: c, decision: dec, to: msg.to, subject: msg.subject, body: msg.body });
    });
    return out;
  }

  function updateMailState() {
    var q = state.screened ? buildQueue() : [];
    var usable = q.filter(function (m) { return isEmail(m.to); });
    var gen = $('#btnGenEmails'), exp = $('#btnExportCsv'), send = $('#btnSendSmtp');
    if (gen) gen.disabled = usable.length === 0;
    if (exp) exp.disabled = !state.screened || state.candidates.length === 0;
    if (send) {
      send.disabled = usable.length === 0 || !state.smtp.configured || state.sending;
      send.title = state.smtp.configured
        ? 'Send through ' + (state.smtp.mode || 'the configured email service')
        : 'Email sending is unavailable right now';
    }

    // Tell the user exactly why the send button is still grey.
    var reason = $('#sendReason');
    if (!reason) return;
    var msg;
    if (!state.screened) {
      msg = 'Screen resumes first, then this button turns on.';
    } else if (!q.length) {
      msg = 'Outcome emails turn on after AI analysis finishes for at least one candidate.';
    } else if (!usable.length) {
      msg = 'No AI-analyzed candidate has a valid email address yet.';
    } else if (!state.smtp.configured) {
      msg = 'Email sending is unavailable right now.';
    } else {
      msg = 'Ready — click “Send outcome emails”.';
    }
    reason.textContent = msg;
    reason.style.color = 'var(--ink-faint)';
  }

  function resetBulk() {
    cancelAiBatch();
    state.zipFile = null;
    state.candidates = [];
    state.screened = false;
    state.screenedJd = '';
    state.skippedUnsupported = 0;
    state.extracting = false;
    state.sending = false;
    state.statusPromise = null;
    state.ai = { configured: false, checked: false, checking: false, provider: '', label: '', model: '', message: '' };
    if (progressHideTimer) { clearTimeout(progressHideTimer); progressHideTimer = null; }

    // ZIP: clear the picker, file card and progress bar.
    $('#zipFile').value = '';
    $('#zipInfo').hidden = true;
    $('#zipName').textContent = '—';
    $('#zipMeta').textContent = '—';
    $('#zipProgress').hidden = true;
    $('#zipBar').style.width = '0%';

    // Bulk job description only (the single check has its own box and reset).
    $('#bulkJd').value = '';
    saveLS(LS.jd, '');

    // Lists, summary and counts.
    render();
    updateMailState();
    paintAiUi();
    $('#bulkHint').textContent = 'Add the job description and a ZIP of resumes.';
    checkAiStatus(true);
  }

  function checkSmtp() {
    if (!state.smtp.checked) {
      fetch(API + '/api/status', { method: 'GET' })
        .then(function (r) { return r.json(); })
        .then(function (j) {
          state.smtp = {
            configured: !!j.configured,
            checked: true,
            message: j.message || '',
            from: j.from || '',
            mode: j.mode || '',
            dryRun: !!j.dryRun
          };
        })
        .catch(function () {
          state.smtp = {
            configured: false,
            checked: true,
            message: IS_LOCAL ? 'Local mail server not running. Run start-email-server.bat.' : 'Email service not reachable. Check the deployment.',
            mode: ''
          };
        })
        .then(paintSmtp);
    } else paintSmtp();
  }

  function paintSmtp() {
    var el = $('#smtpStatus');
    if (!el) return;
    if (state.smtp.configured) {
      el.innerHTML = '<span style="color:var(--ok);font-weight:600">Email ready</span>'
        + (state.smtp.from ? ' — sender: ' + esc(state.smtp.from) : '')
        + (state.smtp.dryRun ? ' <span style="color:var(--warn)">(DRY RUN — no mail leaves)</span>' : '') + '.';
    } else {
      el.innerHTML = '';
    }
    updateMailState();
  }

  function buildEmlZip() {
    var q = buildQueue().filter(function (m) { return isEmail(m.to); });
    if (!q.length) { alert('No AI-analyzed candidate has a valid email address, so there is nothing to build.'); return; }
    var files = {};
    var csv = [CSV_HEADERS.concat(['subject']).map(function (h) { return '"' + h + '"'; }).join(',')];
    var used = {};
    q.forEach(function (m) {
      var dir = m.decision === 'select' ? 'selected' : 'rejected';
      var stem = safeFile(m.candidate.name);
      if (used[dir + '/' + stem]) stem += '-' + (++used[dir + '/' + stem]);
      else used[dir + '/' + stem] = 1;
      files[dir + '/' + stem + '.eml'] = fflate.strToU8(buildEml(m.to, m.subject, m.body));
      csv.push(csvLine(csvCells(m.candidate).concat([m.subject])));
    });
    files['queue.csv'] = fflate.strToU8(csv.join('\r\n'));
    files['READ-ME.txt'] = fflate.strToU8(
      'AI resume screening — outcome email drafts\r\n\r\n'
      + 'Each .eml file is a complete email draft (To, Subject, Body already filled).\r\n'
      + 'On Windows, double-click a file to open it in Outlook / Mail, then press Send.\r\n'
      + 'In Gmail, drag the .eml file into the browser window in the Drafts tab.\r\n\r\n'
      + q.length + ' draft(s): ' + q.filter(function (m) { return m.decision === 'select'; }).length + ' selected, '
      + q.filter(function (m) { return m.decision === 'reject'; }).length + ' rejected.\r\n'
      + 'queue.csv includes the complete AI fields for every drafted candidate.\r\n'
    );
    downloadZip('outcome-emails-' + new Date().toISOString().slice(0, 10) + '.zip', files);
  }

  function sendViaSmtp() {
    var q = buildQueue().filter(function (m) { return isEmail(m.to); });
    if (!q.length) return;

    var analyzed = state.candidates.filter(aiDone);
    var missing = analyzed.filter(function (c) { return !isEmail(c.email); });
    var pending = state.candidates.filter(function (c) { return !aiDone(c); });
    var lines = [
      '<h3>Send ' + q.length + ' email(s)?</h3>',
      '<p class="muted small" style="margin:6px 0 14px">This sends real email through ' + esc(state.smtp.mode || 'the configured service') + '. Read the check list first.</p>',
      '<div class="issues">'
    ];
    lines.push('<div class="issue good"><span class="dot"></span><div><h5>' + q.length + ' ready to send</h5><p>'
      + q.filter(function (m) { return m.decision === 'select'; }).length + ' selected · '
      + q.filter(function (m) { return m.decision === 'reject'; }).length + ' rejected</p></div></div>');
    if (pending.length) {
      lines.push('<div class="issue med"><span class="dot"></span><div><h5>' + pending.length + ' candidate(s) are still pending</h5><p>'
        + 'Only AI-analyzed candidates are included; pending resumes are not emailed.</p></div></div>');
    }
    if (missing.length) {
      lines.push('<div class="issue med"><span class="dot"></span><div><h5>' + missing.length + ' analyzed candidate(s) have no valid email</h5><p>'
        + esc(missing.slice(0, 8).map(function (c) { return c.name; }).join(', ')) + (missing.length > 8 ? '…' : '') + ' — they will be skipped.</p></div></div>');
    }
    var dupes = {};
    var dupCount = 0;
    q.forEach(function (m) { if (dupes[m.to.toLowerCase()]) dupCount++; dupes[m.to.toLowerCase()] = 1; });
    if (dupCount) lines.push('<div class="issue high"><span class="dot"></span><div><h5>Duplicate addresses</h5><p>' + dupCount + ' email(s) go to an address used more than once.</p></div></div>');

    var noSubj = q.filter(function (m) { return !m.subject.trim(); }).length;
    var noBody = q.filter(function (m) { return m.body.trim().length < 20; }).length;
    if (noSubj || noBody) lines.push('<div class="issue high"><span class="dot"></span><div><h5>Templates look incomplete</h5><p>' + noSubj + ' empty subject(s), ' + noBody + ' very short body/bodies. Check "Edit email templates".</p></div></div>');

    var unresolved = q.filter(function (m) { return /\{\{/.test(m.subject + m.body); }).length;
    if (unresolved) lines.push('<div class="issue high"><span class="dot"></span><div><h5>Unfilled placeholders</h5><p>' + unresolved + ' message(s) still contain {{…}} — they will be sent literally.</p></div></div>');

    if (!missing.length && !pending.length && !dupCount && !noSubj && !noBody && !unresolved) {
      lines.push('<div class="issue good"><span class="dot"></span><div><h5>Check list clean</h5><p>Every recipient has an address, subject and body.</p></div></div>');
    }
    lines.push('</div>');
    lines.push('<div class="block" style="margin-top:14px"><h4>First message preview</h4><div class="parse-preview" style="max-height:170px">To: '
      + esc(q[0].to) + '\nSubject: ' + esc(q[0].subject) + '\n\n' + esc(q[0].body) + '</div></div>');
    lines.push('<div style="display:flex;gap:8px;justify-content:flex-end;margin-top:16px">'
      + '<button class="ghost" type="button" data-close="1">Cancel</button>'
      + '<button class="primary" style="width:auto;margin:0" type="button" id="confirmSend">Send ' + q.length + ' email(s)</button></div>');

    var modal = openModal(lines.join(''));
    modal.querySelector('#confirmSend').addEventListener('click', function () {
      closeModal();
      doSend(q);
    });
  }

  function doSend(q) {
    state.sending = true;
    updateMailState();
    openModal('<h3>Sending…</h3><div class="progress" style="margin-top:14px"><div class="progress-bar" id="sendBar" style="width:2%"></div></div>'
      + '<p class="muted small" id="sendLog" style="margin-top:10px">' + (IS_LOCAL ? 'Contacting the local mail server…' : 'Contacting the email service…') + '</p>');

    fetch(API + '/api/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: q.map(function (m) { return { to: m.to, subject: m.subject, body: m.body }; })
      })
    }).then(function (r) { return r.json().then(function (j) { return { ok: r.ok, body: j }; }); })
      .then(function (res) {
        var sent = res.body && res.body.sent !== undefined ? res.body.sent : 0;
        var failed = res.body && res.body.failed !== undefined ? res.body.failed : 0;
        var log = (res.body && res.body.log) || [];
        var bar = document.getElementById('sendBar');
        if (bar) bar.style.width = '100%';
        var html = '<h3>' + (failed ? 'Finished with ' + failed + ' failure(s)' : 'All sent') + '</h3>'
          + '<p class="muted small" style="margin:6px 0 12px">' + sent + ' delivered · ' + failed + ' failed</p>'
          + '<div class="issues">'
          + (log.length ? log.slice(0, 60).map(function (l) {
            return '<div class="issue ' + (l.ok ? 'good' : 'high') + '"><span class="dot"></span><div><h5>' + esc(l.to) + '</h5><p>' + esc(l.ok ? 'Sent' : (l.error || 'Failed')) + '</p></div></div>';
          }).join('') : '<div class="issue low"><span class="dot"></span><div><h5>No log returned</h5><p>The server replied without details.</p></div></div>')
          + '</div>'
          + '<div style="display:flex;justify-content:flex-end;margin-top:14px"><button class="ghost" type="button" data-close="1">Close</button></div>';
        openModal(html);
      })
      .catch(function (err) {
        openModal('<h3>Could not reach the mail server</h3><p class="muted small" style="margin:8px 0 12px">'
          + esc(err.message || String(err)) + '</p><p class="note">'
          + (IS_LOCAL
            ? 'Run <b>start-email-server.bat</b> and add your SMTP details to <b>.env</b>. Or use “Build .eml files” — it works with no setup at all.'
            : 'Check the email service configuration (for example the Brevo API key and verified sender) and redeploy. Or use “Build .eml files” — it needs no mail server.')
          + '</p>'
          + '<div style="display:flex;justify-content:flex-end;margin-top:14px"><button class="ghost" type="button" data-close="1">Close</button></div>');
      })
      .then(function () {
        state.sending = false;
        updateMailState();
      });
  }

  function exportCsv() {
    var rows = [CSV_HEADERS.map(function (h) { return '"' + h + '"'; }).join(',')];
    var parts = partitionCandidates();
    parts.sel.concat(parts.rej, parts.pend).forEach(function (c) {
      rows.push(csvLine(csvCells(c)));
    });
    downloadBlob('ai-screening-' + new Date().toISOString().slice(0, 10) + '.csv',
      new Blob(['\ufeff' + rows.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
  }

  /* ------------------------------------------------------------------
     wiring
     ------------------------------------------------------------------ */

  var elZipDrop = $('#zipDrop'), elZipInput = $('#zipFile');

  elZipDrop.addEventListener('click', function () { elZipInput.click(); });
  elZipDrop.addEventListener('keydown', function (e) {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); elZipInput.click(); }
  });
  elZipInput.addEventListener('change', function () {
    if (elZipInput.files && elZipInput.files[0]) acceptZip(elZipInput.files[0]);
  });
  ['dragenter', 'dragover'].forEach(function (ev) {
    elZipDrop.addEventListener(ev, function (e) { e.preventDefault(); elZipDrop.classList.add('dragover'); });
  });
  ['dragleave', 'drop'].forEach(function (ev) {
    elZipDrop.addEventListener(ev, function (e) { e.preventDefault(); elZipDrop.classList.remove('dragover'); });
  });
  elZipDrop.addEventListener('drop', function (e) {
    e.stopPropagation();
    var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (f && /\.zip$/i.test(f.name)) acceptZip(f);
    else if (f) $('#bulkHint').textContent = 'That is not a ZIP. Compress the resume folder into a single .zip first.';
  });

  function acceptZip(file) {
    cancelAiBatch();
    state.zipFile = file;
    state.screened = false;
    state.screenedJd = '';
    state.candidates = [];
    state.skippedUnsupported = 0;
    state.extracting = false;
    if (progressHideTimer) { clearTimeout(progressHideTimer); progressHideTimer = null; }
    $('#zipInfo').hidden = false;
    $('#zipName').textContent = file.name;
    $('#zipMeta').textContent = (file.size / 1024).toFixed(0) + ' KB · ready';
    $('#zipProgress').hidden = true;
    $('#zipBar').style.width = '0%';
    render();
    updateMailState();
    paintAiUi();
    showIdleHint();
  }

  $('#btnClearZip').addEventListener('click', function () {
    cancelAiBatch();
    state.zipFile = null;
    state.candidates = [];
    state.screened = false;
    state.screenedJd = '';
    state.skippedUnsupported = 0;
    state.extracting = false;
    elZipInput.value = '';
    $('#zipInfo').hidden = true;
    $('#zipName').textContent = '—';
    $('#zipMeta').textContent = '—';
    $('#zipProgress').hidden = true;
    $('#zipBar').style.width = '0%';
    render();
    updateMailState();
    paintAiUi();
    showIdleHint();
  });

  $('#btnScreen').addEventListener('click', function () {
    if (state.zipFile) screenZip(state.zipFile);
  });

  $('#btnStopAi').addEventListener('click', function () {
    if (!aiBatchRunning()) return;
    cancelAiBatch('AI analysis stopped before this resume was analyzed.');
    render();
    updateMailState();
    paintAiUi();
    setProgress(1, 'AI analysis stopped');
    hideProgressLater(1200);
    var n = retryableAiCount();
    $('#bulkHint').textContent = 'AI analysis stopped — unfinished resumes stay in Pending. Click “Screen all resumes”'
      + (n > 0 ? ' or Retry failed AI (' + n + ')' : '') + ' to try again.';
  });

  $('#btnRetryAi').addEventListener('click', function () {
    retryFailedAi();
  });

  $('#bulkJd').addEventListener('input', function () {
    saveLS(LS.jd, this.value);
    var valid = jdIsValid();
    if (!state.screened) {
      paintAiUi();
      showIdleHint();
      return;
    }
    if (aiBatchRunning()) {
      cancelAiBatch('AI analysis stopped because the job description changed.');
      render();
      updateMailState();
      paintAiUi();
      if (progressHideTimer) { clearTimeout(progressHideTimer); progressHideTimer = null; }
      var prog = $('#zipProgress'); if (prog) prog.hidden = true;
      $('#bulkHint').textContent = valid
        ? 'AI analysis stopped because the job description changed — click “Screen all resumes” to analyze everything again.'
        : idleHint();
    } else {
      paintAiUi();
      $('#bulkHint').textContent = valid
        ? 'Job description changed — click “Screen all resumes” to analyze everything again.'
        : idleHint();
    }
  });

  $('#btnTemplates').addEventListener('click', openTemplates);
  $('#btnGenEmails').addEventListener('click', buildEmlZip);
  $('#btnSendSmtp').addEventListener('click', sendViaSmtp);
  $('#btnExportCsv').addEventListener('click', exportCsv);

  // card actions + lane drop
  Array.prototype.forEach.call(document.querySelectorAll('.lane-body'), function (lane) {
    lane.addEventListener('click', function (e) {
      var btn = e.target.closest('button[data-act]');
      if (!btn) return;
      var card = btn.closest('.card');
      if (!card) return;
      var c = findCandidate(card.getAttribute('data-id'));
      if (!c) return;
      var act = btn.getAttribute('data-act');
      if (act === 'move') {
        var d = decisionOf(c);
        if (d) move(c, d === 'select' ? 'reject' : 'select');
      } else if (act === 'details') {
        openDetails(c);
      } else if (act === 'schedule' && aiDone(c) && decisionOf(c) === 'select') {
        openScheduleInterview(c, { role: meta().role || defaultRole() });
      } else if (act === 'mail' && aiDone(c)) {
        openMailPreview(c);
      }
    });

    lane.addEventListener('dragover', function (e) {
      var target = lane.getAttribute('data-lane');
      if (target !== 'select' && target !== 'reject') return;
      e.preventDefault();
      lane.style.background = 'var(--brand-soft)';
    });
    lane.addEventListener('dragleave', function () { lane.style.background = ''; });
    lane.addEventListener('drop', function (e) {
      e.preventDefault();
      e.stopPropagation();
      lane.style.background = '';
      var target = lane.getAttribute('data-lane');
      if (target !== 'select' && target !== 'reject') return;
      var id = e.dataTransfer.getData('text/plain');
      var c = findCandidate(id);
      if (c) move(c, target);
    });
  });

  document.addEventListener('dragstart', function (e) {
    var card = e.target.closest && e.target.closest('.card');
    if (!card || !card.getAttribute('data-id')) return;
    var c = findCandidate(card.getAttribute('data-id'));
    if (!c || !aiDone(c)) { e.preventDefault(); return; }
    e.dataTransfer.setData('text/plain', card.getAttribute('data-id'));
    e.dataTransfer.effectAllowed = 'move';
  });

  // restore saved inputs
  (function boot() {
    var jd = loadLS(LS.jd, '');
    if (jd) $('#bulkJd').value = jd;
    render();
    updateMailState();
    paintAiUi();
    showIdleHint();
    checkAiStatus(false);
  })();

  /* Send one outcome email from the single-check view.
     Uses the same saved templates + /api/send as bulk mode. */
  function sendSingle(decision, to, name, jdText, ai) {
    if (decision !== 'select' && decision !== 'reject') {
      return Promise.reject(new Error('Choose Selected or Rejected first.'));
    }
    if (!isEmail(to)) return Promise.reject(new Error('No valid email address was found in the resume.'));
    var capturedJd = jdText || $('#bulkJd').value || '';
    var oldJd = $('#bulkJd').value;
    $('#bulkJd').value = capturedJd;
    var candidate = { name: name || 'Candidate', email: to };
    if (ai && ai.review && typeof ai.review.score === 'number' && isFinite(ai.review.score)) {
      candidate.ai = { status: 'done', score: ai.review.score, decision: decision };
    }
    var msg = mailFor(candidate, decision);
    $('#bulkJd').value = oldJd;

    return fetch(API + '/api/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [{ to: msg.to, subject: msg.subject, body: msg.body }] })
    }).then(function (r) {
      return r.json().then(function (j) { return { ok: r.ok, body: j }; });
    }).then(function (res) {
      var log = (res.body && res.body.log) || [];
      var entry = log[0] || {};
      var html = '<h3>' + (entry.ok ? 'Email sent' : 'Email could not be sent') + '</h3>'
        + '<p class="muted small" style="margin:6px 0 12px">To: ' + esc(to) + '</p>'
        + '<div class="issue ' + (entry.ok ? 'good' : 'high') + '"><span class="dot"></span><div>'
        + '<h5>' + esc(entry.ok ? 'Accepted by ' + (res.body.mode || 'the email service') : (entry.error || res.body.error || 'Failed')) + '</h5>'
        + '<p>' + (entry.ok
          ? 'Delivered status can be checked in your Brevo logs (Transactional → Logs).'
          : 'Check the email service configuration (API key, verified sender and DRY_RUN) in your deployment environment.') + '</p></div></div>'
        + '<div class="block" style="margin-top:14px"><h4>Message preview</h4><div class="parse-preview" style="max-height:200px">Subject: '
        + esc(msg.subject) + '\n\n' + esc(msg.body) + '</div></div>'
        + '<div style="display:flex;justify-content:flex-end;margin-top:14px"><button class="ghost" type="button" data-close="1">Close</button></div>';
      openModal(html);
      return res;
    });
  }

  global.ATS_BULK = {
    reset: function () { resetBulk(); },
    sendSingle: sendSingle,
    openScheduleInterview: openScheduleInterview,
    getSelectedCandidates: listSelectedCandidates,
    getMeetingStatus: function () { return state.meeting; },
    getDatabaseStatus: function () { return state.database; },
    refresh: render,
    onShow: function () {
      // Re-poll the mail server every time we enter the bulk view so that
      // starting start-email-server.bat while the page is open takes effect.
      state.smtp.checked = false;
      checkSmtp();
      checkAiStatus(true);
      paintAiUi();
      if (!state.screened) showIdleHint();
    }
  };

})(typeof window !== 'undefined' ? window : globalThis);
