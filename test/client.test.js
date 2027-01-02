/* Client contract + helper checks for the AI-only workspace.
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
    console.error('FAIL: ' + name + '\n  ' + (err && err.stack ? err.stack.split('\n').slice(0, 3).join('\n  ') : err));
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

/* ---------- exports ---------- */

test('app.js exports the expected pure helpers', () => {
  ['cleanExtractedText', 'stripPageArtifacts', 'columnSplitX', 'itemsToText', 'groupLines', 'lineToText',
    'isHeading', 'guessResumeName', 'guessEmail', 'esc', 'renderAiReview', 'renderSingleTools', 'renderSingleInterviewCta', 'reportText']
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

test('renderSingleTools renders email + outcome controls from the AI decision', () => {
  const html = A.renderSingleTools(sample({ decision: 'reject' }), {
    resumeText: 'Priya Ramesh\npriya@example.com\nAnalyst',
    fileName: 'priya.txt'
  });
  assert.ok(html.includes('id="singleTo"'));
  assert.ok(html.includes('value="priya@example.com"'));
  assert.ok(html.includes('id="singleDecision"'));
  assert.ok(/<option value="reject" selected>Rejected<\/option>/.test(html));
  assert.ok(html.includes('id="btnSingleSend"'));
  assert.ok(html.includes('id="btnCopy"'));
  assert.ok(html.includes('id="btnDownload"'));
  assert.ok(html.includes('id="btnPrint"'));
  assert.ok(!html.includes('btnSingleSchedule'), 'rejected candidates do not get a schedule button');
  assert.ok(!html.includes('singleInterviewCta'));
  assert.ok(!/requirement coverage/i.test(html));
  assert.ok(!/human review required/i.test(html));
});

/* ---------- source-level contracts ---------- */

const appSrc = read('app.js');
const bulkSrc = read('bulk.js');
const ivSrc = read('interviews.js');
const htmlSrc = read('index.html');
const cssSrc = read('app.css');


test('renderSingleTools shows interview scheduling only for selected candidates', () => {
  const selected = A.renderSingleTools(sample({ decision: 'select' }), {
    resumeText: 'Priya Ramesh\npriya@example.com\nAnalyst',
    fileName: 'priya.txt'
  });
  assert.ok(selected.includes('id="singleInterviewCta"'));
  assert.ok(selected.includes('id="btnSingleSchedule"'));
  assert.ok(selected.includes('Schedule interview'));
  assert.ok(!selected.includes('Reschedule interview'));
});

test('renderSingleInterviewCta shows scheduled details and reschedule action', () => {
  const empty = A.renderSingleInterviewCta(null);
  assert.ok(empty.includes('id="btnSingleSchedule"'));
  const html = A.renderSingleInterviewCta({
    joinUrl: 'https://meet.jit.si/technical-interview-priya-ramesh-abc',
    interviewName: 'Technical Interview',
    whenText: 'Monday, January 4, 2027 at 10:00 AM GMT+5:30',
    durationMinutes: 45,
    candidateName: 'Priya Ramesh'
  });
  assert.ok(html.includes('Technical Interview scheduled'));
  assert.ok(html.includes('https://meet.jit.si/technical-interview-priya-ramesh-abc'));
  assert.ok(html.includes('45 minutes'));
  assert.ok(html.includes('id="btnSingleReschedule"'));
  assert.ok(!html.includes('id="btnSingleSchedule"'));
});

test('app.js is AI-only and exposes the browser bridge', () => {
  assert.ok(appSrc.includes('global.ATS_APP'));
  assert.ok(appSrc.includes("fetch('/api/analyze'"));
  assert.ok(appSrc.includes("fetch('/api/status'"));
  assert.ok(appSrc.includes('renderAiError'));
  assert.ok(appSrc.includes('getSingleSelectedCandidate'));
  assert.ok(appSrc.includes('updateSingleInterview'));
  assert.ok(appSrc.includes('ATS_SCHEDULER'));
  assert.ok(appSrc.includes('JD_MIN = 20, JD_MAX = 12000, RESUME_MIN = 40, RESUME_MAX = 16000'));
  assert.ok(!/ATS_ENGINE/.test(appSrc));
  assert.ok(!/Human review required/i.test(appSrc));
  assert.ok(!/Requirement coverage/i.test(appSrc));
  assert.ok(!/compromise|onet-skills|samples\.js/.test(appSrc));
});

test('bulk.js uses AI results only and implements the pending lane + retries', () => {
  assert.ok(bulkSrc.includes('global.ATS_BULK'));
  assert.ok(bulkSrc.includes('AI_FATAL_CODES'));
  assert.ok(bulkSrc.includes('AI_STOPPED'));
  assert.ok(bulkSrc.includes('RESUME_LIMIT'));
  assert.ok(bulkSrc.includes('AI_CONCURRENCY = 3'));
  assert.ok(bulkSrc.includes('AI_REQUEST_TIMEOUT_MS = 65000'));
  assert.ok(bulkSrc.includes('E.renderAiReview'));
  assert.ok(bulkSrc.includes("'ai_status', 'ai_score', 'ai_grade', 'ai_decision', 'manual_override'"));
  assert.ok(bulkSrc.includes('function sendSingle(decision, to, name, jdText, ai)'));
  assert.ok(bulkSrc.includes('openScheduleInterview: openScheduleInterview'));
  assert.ok(bulkSrc.includes('getSelectedCandidates: listSelectedCandidates'));
  assert.ok(bulkSrc.includes("fetch(API + '/api/interview'"));
  assert.ok(bulkSrc.includes("data-act=\"schedule\""));
  assert.ok(bulkSrc.includes('id="ivInterviewName"'));
  assert.ok(bulkSrc.includes('interviewName: interviewName'));
  assert.ok(bulkSrc.includes('candidate.ai = { status: \'done\', score: ai.review.score, decision: decision }'));
  assert.ok(!/ATS_ENGINE|localScore|moveAuto|\bthreshold\b/.test(bulkSrc));
});

test('index.html has no local report/threshold/removed assets and has three lanes', () => {
  assert.ok(!/id="report"/.test(htmlSrc));
  assert.ok(!/compromise|onet-skills|samples\.js/.test(htmlSrc));
  assert.ok(!/threshold|moveAuto/i.test(htmlSrc));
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
});

test('index.html has a separate Interview scheduler section/tab', () => {
  assert.ok(htmlSrc.includes('data-view="interviews"'));
  assert.ok(htmlSrc.includes('Interview scheduler'));
  assert.ok(htmlSrc.includes('id="view-interviews"'));
  assert.ok(htmlSrc.includes('id="ivSchedulerList"'));
  assert.ok(htmlSrc.includes('id="ivStats"'));
  assert.ok(htmlSrc.includes('id="btnGoSingle"'));
  assert.ok(htmlSrc.includes('id="btnGoBulk"'));
  assert.ok(/Only candidates marked <strong>Selected<\/strong> are shown here/.test(htmlSrc));
});

test('interviews.js lists Selected candidates only and wires scheduling', () => {
  assert.ok(ivSrc.includes('global.ATS_SCHEDULER'));
  assert.ok(ivSrc.includes('getSelectedCandidates'));
  assert.ok(ivSrc.includes('getSingleSelectedCandidate'));
  assert.ok(ivSrc.includes('data-iv-act="schedule"'));
  assert.ok(ivSrc.includes('data-iv-copy') || ivSrc.includes("act === 'copy'"));
  assert.ok(ivSrc.includes('data-iv-scheduled="1"'));
  assert.ok(ivSrc.includes('Interview scheduler'));
  assert.ok(ivSrc.includes('No selected candidates yet'));
  assert.ok(!/decision === 'reject'/.test(ivSrc), 'scheduler never renders rejected candidates');
  assert.ok(!/threshold/.test(ivSrc));
});

test('workspace sidebar has four compact views and an Add interviewer section', () => {
  assert.ok(/<aside class="viewtabs"/.test(htmlSrc));
  assert.ok(htmlSrc.includes('data-view="single"'));
  assert.ok(htmlSrc.includes('data-view="bulk"'));
  assert.ok(htmlSrc.includes('data-view="interviews"'));
  assert.ok(htmlSrc.includes('data-view="add-interview" role="tab" type="button">Add interviewer</button>'));
  assert.ok(!/data-num/.test(htmlSrc), 'sidebar step numbers are removed');
  assert.ok(!htmlSrc.includes('class="step"'), 'heading step numbers are removed');
  assert.ok(htmlSrc.includes('id="view-add-interview"'));
  assert.ok(htmlSrc.includes('id="interviewerForm"'));
  assert.ok(htmlSrc.includes('id="interviewerName"'));
  assert.ok(htmlSrc.includes('id="interviewerRole"'));
  assert.ok(htmlSrc.includes('id="interviewerEmail"'));
  assert.ok(htmlSrc.includes('id="interviewerList"'));
  assert.ok(htmlSrc.includes('id="manualCandidateSelect"'));
  assert.ok(htmlSrc.includes('id="manualInterviewerSelect"'));
  assert.ok(htmlSrc.includes('id="btnAddInterview"'));
  assert.ok(htmlSrc.includes('id="manualInterviewList"'));
  assert.ok(htmlSrc.includes('id="manualConfigStatus"'));
  assert.ok(ivSrc.includes('openPickedInterview'));
  assert.ok(ivSrc.includes('openManualInterview'));
  assert.ok(ivSrc.includes('renderInterviewers'));
  assert.ok(ivSrc.includes('renderCandidateSelect'));
  assert.ok(ivSrc.includes('getInterviewers: loadInterviewers'));
  assert.ok(ivSrc.includes("ats.interviewers.v1"));
  assert.ok(ivSrc.includes("ats.manualInterviews.v1"));
  assert.ok(ivSrc.includes('data-manual-act="schedule"'));
  assert.ok(ivSrc.includes('data-manual-act="remove"'));
  assert.ok(appSrc.includes("name === 'add-interview'"));
  assert.ok(appSrc.includes("addView.hidden = name !== 'add-interview'"));
  assert.ok(cssSrc.includes('.app-shell'));
  assert.ok(/grid-template-columns: 284px minmax\(0, 1fr\)/.test(cssSrc));
  assert.ok(cssSrc.includes('flex-direction: column'));
  assert.ok(cssSrc.includes('#view-add-interview .iv-rail { position: static; }'));
});

test('interview scheduler supports Google Meet, dual invites, interview types, and Supabase status', () => {
  assert.ok(bulkSrc.includes('id="ivInterviewerEmail"'));
  assert.ok(bulkSrc.includes('id="ivInterviewerRole"'));
  assert.ok(bulkSrc.includes('id="ivInterviewerSelect"'));
  assert.ok(bulkSrc.includes('getInterviewers'));
  assert.ok(bulkSrc.includes('interviewerRole: interviewerRole'));
  assert.ok(read('api/interview.js').includes('interviewerRole: cleanLine(b.interviewerRole, 120)'));
  assert.ok(read('api/interview.js').includes('interviewerRole: input.interviewerRole'));
  assert.ok(bulkSrc.includes('type="email" maxlength="254"'));
  assert.ok(bulkSrc.includes('id="ivProvider"'));
  assert.ok(bulkSrc.includes('meetingProvider: meetingProvider'));
  assert.ok(bulkSrc.includes('ivInterviewTypeList'));
  assert.ok(bulkSrc.includes('INTERVIEW_TYPES'));
  assert.ok(bulkSrc.includes('getMeetingStatus: function'));
  assert.ok(bulkSrc.includes('getDatabaseStatus: function'));
  assert.ok(bulkSrc.includes('Array.isArray(body.emails)'));
  assert.ok(ivSrc.includes('configStatusHtml'));
  assert.ok(ivSrc.includes('Google Meet ready'));
  assert.ok(htmlSrc.includes('id="ivConfigStatus"'));
  assert.ok(read('api/status.js').includes('database: INTERVIEW.databaseStatus(process.env)'));
  assert.ok(read('server.js').includes('database: interviewInternals.databaseStatus(ENV)'));
  assert.ok(read('api/interview.js').includes('createGoogleMeet'));
  assert.ok(read('api/interview.js').includes('saveInterviewRecord'));
  assert.ok(read('DEPLOY.md').includes('GOOGLE_REFRESH_TOKEN'));
  assert.ok(read('DEPLOY.md').includes('SUPABASE_SERVICE_ROLE_KEY'));
  assert.ok(read('.env.example').includes('GOOGLE_CLIENT_ID'));
  assert.ok(read('.env.example').includes('SUPABASE_SERVICE_ROLE_KEY'));
});

test('app.css styles the three-column board and AI single tools', () => {
  assert.ok(cssSrc.includes('.lane.pending'));
  assert.ok(cssSrc.includes('grid-template-columns: repeat(3, minmax(0, 1fr))'));
  assert.ok(cssSrc.includes('.ai-single-tools'));
  assert.ok(cssSrc.includes('.iv-cand-card'));
  assert.ok(cssSrc.includes('.iv-rail-stats'));
  assert.ok(cssSrc.includes('.iv-cand-score'));
  assert.ok(!/\.threshold\s*\{/.test(cssSrc));
});

test('obsolete local assets and tests were removed', () => {
  [
    'vendor/compromise.min.js',
    'data/onet-skills.js',
    'tools/build-onet-skills.mjs',
    'samples.js',
    'test/engine.test.js'
  ].forEach((rel) => assert.strictEqual(fs.existsSync(path.join(root, rel)), false, rel));
});

test('package.json runs client + API tests', () => {
  const pkg = JSON.parse(read('package.json'));
  assert.strictEqual(pkg.scripts.test, 'node test/client.test.js && node test/analyze.test.js && node test/interview.test.js');
  assert.ok(!/Offline ATS/i.test(pkg.description));
});

test('source notes and docs no longer describe local scoring/optional AI', () => {
  const sources = read('data/SOURCES.md');
  assert.ok(!/onet|O\*NET|compromise/i.test(sources));
  assert.ok(/PDF\.js/.test(sources));
  const env = read('.env.example');
  assert.ok(env.includes('REQUIRED FOR RESUME ANALYSIS'));
  assert.ok(env.includes('AI_API_KEY='));
  const readme = read('README.md');
  const ai = read('AI.md');
  const deploy = read('DEPLOY.md');
  const stale = [/Local ATS scoring runs in the browser/i, /AI analysis is optional/i,
    /local scores remain/i, /legacy provider configuration\) is set/i, /Human review required/i];
  [readme, ai, deploy].forEach((doc) => stale.forEach((re) => assert.ok(!re.test(doc), String(re))));
});

console.log(passed + ' passed, ' + failed + ' failed');
if (failed) process.exit(1);
