/* Client contract + helper checks for the AI workspace and database-backed scheduler.
   Run: node test/client.test.js */
'use strict';

const fs = require('fs');
const path = require('path');
const assert = require('assert');

const root = path.join(__dirname, '..');
const A = require(path.join(root, 'app.js'));

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    passed++;
  } catch (err) {
    failed++;
    console.error('FAIL: ' + name + '\n  ' + (err && err.stack ? err.stack.split('\n').slice(0, 4).join('\n  ') : err));
  }
}

function read(rel) {
  return fs.readFileSync(path.join(root, rel), 'utf8');
}

function sample(overrides) {
  const review = Object.assign({
    score: 84,
    decision: 'select',
    summary: 'Strong finance analyst match.',
    matched_requirements: [{ requirement: 'Advanced Excel', evidence: 'Built monthly variance models.' }],
    missing_requirements: [{ requirement: 'SQL', why: 'No SQL experience is shown.' }],
    strengths: ['Owns month-end close'],
    concerns: ['Limited SQL exposure'],
    suggested_edits: [{ issue: 'Quantify reporting work', suggestion: 'Add report volume and time saved.' }],
    skills: {
      tools: ['Excel', 'Power BI'],
      languages: ['SQL'],
      technical: ['Variance analysis'],
      required: ['Advanced Excel', 'SQL', 'Power BI'],
      matched: ['Advanced Excel', 'Power BI'],
      gaps: ['SQL']
    }
  }, overrides || {});
  return { review: review, model: 'test-model', routedVia: 'provider/model' };
}

const singleCtx = {
  resumeText: 'Priya Ramesh\npriya@example.com\nAnalyst',
  fileName: 'priya.txt'
};

/* ---------- exports ---------- */

test('app.js exports the expected pure helpers', () => {
  ['cleanExtractedText', 'stripPageArtifacts', 'columnSplitX', 'itemsToText', 'groupLines', 'lineToText',
    'isHeading', 'guessResumeName', 'guessEmail', 'esc', 'renderAiReview', 'renderSingleTools',
    'renderSingleInterviewCta', 'reportText', 'getSingleSelectedCandidate', 'updateSingleInterview', 'toast', 'extractFile']
    .forEach((k) => assert.strictEqual(typeof A[k], 'function', k));
});

/* ---------- candidate helpers ---------- */

test('esc escapes HTML metacharacters', () => {
  assert.strictEqual(A.esc('<b>"x" & \'y\'</b>'), '&lt;b&gt;&quot;x&quot; &amp; \'y\'&lt;/b&gt;');
  assert.strictEqual(A.esc(null), '');
});

test('guessEmail finds an email or returns empty', () => {
  assert.strictEqual(A.guessEmail('Reach me at Priya.Ramesh+hr@example.co.in today'), 'Priya.Ramesh+hr@example.co.in');
  assert.strictEqual(A.guessEmail('no email here'), '');
});

test('guessResumeName reads a name line and skips contact/headings', () => {
  assert.strictEqual(A.guessResumeName('priya.ramesh@example.com\nPriya Ramesh\nAnalyst'), 'Priya Ramesh');
  assert.strictEqual(A.guessResumeName('RESUME\nProfile\nJane Doe'), 'Jane Doe');
  assert.strictEqual(A.guessResumeName(''), 'Candidate');
});

/* ---------- extraction helpers ---------- */

test('cleanExtractedText normalises punctuation, bullets and split hyphenation', () => {
  const out = A.cleanExtractedText('manage-\nment\u00a0\u201cquoted\u201d\r\n\u25CF first item\r\n\r\n\r\nnext');
  assert.ok(out.includes('management'), out);
  assert.ok(out.includes('"quoted"'), out);
  assert.ok(out.includes('- first item'), out);
  assert.ok(!out.includes('\r'), out);
  assert.ok(!out.includes('\n\n\n'), out);
});

test('stripPageArtifacts removes page numbers and repeated running headers', () => {
  const out = A.stripPageArtifacts([
    'resume - priya\nPage 1\nExperience A\nEducation A',
    'resume - priya\nPage 2\nExperience B\nEducation B'
  ]);
  assert.strictEqual(out.length, 2);
  assert.ok(!out.join('\n').includes('Page 1'));
  assert.ok(!out.join('\n').includes('Page 2'));
  assert.ok(out[0].includes('Experience A'));
  assert.ok(out[1].includes('Experience B'));
});

test('isHeading recognises plain section/title lines', () => {
  assert.strictEqual(A.isHeading('WORK EXPERIENCE'), true);
  assert.strictEqual(A.isHeading('Skills'), true);
  assert.strictEqual(A.isHeading('a lower-case sentence with too many words in it'), false);
});

test('groupLines and lineToText join positioned items in reading order', () => {
  const items = [
    { str: 'World', transform: [1, 0, 0, 10, 62, 100], width: 24 },
    { str: 'Hello', transform: [1, 0, 0, 10, 10, 100], width: 24 },
    { str: 'Second', transform: [1, 0, 0, 10, 10, 80], width: 30 }
  ];
  const lines = A.groupLines(items);
  assert.strictEqual(lines.length, 2);
  assert.strictEqual(A.lineToText(lines[0]), 'Hello World');
  assert.strictEqual(A.itemsToText(items), 'Hello World\nSecond');
});

test('itemsToText reads a two-column layout column-by-column', () => {
  const items = [];
  for (let i = 0; i < 10; i++) {
    items.push({ str: 'Left' + i, transform: [1, 0, 0, 10, 10, 300 - i * 16], width: 30 });
    items.push({ str: 'Right' + i, transform: [1, 0, 0, 10, 220, 300 - i * 16], width: 34 });
  }
  assert.ok(A.columnSplitX(items) !== null);
  const out = A.itemsToText(items);
  assert.ok(out.indexOf('Left9') < out.indexOf('Right9'), out);
});

/* ---------- AI rendering ---------- */

test('renderAiReview renders the complete AI result', () => {
  const html = A.renderAiReview(sample());
  assert.ok(html.includes('data-ai-decision="select"'));
  assert.ok(html.includes('>84<'));
  assert.ok(html.includes('SELECT'));
  assert.ok(html.includes('<h2>Selected</h2>'));
  assert.ok(!html.includes('High risk of rejection'));
  assert.ok(html.includes('Strong finance analyst match.'));
  assert.ok(html.includes('Advanced Excel'));
  assert.ok(html.includes('Built monthly variance models.'));
  assert.ok(html.includes('SQL'));
  assert.ok(html.includes('No SQL experience is shown.'));
  assert.ok(html.includes('Owns month-end close'));
  assert.ok(html.includes('Limited SQL exposure'));
  assert.ok(!html.includes('Quantify reporting work'));
  assert.ok(!html.includes('Add report volume and time saved.'));
  assert.ok(html.includes('test-model'));
  assert.ok(html.includes('provider/model'));
  assert.ok(html.includes('class="score-head"'));
  assert.ok(html.includes('class="ring"'));
  assert.ok(html.includes('class="kpi"'));
  assert.ok(html.includes('AI DECISION: SELECT'));
  assert.ok(html.includes('AI matched requirements'));
  assert.ok(html.includes('data-shortlist="select"'));
  assert.ok(html.includes('AI shortlist'));
  assert.ok(html.includes('data-tab="skills"'));
  assert.ok(html.includes('data-tab="matched"'));
  assert.ok(html.includes('data-tab="missing"'));
  assert.ok(html.includes('data-tab="strengths"'));
  assert.ok(html.includes('data-tab="concerns"'));
  assert.ok(!html.includes('data-tab="suggestions"'));
  assert.ok(!html.includes('Fix list'));
  assert.ok(html.includes('data-pane="skills" role="tabpanel"'));
  assert.ok(html.includes('data-pane="matched" role="tabpanel" hidden'));
  assert.ok(html.includes('data-pane="missing" role="tabpanel" hidden'));
  assert.ok(html.includes('data-skill-group="matched"'));
  assert.ok(html.includes('data-skill-group="gaps"'));
  assert.ok(html.includes('data-skill-group="required"'));
  assert.ok(html.includes('data-skill-group="tools"'));
  assert.ok(html.includes('data-skill-group="languages"'));
  assert.ok(html.includes('data-skill-group="technical"'));
  assert.ok(html.includes('Matched skills'));
  assert.ok(html.includes('Gap skills'));
  assert.ok(html.includes('Required skills'));
  assert.ok(html.includes('Tools'));
  assert.ok(html.includes('Languages'));
  assert.ok(html.includes('Technical skills'));
  assert.ok(html.includes('Excel'));
  assert.ok(html.includes('Power BI'));
  assert.ok(html.includes('Variance analysis'));
  assert.ok(!html.includes('Keyword coverage'));
  assert.ok(!html.includes('What the ATS sees'));
});

test('renderAiReview escapes untrusted AI text and clamps scores', () => {
  const html = A.renderAiReview(sample({
    score: 250,
    decision: 'reject',
    summary: '<img src=x onerror=alert(1)>',
    matched_requirements: [{ requirement: '<script>x</script>', evidence: 'a & b' }],
    missing_requirements: [],
    strengths: [],
    concerns: [],
    suggested_edits: []
  }));
  assert.ok(html.includes('>100<'), 'score clamps to 100');
  assert.ok(html.includes('<h2>Rejected</h2>'));
  assert.ok(html.includes('data-ai-decision="reject"'));
  assert.ok(!html.includes('AI DECISION'));
  assert.ok(!html.includes('grade-chip'));
  assert.ok(!html.includes('data-shortlist'));
  assert.ok(!html.includes('AI shortlist'));
  assert.ok(!html.includes('High risk of rejection'));
  assert.ok(!html.includes('<img src=x'));
  assert.ok(!html.includes('<script>x</script>'));
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(html.includes('a &amp; b'));
  assert.ok(html.includes('No missing requirements returned.'));
});

test('renderAiReview handles a wrapper with no review safely', () => {
  const html = A.renderAiReview(null);
  assert.ok(html.includes('data-ai-review="1"'));
  assert.ok(html.includes('No strengths returned.'));
  assert.ok(html.includes('No matched skills returned.'));
  assert.ok(!html.includes('undefined'));
  assert.ok(!html.includes('Fix list'));
});

test('renderAiReview hides only the rejected decision chip and shortlist strip', () => {
  const html = A.renderAiReview(sample({ score: 41, decision: 'reject' }));
  assert.ok(html.includes('<h2>Rejected</h2>'));
  assert.ok(html.includes('class="ring"'));
  assert.ok(html.includes('class="kpi"'));
  assert.ok(html.includes('data-tab="skills"'));
  assert.ok(!html.includes('grade-chip'));
  assert.ok(!html.includes('AI DECISION'));
  assert.ok(!html.includes('shortlist-line'));
  assert.ok(!html.includes('AI shortlist'));
});

test('renderAiReview derives skill lists from requirements when skills are absent', () => {
  const html = A.renderAiReview(sample({ skills: undefined }));
  assert.ok(html.includes('data-skill-group="matched"'));
  assert.ok(html.includes('data-skill-group="gaps"'));
  assert.ok(html.includes('Advanced Excel'));
  assert.ok(html.includes('SQL'));
  assert.ok(html.includes('No tools returned.'));
  assert.ok(html.includes('data-skill-group="required"'));
});

test('reportText includes all AI sections and no local ATS sections', () => {
  const txt = A.reportText(sample(), { fileName: 'priya.docx' });
  assert.ok(txt.includes('AI RESUME ANALYSIS'));
  assert.ok(txt.includes('File: priya.docx'));
  assert.ok(txt.includes('SCORE: 84/100'));
  assert.ok(txt.includes('DECISION: SELECT'));
  assert.ok(txt.includes('MATCHED SKILLS (2):'));
  assert.ok(txt.includes('GAP SKILLS (1):'));
  assert.ok(txt.includes('REQUIRED SKILLS (3):'));
  assert.ok(txt.includes('TOOLS (2):'));
  assert.ok(txt.includes('LANGUAGES (1):'));
  assert.ok(txt.includes('TECHNICAL SKILLS (1):'));
  assert.ok(txt.includes('MATCHED REQUIREMENTS (1):'));
  assert.ok(txt.includes('MISSING REQUIREMENTS (1):'));
  assert.ok(txt.includes('STRENGTHS (1):'));
  assert.ok(txt.includes('CONCERNS (1):'));
  assert.ok(!txt.includes('SUGGESTED EDITS'));
  assert.ok(!txt.includes('Quantify reporting work'));
  assert.ok(txt.includes('Advanced Excel — Built monthly variance models.'));
  assert.ok(!/human review required/i.test(txt));
  assert.ok(!/requirement coverage/i.test(txt));
  assert.ok(!/local ats/i.test(txt));
});

/* ---------- single-result controls ---------- */

test('renderSingleTools renders email + outcome controls from a rejected AI decision', () => {
  const html = A.renderSingleTools(sample({ decision: 'reject' }), singleCtx);
  assert.ok(html.includes('id="singleTo"'));
  assert.ok(html.includes('value="priya@example.com"'));
  assert.ok(html.includes('id="singleDecision"'));
  assert.ok(/<option value="reject" selected>Rejected<\/option>/.test(html));
  assert.ok(html.includes('id="btnSingleSend"'));
  assert.ok(html.includes('id="btnCopy"'));
  assert.ok(html.includes('id="btnDownload"'));
  assert.ok(html.includes('id="btnPrint"'));
  assert.ok(html.includes('id="singleInterviewCtaSlot"'));
  assert.ok(html.includes('id="singleSyncNote"'));
  assert.ok(!html.includes('data-single-interview="1"'), 'rejected candidates do not get an interview CTA');
  assert.ok(!html.includes('id="btnSingleSchedule"'));
  assert.ok(!html.includes('id="btnSingleReschedule"'));
  assert.ok(!html.includes('Ready to interview?'));
  assert.ok(!/requirement coverage/i.test(html));
  assert.ok(!/human review required/i.test(html));
});

test('renderSingleTools offers scheduling only for selected candidates', () => {
  const selected = A.renderSingleTools(sample({ decision: 'select' }), singleCtx);
  assert.ok(selected.includes('id="singleInterviewCta"'));
  assert.ok(selected.includes('data-single-interview="1"'));
  assert.ok(selected.includes('id="btnSingleSchedule"'));
  assert.ok(selected.includes('Ready to interview?'));
  assert.ok(selected.includes('Schedule interview'));
  assert.ok(!selected.includes('id="btnSingleReschedule"'));
});

test('renderSingleInterviewCta reflects database candidate status', () => {
  const empty = A.renderSingleInterviewCta(null);
  assert.ok(empty.includes('id="singleInterviewCta"'));
  assert.ok(empty.includes('id="btnSingleSchedule"'));
  assert.ok(empty.includes('Schedule interview'));

  const scheduled = A.renderSingleInterviewCta({ status: 'scheduled' });
  assert.ok(scheduled.includes('id="singleInterviewCta"'));
  assert.ok(scheduled.includes('Interview scheduled'));
  assert.ok(scheduled.includes('id="btnSingleReschedule"'));
  assert.ok(scheduled.includes('Open interview scheduler'));
  assert.ok(!scheduled.includes('id="btnSingleSchedule"'));

  const interviewed = A.renderSingleInterviewCta({ status: 'interviewed' });
  assert.ok(interviewed.includes('id="singleInterviewCta"'));
  assert.ok(interviewed.includes('Interview completed'));
  assert.ok(interviewed.includes('id="btnSingleSchedule"'));
  assert.ok(interviewed.includes('Schedule next interview'));
  assert.ok(!interviewed.includes('id="btnSingleReschedule"'));
});

/* ---------- source-level contracts ---------- */

const appSrc = read('app.js');
const bulkSrc = read('bulk.js');
const ivSrc = read('interviews.js');
const htmlSrc = read('index.html');
const cssSrc = read('app.css');

test('app.js is AI-only, syncs Single decisions, and exposes the browser bridge', () => {
  assert.ok(appSrc.includes('global.ATS_APP'));
  assert.ok(appSrc.includes("fetch('/api/analyze'"));
  assert.ok(appSrc.includes("fetch('/api/status'"));
  assert.ok(appSrc.includes("fetch('/api/candidates'"));
  assert.ok(appSrc.includes('renderAiError'));
  assert.ok(appSrc.includes('getSingleSelectedCandidate'));
  assert.ok(appSrc.includes('updateSingleInterview'));
  assert.ok(appSrc.includes('saveSingleCandidate'));
  assert.ok(appSrc.includes('singlePayloadKey'));
  assert.ok(appSrc.includes("candidate.status === 'scheduled'"));
  assert.ok(appSrc.includes("candidate.status === 'interviewed'"));
  assert.ok(appSrc.includes('ATS_SCHEDULER'));
  assert.ok(appSrc.includes('ATS_SHOW_VIEW'));
  assert.ok(appSrc.includes('JD_MIN = 20, JD_MAX = 12000, RESUME_MIN = 40, RESUME_MAX = 16000'));
  assert.ok(!/ATS_ENGINE/.test(appSrc));
  assert.ok(!/Human review required/i.test(appSrc));
  assert.ok(!/Requirement coverage/i.test(appSrc));
  assert.ok(!/compromise|onet-skills|samples\.js/.test(appSrc));
  ['openScheduleInterview', 'ivInterviewName', 'ivInterviewerEmail', 'ivInterviewerRole', 'ivProvider',
    'ivInterviewTypeList', 'copyInterviewLink', 'schedule-modal', 'ivScheduleAgain'].forEach((legacy) => {
    assert.ok(!appSrc.includes(legacy), 'app.js should not contain legacy scheduler code: ' + legacy);
  });
});

test('app.js has accessible collapsible and mobile sidebar behavior', () => {
  assert.ok(appSrc.includes("var COLLAPSE_KEY = 'ats.sidebar.collapsed'"));
  assert.ok(appSrc.includes('function initSidebar()'));
  assert.ok(appSrc.includes('window.innerWidth <= 860'));
  assert.ok(appSrc.includes("tab.tabIndex = tab.classList.contains('active') ? 0 : -1"));
  assert.ok(appSrc.includes('b.tabIndex = active ? 0 : -1'));
  assert.ok(appSrc.includes("'ArrowDown'"));
  assert.ok(appSrc.includes("e.key === 'Escape' && mobile() && drawerOpen"));
  assert.ok(appSrc.includes('sidebarBackdrop'));
  assert.ok(appSrc.includes('mobileNavToggle'));
  assert.ok(appSrc.includes('sidebarToggle'));
  assert.ok(appSrc.includes('aria-expanded'));
  assert.ok(appSrc.includes('aria-hidden'));
  assert.ok(appSrc.includes("name === 'interviews' || name === 'add-interview'"));
});

test('bulk.js uses AI results only, syncs decisions to candidates, and opens the scheduler', () => {
  assert.ok(bulkSrc.includes('global.ATS_BULK'));
  assert.ok(bulkSrc.includes('AI_FATAL_CODES'));
  assert.ok(bulkSrc.includes('AI_STOPPED'));
  assert.ok(bulkSrc.includes('RESUME_LIMIT'));
  assert.ok(bulkSrc.includes('AI_CONCURRENCY = 3'));
  assert.ok(bulkSrc.includes('AI_REQUEST_TIMEOUT_MS = 65000'));
  assert.ok(bulkSrc.includes('E.renderAiReview'));
  assert.ok(bulkSrc.includes("'ai_status', 'ai_score', 'ai_grade', 'ai_decision', 'manual_override'"));
  assert.ok(bulkSrc.includes('function sendSingle(decision, to, name, jdText, ai)'));
  assert.ok(bulkSrc.includes('getSelectedCandidates: listSelectedCandidates'));
  assert.ok(bulkSrc.includes('syncCandidate: function (c, force)'));
  assert.ok(bulkSrc.includes('candidateSyncPayload'));
  assert.ok(bulkSrc.includes('queueCandidateSync'));
  assert.ok(bulkSrc.includes('syncCandidateQuietly'));
  assert.ok(bulkSrc.includes('openSchedulerForCandidate'));
  assert.ok(bulkSrc.includes("fetch(API + '/api/candidates'"));
  assert.ok(bulkSrc.includes("fetch(API + '/api/send'"));
  assert.ok(bulkSrc.includes('data-act="schedule"'));
  assert.ok(bulkSrc.includes("c.dbStatus === 'scheduled'"));
  assert.ok(bulkSrc.includes("c.dbStatus === 'interviewed'"));
  assert.ok(bulkSrc.includes('dbStatus: c.dbStatus'));
  assert.ok(bulkSrc.includes('syncCandidateQuietly(c)'));
  assert.ok(bulkSrc.includes('candidate.ai = { status: \'done\', score: ai.review.score, decision: decision }'));
  assert.ok(!/ATS_ENGINE|localScore|moveAuto|\bthreshold\b/.test(bulkSrc));
  ['openScheduleInterview', 'getMeetingStatus', 'getDatabaseStatus', 'INTERVIEW_TYPES',
    "fetch(API + '/api/interview'", 'ivInterviewName', 'ivInterviewerEmail', 'ivInterviewerRole',
    'ivInterviewTypeList', 'ivProvider', 'ats.interviewers.v1', 'ats.manualInterviews.v1'].forEach((legacy) => {
    assert.ok(!bulkSrc.includes(legacy), 'bulk.js should not contain legacy scheduler code: ' + legacy);
  });
});

test('index.html uses the database-backed scheduler and interviewer views', () => {
  assert.ok(!/id="report"/.test(htmlSrc));
  assert.ok(!/compromise|onet-skills|samples\.js/.test(htmlSrc));
  assert.ok(!/threshold|moveAi/i.test(htmlSrc));
  assert.ok(htmlSrc.includes('id="lanePending"'));
  assert.ok(htmlSrc.includes('id="laneSelect"'));
  assert.ok(htmlSrc.includes('id="laneReject"'));
  assert.strictEqual((htmlSrc.match(/class="lane-body"/g) || []).length, 3);
  assert.ok(htmlSrc.includes('class="bulk-ai-actions"'));
  assert.ok(htmlSrc.includes('id="btnStopAi"'));
  assert.ok(htmlSrc.includes('id="btnRetryAi"'));
  assert.ok(htmlSrc.includes('id="btnExportCsv"'));
  assert.ok(htmlSrc.includes('The Hiring Desk — AI Resume Screening'));
  assert.ok(htmlSrc.indexOf('privacy.js') < htmlSrc.indexOf('app.js'));
  assert.ok(htmlSrc.indexOf('app.js') < htmlSrc.indexOf('bulk.js'));
  assert.ok(htmlSrc.indexOf('bulk.js') < htmlSrc.indexOf('interviews.js'));
  assert.ok(htmlSrc.includes('PostgreSQL database'));
  assert.ok(htmlSrc.includes('Resume text is parsed in your browser and never stored'));
  assert.ok(!/Supabase/i.test(htmlSrc));
});

test('index.html has the accessible workspace sidebar and all four views', () => {
  assert.ok(htmlSrc.includes('class="app-shell"'));
  assert.ok(htmlSrc.includes('id="workspaceNav"'));
  assert.ok(htmlSrc.includes('id="sidebarToggle"'));
  assert.ok(htmlSrc.includes('id="mobileNavToggle"'));
  assert.ok(htmlSrc.includes('id="sidebarBackdrop"'));
  assert.ok(htmlSrc.includes('id="toastRoot"'));
  assert.ok(htmlSrc.includes('role="tablist"'));
  assert.ok(htmlSrc.includes('aria-orientation="vertical"'));
  ['single', 'bulk', 'interviews', 'add-interview'].forEach((view) => {
    assert.ok(htmlSrc.includes('id="tab-' + view + '"'), view);
    assert.ok(htmlSrc.includes('data-view="' + view + '"'), view);
    assert.ok(htmlSrc.includes('aria-controls="view-' + view + '"'), view);
    assert.ok(htmlSrc.includes('id="view-' + view + '"'), view);
    assert.ok(htmlSrc.includes('aria-labelledby="tab-' + view + '"'), view);
  });
  assert.ok(htmlSrc.includes('<span class="vtab-label">Single check</span>'));
  assert.ok(htmlSrc.includes('<span class="vtab-label">Bulk screen &amp; email</span>'));
  assert.ok(htmlSrc.includes('<span class="vtab-label">Interview scheduler</span>'));
  assert.ok(htmlSrc.includes('<span class="vtab-label">Add interviewer</span>'));
  assert.ok(!/data-num/.test(htmlSrc), 'sidebar step numbers are removed');
  assert.ok(!htmlSrc.includes('class="step"'), 'heading step numbers are removed');
  assert.ok(!htmlSrc.includes('id="btnGoSingle"'));
  assert.ok(!htmlSrc.includes('id="btnGoBulk"'));
});

test('index.html scheduler view has status, manual candidate, schedule form, and added interviews', () => {
  [
    'ivSelectedPanel', 'ivCount', 'ivStats', 'ivConfigStatus', 'ivGoogleWarning', 'ivSchedulerList',
    'manualCandidateDetails', 'manualCandidateForm', 'manualCandidateName', 'manualCandidateEmail',
    'manualCandidateRole', 'manualCandidateStatus', 'btnManualCandidate',
    'ivSchedulePanel', 'ivScheduleForm', 'ivSchedCandidateId', 'ivSchedCandidate', 'ivSchedInterviewer',
    'ivSchedRound', 'ivSchedDate', 'ivSchedTime', 'ivSchedDuration', 'ivSchedTimezone',
    'ivSchedSendDate', 'ivSchedSendTime', 'ivSchedProvider', 'ivScheduleHint', 'ivSchedError',
    'ivSchedCancel', 'ivSchedSubmit', 'ivAddedPanel', 'ivAddedCount', 'ivInterviewList'
  ].forEach((id) => assert.ok(htmlSrc.includes('id="' + id + '"'), 'missing #' + id));
  assert.ok(htmlSrc.includes('id="ivSchedulePanel" hidden'));
  assert.ok(htmlSrc.includes('<option value="google" selected>Google Meet</option>'));
  assert.ok(htmlSrc.includes('<option value="jitsi">Jitsi Meet</option>'));
  assert.ok(htmlSrc.includes('Add candidate manually'));
  assert.ok(htmlSrc.includes('Google Meet creates a Google Calendar event with a Meet link'));
  ['btnAddInterview', 'manualInterviewList', 'manualCandidateSelect', 'manualInterviewerSelect',
    'manualConfigStatus', 'ivInterviewerEmail', 'ivInterviewerRole', 'ivProvider',
    'ivInterviewName', 'ivInterviewTypeList', 'ivMailStatus'].forEach((id) => {
    assert.ok(!htmlSrc.includes('id="' + id + '"'), 'legacy #' + id + ' should be removed');
  });
});

test('index.html interviewer view has database-backed add/edit/delete controls', () => {
  [
    'interviewerForm', 'interviewerId', 'interviewerName', 'interviewerRole', 'interviewerEmail',
    'interviewerFormStatus', 'btnCancelInterviewerEdit', 'btnSaveInterviewer', 'interviewerCount',
    'interviewerListStatus', 'interviewerList'
  ].forEach((id) => assert.ok(htmlSrc.includes('id="' + id + '"'), 'missing #' + id));
  assert.ok(htmlSrc.includes('Saved to your database and available in the interview scheduler.'));
  assert.ok(htmlSrc.includes('Interviewers with upcoming interviews cannot be deleted'));
});

test('interviews.js is database-backed, validates scheduling, and never stores interviews locally', () => {
  assert.ok(ivSrc.includes('global.ATS_SCHEDULER'));
  ['/api/status', '/api/candidates', '/api/interviewers', '/api/interviews'].forEach((path) => {
    assert.ok(ivSrc.includes("'" + path + "'"), 'interviews.js should call ' + path);
  });
  assert.ok(ivSrc.includes('loadStatus'));
  assert.ok(ivSrc.includes('refreshData'));
  assert.ok(ivSrc.includes('Promise.all'));
  assert.ok(ivSrc.includes('database.status === \'connected\''));
  assert.ok(ivSrc.includes('Google Calendar is not configured'));
  assert.ok(ivSrc.includes('databaseReason'));
  assert.ok(ivSrc.includes('zonedDateTimeToDate'));
  assert.ok(ivSrc.includes('Intl.DateTimeFormat'));
  assert.ok(ivSrc.includes('hourCycle'));
  assert.ok(ivSrc.includes('formatInZone'));
  assert.ok(ivSrc.includes('No selected candidates are waiting for an interview.'));
  assert.ok(ivSrc.includes('data-scheduler-action="schedule"'));
  assert.ok(ivSrc.includes('data-scheduler-action="add-interviewer"'));
  assert.ok(ivSrc.includes('Schedule next interview'));
  assert.ok(ivSrc.includes("global.ATS_SHOW_VIEW('add-interview')"));
  assert.ok(ivSrc.includes('data-interviewer-action="edit"'));
  assert.ok(ivSrc.includes('data-interviewer-action="delete"'));
  assert.ok(ivSrc.includes('data-interview-action="retry"'));
  assert.ok(ivSrc.includes('data-interview-action="cancel"'));
  assert.ok(ivSrc.includes('data-interview-action="copy"'));
  assert.ok(ivSrc.includes('iv-interview-card'));
  assert.ok(ivSrc.includes('iv-status-pill'));
  assert.ok(ivSrc.includes('statusDescription'));
  assert.ok(!/localStorage|sessionStorage/.test(ivSrc), 'interviews.js should not persist scheduling data in the browser');
  assert.ok(!/decision === 'reject'/.test(ivSrc), 'scheduler never renders rejected candidates');
  assert.ok(!/threshold/.test(ivSrc));
  assert.ok(!/getSelectedCandidates|getSingleSelectedCandidate|ats\.interviewers|ats\.manualInterviews/.test(ivSrc));
  assert.ok(!/openPickedInterview|openManualInterview/.test(ivSrc));
});

test('interviews.js schedule payload and actions match the API contract', () => {
  const payloadBlock = ivSrc.slice(ivSrc.indexOf('var payload = {'), ivSrc.indexOf('state.scheduling = true;'));
  ['candidateId: candidateId', 'interviewerId: interviewerId', 'round: round', 'startsAt: startsAt.toISOString()',
    'endsAt: endsAt.toISOString()', 'sendAt: sendAt.toISOString()', 'durationMinutes: duration',
    'timezone: timezone', 'provider: provider'].forEach((field) => {
    assert.ok(payloadBlock.includes(field), 'schedule payload missing ' + field);
  });
  assert.ok(ivSrc.includes("request('/api/interviews', { method: 'POST', body: JSON.stringify(payload) })"));
  assert.ok(ivSrc.includes("request('/api/interviews?id=' + encodeURIComponent(id), { method: 'DELETE' })"));
  assert.ok(ivSrc.includes("method: 'PATCH'") && ivSrc.includes("JSON.stringify({ action: 'retry' })"));
  assert.ok(ivSrc.includes("request('/api/candidates'"));
  assert.ok(ivSrc.includes("request('/api/interviewers'"));
  assert.ok(ivSrc.includes("'/api/interviewers' + (id ? '?id=' + encodeURIComponent(id) : '')"));
  assert.ok(ivSrc.includes("method: id ? 'PATCH' : 'POST'"));
  assert.ok(ivSrc.includes('openCandidate: openCandidate'));
  assert.ok(ivSrc.includes('getInterviewers: function'));
  assert.ok(ivSrc.includes('getCandidates: function'));
  assert.ok(ivSrc.includes('getInterviews: function'));
  assert.ok(ivSrc.includes("if (viewName !== 'interviews' && viewName !== 'add-interview') return;"));
});

test('app.css styles the sidebar, scheduler, interviewer, interview cards, and toasts', () => {
  assert.ok(cssSrc.includes('.app-shell'));
  assert.ok(cssSrc.includes('--sidebar-w: 272px'));
  assert.ok(cssSrc.includes('.app-shell.is-collapsed'));
  assert.ok(cssSrc.includes('.mobile-nav-toggle'));
  assert.ok(cssSrc.includes('.sidebar-backdrop'));
  assert.ok(cssSrc.includes('.sidebar-toggle'));
  assert.ok(cssSrc.includes('.vtab-icon'));
  assert.ok(cssSrc.includes('.vtab-label'));
  assert.ok(cssSrc.includes('.scheduler-layout'));
  assert.ok(cssSrc.includes('.scheduler-stack'));
  assert.ok(cssSrc.includes('.iv-cand-meta'));
  assert.ok(cssSrc.includes('.iv-primary-btn'));
  assert.ok(cssSrc.includes('.iv-warning'));
  assert.ok(cssSrc.includes('.iv-manual-add'));
  assert.ok(cssSrc.includes('.iv-person-form'));
  assert.ok(cssSrc.includes('.iv-person-card'));
  assert.ok(cssSrc.includes('.iv-person-actions'));
  assert.ok(cssSrc.includes('.iv-interview-card'));
  assert.ok(cssSrc.includes('.iv-status-pill'));
  assert.ok(cssSrc.includes('.iv-interview-meta'));
  assert.ok(cssSrc.includes('.iv-interview-actions'));
  assert.ok(cssSrc.includes('.toast-root'));
  assert.ok(cssSrc.includes('@media (max-width: 860px)'));
  assert.ok(cssSrc.includes('body.sidebar-open .viewtabs'));
  assert.ok(cssSrc.includes('.lane.pending'));
  assert.ok(cssSrc.includes('grid-template-columns: repeat(3, minmax(0, 1fr))'));
  assert.ok(cssSrc.includes('.ai-single-tools'));
  assert.ok(cssSrc.includes('.iv-rail-stats'));
  assert.ok(cssSrc.includes('.iv-cand-card'));
  assert.ok(cssSrc.includes('.iv-cand-score'));
  assert.ok(cssSrc.includes('.iv-details-card'));
  assert.ok(!/grid-template-columns: 284px minmax\(0, 1fr\)/.test(cssSrc));
  assert.ok(!/\.threshold\s*\{/.test(cssSrc));
});

/* ---------- repository, package, configuration, and docs ---------- */

test('obsolete local assets, legacy endpoint, and tests were removed', () => {
  [
    'vendor/compromise.min.js',
    'data/onet-skills.js',
    'tools/build-onet-skills.mjs',
    'samples.js',
    'test/engine.test.js',
    'api/interview.js'
  ].forEach((rel) => assert.strictEqual(fs.existsSync(path.join(root, rel)), false, rel));
});

test('package.json includes pg and runs client + API tests', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.strictEqual(pkg.scripts.test, 'node test/client.test.js && node test/analyze.test.js && node test/interview.test.js');
  assert.ok(pkg.dependencies.pg, 'pg dependency missing');
  assert.ok(pkg.dependencies.nodemailer, 'nodemailer dependency missing');
  assert.ok(!/Offline ATS/i.test(pkg.description));
});

test('vercel.json configures function durations for AI and scheduling', () => {
  const vercel = JSON.parse(read('vercel.json'));
  assert.strictEqual(vercel.framework, null);
  assert.ok(vercel.functions['api/analyze.js'].maxDuration >= 60);
  assert.ok(vercel.functions['api/interviews.js'].maxDuration >= 60);
  assert.ok(vercel.functions['api/send-due.js'].maxDuration >= 60);
});

test('.env.example documents Postgres, Google Calendar, and CRON_SECRET without Supabase leftovers', () => {
  const env = read('.env.example');
  assert.ok(env.includes('DATABASE_URL='));
  assert.ok(env.includes('GOOGLE_CLIENT_ID='));
  assert.ok(env.includes('GOOGLE_CLIENT_SECRET='));
  assert.ok(env.includes('GOOGLE_REFRESH_TOKEN='));
  assert.ok(env.includes('GOOGLE_CALENDAR_ID'));
  assert.ok(env.includes('CRON_SECRET='));
  assert.ok(env.includes('MEETING_BASE_URL'));
  assert.ok(env.includes('AI_API_KEY='));
  assert.ok(env.includes('REQUIRED FOR RESUME ANALYSIS'));
  assert.ok(!/SUPABASE_/i.test(env));
  assert.ok(!/MEETING_PROVIDER/.test(env));
  assert.ok(!/ats\.interviewers|browser session only|browser-local/i.test(env));
});

test('docs describe the Postgres/Google workflow and remove legacy scheduling claims', () => {
  const readme = read('README.md');
  const ai = read('AI.md');
  const deploy = read('DEPLOY.md');
  const sources = read('data/SOURCES.md');
  assert.ok(!/onet|O\*NET|compromise/i.test(sources));
  assert.ok(/PDF\.js/.test(sources));

  assert.ok(readme.includes('DATABASE_URL'));
  assert.ok(readme.includes('db/schema.sql'));
  assert.ok(readme.includes('/api/send-due'));
  assert.ok(readme.includes('CRON_SECRET'));
  assert.ok(readme.includes('Google Calendar'));
  assert.ok(readme.includes('PostgreSQL'));
  assert.ok(readme.includes('Interview scheduler'));
  assert.ok(readme.includes('Add interviewer'));
  assert.ok(!/SUPABASE_/i.test(readme));
  assert.ok(!/browser-local|browser session only|horizontal scrollable nav/i.test(readme));
  assert.ok(!/api\/interview\.js/.test(readme));

  assert.ok(ai.includes('/api/interviews'));
  assert.ok(ai.includes('/api/send-due'));
  assert.ok(ai.includes('sendUpdates=all'));
  assert.ok(ai.includes('Google Calendar'));
  assert.ok(ai.includes('PostgreSQL'));
  assert.ok(ai.includes('CRON_SECRET'));
  assert.ok(!/SUPABASE_/i.test(ai));
  assert.ok(!/sendUpdates=none/.test(ai));
  assert.ok(!/browser-local|ats\.interviewers\.v1|ats\.manualInterviews\.v1|standalone `.ics` attachment/i.test(ai));
  assert.ok(!/POST \/api\/interview(?!s|ers)/.test(ai));

  assert.ok(deploy.includes('db/schema.sql'));
  assert.ok(deploy.includes('DATABASE_URL'));
  assert.ok(deploy.includes('GOOGLE_CLIENT_ID'));
  assert.ok(deploy.includes('GOOGLE_CLIENT_SECRET'));
  assert.ok(deploy.includes('GOOGLE_REFRESH_TOKEN'));
  assert.ok(deploy.includes('CRON_SECRET'));
  assert.ok(deploy.includes('/api/send-due'));
  assert.ok(deploy.includes('sendUpdates=all'));
  assert.ok(deploy.includes('Interview scheduler'));
  assert.ok(!/SUPABASE_/i.test(deploy));
  assert.ok(!/sendUpdates=none/.test(deploy));
  assert.ok(!/api\/interview\.js/.test(deploy));
  assert.ok(!/browser session only|browser-local|\.ics` attachment/i.test(deploy));

  [readme, ai, deploy].forEach((doc) => {
    [/Local ATS scoring runs in the browser/i, /AI analysis is optional/i,
      /local scores remain/i, /legacy provider configuration\) is set/i, /Human review required/i]
      .forEach((re) => assert.ok(!re.test(doc), 'stale docs phrase: ' + String(re)));
  });
});

console.log(passed + ' passed, ' + failed + ' failed');
if (failed) process.exit(1);
