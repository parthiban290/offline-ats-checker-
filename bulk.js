/* =====================================================================
   Bulk screening: ZIP in -> select / reject lanes -> emails out.
   Uses the scoring engine exposed as window.ATS_ENGINE by app.js.
   ===================================================================== */
(function (global) {
  'use strict';

  // On Vercel / any hosted URL, call same-origin serverless functions at /api/*.
  // On file:// (local double-click), fall back to the local server.js bridge.
  var IS_LOCAL = !global.location || global.location.protocol === 'file:';
  var API = IS_LOCAL ? 'http://127.0.0.1:8787' : '';

  if (typeof document === 'undefined') return;

  var E = global.ATS_ENGINE;
  var fflate = global.fflate;
  var $ = function (s) { return document.querySelector(s); };

  var LS = {
    jd: 'ats.bulk.jd',
    threshold: 'ats.bulk.threshold',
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
    smtp: { configured: false, checked: false, message: '' },
    ai: { configured: false, checked: false, provider: '', label: '', model: '', message: '' },
    statusPromise: null,
    aiBatch: null,
    aiBatchSeq: 0,
    sending: false
  };

  var AI_CONCURRENCY = 3;
  var AI_REQUEST_TIMEOUT_MS = 65000;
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
     screening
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
    if (aiHasScore(c)) return Math.max(0, Math.min(100, Math.round(c.ai.score)));
    return (c && typeof c.score === 'number' && isFinite(c.score)) ? c.score : 0;
  }

  function displayGrade(c) {
    var s = displayScore(c);
    return s >= 90 ? 'A' : s >= 80 ? 'B+' : s >= 70 ? 'B' : s >= 60 ? 'C' : s >= 45 ? 'D' : 'F';
  }

  function decisionFor(c, cutOff) {
    if (aiDone(c) && (c.ai.decision === 'select' || c.ai.decision === 'reject')) return c.ai.decision;
    return displayScore(c) >= cutOff ? 'select' : 'reject';
  }

  function sortCandidates() {
    state.candidates.sort(function (a, b) {
      return (displayScore(b) - displayScore(a)) || (b.score - a.score) || String(a.name).localeCompare(String(b.name));
    });
  }

  function failedAiCount() {
    return state.candidates.filter(function (c) { return c.ai && c.ai.status === 'error'; }).length;
  }

  function findCandidate(id) {
    for (var i = 0; i < state.candidates.length; i++) {
      if (state.candidates[i].id === id) return state.candidates[i];
    }
    return null;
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
    var jd = $('#bulkJd').value;
    if ((jd.match(/\S+/g) || []).length < 12) {
      $('#bulkHint').textContent = 'Paste the job description first — every resume is scored against it.';
      return;
    }
    if (!fflate) { $('#bulkHint').textContent = 'fflate.js is missing from vendor/ — cannot read ZIP files.'; return; }

    cancelAiBatch();
    state.screened = false;
    state.screenedJd = '';
    state.candidates = [];
    paintAiUi();
    setProgress(0.02, 'Opening ' + file.name + '…');
    $('#btnScreen').disabled = true;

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
        var path = supported[i];
        var name = baseName(path);
        setProgress(0.05 + (i / supported.length) * 0.9, 'Reading ' + (i + 1) + ' of ' + supported.length + ' — ' + name);
        var f = new File([entries[path]], name, { type: /\.pdf$/i.test(name) ? 'application/pdf' : 'application/octet-stream' });
        return E.extractFile(f)
          .then(function (res) {
            var rep = E.analyze(jd, res.text, res.meta);
            results.push({
              id: 'c' + i,
              fileName: name,
              name: guessName(res.text, name),
              email: guessEmail(res.text),
              score: rep.total,
              grade: rep.grade,
              rep: rep,
              decision: null,
              locked: false,
              error: null,
              words: rep.stats.words,
              ai: null
            });
          })
          .catch(function (err) {
            results.push({
              id: 'c' + i,
              fileName: name,
              name: guessName('', name),
              email: '',
              score: 0,
              grade: 'F',
              rep: null,
              decision: null,
              locked: false,
              error: (err && err.message) ? err.message : 'Unreadable file',
              words: 0,
              ai: null
            });
          })
          .then(function () { i++; return next(); });
      }

      return next().then(function () {
        state.candidates = results;
        sortCandidates();
        state.screened = true;
        state.screenedJd = jd;
        state.zipFile = file;
        applyThreshold(true);
        $('#bulkHint').textContent = results.length + ' resume(s) screened' + (skipped.length ? ' · skipped ' + skipped.length + ' unsupported file(s)' : '') + '.';
        setProgress(1, 'Done — ' + results.length + ' resume(s)');
        hideProgressLater(900);
        render();
        updateMailState();
        // Provider AI owns the hint/progress UI when configured.
        startBulkAi(jd);
      });
    }).catch(function (err) {
      state.screened = false;
      state.screenedJd = '';
      state.candidates = [];
      render();
      updateMailState();
      setProgress(0, '');
      if (progressHideTimer) { clearTimeout(progressHideTimer); progressHideTimer = null; }
      $('#zipProgress').hidden = true;
      $('#zipName').textContent = file.name;
      $('#zipMeta').textContent = 'Failed.';
      $('#bulkHint').textContent = err.message || String(err);
    }).then(function () {
      $('#btnScreen').disabled = false;
    });
  }

  /* ------------------------------------------------------------------
     provider AI batch (server-side key via /api/analyze)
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

  function retryableAiCount() {
    return state.candidates.filter(function (c) {
      return c.ai && c.ai.status === 'error' && c.ai.code !== 'RESUME_LIMIT';
    }).length;
  }

  function paintAiUi() {
    var stop = $('#btnStopAi'), retry = $('#btnRetryAi');
    var running = aiBatchRunning();
    if (stop) stop.hidden = !running;
    var n = retryableAiCount();
    var sameJd = !!(state.screened && state.screenedJd === $('#bulkJd').value);
    if (retry) {
      retry.hidden = !(state.screened && !running && sameJd && n > 0);
      retry.textContent = n > 0 ? 'Retry failed AI (' + n + ')' : 'Retry failed AI';
    }
    var actions = stop ? stop.parentNode : null;
    if (actions && actions.classList && actions.classList.contains('bulk-ai-actions')) {
      actions.hidden = !!stop.hidden && !!(!retry || retry.hidden);
    }
  }

  function checkAiStatus(force) {
    if (!aiFeatureEnabled()) return Promise.resolve(state.ai);
    if (force || !state.statusPromise) {
      var p = fetch(API + '/api/status', { method: 'GET', cache: 'no-store' })
        .then(function (r) {
          return r.json().catch(function () { return null; }).then(function (j) { return { ok: r.ok, body: j }; });
        })
        .then(function (res) {
          var ai = res.body && res.body.ai;
          if (!res.ok || !ai || typeof ai !== 'object') throw new Error('AI status missing');
          return {
            checked: true,
            configured: !!ai.configured,
            provider: ai.provider || '',
            label: ai.label || '',
            model: ai.model || '',
            message: ai.message || ''
          };
        })
        .catch(function () {
          return {
            checked: true,
            configured: false,
            provider: '',
            label: '',
            model: '',
            message: 'Could not check AI configuration. Bulk screening uses local ATS scores.'
          };
        })
        .then(function (ai) {
          if (state.statusPromise === p) {
            state.ai = ai;
            paintAiUi();
          }
          return ai;
        });
      state.statusPromise = p;
    }
    return state.statusPromise;
  }

  function abortAiControllers(batch) {
    var controllers = (batch && batch.controllers) || {};
    Object.keys(controllers).forEach(function (id) {
      try { controllers[id].abort(); } catch (e) {}
    });
    if (batch) batch.controllers = {};
  }

  // Invalidates any in-flight screening/retry and sends pending candidates back
  // to their local ATS scores. Completed AI results are kept.
  function cancelAiBatch() {
    state.aiBatchSeq++;
    var batch = state.aiBatch;
    state.aiBatch = null;
    if (batch) {
      batch.running = false;
      abortAiControllers(batch);
    }
    state.candidates.forEach(function (c) {
      if (c.ai && c.ai.status === 'pending') c.ai = null;
    });
    paintAiUi();
  }

  // Local JD precheck mirrors api/analyze.js. Returns true when AI has taken
  // ownership of the hint/progress UI, so the quick local pass can stand down.
  function startBulkAi(jd) {
    if (!aiFeatureEnabled()) { paintAiUi(); return false; }
    var usable = state.candidates.filter(function (c) { return c.rep && !c.error && c.rep.text; });
    if (!usable.length) { paintAiUi(); return false; }

    var jdText = String(jd || '').trim();
    if (jdText.length < 20 || jdText.length > 12000) {
      paintAiUi();
      $('#bulkHint').textContent = 'AI skipped: job description must be 20–12,000 characters. Showing local ATS scores.';
      return true;
    }
    if (!usable.some(function (c) { return !c.ai; })) { paintAiUi(); return true; }

    var runId = ++state.aiBatchSeq;
    var batch = {
      id: runId,
      jd: jd,
      started: true,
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
      fatal: null
    };
    state.aiBatch = batch;
    paintAiUi();
    $('#bulkHint').textContent = 'Checking AI configuration…';

    checkAiStatus(false).then(function (ai) {
      if (runId !== state.aiBatchSeq || state.aiBatch !== batch || !batch.running) return;
      if (!ai || !ai.configured) {
        state.aiBatch = null;
        paintAiUi();
        $('#bulkHint').textContent = 'AI analysis is not configured — showing local ATS scores.';
        return;
      }

      var queue = [];
      usable.forEach(function (c) {
        if (c.ai) return;
        var text = String(c.rep.text || '');
        if (text.length < 40 || text.length > 16000) {
          c.ai = {
            status: 'error',
            code: 'RESUME_LIMIT',
            error: 'Resume text is ' + text.length + ' characters; AI analysis needs 40–16,000 characters. Local ATS score is shown.',
            score: null,
            decision: ''
          };
        } else {
          c.ai = { status: 'pending', score: null, decision: '' };
          queue.push(c);
        }
      });

      batch.queue = queue;
      batch.total = queue.length;
      batch.cursor = 0;
      batch.phase = 'run';
      if (!queue.length) {
        state.aiBatch = null;
        sortCandidates();
        applyThreshold(false);
        render();
        updateMailState();
        paintAiUi();
        $('#bulkHint').textContent = 'AI skipped: every readable resume is outside the 40–16,000 character AI limit. Showing local ATS scores.';
        return;
      }

      sortCandidates();
      applyThreshold(false);
      render();
      updateMailState();
      paintAiUi();
      setProgress(0, 'AI analyzing ' + queue.length + ' resume(s)…');
      pumpAiBatch(batch);
    });
    return true;
  }

  function retryFailedAi() {
    if (!state.screened || aiBatchRunning() || !aiFeatureEnabled()) return;
    if (!retryableAiCount()) return;
    state.candidates.forEach(function (c) {
      if (c.ai && c.ai.status === 'error' && c.ai.code !== 'RESUME_LIMIT') c.ai = null;
    });
    sortCandidates();
    applyThreshold(false);
    render();
    updateMailState();
    if (!startBulkAi(state.screenedJd)) paintAiUi();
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
    c.ai = { status: 'pending', score: null, decision: '' };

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
      var redacted = global.ATS_PRIVACY.redactBundle(batch.jd, c.rep.text);
      payload = {
        jobDescription: redacted.jobDescription,
        resumeText: redacted.resumeText,
        consent: true
      };
    } catch (e) {
      c.ai = { status: 'error', code: 'CLIENT_ERROR', error: (e && e.message) || 'Could not prepare a redacted request.' };
      batch.fail++;
      batch.finished++;
      batch.active = Math.max(0, batch.active - 1);
      delete batch.controllers[c.id];
      clearTimeout(timeoutId);
      render();
      updateMailState();
      paintAiUi();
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
          var bad = new Error('AI analysis returned an unexpected response.');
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
      c.ai = {
        status: 'done',
        score: score,
        decision: decision,
        review: review,
        model: data.model || '',
        routedVia: data.routedVia || ''
      };
      batch.ok++;
      sortCandidates();
      applyThreshold(false);
      render();
      updateMailState();
      paintAiUi();
      setProgress((batch.finished + 1) / batch.total, 'AI analysis ' + (batch.finished + 1) + ' of ' + batch.total + ' done');
    }).catch(function (err) {
      if (!isCurrent()) return;
      var code = timedOut ? 'AI_TIMEOUT'
        : ((err && err.code) || (err && err.name === 'AbortError' ? 'AI_ABORTED' : 'AI_ERROR'));
      var message = timedOut
        ? 'AI analysis timed out after ' + Math.round(AI_REQUEST_TIMEOUT_MS / 1000) + ' seconds.'
        : ((err && err.message) || 'AI analysis failed.');
      c.ai = { status: 'error', code: code, error: message };

      if (AI_FATAL_CODES[code]) {
        // Auth/config/rate-limit problems will affect every remaining request.
        batch.fatal = { code: code, message: message };
        batch.fail++;
        state.candidates.forEach(function (other) {
          if (other !== c && other.ai && other.ai.status === 'pending') {
            other.ai = { status: 'error', code: code, error: message + ' Local ATS score is shown.' };
          }
        });
        abortAiControllers(batch);
        batch.running = false;
        batch.active = 0;
        finishAiBatch(batch);
        return;
      }

      batch.fail++;
      render();
      updateMailState();
      paintAiUi();
      setProgress((batch.finished + 1) / batch.total, 'AI analysis ' + (batch.finished + 1) + ' of ' + batch.total + ' done');
    }).then(settle, settle);
  }

  function finishAiBatch(batch) {
    batch.running = false;
    batch.controllers = {};
    sortCandidates();
    applyThreshold(false);
    render();
    updateMailState();
    paintAiUi();

    var skipped = state.candidates.filter(function (c) { return c.ai && c.ai.code === 'RESUME_LIMIT'; }).length;
    var retryable = retryableAiCount();
    var hint;
    if (batch.fatal) {
      setProgress(1, 'AI stopped — local scores shown');
      hint = 'AI stopped: ' + batch.fatal.message
        + (batch.ok ? ' ' + batch.ok + ' of ' + batch.total + ' resume(s) scored before stopping.' : '')
        + ' Local ATS scores are shown where AI failed.';
    } else {
      setProgress(1, 'AI analysis complete');
      hint = 'AI analysis finished for ' + batch.ok + ' of ' + batch.total + ' resume(s)'
        + (retryable ? ' · ' + retryable + ' failed — use Retry failed AI' : '')
        + (skipped ? ' · ' + skipped + ' skipped by length' : '') + '.';
    }
    $('#bulkHint').textContent = hint;
    hideProgressLater(1400);
  }

  /* ------------------------------------------------------------------
     decision + rendering
     ------------------------------------------------------------------ */

  function threshold() { return parseInt($('#threshold').value, 10) || 60; }

  function applyThreshold(force) {
    var t = threshold();
    state.candidates.forEach(function (c) {
      if (c.locked && !force) return;
      c.decision = decisionFor(c, t);
      if (force) c.locked = false;
    });
    updateCounts();
  }

  function move(c, decision) {
    c.decision = decision;
    c.locked = true;
    render();
    updateMailState();
  }

  function updateCounts() {
    var sel = state.candidates.filter(function (c) { return c.decision === 'select'; }).length;
    var rej = state.candidates.filter(function (c) { return c.decision === 'reject'; }).length;
    $('#countSelect').textContent = sel;
    $('#countReject').textContent = rej;
  }

  function cardHtml(c) {
    var missing = c.rep ? c.rep.keywords.missing.slice(0, 3).map(function (k) { return k.term; }) : [];
    var meta = [];
    if (c.email) meta.push('<span class="addr">' + esc(c.email) + '</span>');
    else meta.push('<span class="mini-chip bad">no email found</span>');
    if (c.rep) meta.push('<span class="mini-chip">' + Math.round(c.rep.keywords.coverage * 100) + '% kw</span>');
    if (c.rep && c.rep.shortlist) {
      var tier = c.rep.shortlist.tier || 'hold';
      meta.push('<span class="mini-chip ' + tier + '">' + esc(c.rep.shortlist.label) + '</span>');
    }
    if (c.ai && c.ai.status === 'done') {
      if (c.ai.decision === 'select' || c.ai.decision === 'reject') {
        meta.push('<span class="mini-chip ai-chip ' + (c.ai.decision === 'select' ? 'ok' : 'bad') + '">AI ' + c.ai.decision + '</span>');
      } else {
        meta.push('<span class="mini-chip ai-chip">AI reviewed</span>');
      }
      if (aiHasScore(c)) meta.push('<span class="mini-chip" title="Local ATS score">local ' + c.score + '</span>');
    } else if (c.ai && c.ai.status === 'pending') {
      meta.push('<span class="mini-chip ai-chip">AI pending</span>');
    } else if (c.ai && c.ai.status === 'error') {
      var aiLabel = c.ai.code === 'RESUME_LIMIT' ? 'AI skipped: length' : 'AI failed';
      meta.push('<span class="mini-chip ai-chip bad" title="' + esc(c.ai.error || '') + '">' + aiLabel + '</span>');
    }
    if (c.error) meta.push('<span class="mini-chip bad">' + esc(c.error) + '</span>');
    if (c.locked) meta.push('<span class="mini-chip">manual</span>');

    var cardScore = displayScore(c);
    var scoreSrc = aiHasScore(c) ? 'AI score' : 'local score';
    return '<div class="card" draggable="true" data-id="' + c.id + '">'
      + '<div class="card-top">'
      + '<div><div class="card-name">' + esc(c.name) + '</div><div class="card-sub">' + esc(c.fileName) + '</div></div>'
      + '<div class="score-wrap' + (aiHasScore(c) ? ' ai' : '') + '">'
      + '<span class="score-src">' + scoreSrc + '</span>'
      + '<span class="score-badge ' + scoreClass(cardScore) + '">' + cardScore + '</span>'
      + '</div>'
      + '</div>'
      + '<div class="card-meta">' + meta.join('') + '</div>'
      + (missing.length ? '<div class="card-meta">' + missing.map(function (m) { return '<span class="mini-chip bad">' + esc(m) + '</span>'; }).join('') + '</div>' : '')
      + '<div class="card-actions">'
      + '<button class="ghost" type="button" data-act="move">' + (c.decision === 'select' ? 'Move to rejected' : 'Move to selected') + '</button>'
      + (c.rep ? '<button class="ghost" type="button" data-act="details">Details</button>' : '')
      + '<button class="ghost" type="button" data-act="mail"' + (c.email ? '' : ' disabled') + '>Email preview</button>'
      + '</div>'
      + '</div>';
  }

  function render() {
    var board = $('#bulkBoard');
    if (!state.screened) {
      board.hidden = true;
      $('#bulkEmpty').hidden = false;
      $('#bulkSummary').hidden = true;
      $('#laneSelect').innerHTML = '<div class="lane-empty">Screen some resumes to get started.</div>';
      $('#laneReject').innerHTML = '<div class="lane-empty">Screen some resumes to get started.</div>';
      $('#countSelect').textContent = '0';
      $('#countReject').textContent = '0';
      paintAiUi();
      return;
    }
    board.hidden = false;
    $('#bulkEmpty').hidden = true;

    var sel = state.candidates.filter(function (c) { return c.decision === 'select'; });
    var rej = state.candidates.filter(function (c) { return c.decision === 'reject'; });

    $('#laneSelect').innerHTML = sel.length ? sel.map(cardHtml).join('') : '<div class="lane-empty">Nobody above the cut-off yet. Drag a card here to overrule.</div>';
    $('#laneReject').innerHTML = rej.length ? rej.map(cardHtml).join('') : '<div class="lane-empty">Nobody rejected yet.</div>';

    updateCounts();

    var avg = state.candidates.length
      ? Math.round(state.candidates.reduce(function (a, c) { return a + displayScore(c); }, 0) / state.candidates.length) : 0;
    var noMail = state.candidates.filter(function (c) { return !isEmail(c.email); }).length;
    var readable = state.candidates.filter(function (c) { return c.rep && !c.error && c.rep.text; }).length;
    var aiScored = state.candidates.filter(aiHasScore).length;
    var aiRelevant = !!(state.aiBatch && state.aiBatch.started) || state.candidates.some(function (c) { return !!c.ai; });
    var sum = $('#bulkSummary');
    sum.hidden = false;
    sum.innerHTML = ''
      + '<div><b>' + state.candidates.length + '</b><span>Resumes</span></div>'
      + '<div><b>' + sel.length + '</b><span>Selected</span></div>'
      + '<div><b>' + rej.length + '</b><span>Rejected</span></div>'
      + '<div><b>' + avg + '</b><span>Avg score</span></div>'
      + (aiRelevant ? '<div><b>' + aiScored + '/' + readable + '</b><span>AI scored</span></div>' : '')
      + '<div><b>' + noMail + '</b><span>No email</span></div>';
    paintAiUi();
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
      score: c ? String(displayScore(c)) : '',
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
    if (!c.ai) return '';
    if (c.ai.status === 'pending') {
      return '<div class="ai-review" data-ai-pending="1" role="status" aria-live="polite">'
        + '<div class="ai-review-head"><div><span class="ai-badge">AI analysis</span><h3>AI analysis in progress…</h3></div><span class="muted tiny">Working…</span></div>'
        + '<p class="ai-review-summary">Waiting for the configured AI provider. The local ATS report below is already complete.</p></div>';
    }
    if (c.ai.status === 'error') {
      return '<div class="ai-review" data-ai-error="1" role="alert">'
        + '<div class="ai-review-head"><div><span class="ai-badge">AI analysis</span><h3>AI analysis not available</h3></div><span class="muted tiny">Not scored</span></div>'
        + '<p class="ai-error">' + esc(c.ai.error || 'AI analysis failed.') + '</p>'
        + '<p class="muted small">The local ATS report below is shown for reference.</p></div>';
    }
    if (E && typeof E.renderAiReview === 'function') {
      return E.renderAiReview({ review: c.ai.review, model: c.ai.model, routedVia: c.ai.routedVia });
    }
    return '';
  }

  function openDetails(c) {
    if (!c.rep) { openModal('<h3>' + esc(c.name) + '</h3><p class="muted">' + esc(c.error || 'No report available.') + '</p>'); return; }
    var aiHtml = candidateAiHtml(c);
    var modal = openModal('<h3>' + esc(c.name) + '</h3><p class="muted small" style="margin-bottom:14px">' + esc(c.fileName) + ' · ' + esc(c.email || 'no email') + '</p>'
      + (aiHtml ? '<div style="margin-bottom:16px">' + aiHtml + '</div>' : '')
      + '<div class="block"><h4>Local ATS analysis <span class="rule"></span></h4><div id="modalReport"></div></div>');
    modal.querySelector('#modalReport').innerHTML = E.renderReport(c.rep, c.fileName);
    var ring = modal.querySelector('.ring-fill');
    if (ring) ring.style.strokeDashoffset = ring.getAttribute('data-target');
    Array.prototype.forEach.call(modal.querySelectorAll('.tab'), function (t) {
      t.addEventListener('click', function () {
        Array.prototype.forEach.call(modal.querySelectorAll('.tab'), function (x) { x.classList.toggle('active', x === t); });
        Array.prototype.forEach.call(modal.querySelectorAll('.tabpane'), function (p) { p.hidden = p.getAttribute('data-pane') !== t.getAttribute('data-tab'); });
      });
    });
  }

  function openMailPreview(c) {
    var dec = c.decision === 'select' ? 'select' : 'reject';
    var msg = mailFor(c, dec);
    var modal = openModal(
      '<h3>Email preview — ' + esc(c.name) + '</h3>'
      + '<p class="muted small" style="margin-bottom:12px">Outcome: <b>' + (dec === 'select' ? 'Selected' : 'Rejected') + '</b> · to ' + esc(msg.to || 'MISSING EMAIL') + '</p>'
      + '<div class="block"><h4>Subject</h4><div class="parse-preview" style="max-height:none">' + esc(msg.subject) + '</div></div>'
      + '<div class="block"><h4>Body</h4><div class="parse-preview" style="max-height:260px">' + esc(msg.body) + '</div></div>'
    );
  }

  function openTemplates() {
    var m = meta();
    var modal = openModal(
      '<h3>Email templates</h3>'
      + '<p class="muted small" style="margin-bottom:14px">First line must be <code>Subject: …</code>. Placeholders: '
      + '<code>{{name}}</code> <code>{{first_name}}</code> <code>{{role}}</code> <code>{{company}}</code> <code>{{sender}}</code> <code>{{score}}</code></p>'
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
     email output
     ------------------------------------------------------------------ */

  function buildQueue() {
    return state.candidates
      .filter(function (c) { return c.decision === 'select' || c.decision === 'reject'; })
      .map(function (c) {
        var dec = c.decision;
        var msg = mailFor(c, dec);
        return { candidate: c, decision: dec, to: msg.to, subject: msg.subject, body: msg.body };
      });
  }

  function updateMailState() {
    var q = state.screened ? buildQueue() : [];
    var usable = q.filter(function (m) { return isEmail(m.to); });
    $('#btnGenEmails').disabled = usable.length === 0;
    $('#btnExportCsv').disabled = !state.screened;
    $('#btnSendSmtp').disabled = usable.length === 0 || !state.smtp.configured || state.sending;
    $('#btnSendSmtp').title = state.smtp.configured
      ? 'Send through ' + (state.smtp.mode || 'the configured email service')
      : 'Email sending is unavailable right now';

    // Tell the user exactly why the send button is still grey.
    var reason = $('#sendReason');
    if (!reason) return;
    var msg = '';
    var cls = 'note';
    if (!state.screened || usable.length === 0) {
      msg = 'Screen resumes first, then this button turns on.';
      cls = 'note';
    } else if (!state.smtp.configured) {
      msg = 'Email sending is unavailable right now.';
      cls = 'note';
    } else {
      msg = 'Ready — click “Send outcome emails”.';
      cls = 'note';
    }
    reason.textContent = msg;
    reason.style.color = cls === 'note' ? 'var(--ink-faint)' : 'var(--warn)';
  }

  function resetBulk() {
    // Stop anything still running from the previous screen.
    cancelAiBatch();
    state.zipFile = null;
    state.candidates = [];
    state.screened = false;
    state.screenedJd = '';
    state.sending = false;
    state.statusPromise = null;
    state.ai = { configured: false, checked: false, provider: '', label: '', model: '', message: '' };
    if (progressHideTimer) { clearTimeout(progressHideTimer); progressHideTimer = null; }

    // ZIP: clear the picker, the file card and the progress bar.
    $('#zipFile').value = '';
    $('#zipInfo').hidden = true;
    $('#zipName').textContent = '—';
    $('#zipMeta').textContent = '—';
    $('#zipProgress').hidden = true;
    $('#zipBar').style.width = '0%';
    $('#btnScreen').disabled = true;

    // Bulk job description only (single check has its own box and reset).
    $('#bulkJd').value = '';
    saveLS(LS.jd, '');

    // Settings back to their defaults.
    $('#threshold').value = '60';
    $('#thVal').textContent = '60';
    saveLS(LS.threshold, '60');
    $('#moveAuto').checked = true;

    // Lists, summary and counts.
    render();
    updateMailState();
    paintAiUi();
    $('#bulkHint').textContent = 'Add the job description and a ZIP of resumes.';
    if (aiFeatureEnabled()) checkAiStatus(false);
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
    if (!q.length) { alert('No candidate has a valid email address, so there is nothing to build.'); return; }
    var files = {};
    var csv = ['decision,file,name,email,score,grade,ai_score,ai_decision,ai_status,subject'];
    var used = {};
    q.forEach(function (m) {
      var dir = m.decision === 'select' ? 'selected' : 'rejected';
      var stem = safeFile(m.candidate.name);
      if (used[dir + '/' + stem]) stem += '-' + (++used[dir + '/' + stem]);
      else used[dir + '/' + stem] = 1;
      var path = dir + '/' + stem + '.eml';
      files[path] = fflate.strToU8(buildEml(m.to, m.subject, m.body));
      var c = m.candidate;
      var row = [
        m.decision, c.fileName, c.name, m.to, displayScore(c), displayGrade(c),
        aiHasScore(c) ? c.ai.score : '',
        aiDone(c) ? (c.ai.decision || '') : '',
        c.ai ? c.ai.status : 'local',
        m.subject
      ];
      csv.push(row.map(function (v) { return '"' + String(v).replace(/"/g, '""') + '"'; }).join(','));
    });
    files['queue.csv'] = fflate.strToU8(csv.join('\r\n'));
    files['READ-ME.txt'] = fflate.strToU8(
      'ATS Resume Checker — email drafts\r\n\r\n'
      + 'Each .eml file is a complete email draft (To, Subject, Body already filled).\r\n'
      + 'On Windows, double-click a file to open it in Outlook / Mail, then press Send.\r\n'
      + 'In Gmail, drag the .eml file into the browser window in the Drafts tab.\r\n\r\n'
      + q.length + ' draft(s): ' + q.filter(function (m) { return m.decision === 'select'; }).length + ' selected, '
      + q.filter(function (m) { return m.decision === 'reject'; }).length + ' rejected.\r\n'
    );
    downloadZip('outcome-emails-' + new Date().toISOString().slice(0, 10) + '.zip', files);
  }

  function sendViaSmtp() {
    var q = buildQueue().filter(function (m) { return isEmail(m.to); });
    if (!q.length) return;

    var missing = state.candidates.filter(function (c) { return !isEmail(c.email); });
    var lines = [
      '<h3>Send ' + q.length + ' email(s)?</h3>',
      '<p class="muted small" style="margin:6px 0 14px">This sends real email through ' + esc(state.smtp.mode || 'the configured service') + '. Read the check list first.</p>',
      '<div class="issues">'
    ];
    lines.push('<div class="issue good"><span class="dot"></span><div><h5>' + q.length + ' ready to send</h5><p>'
      + q.filter(function (m) { return m.decision === 'select'; }).length + ' selected · '
      + q.filter(function (m) { return m.decision === 'reject'; }).length + ' rejected</p></div></div>');
    if (missing.length) {
      lines.push('<div class="issue med"><span class="dot"></span><div><h5>' + missing.length + ' candidate(s) have no valid email</h5><p>'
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

    if (!missing.length && !dupes && !noSubj && !noBody && !unresolved) {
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
    var modal = openModal('<h3>Sending…</h3><div class="progress" style="margin-top:14px"><div class="progress-bar" id="sendBar" style="width:2%"></div></div>'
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
          + esc(err.message || String(err)) + '</p><p class="note">Run <b>start-email-server.bat</b> and add your SMTP details to <b>.env</b>. '
          + 'Or use “Build .eml files” — it works with no setup at all.</p>'
          + '<div style="display:flex;justify-content:flex-end;margin-top:14px"><button class="ghost" type="button" data-close="1">Close</button></div>');
      })
      .then(function () {
        state.sending = false;
        updateMailState();
      });
  }

  function exportCsv() {
    var rows = [['decision', 'recommendation', 'name', 'email', 'score', 'grade', 'ai_status', 'ai_score', 'ai_decision', 'ai_error', 'must_evidence', 'file', 'missing_keywords']];
    state.candidates.forEach(function (c) {
      var sl = c.rep && c.rep.shortlist ? c.rep.shortlist : null;
      rows.push([
        c.decision, sl ? sl.label : '', c.name, c.email, displayScore(c), displayGrade(c),
        c.ai ? c.ai.status : 'local',
        aiHasScore(c) ? c.ai.score : '',
        aiDone(c) ? (c.ai.decision || '') : '',
        c.ai && c.ai.error ? c.ai.error : '',
        sl ? sl.mustHave.matched + '/' + sl.mustHave.total : '', c.fileName,
        c.rep ? c.rep.keywords.missing.map(function (k) { return k.term; }).join(' | ') : ''
      ]);
    });
    var csv = rows.map(function (r) {
      return r.map(function (v) { return '"' + String(v === null || v === undefined ? '' : v).replace(/"/g, '""') + '"'; }).join(',');
    }).join('\r\n');
    downloadBlob('shortlist-' + new Date().toISOString().slice(0, 10) + '.csv', new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8' }));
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
    $('#zipInfo').hidden = false;
    $('#zipName').textContent = file.name;
    $('#zipMeta').textContent = (file.size / 1024).toFixed(0) + ' KB · ready';
    $('#bulkHint').textContent = 'Click “Screen all resumes”.';
    $('#btnScreen').disabled = false;
    $('#zipProgress').hidden = true;
    render();
    updateMailState();
    paintAiUi();
  }

  $('#btnClearZip').addEventListener('click', function () {
    cancelAiBatch();
    state.zipFile = null;
    state.candidates = [];
    state.screened = false;
    state.screenedJd = '';
    elZipInput.value = '';
    $('#zipInfo').hidden = true;
    $('#zipName').textContent = '—';
    $('#zipMeta').textContent = '—';
    $('#zipProgress').hidden = true;
    $('#zipBar').style.width = '0%';
    $('#btnScreen').disabled = true;
    $('#bulkHint').textContent = 'Add the job description and a ZIP of resumes.';
    render();
    updateMailState();
    paintAiUi();
  });

  $('#btnScreen').addEventListener('click', function () {
    if (state.zipFile) screenZip(state.zipFile);
  });

  $('#btnStopAi').addEventListener('click', function () {
    if (!aiBatchRunning()) return;
    cancelAiBatch();
    render();
    updateMailState();
    setProgress(1, 'AI analysis stopped');
    hideProgressLater(1200);
    $('#bulkHint').textContent = 'AI analysis stopped — local ATS scores are shown where AI did not finish.';
  });

  $('#btnRetryAi').addEventListener('click', function () {
    retryFailedAi();
  });

  $('#threshold').addEventListener('input', function () {
    $('#thVal').textContent = this.value;
    saveLS(LS.threshold, this.value);
    if (state.screened && $('#moveAuto').checked) { applyThreshold(false); render(); updateMailState(); }
  });

  $('#bulkJd').addEventListener('input', function () {
    saveLS(LS.jd, this.value);
    if (!state.screened) return;
    if (aiBatchRunning()) {
      cancelAiBatch();
      render();
      updateMailState();
      if (progressHideTimer) { clearTimeout(progressHideTimer); progressHideTimer = null; }
      $('#zipProgress').hidden = true;
      $('#bulkHint').textContent = 'AI analysis stopped because the job description changed — click “Screen all resumes” to re-score everything.';
    } else {
      paintAiUi();
      $('#bulkHint').textContent = 'Job description changed — click “Screen all resumes” to re-score everything.';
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
      var c = state.candidates.filter(function (x) { return x.id === card.getAttribute('data-id'); })[0];
      if (!c) return;
      var act = btn.getAttribute('data-act');
      if (act === 'move') move(c, c.decision === 'select' ? 'reject' : 'select');
      else if (act === 'details') openDetails(c);
      else if (act === 'mail') openMailPreview(c);
    });

    lane.addEventListener('dragover', function (e) { e.preventDefault(); lane.style.background = 'var(--brand-soft)'; });
    lane.addEventListener('dragleave', function () { lane.style.background = ''; });
    lane.addEventListener('drop', function (e) {
      e.preventDefault();
      e.stopPropagation();
      lane.style.background = '';
      var id = e.dataTransfer.getData('text/plain');
      var c = state.candidates.filter(function (x) { return x.id === id; })[0];
      if (c) move(c, lane.getAttribute('data-lane'));
    });
  });

  document.addEventListener('dragstart', function (e) {
    var card = e.target.closest && e.target.closest('.card');
    if (!card || !card.getAttribute('data-id')) return;
    e.dataTransfer.setData('text/plain', card.getAttribute('data-id'));
    e.dataTransfer.effectAllowed = 'move';
  });

  // restore saved inputs
  (function boot() {
    var jd = loadLS(LS.jd, '');
    if (jd) $('#bulkJd').value = jd;
    var t = loadLS(LS.threshold, '60');
    $('#threshold').value = t;
    $('#thVal').textContent = t;

  })();

  /* Send one outcome email from the single-check view.
     Uses the same saved templates + /api/send as bulk mode. */
  function sendSingle(decision, to, name, jdText) {
    if (!isEmail(to)) return Promise.reject(new Error('No valid email address was found in the resume.'));
    var capturedJd = jdText || $('#bulkJd').value || '';
    var oldJd = $('#bulkJd').value;
    $('#bulkJd').value = capturedJd;
    var msg = mailFor({ name: name || 'Candidate', email: to }, decision);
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
          : 'Check the Brevo API key, BREVO_SENDER_EMAIL (verified sender) and DRY_RUN in Vercel Environment Variables.') + '</p></div></div>'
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
    onShow: function () {
      // Re-poll the mail server every time we enter the bulk view so that
      // starting start-email-server.bat while the page is open takes effect.
      state.smtp.checked = false;
      checkSmtp();
      if (aiFeatureEnabled()) checkAiStatus(true);
    }
  };

})(typeof window !== 'undefined' ? window : globalThis);
