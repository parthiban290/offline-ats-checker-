/* =====================================================================
   The Hiring Desk — resume/JD parsing + AI-only screening UI
   Resume text is parsed inside the browser. Clicking "Analyze resume"
   sends a redacted copy of the JD and resume to same-origin /api/analyze.
   No local ATS scoring or local report is produced.
   ===================================================================== */
(function (global) {
  'use strict';

  /* ------------------------------------------------------------------
     1. Extraction — PDF / DOCX / TXT
     ------------------------------------------------------------------ */

  function groupLines(items) {
    var lines = [];
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (!it || typeof it.str !== 'string' || !it.str.trim()) continue;
      var tr = it.transform || [1, 0, 0, 10, 0, 0];
      var x = tr[4], y = tr[5];
      var h = Math.abs(tr[3]) || it.height || 10;
      var line = null;
      for (var k = 0; k < lines.length; k++) {
        if (Math.abs(lines[k].y - y) <= Math.max(2, h * 0.45)) { line = lines[k]; break; }
      }
      if (!line) { line = { y: y, h: h, items: [] }; lines.push(line); }
      line.items.push({ x: x, w: (typeof it.width === 'number' && it.width > 0) ? it.width : (it.str.length * h * 0.5), s: it.str });
    }
    lines.sort(function (a, b) { return b.y - a.y; });
    return lines;
  }

  function lineToText(line) {
    var items = line.items.slice().sort(function (a, b) { return a.x - b.x; });
    var out = '';
    var prevEnd = null;
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (prevEnd !== null && it.x - prevEnd > Math.max(1.5, line.h * 0.22) && out.slice(-1) !== ' ') out += ' ';
      out += it.s;
      prevEnd = it.x + it.w;
    }
    return out.replace(/\s+/g, ' ').trim();
  }

  // Column heuristic: distinct left-edge clusters on the same page with
  // items sitting side by side (overlapping vertical bands). Returns the x
  // coordinate that separates the two columns, or null for a single column.
  function columnSplitX(items) {
    items = items.filter(function (i) { return i && i.str && i.str.trim().length > 0; });
    if (items.length < 20) return null;
    var totalChars = 0, i;
    for (i = 0; i < items.length; i++) totalChars += items[i].str.trim().length;
    if (!totalChars) return null;

    var bins = {}, minX = Infinity, maxX = -Infinity;
    for (i = 0; i < items.length; i++) {
      var x = items[i].transform ? items[i].transform[4] : 0;
      var key = Math.round(x / 12) * 12;
      bins[key] = (bins[key] || 0) + items[i].str.trim().length;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
    }
    var keys = Object.keys(bins).map(Number).sort(function (a, b) { return a - b; });
    var clusters = [], cur = null;
    for (i = 0; i < keys.length; i++) {
      var k2 = keys[i];
      if (cur && k2 - cur.end <= 24) { cur.end = k2; cur.chars += bins[k2]; cur.bins.push(k2); }
      else { cur = { start: k2, end: k2, chars: bins[k2], bins: [k2] }; clusters.push(cur); }
    }
    var big = clusters.filter(function (c) { return c.chars / totalChars >= 0.14; });
    if (big.length < 2) return null;

    var width = Math.max(1, maxX - minX);
    var a = big[0], b = big[1];
    if ((a.start - b.start) > 0) { var t = a; a = b; b = t; }
    var gap = b.start - a.end;
    if (gap < width * 0.12) return null;

    // side-by-side test: vertical bands shared by both clusters
    var bandsA = {}, bandsB = {};
    for (i = 0; i < items.length; i++) {
      var xi = items[i].transform ? items[i].transform[4] : 0;
      var yi = Math.round((items[i].transform ? items[i].transform[5] : 0) / 8);
      if (xi >= a.start - 12 && xi <= a.end + 12) bandsA[yi] = 1;
      else if (xi >= b.start - 12 && xi <= b.end + 12) bandsB[yi] = 1;
    }
    var shared = 0;
    for (var kk in bandsA) if (bandsB[kk]) shared++;
    if (shared < 4) return null;

    return Math.round((a.end + b.start) / 2);
  }

  function detectColumns(pagesItems) {
    for (var p = 0; p < pagesItems.length; p++) {
      if (columnSplitX(pagesItems[p]) !== null) return true;
    }
    return false;
  }

  // Build page text from positioned items. When two columns are detected,
  // emit the whole left column, then the whole right column, so a parser does
  // not interleave the two streams into garbled sentences.
  function itemsToText(items) {
    var splitX = columnSplitX(items);
    if (splitX === null) return groupLines(items).map(lineToText).filter(Boolean).join('\n');
    var left = [], right = [];
    for (var i = 0; i < items.length; i++) {
      var it = items[i];
      if (!it || typeof it.str !== 'string' || !it.str.trim()) continue;
      var x = it.transform ? it.transform[4] : 0;
      (x < splitX ? left : right).push(it);
    }
    var lt = groupLines(left).map(lineToText).filter(Boolean).join('\n');
    var rt = groupLines(right).map(lineToText).filter(Boolean).join('\n');
    return (lt && rt) ? (lt + '\n' + rt) : (lt || rt);
  }

  // Post-process extracted text: normalise glyphs, repair hyphenation that was
  // split across a line break, and funnel decorative bullets into a single
  // "- " marker so text is not split by exotic glyphs.
  function cleanExtractedText(text) {
    var s = String(text || '');
    s = s.replace(/\u00a0/g, ' ')
         .replace(/[\u200B-\u200D\uFEFF]/g, '')
         .replace(/[\u2018\u2019\u2032]/g, "'")
         .replace(/[\u201C\u201D\u2033]/g, '"')
         .replace(/[\u2013\u2014\u2212]/g, '-');
    // "manage-\nment" -> "management" (letter, hyphen, lowercase next line)
    s = s.replace(/([A-Za-z])-[ \t]*\r?\n[ \t]*([a-z])/g, '$1$2');
    // decorative bullets at the start of a line -> "- "
    s = s.replace(/^[ \t]*[\u25AA\u25CF\u25BA\u25C6\u2756\u27A2\u27B6\u27A4\u2739\u273F\u2740\u2741\u2742\u25E6\u25D8\u25D9\u2023\u2043\u2219\u00B7]\s*/gm, '- ');
    s = s.replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n');
    return s.trim();
  }

  // Drop running headers/footers and bare page numbers on multi-page PDFs so
  // they are not treated as resume content.
  function stripPageArtifacts(pageTexts) {
    if (pageTexts.length < 2) return pageTexts;
    var counts = Object.create(null);
    var pageLines = pageTexts.map(function (t) { return t.split('\n'); });
    for (var p = 0; p < pageLines.length; p++) {
      var lines = pageLines[p].map(function (l) { return l.trim(); }).filter(Boolean);
      var cand = lines.slice(0, 2).concat(lines.slice(-2));
      var seen = Object.create(null);
      for (var c = 0; c < cand.length; c++) {
        var key = cand[c];
        if (!key || seen[key]) continue;
        seen[key] = 1;
        counts[key] = (counts[key] || 0) + 1;
      }
    }
    var threshold = Math.ceil(pageTexts.length * 0.6);
    var artifacts = Object.create(null);
    for (var k in counts) {
      if (counts[k] >= threshold && k.length <= 60 && !isHeading(k)) artifacts[k] = 1;
    }
    return pageTexts.map(function (t) {
      var lines = t.split('\n');
      var kept = [];
      for (var i = 0; i < lines.length; i++) {
        var trim = lines[i].trim();
        var edge = i < 2 || i >= lines.length - 2;
        if (edge && /^(page\s*)?\d{1,3}(\s*(of|\/)\s*\d{1,3})?$/i.test(trim)) continue;
        if (artifacts[trim]) continue;
        kept.push(lines[i]);
      }
      return kept.join('\n');
    });
  }

  function extractPdf(arrayBuffer, onProgress) {
    if (!global.pdfjsLib) return Promise.reject(new Error('PDF.js not loaded (vendor/pdf.min.js missing).'));
    var pdfjsLib = global.pdfjsLib;
    // Use the main-thread worker handler that vendor/pdf.worker.min.js registers as
    // globalThis.pdfjsWorker. This avoids fetching/instantiating a Worker, which
    // browsers block on file:// URLs.
    try {
      pdfjsLib.GlobalWorkerOptions.workerSrc = 'vendor/pdf.worker.min.js';
    } catch (e) { /* ignore */ }

    return pdfjsLib.getDocument({
      data: new Uint8Array(arrayBuffer),
      isEvalSupported: false,
      useSystemFonts: true
    }).promise.then(function (pdf) {
      var pageTexts = [], pagesItems = [];
      var chain = Promise.resolve();
      var numPages = pdf.numPages;
      for (var p = 1; p <= numPages; p++) {
        (function (pageNum) {
          chain = chain.then(function () {
            return pdf.getPage(pageNum).then(function (page) {
              return page.getTextContent().then(function (tc) {
                var items = tc.items || [];
                pagesItems.push(items);
                pageTexts.push(itemsToText(items));
                if (onProgress) onProgress(pageNum / numPages);
              });
            });
          });
        })(p);
      }
      return chain.then(function () {
        var text = cleanExtractedText(stripPageArtifacts(pageTexts).join('\n\n'));
        var chars = text.replace(/\s/g, '').length;
        var looksScanned = numPages > 0 && (chars / numPages) < 60;
        var result = {
          text: text,
          meta: {
            kind: 'pdf',
            pages: numPages,
            chars: chars,
            charPerPage: numPages ? Math.round(chars / numPages) : 0,
            columns: detectColumns(pagesItems),
            scanned: looksScanned,
            tables: null,
            images: null,
            notes: []
          }
        };
        // OCR seam: if the PDF has no usable text layer and the page supplies an
        // ocrPdf(pdf, opts) adapter (e.g. Tesseract.js rendering pages to canvas),
        // use it. Nothing is bundled, so privacy/offline stays intact.
        var ocr = global.ATS_OCR;
        if (looksScanned && ocr && typeof ocr.ocrPdf === 'function') {
          return Promise.resolve(ocr.ocrPdf(pdf, { numPages: numPages })).then(function (ocrText) {
            if (ocrText && String(ocrText).replace(/\s/g, '').length > chars) {
              var cleaned = cleanExtractedText(String(ocrText));
              result.text = cleaned;
              result.meta.chars = cleaned.replace(/\s/g, '').length;
              result.meta.scanned = false;
              result.meta.notes.push('Recovered via OCR adapter');
            }
            return result;
          }).catch(function () { return result; });
        }
        return result;
      }).then(function (r) { try { pdf.destroy(); } catch (e) {} return r; });
    });
  }

  function extractDocx(arrayBuffer) {
    if (!global.mammoth) return Promise.reject(new Error('Mammoth.js not loaded (vendor/mammoth.browser.min.js missing).'));
    return global.mammoth.convertToHtml({ arrayBuffer: arrayBuffer }).then(function (res) {
      var html = res.value || '';
      var holder = global.document.createElement('div');
      holder.innerHTML = html
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(p|li|h[1-6]|tr)>/gi, '\n');
      var text = cleanExtractedText(holder.textContent);

      var probe = global.document.createElement('div');
      probe.innerHTML = html;
      var tables = probe.querySelectorAll('table').length;
      var images = probe.querySelectorAll('img').length;

      var notes = [];
      var msgs = (res.messages || []).filter(function (m) { return m.type === 'warning' || m.type === 'error'; });
      if (msgs.length) notes.push('Parser reported ' + msgs.length + ' unsupported element(s) — content inside text boxes or shapes may be invisible to an ATS.');

      return {
        text: text,
        meta: {
          kind: 'docx',
          pages: null,
          chars: text.replace(/\s/g, '').length,
          charPerPage: null,
          columns: false,
          scanned: false,
          tables: tables,
          images: images,
          notes: notes
        }
      };
    });
  }

  function extractTxt(buf) {
    var text = cleanExtractedText(new TextDecoder('utf-8').decode(buf));
    return Promise.resolve({
      text: text,
      meta: { kind: 'txt', pages: null, chars: text.replace(/\s/g, '').length, charPerPage: null, columns: false, scanned: false, tables: null, images: null, notes: [] }
    });
  }

  function extractFile(file, onProgress) {
    var name = (file.name || '').toLowerCase();
    if (/\.pdf$/.test(name)) return readArrayBuffer(file).then(function (b) { return extractPdf(b, onProgress); });
    if (/\.docx$/.test(name)) return readArrayBuffer(file).then(function (b) { return extractDocx(b); });
    if (/\.(txt|md|text)$/.test(name)) return readArrayBuffer(file).then(extractTxt);
    if (/\.doc$/.test(name)) {
      return Promise.reject(new Error('Legacy .doc files cannot be read reliably. Open it in Word and "Save As" PDF or .docx first — most ATS systems reject .doc anyway.'));
    }
    if (/\.(rtf|pages|odt)$/.test(name)) {
      return Promise.reject(new Error('Unsupported format. Export to PDF or .docx (Word: File → Save As). RTF/Pages/ODT are poorly supported by ATS parsers.'));
    }
    return Promise.reject(new Error('Unsupported file type. Use PDF, DOCX or TXT.'));
  }

  function readArrayBuffer(file) {
    return new Promise(function (resolve, reject) {
      var fr = new FileReader();
      fr.onload = function () { resolve(fr.result); };
      fr.onerror = function () { reject(new Error('Could not read the file.')); };
      fr.readAsArrayBuffer(file);
    });
  }

  // Heading check used only to strip repeated page headers/footers from PDFs.
  var JD_HEADING = /^[A-Z][A-Za-z ,\/&()-]{0,55}$/;

  function isHeading(line) {
    var t = line.trim();
    if (!t || t.length > 60) return false;
    if (!JD_HEADING.test(t)) return false;
    return /:|^[A-Z ]{4,}$/.test(t) || t.split(' ').length <= 6;
  }

  /* ------------------------------------------------------------------
     2. Candidate helpers
     ------------------------------------------------------------------ */

  // Best-effort candidate name from the first meaningful line(s) of a resume.
  function guessResumeName(text) {
    var raw = String(text || '');
    var lines = raw.split(/\r?\n/).map(function (l) { return l.trim(); }).filter(Boolean).slice(0, 6);
    for (var i = 0; i < lines.length; i++) {
      var l = lines[i].replace(/[|,]+$/, '').trim();
      if (l.length < 3 || l.length > 42) continue;
      if (/@|\d{3,}|resume|curriculum|vitae|\bCV\b|summary|profile|objective/i.test(l)) continue;
      var w = l.split(/\s+/);
      if (w.length > 4 || !/^[A-Za-z][A-Za-z.' -]*$/.test(l)) continue;
      return l.replace(/\s+/g, ' ');
    }
    return 'Candidate';
  }

  function guessEmail(text) {
    var m = String(text || '').match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
    return m ? m[0] : '';
  }

  /* ------------------------------------------------------------------
     3. AI result rendering
     ------------------------------------------------------------------ */

  function esc(s) {
    return String(s === undefined || s === null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function normalizeSkillList(value, max) {
    var seen = {};
    var out = [];
    (Array.isArray(value) ? value : []).forEach(function (item) {
      var text = '';
      if (typeof item === 'string' || typeof item === 'number') text = String(item);
      else if (item && typeof item === 'object') text = String(item.text || item.skill || item.name || item.requirement || '');
      text = text.replace(/\s+/g, ' ').trim();
      if (!text) return;
      var key = text.toLowerCase();
      if (seen[key]) return;
      seen[key] = true;
      out.push(text);
    });
    return out.slice(0, max || 12);
  }

  function normalizeAiData(data) {
    var r = (data && data.review && typeof data.review === 'object') ? data.review : {};
    function list(v) { return Array.isArray(v) ? v : []; }
    var score = (typeof r.score === 'number' && isFinite(r.score)) ? Math.max(0, Math.min(100, Math.round(r.score))) : null;
    var decision = r.decision === 'select' ? 'select' : r.decision === 'reject' ? 'reject' : '';
    var matched = list(r.matched_requirements);
    var missing = list(r.missing_requirements);
    var rawSkills = (r.skills && typeof r.skills === 'object' && !Array.isArray(r.skills)) ? r.skills : {};
    var matchedNames = normalizeSkillList(matched.map(function (m) { return (m && typeof m === 'object') ? m.requirement : m; }), 12);
    var gapNames = normalizeSkillList(missing.map(function (m) { return (m && typeof m === 'object') ? m.requirement : m; }), 12);
    var requiredSkills = normalizeSkillList(rawSkills.required || rawSkills.required_skills || rawSkills.requiredSkills, 12);
    var matchedSkills = normalizeSkillList(rawSkills.matched || rawSkills.matched_skills || rawSkills.matchedSkills, 12);
    var gapSkills = normalizeSkillList(rawSkills.gaps || rawSkills.gap || rawSkills.gap_skills || rawSkills.gapSkills || rawSkills.missing_skills, 12);
    if (!requiredSkills.length) requiredSkills = normalizeSkillList(matchedNames.concat(gapNames), 12);
    if (!matchedSkills.length) matchedSkills = matchedNames;
    if (!gapSkills.length) gapSkills = gapNames;
    return {
      score: score,
      decision: decision,
      summary: typeof r.summary === 'string' ? r.summary : '',
      matched: matched,
      missing: missing,
      strengths: list(r.strengths),
      concerns: list(r.concerns),
      edits: list(r.suggested_edits),
      skills: {
        tools: normalizeSkillList(rawSkills.tools || rawSkills.tools_and_platforms, 12),
        languages: normalizeSkillList(rawSkills.languages || rawSkills.programming_languages, 12),
        technical: normalizeSkillList(rawSkills.technical || rawSkills.technical_skills || rawSkills.other_technical || rawSkills.other, 12),
        required: requiredSkills,
        matched: matchedSkills,
        gaps: gapSkills
      },
      model: data && data.model ? String(data.model) : '',
      routedVia: data && data.routedVia ? String(data.routedVia) : ''
    };
  }

  function renderAiLoading() {
    return '<div class="ai-review" data-ai-loading="1" role="status" aria-live="polite">'
      + '<div class="ai-review-head"><div><span class="ai-badge">AI analysis</span><h3>Analyzing this resume…</h3></div><span class="muted tiny">Working…</span></div>'
      + '<p class="ai-review-summary">Sending a redacted copy of the job description and resume to the configured AI provider. This usually takes 10–25 seconds.</p>'
      + '<div class="ai-progress" aria-hidden="true"><span></span></div></div>';
  }

  function renderAiError(message) {
    return '<div class="ai-review" data-ai-error="1" role="alert">'
      + '<div class="ai-review-head"><div><span class="ai-badge">AI analysis</span><h3>AI analysis unavailable</h3></div><span class="muted tiny">Not scored</span></div>'
      + '<p class="ai-error">' + esc(message || 'AI analysis failed.') + ' Click <strong>Analyze resume</strong> to try again.</p></div>';
  }

  function aiItemText(item) {
    if (item && typeof item === 'object') return String(item.text || item.point || item.detail || '');
    return String(item === undefined || item === null ? '' : item);
  }

  function aiScoreColor(score) {
    if (score === null) return '#9aa7a0';
    return score >= 80 ? 'var(--ok)' : score >= 60 ? 'var(--warn)' : 'var(--bad)';
  }

  function aiGrade(score) {
    if (score === null) return '';
    return score >= 90 ? 'A' : score >= 80 ? 'B+' : score >= 70 ? 'B' : score >= 60 ? 'C' : score >= 45 ? 'D' : 'F';
  }

  function aiHeadline(decision) {
    if (decision === 'select') return 'Selected';
    if (decision === 'reject') return 'Rejected';
    return 'AI analysis';
  }

  function aiShortlistLine(r) {
    if (!r.decision || r.decision === 'reject') return '';
    var ok = r.decision === 'select';
    var skills = r.skills;
    var html = '<div class="shortlist-line ' + (ok ? 'ok' : 'bad') + '" data-shortlist="' + esc(r.decision) + '">'
      + '<span class="shortlist-badge">' + (ok ? 'Selected' : 'Rejected') + '</span>'
      + '<span class="shortlist-line-title">AI shortlist</span>'
      + '<span class="shortlist-stat"><b>' + (r.score !== null ? r.score : '—') + '</b> score</span>'
      + '<span class="shortlist-stat"><b>' + skills.matched.length + '</b> matched skills</span>'
      + '<span class="shortlist-stat"><b>' + skills.gaps.length + '</b> skill gaps</span>';
    skills.matched.slice(0, 4).forEach(function (skill) {
      html += '<span class="chip hit">' + esc(skill) + '</span>';
    });
    skills.gaps.slice(0, 4).forEach(function (skill) {
      html += '<span class="chip miss">' + esc(skill) + '</span>';
    });
    return html + '</div>';
  }

  function aiSkillGroup(title, key, items, cls, empty) {
    var html = '<div class="skill-group" data-skill-group="' + esc(key) + '"><h5>' + esc(title) + ' <span class="rule"></span>' + items.length + '</h5>';
    if (!items.length) return html + '<p class="muted small">' + esc(empty) + '</p></div>';
    html += '<div class="chips">' + items.map(function (skill) {
      return '<span class="chip ' + cls + '">' + esc(skill) + '</span>';
    }).join('') + '</div></div>';
    return html;
  }

  function aiSkillsPane(skills) {
    return '<div class="skills-grid">'
      + aiSkillGroup('Matched skills', 'matched', skills.matched, 'hit', 'No matched skills returned.')
      + aiSkillGroup('Gap skills', 'gaps', skills.gaps, 'miss', 'No gap skills returned.')
      + aiSkillGroup('Required skills', 'required', skills.required, 'soft', 'No required skills returned.')
      + aiSkillGroup('Tools', 'tools', skills.tools, 'extra', 'No tools returned.')
      + aiSkillGroup('Languages', 'languages', skills.languages, 'extra', 'No languages returned.')
      + aiSkillGroup('Technical skills', 'technical', skills.technical, 'extra', 'No technical skills returned.')
      + '</div>';
  }

  function ringHtml(score) {
    if (score === null) {
      return '<div class="ring"><div class="ring-text"><div><div class="ring-score">—</div><div class="ring-sub">No score</div></div></div></div>';
    }
    var r = 52, c = 2 * Math.PI * r;
    var off = c * (1 - score / 100);
    return '<div class="ring">'
      + '<svg width="116" height="116" viewBox="0 0 120 120" aria-hidden="true">'
      + '<circle class="ring-track" cx="60" cy="60" r="' + r + '" fill="none" stroke-width="9"/>'
      + '<circle class="ring-fill" cx="60" cy="60" r="' + r + '" fill="none" stroke-width="9" stroke="' + aiScoreColor(score) + '" '
      + 'stroke-dasharray="' + c.toFixed(1) + '" stroke-dashoffset="' + off.toFixed(1) + '" data-target="' + off.toFixed(1) + '" '
      + 'style="--ring-from:' + c.toFixed(1) + ';--ring-to:' + off.toFixed(1) + '"/>'
      + '</svg>'
      + '<div class="ring-text"><div><div class="ring-score">' + score + '</div><div class="ring-sub">/ 100</div></div></div>'
      + '</div>';
  }

  function aiRequirementPane(items, kind) {
    var isMatch = kind === 'match';
    var empty = isMatch ? 'No matched requirements returned.' : 'No missing requirements returned.';
    var html = '<div class="block"><h4>' + (isMatch ? 'Matched requirements' : 'Missing requirements') + ' <span class="rule"></span>' + items.length + '</h4>';
    if (!items.length) return html + '<p class="muted small">' + empty + '</p></div>';
    html += '<div class="issues">' + items.map(function (m) {
      var item = (m && typeof m === 'object') ? m : {};
      var title = item.requirement || (isMatch ? 'Matched requirement' : 'Missing requirement');
      var detail = isMatch ? item.evidence : item.why;
      return '<div class="issue ' + (isMatch ? 'good' : 'high') + '"><span class="dot"></span><div><h5>' + esc(title) + '</h5>'
        + (detail ? '<p>' + esc(detail) + '</p>' : '') + '</div></div>';
    }).join('') + '</div></div>';
    return html;
  }

  function renderAiReview(data) {
    var r = normalizeAiData(data);
    var meta = [];
    if (r.model) meta.push('Model: ' + r.model);
    if (r.routedVia) meta.push('Routed via: ' + r.routedVia);
    var chipHtml = '';
    if (r.decision !== 'reject') {
      var chipLabel = r.decision ? ('AI DECISION: ' + r.decision.toUpperCase()) : 'AI ANALYSIS';
      var grade = aiGrade(r.score);
      if (grade) chipLabel += ' · GRADE ' + grade;
      var chipStyle = r.decision === 'select'
        ? 'background:var(--ok-soft);color:var(--ok)'
        : 'background:#edf1ee;color:#405148';
      chipHtml = '<span class="grade-chip" style="' + chipStyle + '">' + esc(chipLabel) + '</span>';
    }

    var html = '<div class="ai-review" data-ai-review="1" data-ai-decision="' + esc(r.decision) + '">';
    html += '<div class="score-head">' + ringHtml(r.score) + '<div class="score-meta">'
      + chipHtml
      + '<h2>' + esc(aiHeadline(r.decision)) + '</h2>'
      + '<p class="verdict">' + esc(r.summary || 'No summary returned.') + '</p>'
      + '<p class="conf-note high">' + esc(meta.join(' · ') || 'AI-generated result') + ' · Only a redacted copy of the JD and resume was sent.</p>';

    var reqTotal = r.matched.length + r.missing.length;
    if (reqTotal) {
      var matchPct = (r.matched.length / reqTotal) * 100;
      var missPct = (r.missing.length / reqTotal) * 100;
      html += '<div class="subscores">'
        + '<div class="sub"><span class="sub-label">AI matched requirements</span>'
        + '<span class="sub-track"><span class="sub-fill" style="width:' + matchPct.toFixed(1) + '%;background:var(--ok)"></span></span>'
        + '<span class="sub-val">' + r.matched.length + ' / ' + reqTotal + '</span></div>'
        + '<div class="sub"><span class="sub-label">AI missing requirements</span>'
        + '<span class="sub-track"><span class="sub-fill" style="width:' + missPct.toFixed(1) + '%;background:var(--bad)"></span></span>'
        + '<span class="sub-val">' + r.missing.length + ' / ' + reqTotal + '</span></div>'
        + '</div>';
    }
    html += '</div></div>';

    html += aiShortlistLine(r);

    var skillTotal = normalizeSkillList(
      r.skills.matched.concat(r.skills.gaps, r.skills.required, r.skills.tools, r.skills.languages, r.skills.technical),
      100
    ).length;

    html += '<div class="kpi">'
      + '<div><b>' + (r.score !== null ? r.score : '—') + '</b><span>AI match score</span></div>'
      + '<div><b>' + r.skills.required.length + '</b><span>Required skills</span></div>'
      + '<div><b>' + r.skills.matched.length + '</b><span>Matched skills</span></div>'
      + '<div><b>' + r.skills.gaps.length + '</b><span>Gap skills</span></div>'
      + '<div><b>' + r.matched.length + '</b><span>Matched requirements</span></div>'
      + '<div><b>' + r.missing.length + '</b><span>Missing requirements</span></div>'
      + '</div>';

    html += '<div class="tabs" role="tablist" aria-label="AI analysis details">'
      + '<button class="tab active" type="button" data-tab="skills" role="tab" aria-selected="true">Skills<span class="count">' + skillTotal + '</span></button>'
      + '<button class="tab" type="button" data-tab="matched" role="tab" aria-selected="false">Matched<span class="count">' + r.matched.length + '</span></button>'
      + '<button class="tab" type="button" data-tab="missing" role="tab" aria-selected="false">Missing<span class="count">' + r.missing.length + '</span></button>'
      + '<button class="tab" type="button" data-tab="strengths" role="tab" aria-selected="false">Strengths<span class="count">' + r.strengths.length + '</span></button>'
      + '<button class="tab" type="button" data-tab="concerns" role="tab" aria-selected="false">Concerns<span class="count">' + r.concerns.length + '</span></button>'
      + '</div>';

    html += '<div class="tabpane" data-pane="skills" role="tabpanel">' + aiSkillsPane(r.skills) + '</div>';
    html += '<div class="tabpane" data-pane="matched" role="tabpanel" hidden>' + aiRequirementPane(r.matched, 'match') + '</div>';
    html += '<div class="tabpane" data-pane="missing" role="tabpanel" hidden>' + aiRequirementPane(r.missing, 'missing') + '</div>';

    html += '<div class="tabpane" data-pane="strengths" role="tabpanel" hidden><div class="block"><h4>Strengths <span class="rule"></span>' + r.strengths.length + '</h4>';
    if (r.strengths.length) {
      html += '<div class="checks">' + r.strengths.map(function (s) {
        return '<div class="check"><span class="mark yes">✓</span><span>' + esc(aiItemText(s) || 'Strength') + '</span></div>';
      }).join('') + '</div>';
    } else {
      html += '<p class="muted small">No strengths returned.</p>';
    }
    html += '</div></div>';

    html += '<div class="tabpane" data-pane="concerns" role="tabpanel" hidden><div class="block"><h4>Concerns <span class="rule"></span>' + r.concerns.length + '</h4>';
    if (r.concerns.length) {
      html += '<div class="issues">' + r.concerns.map(function (c) {
        return '<div class="issue med"><span class="dot"></span><div><h5>' + esc(aiItemText(c) || 'Concern') + '</h5></div></div>';
      }).join('') + '</div>';
    } else {
      html += '<p class="muted small">No concerns returned.</p>';
    }
    html += '</div></div>';

    html += '<p class="ai-review-foot">AI-generated scoring and recommendations can be wrong — verify every claim and quoted evidence before making a hiring decision. Only a redacted copy of the JD and resume was sent.</p></div>';
    return html;
  }

  function roleFromJd(text) {
    var lines = String(text || '').split(/\r?\n/).map(function (l) { return l.trim(); }).filter(function (l) { return l.length > 3; });
    var first = lines.length ? lines[0] : '';
    first = first.replace(/^[#*\-\s]+/, '').split(/[—–|·:]/)[0].trim();
    return first.slice(0, 70) || 'the advertised role';
  }

  function renderSingleInterviewCta(candidate) {
    var status = candidate && candidate.status;
    if (status === 'scheduled') {
      return '<div class="interview-cta is-scheduled" id="singleInterviewCta" data-single-interview="1">'
        + '<div><h4>Interview scheduled</h4>'
        + '<p>This candidate is scheduled. Manage, reschedule, or cancel the interview in the Interview scheduler.</p></div>'
        + '<div class="iv-cta-actions"><button class="ghost" id="btnSingleReschedule" type="button">Open interview scheduler</button></div>'
        + '</div>';
    }
    if (status === 'interviewed') {
      return '<div class="interview-cta is-scheduled" id="singleInterviewCta" data-single-interview="1">'
        + '<div><h4>Interview completed</h4>'
        + '<p>The last interview has ended. Schedule the next round in the Interview scheduler.</p></div>'
        + '<button class="primary" id="btnSingleSchedule" type="button">Schedule next interview</button>'
        + '</div>';
    }
    return '<div class="interview-cta" id="singleInterviewCta" data-single-interview="1">'
      + '<div><h4>Ready to interview?</h4>'
      + '<p>Choose an interviewer, round, and time in the Interview scheduler. Invitations and the calendar event are sent from there.</p></div>'
      + '<button class="primary" id="btnSingleSchedule" type="button">Schedule interview</button>'
      + '</div>';
  }

  function updateSingleInterview(candidate) {
    if (!state.lastAi) return;
    state.lastAi.savedCandidate = candidate || null;
    var slot = elAiReview.querySelector('#singleInterviewCtaSlot');
    var decisionEl = elAiReview.querySelector('#singleDecision');
    var decision = decisionEl ? decisionEl.value : 'select';
    if (slot) {
      slot.innerHTML = decision === 'select' ? renderSingleInterviewCta(state.lastAi.savedCandidate) : '';
      wireSingleSchedule();
    }
    if (global.ATS_SCHEDULER && typeof global.ATS_SCHEDULER.refresh === 'function') global.ATS_SCHEDULER.refresh();
  }

  function getSingleSelectedCandidate() {
    if (!state.lastAi || !state.lastAi.data) return null;
    var r = normalizeAiData(state.lastAi.data);
    if (r.decision !== 'select') return null;
    var toEl = elAiReview.querySelector('#singleTo');
    var iv = state.lastAi.interview || null;
    return {
      source: 'single',
      name: (iv && iv.candidateName) || guessResumeName(state.lastAi.ctx && state.lastAi.ctx.resumeText),
      email: (iv && iv.candidateEmail) || (toEl ? toEl.value.trim() : guessEmail(state.lastAi.ctx && state.lastAi.ctx.resumeText)),
      role: (iv && iv.role) || roleFromJd(elJd.value),
      score: r.score,
      grade: r.grade || '',
      interview: iv,
      candidate: null
    };
  }

  function renderSingleTools(data, ctx) {
    var r = normalizeAiData(data);
    var email = guessEmail(ctx && ctx.resumeText);
    var decision = r.decision || 'select';
    return '<div class="ai-single-tools" data-single-tools="1">'
      + '<div class="ai-tools-head"><h4>Candidate outcome email <span class="rule"></span></h4>'
      + '<p class="muted small">Uses your saved templates and email service. The address is read from the resume — correct it here if needed.</p></div>'
      + '<div class="ai-tools-row">'
      + '<label class="note ai-to">Candidate email<input class="inp" id="singleTo" type="email" value="' + esc(email) + '" placeholder="candidate@example.com"></label>'
      + '<label class="note">Outcome<select class="inp" id="singleDecision">'
      + '<option value="select"' + (decision === 'select' ? ' selected' : '') + '>Selected</option>'
      + '<option value="reject"' + (decision === 'reject' ? ' selected' : '') + '>Rejected</option>'
      + '</select></label>'
      + '<button class="ghost" id="btnSingleSend" type="button">Send outcome email</button>'
      + '</div>'
      + '<div id="singleInterviewCtaSlot">' + (decision === 'select' ? renderSingleInterviewCta(null) : '') + '</div>'
      + '<p class="muted tiny single-sync-note" id="singleSyncNote" aria-live="polite"></p>'
      + '<div class="report-actions">'
      + '<button class="ghost" id="btnCopy" type="button">Copy summary</button>'
      + '<button class="ghost" id="btnDownload" type="button">Download report (.txt)</button>'
      + '<button class="ghost" id="btnPrint" type="button">Print / save as PDF</button>'
      + '</div></div>';
  }

  function reportText(data, ctx) {
    var r = normalizeAiData(data);
    ctx = ctx || {};
    var L = [];
    L.push('AI RESUME ANALYSIS');
    L.push(new Date().toLocaleString());
    if (ctx.fileName) L.push('File: ' + ctx.fileName);
    L.push('');
    L.push('SCORE: ' + (r.score !== null ? r.score + '/100' : 'not returned'));
    L.push('DECISION: ' + (r.decision ? r.decision.toUpperCase() : 'not returned'));
    if (r.model) L.push('Model: ' + r.model + (r.routedVia ? ' (' + r.routedVia + ')' : ''));
    L.push('');
    L.push('SUMMARY:');
    L.push('  ' + (r.summary || 'Not returned.'));
    L.push('');
    function pushSkills(label, items) {
      L.push(label + ' (' + items.length + '):');
      if (items.length) items.forEach(function (item) { L.push('  - ' + item); });
      else L.push('  None returned.');
      L.push('');
    }
    pushSkills('MATCHED SKILLS', r.skills.matched);
    pushSkills('GAP SKILLS', r.skills.gaps);
    pushSkills('REQUIRED SKILLS', r.skills.required);
    pushSkills('TOOLS', r.skills.tools);
    pushSkills('LANGUAGES', r.skills.languages);
    pushSkills('TECHNICAL SKILLS', r.skills.technical);
    L.push('MATCHED REQUIREMENTS (' + r.matched.length + '):');
    if (r.matched.length) r.matched.forEach(function (m, i) {
      L.push('  ' + (i + 1) + '. ' + (m.requirement || 'Matched requirement') + (m.evidence ? ' — ' + m.evidence : ''));
    }); else L.push('  None returned.');
    L.push('');
    L.push('MISSING REQUIREMENTS (' + r.missing.length + '):');
    if (r.missing.length) r.missing.forEach(function (m, i) {
      L.push('  ' + (i + 1) + '. ' + (m.requirement || 'Missing requirement') + (m.why ? ' — ' + m.why : ''));
    }); else L.push('  None returned.');
    L.push('');
    L.push('STRENGTHS (' + r.strengths.length + '):');
    if (r.strengths.length) r.strengths.forEach(function (v) { L.push('  - ' + ((v && typeof v === 'object') ? (v.text || v.point || '') : v)); });
    else L.push('  None returned.');
    L.push('');
    L.push('CONCERNS (' + r.concerns.length + '):');
    if (r.concerns.length) r.concerns.forEach(function (v) { L.push('  - ' + ((v && typeof v === 'object') ? (v.text || v.point || '') : v)); });
    else L.push('  None returned.');
    L.push('');
    L.push('AI-generated results can be wrong — verify every claim and quoted evidence before deciding.');
    return L.join('\n');
  }

  /* ------------------------------------------------------------------
     4. Node test exports (pure helpers only)
     ------------------------------------------------------------------ */

  if (typeof document === 'undefined') {
    global.__ATS__ = {
      cleanExtractedText: cleanExtractedText,
      stripPageArtifacts: stripPageArtifacts,
      columnSplitX: columnSplitX,
      itemsToText: itemsToText,
      groupLines: groupLines,
      lineToText: lineToText,
      isHeading: isHeading,
      guessResumeName: guessResumeName,
      guessEmail: guessEmail,
      esc: esc,
      renderAiReview: function (data) { return renderAiReview(data); },
      renderSingleTools: function (data, ctx) { return renderSingleTools(data, ctx); },
      renderSingleInterviewCta: function (interview) { return renderSingleInterviewCta(interview); },
      reportText: reportText,
      extractFile: extractFile,
      getSingleSelectedCandidate: getSingleSelectedCandidate,
      updateSingleInterview: updateSingleInterview,
      toast: toast
    };
    if (typeof module !== 'undefined' && module.exports) module.exports = global.__ATS__;
    return;
  }

  /* ------------------------------------------------------------------
     5. UI wiring — Single check (AI only)
     ------------------------------------------------------------------ */

  var $ = function (sel) { return document.querySelector(sel); };
  var state = {
    file: null,
    extraction: null,
    fileName: '',
    aiSeq: 0,
    aiRequest: null,
    aiBusy: false,
    lastAi: null,
    ai: { checked: false, checking: false, configured: false, provider: '', label: '', model: '', message: '' },
    statusPromise: null
  };

  var elJd = $('#jd'), elResumeText = $('#resumeText'), elDrop = $('#drop'), elFileInput = $('#file');
  var elFileInfo = $('#fileInfo'), elFileName = $('#fileName'), elFileMeta = $('#fileMeta');
  var elAnalyze = $('#btnAnalyze'), elHint = $('#hint'), elResults = $('#results');
  var elEmpty = $('#emptyState'), elJdCount = $('#jdCount');
  var elProgress = $('#progress'), elProgressBar = $('#progressBar');
  var elAiReview = $('#aiReview');
  var AI_REQUEST_TIMEOUT_MS = 65000;
  var JD_MIN = 20, JD_MAX = 12000, RESUME_MIN = 40, RESUME_MAX = 16000;

  function wordCount(s) { return (String(s).match(/\S+/g) || []).length; }
  function toast(message, kind) {
    var root = document.getElementById('toastRoot');
    if (!root) return;
    var item = document.createElement('div');
    item.className = 'toast' + (kind ? ' ' + kind : '');
    if (kind === 'bad' || kind === 'warn') item.setAttribute('role', 'alert');
    var text = document.createElement('span');
    text.textContent = String(message === null || message === undefined ? '' : message);
    var close = document.createElement('button');
    close.type = 'button';
    close.setAttribute('aria-label', 'Dismiss notification');
    close.textContent = '×';
    close.addEventListener('click', function () { item.remove(); });
    item.appendChild(text);
    item.appendChild(close);
    root.appendChild(item);
    while (root.children.length > 4) root.removeChild(root.firstElementChild);
    function arm(ms) {
      return setTimeout(function () { if (item.isConnected) item.remove(); }, ms);
    }
    var timer = arm(kind === 'bad' ? 9000 : 5500);
    item.addEventListener('mouseenter', function () { clearTimeout(timer); });
    item.addEventListener('mouseleave', function () { timer = arm(3500); });
  }


  function aiFeatureEnabled() {
    return !!global.location && location.protocol !== 'file:' && !!global.ATS_PRIVACY;
  }

  function checkAiStatus(force) {
    if (!aiFeatureEnabled()) {
      var localMessage = (global.location && location.protocol === 'file:')
        ? 'AI analysis needs the hosted web app — opening index.html directly has no AI service. Use your deployed URL or run the server.'
        : 'AI analysis is unavailable on this page.';
      state.ai = { checked: true, checking: false, configured: false, provider: '', label: '', model: '', message: localMessage };
      refreshGate();
      return Promise.resolve(state.ai);
    }
    if (!force && state.statusPromise) return state.statusPromise;
    if (state.ai.checked && !state.ai.checking) state.ai.checking = true;
    refreshGate();
    var p = fetch('/api/status', { method: 'GET', cache: 'no-store' })
      .then(function (r) {
        return r.json().catch(function () { return null; }).then(function (j) { return { ok: r.ok, body: j }; });
      })
      .then(function (res) {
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
        state.ai = ai;
        refreshGate();
        return ai;
      });
    state.statusPromise = p;
    return p;
  }

  function refreshGate() {
    var jdLen = elJd.value.trim().length;
    var resText = state.extraction ? state.extraction.text : elResumeText.value;
    var resLen = String(resText || '').trim().length;
    var jdOk = jdLen >= JD_MIN && jdLen <= JD_MAX;
    var resOk = resLen >= RESUME_MIN && resLen <= RESUME_MAX;
    var aiReady = !!(state.ai && state.ai.checked && state.ai.configured);
    var checking = !!(state.ai && (state.ai.checking || !state.ai.checked));
    elAnalyze.disabled = !(jdOk && resOk && aiReady && !state.aiBusy);
    elAnalyze.textContent = state.aiBusy ? 'Analyzing…' : 'Analyze resume';

    if (state.aiBusy) elHint.textContent = 'Analyzing the redacted resume and job description with AI…';
    else if (checking) elHint.textContent = 'Checking AI service…';
    else if (!aiReady) elHint.textContent = (state.ai && state.ai.message) || 'AI analysis is not configured. Add AI_API_KEY in your deployment environment, then reload.';
    else if (!jdLen) elHint.textContent = 'Paste the job description to start.';
    else if (jdLen < JD_MIN) elHint.textContent = 'The job description must be at least ' + JD_MIN + ' characters.';
    else if (jdLen > JD_MAX) elHint.textContent = 'The job description is longer than ' + JD_MAX.toLocaleString() + ' characters. Shorten it before analysis.';
    else if (!resLen) elHint.textContent = 'Add a resume file, or paste the resume text.';
    else if (resLen < RESUME_MIN) elHint.textContent = 'The resume must contain at least ' + RESUME_MIN + ' characters.';
    else if (resLen > RESUME_MAX) elHint.textContent = 'The resume text is longer than ' + RESUME_MAX.toLocaleString() + ' characters. Shorten it before analysis.';
    else elHint.textContent = 'Ready — ' + (state.ai.label || 'AI') + ' will analyze the redacted job description and resume.';
  }

  function currentInputs() {
    return {
      jdText: elJd.value,
      resumeText: state.extraction ? state.extraction.text : elResumeText.value
    };
  }

  function inputsReadyForAi(jdText, resumeText) {
    var jdLen = String(jdText || '').trim().length;
    var resLen = String(resumeText || '').trim().length;
    return jdLen >= JD_MIN && jdLen <= JD_MAX && resLen >= RESUME_MIN && resLen <= RESUME_MAX;
  }

  function clearAiReview() {
    if (!elAiReview) return;
    elAiReview.hidden = true;
    elAiReview.innerHTML = '';
    state.lastAi = null;
    if (elEmpty) elEmpty.hidden = false;
  }

  function cancelAiRequest() {
    if (state.aiRequest) {
      try { state.aiRequest.controller && state.aiRequest.controller.abort(); } catch (e) {}
      state.aiRequest = null;
    }
    state.aiBusy = false;
    refreshGate();
  }

  function buildRedactedInputs() {
    var privacy = global.ATS_PRIVACY;
    var src = currentInputs();
    if (!privacy || !inputsReadyForAi(src.jdText, src.resumeText)) return null;
    return privacy.redactBundle(src.jdText, src.resumeText);
  }

  function clearAiForInputChange() {
    cancelAiRequest();
    clearAiReview();
    refreshGate();
  }

  var singleSync = { latestKey: '', latestPromise: null, chain: Promise.resolve() };

  function singleCandidatePayload() {
    if (!state.lastAi || !state.lastAi.data) return null;
    var toEl = elAiReview.querySelector('#singleTo');
    var decisionEl = elAiReview.querySelector('#singleDecision');
    var decision = decisionEl ? decisionEl.value : 'select';
    if (decision !== 'select' && decision !== 'reject') return null;
    var r = normalizeAiData(state.lastAi.data);
    var rawEmail = toEl ? toEl.value.trim() : guessEmail(state.lastAi.ctx && state.lastAi.ctx.resumeText);
    return {
      name: guessResumeName(state.lastAi.ctx && state.lastAi.ctx.resumeText),
      email: String(rawEmail || '').trim().toLowerCase(),
      role: roleFromJd(elJd.value),
      score: (r && typeof r.score === 'number' && isFinite(r.score)) ? Math.round(r.score) : null,
      status: decision === 'reject' ? 'rejected' : 'selected',
      decision: decision
    };
  }

  function singlePayloadKey(payload) {
    return [payload.name, payload.email, payload.role, payload.score, payload.status].join('|');
  }

  function singlePayloadCurrent(payload) {
    var current = singleCandidatePayload();
    return !!(current && singlePayloadKey(current) === singlePayloadKey(payload));
  }

  function setSingleSyncNote(message, kind) {
    var note = elAiReview.querySelector('#singleSyncNote');
    if (!note) return;
    note.className = 'muted tiny single-sync-note' + (kind ? ' ' + kind : '');
    note.textContent = message || '';
  }

  function postSingleCandidate(payload) {
    return fetch('/api/candidates', {
      method: 'POST',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        name: payload.name,
        email: payload.email,
        role: payload.role,
        score: payload.score,
        status: payload.status
      })
    }).then(function (response) {
      return response.json().catch(function () { return null; }).then(function (body) {
        if (!response.ok || !body || !body.candidate) {
          throw new Error((body && body.error) || ('Could not save candidate (HTTP ' + response.status + ').'));
        }
        return body.candidate;
      });
    });
  }

  function saveSingleCandidate(force) {
    var payload = singleCandidatePayload();
    if (!payload) return Promise.resolve(null);
    var key = singlePayloadKey(payload);
    if (!/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]{2,}$/.test(payload.email)) {
      setSingleSyncNote('Add a valid candidate email to save this decision to the scheduler database.', 'bad');
      return Promise.resolve(null);
    }
    if (!force && singleSync.latestKey === key && singleSync.latestPromise) return singleSync.latestPromise;
    var task = singleSync.chain.catch(function () {}).then(function () {
      if (!singlePayloadCurrent(payload)) return null;
      setSingleSyncNote(payload.status === 'rejected' ? 'Saving decision…' : 'Saving candidate to the scheduler…', '');
      return postSingleCandidate(payload);
    }).then(function (candidate) {
      if (!candidate) return null;
      if (singlePayloadCurrent(payload)) {
        if (payload.status === 'rejected') setSingleSyncNote('Candidate saved as rejected in the database.', 'ok');
        else if (candidate.status === 'scheduled') setSingleSyncNote('Candidate is saved and already scheduled.', 'ok');
        else if (candidate.status === 'interviewed') setSingleSyncNote('Candidate is saved and available for another interview round.', 'ok');
        else setSingleSyncNote('Candidate saved to the scheduler database.', 'ok');
        updateSingleInterview(candidate);
      }
      return candidate;
    }, function (err) {
      if (singleSync.latestKey === key && singlePayloadCurrent(payload)) {
        singleSync.latestKey = '';
        singleSync.latestPromise = null;
        setSingleSyncNote('Could not save this decision: ' + ((err && err.message) || 'unknown error'), 'bad');
      }
      throw err;
    });
    singleSync.latestKey = key;
    singleSync.latestPromise = task;
    singleSync.chain = task.catch(function () {});
    return task;
  }

  function handleSingleDecisionChange() {
    if (!state.lastAi) return;
    state.lastAi.savedCandidate = null;
    setSingleSyncNote('', '');
    updateSingleInterview(null);
    saveSingleCandidate(false).catch(function () {});
  }

  function handleSingleEmailChange() {
    if (!state.lastAi) return;
    state.lastAi.savedCandidate = null;
    setSingleSyncNote('', '');
    updateSingleInterview(null);
    saveSingleCandidate(false).catch(function () {});
  }

  function wireSingleSchedule() {
    var btn = elAiReview.querySelector('#btnSingleSchedule, #btnSingleReschedule');
    if (!btn) return;
    btn.addEventListener('click', function () {
      if (btn.disabled) return;
      var payload = singleCandidatePayload();
      if (!payload || !/^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]{2,}$/.test(payload.email)) {
        setSingleSyncNote('Add a valid candidate email before opening the scheduler.', 'bad');
        var emailInput = elAiReview.querySelector('#singleTo');
        if (emailInput) emailInput.focus();
        return;
      }
      var original = btn.textContent;
      btn.disabled = true;
      btn.textContent = 'Saving candidate…';
      saveSingleCandidate(true).then(function (candidate) {
        if (!candidate) {
          if (btn.isConnected) { btn.disabled = false; btn.textContent = original; }
          return;
        }
        if (typeof global.ATS_SHOW_VIEW === 'function') global.ATS_SHOW_VIEW('interviews');
        if (candidate.status !== 'scheduled' && global.ATS_SCHEDULER && typeof global.ATS_SCHEDULER.openCandidate === 'function') {
          global.ATS_SCHEDULER.openCandidate(candidate.id);
        }
        if (btn.isConnected) { btn.disabled = false; btn.textContent = original; }
      }).catch(function (err) {
        if (btn.isConnected) { btn.disabled = false; btn.textContent = original; }
        if (typeof toast === 'function') toast((err && err.message) || 'Could not save the candidate.', 'bad');
      });
    });
  }

  function wireSingleResult(data, ctx) {
    var r = normalizeAiData(data);
    var decisionSelect = elAiReview.querySelector('#singleDecision');
    if (decisionSelect && r.decision) decisionSelect.value = r.decision;

    var btnCopy = elAiReview.querySelector('#btnCopy');
    if (btnCopy) btnCopy.addEventListener('click', function () {
      copyText(reportText(data, ctx));
      btnCopy.textContent = 'Copied';
      setTimeout(function () { btnCopy.textContent = 'Copy summary'; }, 1400);
    });

    var btnDl = elAiReview.querySelector('#btnDownload');
    if (btnDl) btnDl.addEventListener('click', function () {
      downloadText('ai-analysis.txt', reportText(data, ctx));
    });

    var btnPrint = elAiReview.querySelector('#btnPrint');
    if (btnPrint) btnPrint.addEventListener('click', function () { window.print(); });

    var btnSingle = elAiReview.querySelector('#btnSingleSend');
    if (btnSingle) btnSingle.addEventListener('click', function () {
      var B = global.ATS_BULK;
      if (!B || !B.sendSingle) { elHint.textContent = 'bulk.js is missing — cannot send email.'; return; }
      var to = elAiReview.querySelector('#singleTo').value.trim();
      var decision = elAiReview.querySelector('#singleDecision').value;
      var name = guessResumeName(ctx.resumeText);
      btnSingle.disabled = true;
      var old = btnSingle.textContent;
      btnSingle.textContent = 'Sending…';
      B.sendSingle(decision, to, name, elJd.value, data).catch(function (err) {
        elHint.textContent = (err && err.message) ? err.message : 'Could not send email.';
      }).then(function () {
        btnSingle.disabled = false;
        btnSingle.textContent = old;
        saveSingleCandidate(false).catch(function () {});
      });
    });

    if (decisionSelect) decisionSelect.addEventListener('change', handleSingleDecisionChange);
    var emailInput = elAiReview.querySelector('#singleTo');
    if (emailInput) emailInput.addEventListener('change', handleSingleEmailChange);

    wireSingleSchedule();
    saveSingleCandidate(false).catch(function () {});
  }

  function runAiScreening() {
    if (state.aiBusy) return;
    cancelAiRequest();
    clearAiReview();
    if (!state.ai || !state.ai.checked || !state.ai.configured) {
      elAiReview.innerHTML = renderAiError((state.ai && state.ai.message) || 'AI analysis is not configured.');
      elAiReview.hidden = false;
      elEmpty.hidden = true;
      return;
    }
    if (location.protocol === 'file:' || !global.ATS_PRIVACY) {
      elAiReview.innerHTML = renderAiError('AI analysis needs the hosted web app. Opening index.html directly has no AI service.');
      elAiReview.hidden = false;
      elEmpty.hidden = true;
      return;
    }
    var src = currentInputs();
    var bundle = buildRedactedInputs();
    if (!bundle) {
      refreshGate();
      return;
    }
    var controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    var id = ++state.aiSeq;
    state.aiRequest = { id: id, controller: controller };
    state.aiBusy = true;
    refreshGate();
    elAiReview.innerHTML = renderAiLoading();
    elAiReview.hidden = false;
    elEmpty.hidden = true;

    var timeoutId = setTimeout(function () { if (controller) controller.abort(); }, AI_REQUEST_TIMEOUT_MS);
    function isCurrent() { return !!(state.aiRequest && state.aiRequest.id === id); }

    fetch('/api/analyze', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jobDescription: bundle.jobDescription,
        resumeText: bundle.resumeText,
        consent: true
      }),
      signal: controller ? controller.signal : undefined
    }).then(function (res) {
      return res.json().catch(function () { return null; }).then(function (body) {
        if (!res.ok) {
          var err = new Error((body && body.error) || ('AI analysis failed (HTTP ' + res.status + ').'));
          err.code = body && body.code;
          throw err;
        }
        if (!body || !body.review) throw new Error('AI analysis returned an unexpected response.');
        return body;
      });
    }).then(function (data) {
      if (!isCurrent()) return;
      clearTimeout(timeoutId);
      state.aiRequest = null;
      state.aiBusy = false;
      var ctx = { fileName: state.fileName || 'Pasted resume', resumeText: src.resumeText };
      state.lastAi = { data: data, ctx: ctx };
      elAiReview.innerHTML = renderAiReview(data) + renderSingleTools(data, ctx);
      elAiReview.hidden = false;
      elEmpty.hidden = true;
      wireSingleResult(data, ctx);
      refreshGate();
      if (window.innerWidth < 980) elResults.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }).catch(function (err) {
      if (!isCurrent()) return;
      clearTimeout(timeoutId);
      state.aiRequest = null;
      state.aiBusy = false;
      var message = err && err.name === 'AbortError'
        ? 'AI analysis timed out after ' + Math.round(AI_REQUEST_TIMEOUT_MS / 1000) + ' seconds.'
        : ((err && err.message) || 'AI analysis failed.');
      elAiReview.innerHTML = renderAiError(message);
      elAiReview.hidden = false;
      elEmpty.hidden = true;
      refreshGate();
    });
  }

  function setBusy(busy, p) {
    if (!elProgress) return;
    elProgress.hidden = !busy;
    if (busy) elProgressBar.style.width = Math.round((p || 0) * 100) + '%';
    else elProgressBar.style.width = '0%';
  }

  function handleFile(file) {
    state.file = file;
    state.extraction = null;
    state.fileName = file.name;
    elFileName.textContent = file.name;
    elFileMeta.textContent = (file.size / 1024).toFixed(0) + ' KB · reading…';
    elFileInfo.hidden = false;
    setBusy(true, 0.05);
    elHint.textContent = 'Reading ' + file.name + '…';
    clearAiForInputChange();

    extractFile(file, function (p) { setBusy(true, p); })
      .then(function (res) {
        state.extraction = res;
        var meta = res.meta;
        var bits = [meta.kind.toUpperCase()];
        if (meta.pages) bits.push(meta.pages + (meta.pages > 1 ? ' pages' : ' page'));
        bits.push(wordCount(res.text) + ' words extracted');
        if (meta.scanned) bits.push('looks scanned');
        elFileMeta.textContent = bits.join(' · ');
        if (meta.scanned || wordCount(res.text) < 10) {
          elFileMeta.textContent += ' — almost no text could be read.';
        }
        clearAiForInputChange();
      })
      .catch(function (err) {
        state.extraction = null;
        elFileMeta.textContent = 'Could not read this file.';
        clearAiForInputChange();
        elHint.textContent = err.message || String(err);
      })
      .then(function () { setBusy(false); });
  }

  elDrop.addEventListener('click', function () { elFileInput.click(); });
  elDrop.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); elFileInput.click(); } });
  elFileInput.addEventListener('change', function () { if (elFileInput.files && elFileInput.files[0]) handleFile(elFileInput.files[0]); });

  ['dragenter', 'dragover'].forEach(function (ev) {
    elDrop.addEventListener(ev, function (e) { e.preventDefault(); elDrop.classList.add('dragover'); });
  });
  ['dragleave', 'drop'].forEach(function (ev) {
    elDrop.addEventListener(ev, function (e) { e.preventDefault(); elDrop.classList.remove('dragover'); });
  });
  elDrop.addEventListener('drop', function (e) {
    var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    if (f) handleFile(f);
  });
  document.addEventListener('dragover', function (e) { e.preventDefault(); });
  document.addEventListener('drop', function (e) { e.preventDefault(); });

  // Paste anywhere on the page = load the file
  window.addEventListener('paste', function (e) {
    var t = e.target;
    if (t && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT')) return;
    var items = e.clipboardData && e.clipboardData.files;
    if (items && items[0]) { e.preventDefault(); handleFile(items[0]); }
  });

  $('#btnClearFile').addEventListener('click', function () {
    state.file = null; state.extraction = null; state.fileName = '';
    elFileInfo.hidden = true; elFileInput.value = '';
    refreshGate();
    clearAiForInputChange();
  });

  elJd.addEventListener('input', function () {
    elJdCount.textContent = wordCount(elJd.value) + ' words';
    refreshGate();
    clearAiForInputChange();
  });
  elResumeText.addEventListener('input', function () {
    state.extraction = null;
    refreshGate();
    clearAiForInputChange();
  });

  elAnalyze.addEventListener('click', function () {
    var src = currentInputs();
    if (!state.ai || !state.ai.configured) { refreshGate(); return; }
    if (!inputsReadyForAi(src.jdText, src.resumeText)) { refreshGate(); return; }
    runAiScreening();
  });

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).catch(function () { legacyCopy(text); });
    } else legacyCopy(text);
  }

  function legacyCopy(text) {
    var ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); } catch (e) {}
    document.body.removeChild(ta);
  }

  function downloadText(name, text) {
    var blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
  }

  // (Load-sample button removed per user request.)

  $('#btnReset').addEventListener('click', function () {
    // One Reset button in the top-right: it clears whichever page is showing.
    if (!$('#view-bulk').hidden && global.ATS_BULK && global.ATS_BULK.reset) { global.ATS_BULK.reset(); return; }
    cancelAiRequest();
    clearAiReview();
    elJd.value = ''; elResumeText.value = '';
    elJdCount.textContent = '0 words';
    state.file = null; state.extraction = null; state.fileName = '';
    elFileInfo.hidden = true; elFileInput.value = '';
    refreshGate();
  });

  // ---- top-level view switch (single / bulk / scheduler / add interview) ----
  function showView(name) {
    Array.prototype.forEach.call(document.querySelectorAll('.vtab'), function (b) {
      var active = b.getAttribute('data-view') === name;
      b.classList.toggle('active', active);
      b.setAttribute('aria-selected', active ? 'true' : 'false');
      b.tabIndex = active ? 0 : -1;
    });
    $('#view-single').hidden = name !== 'single';
    $('#view-bulk').hidden = name !== 'bulk';
    var ivView = $('#view-interviews');
    if (ivView) ivView.hidden = name !== 'interviews';
    var addView = $('#view-add-interview');
    if (addView) addView.hidden = name !== 'add-interview';
    var resetBtn = $('#btnReset');
    if (resetBtn) resetBtn.hidden = name === 'interviews' || name === 'add-interview';
    if (name === 'bulk' && global.ATS_BULK && global.ATS_BULK.onShow) global.ATS_BULK.onShow();
    if ((name === 'interviews' || name === 'add-interview') && global.ATS_SCHEDULER && global.ATS_SCHEDULER.onShow) global.ATS_SCHEDULER.onShow(name);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // ---- sidebar: desktop collapse rail, mobile drawer, toasts ----
  (function initSidebar() {
    var shell = document.querySelector('.app-shell');
    var nav = document.getElementById('workspaceNav');
    var toggle = document.getElementById('sidebarToggle');
    var mobileToggle = document.getElementById('mobileNavToggle');
    var backdrop = document.getElementById('sidebarBackdrop');
    var tabs = Array.prototype.slice.call(document.querySelectorAll('.vtab'));
    var COLLAPSE_KEY = 'ats.sidebar.collapsed';
    var collapsed = false;
    var drawerOpen = false;
    try { collapsed = localStorage.getItem(COLLAPSE_KEY) === '1'; } catch (e) {}
    function mobile() { return window.innerWidth <= 860; }
    tabs.forEach(function (tab) {
      var label = tab.querySelector('.vtab-label');
      if (label) tab.setAttribute('title', label.textContent.trim());
      tab.tabIndex = tab.classList.contains('active') ? 0 : -1;
    });
    function apply() {
      var isMobile = mobile();
      if (!isMobile) drawerOpen = false;
      if (shell) shell.classList.toggle('is-collapsed', collapsed && !isMobile);
      if (backdrop) backdrop.hidden = !(isMobile && drawerOpen);
      document.body.classList.toggle('sidebar-open', isMobile && drawerOpen);
      if (nav) nav.setAttribute('aria-hidden', String(isMobile && !drawerOpen));
      if (mobileToggle) mobileToggle.setAttribute('aria-expanded', String(isMobile && drawerOpen));
      if (toggle) {
        var expanded = isMobile ? drawerOpen : !collapsed;
        var label = isMobile
          ? (drawerOpen ? 'Close navigation' : 'Open navigation')
          : (collapsed ? 'Expand sidebar' : 'Collapse sidebar');
        toggle.setAttribute('aria-expanded', String(expanded));
        toggle.setAttribute('aria-label', label);
        toggle.setAttribute('title', label);
      }
    }
    function setDrawer(open, returnFocus) {
      if (!mobile()) { apply(); return; }
      drawerOpen = !!open;
      apply();
      if (drawerOpen) {
        var active = nav ? nav.querySelector('.vtab.active') : null;
        if (active) setTimeout(function () { try { active.focus(); } catch (e) {} }, 40);
      } else if (returnFocus && mobileToggle) {
        try { mobileToggle.focus(); } catch (e) {}
      }
    }
    if (toggle) toggle.addEventListener('click', function () {
      if (mobile()) {
        var wasOpen = drawerOpen;
        setDrawer(!drawerOpen, wasOpen);
      } else {
        collapsed = !collapsed;
        try { localStorage.setItem(COLLAPSE_KEY, collapsed ? '1' : '0'); } catch (e) {}
        apply();
      }
    });
    if (mobileToggle) mobileToggle.addEventListener('click', function () { setDrawer(!drawerOpen, drawerOpen); });
    if (backdrop) backdrop.addEventListener('click', function () { setDrawer(false, true); });
    tabs.forEach(function (tab) {
      tab.addEventListener('click', function () { if (mobile() && drawerOpen) setDrawer(false, false); });
    });
    if (nav) nav.addEventListener('keydown', function (e) {
      var key = e.key;
      if (['ArrowDown', 'ArrowRight', 'ArrowUp', 'ArrowLeft', 'Home', 'End'].indexOf(key) < 0) return;
      var idx = tabs.indexOf(document.activeElement);
      if (idx < 0) return;
      e.preventDefault();
      var next = key === 'Home' ? 0 : key === 'End' ? tabs.length - 1
        : (key === 'ArrowDown' || key === 'ArrowRight') ? (idx + 1) % tabs.length : (idx - 1 + tabs.length) % tabs.length;
      tabs[next].focus();
      showView(tabs[next].getAttribute('data-view'));
    });
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && mobile() && drawerOpen) {
        e.preventDefault();
        setDrawer(false, true);
      }
    });
    var wasMobile = mobile();
    window.addEventListener('resize', function () {
      var nowMobile = mobile();
      if (nowMobile !== wasMobile) {
        wasMobile = nowMobile;
        if (!nowMobile) drawerOpen = false;
        apply();
      }
    });
    apply();
  })();

  // Delegated so AI result tabs work in the single view and in bulk detail modals.
  document.addEventListener('click', function (e) {
    var tab = e.target && e.target.closest ? e.target.closest('.ai-review .tab') : null;
    if (!tab) return;
    var review = tab.closest('.ai-review');
    var name = tab.getAttribute('data-tab');
    if (!review || !name) return;
    Array.prototype.forEach.call(review.querySelectorAll('.tab'), function (b) {
      var active = b === tab;
      b.classList.toggle('active', active);
      b.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    Array.prototype.forEach.call(review.querySelectorAll('.tabpane'), function (p) {
      p.hidden = p.getAttribute('data-pane') !== name;
    });
  });
  Array.prototype.forEach.call(document.querySelectorAll('.vtab'), function (b) {
    b.addEventListener('click', function () { showView(b.getAttribute('data-view')); });
  });
  global.ATS_SHOW_VIEW = showView;

  /* ---------- best-effort: stop the LOCAL mail server when the page closes ----------
     On a hosted URL (Vercel) there is no local server to stop, so do nothing. */
  window.addEventListener('beforeunload', function () {
    if (window.location.protocol !== 'file:') return;
    try {
      navigator.sendBeacon('http://127.0.0.1:8787/api/stop');
    } catch (e) {
      try { fetch('http://127.0.0.1:8787/api/stop', { method: 'POST', keepalive: true }); } catch (e2) { /* ignore */ }
    }
  });

  global.ATS_APP = {
    esc: esc,
    extractFile: extractFile,
    cleanExtractedText: cleanExtractedText,
    stripPageArtifacts: stripPageArtifacts,
    columnSplitX: columnSplitX,
    itemsToText: itemsToText,
    groupLines: groupLines,
    lineToText: lineToText,
    isHeading: isHeading,
    renderAiReview: renderAiReview,
    renderSingleTools: renderSingleTools,
    renderSingleInterviewCta: renderSingleInterviewCta,
    reportText: reportText,
    guessEmail: guessEmail,
    guessResumeName: guessResumeName,
    getSingleSelectedCandidate: getSingleSelectedCandidate,
    updateSingleInterview: updateSingleInterview,
    toast: toast
  };

  refreshGate();
  checkAiStatus(false);

})(typeof window !== 'undefined' ? window : globalThis);
