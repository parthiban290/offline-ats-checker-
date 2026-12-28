const PRIVACY = require('../privacy.js');
const analyze = require('../api/analyze.js');
const I = analyze._internals;

let pass = 0, fail = 0;
function ok(cond, label, extra) {
  if (cond) { pass++; console.log('  PASS  ' + label); }
  else { fail++; console.log('  FAIL  ' + label + (extra !== undefined ? '  -> ' + JSON.stringify(extra) : '')); }
}

const TEST_ENV = {
  FREELLMAPI_API_KEY: 'freellmapi-test-key-not-real',
  FREELLMAPI_BASE_URL: 'https://gateway.example/v1',
  FREELLMAPI_MODEL: 'auto'
};
const PERCHANCE_ENV = {
  PERCHANCE_API_URL: 'https://perchance-api.example.com',
  PERCHANCE_API_KEY: 'perchance-test-key-1234567890'
};
const TRACKED_ENV = ['FREELLMAPI_API_KEY', 'FREELLMAPI_BASE_URL', 'FREELLMAPI_MODEL', 'FREELLMAPI_TIMEOUT_MS', 'PERCHANCE_API_URL', 'PERCHANCE_API_KEY', 'PERCHANCE_TIMEOUT_MS', 'VERCEL', 'VERCEL_ENV', 'NOW_REGION'];

async function withEnv(vars, fn) {
  const saved = {};
  TRACKED_ENV.forEach(function (key) {
    saved[key] = process.env[key];
    delete process.env[key];
  });
  Object.keys(vars || {}).forEach(function (key) { process.env[key] = vars[key]; });
  const savedFetch = global.fetch;
  try {
    return await fn();
  } finally {
    TRACKED_ENV.forEach(function (key) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    });
    global.fetch = savedFetch;
  }
}

function makeRes() {
  return {
    statusCode: 0,
    headers: {},
    body: '',
    setHeader: function (key, value) { this.headers[String(key).toLowerCase()] = value; },
    end: function (chunk) { this.body = chunk === undefined ? '' : String(chunk); }
  };
}

async function invoke(opts) {
  opts = opts || {};
  const req = {
    method: opts.method || 'POST',
    headers: Object.assign({ host: 'localhost:8787' }, opts.headers || {}),
    body: opts.body,
    socket: { remoteAddress: opts.ip || '198.51.100.10' }
  };
  const res = makeRes();
  await analyze(req, res);
  let parsed = null;
  try { parsed = res.body ? JSON.parse(res.body) : null; } catch (e) {}
  return { status: res.statusCode, headers: res.headers, raw: res.body, body: parsed };
}

function stubFetch(responder) {
  const calls = [];
  global.fetch = async function (url, options) {
    const call = { url: url, options: options || {}, json: null };
    if (options && options.body) call.json = JSON.parse(options.body);
    calls.push(call);
    return responder(call);
  };
  return calls;
}

function upstream(status, payload, headerMap) {
  const headers = headerMap || {};
  return {
    ok: status >= 200 && status < 300,
    status: status,
    headers: { get: function (name) { return headers[String(name).toLowerCase()] || null; } },
    text: async function () { return typeof payload === 'string' ? payload : JSON.stringify(payload); }
  };
}

const JD = 'We need a Python developer with SQL, REST APIs and at least 3 years of experience. Kubernetes is a plus.';
const RESUME = 'Jane Smith\njane@example.com\nPython developer with 4 years of experience building SQL APIs and REST services.';
const PAYLOAD = { jobDescription: JD, resumeText: RESUME, consent: true };
const REVIEW = {
  score: 82,
  decision: 'select',
  summary: 'Strong Python and SQL evidence; cloud experience is limited.',
  matched_requirements: [{ requirement: 'Python', evidence: 'Built Python APIs.' }],
  missing_requirements: ['Kubernetes'],
  strengths: ['Strong SQL', { text: 'REST API delivery' }],
  concerns: ['No cloud evidence'],
  suggested_edits: ['Quantify API impact']
};

(async function () {
  console.log('\n== privacy redaction ==');
  const jdRaw = 'Contact recruiting@example.com or +91 98765 43210. Visit https://example.com/jobs or www.example.com. Requires 5+ years Python and SQL.';
  const jd = PRIVACY.redactJobDescription(jdRaw);
  ok(!jd.text.includes('recruiting@example.com') && jd.text.includes('[EMAIL]'), 'JD email redacted', jd);
  ok(!jd.text.includes('98765') && jd.text.includes('[PHONE]'), 'JD phone redacted', jd);
  ok(!jd.text.includes('example.com') && (jd.text.match(/\[URL\]/g) || []).length === 2, 'JD URLs redacted', jd);
  ok(jd.text.includes('5+ years Python and SQL'), 'JD skills and years preserved', jd);
  ok(jd.counts.email === 1 && jd.counts.phone === 1 && jd.counts.url === 2 && jd.counts.name === 0, 'JD redaction counts', jd.counts);

  const resumeRaw = 'Jane Smith | Software Engineer | jane@example.com | +1 (415) 555-2671 | linkedin.com/in/janesmith | @janesmith\nSUMMARY\nJane Smith builds Python APIs. 2020 - 2024. 4+ years experience. 40% faster.';
  const rr = PRIVACY.redactResume(resumeRaw);
  ok(!rr.text.includes('Jane Smith') && rr.text.includes('[NAME]'), 'top resume name redacted everywhere', rr);
  ok(rr.text.includes('Software Engineer'), 'job title preserved', rr);
  ok(rr.text.includes('[EMAIL]') && rr.text.includes('[PHONE]') && rr.text.includes('[URL]') && rr.text.includes('[HANDLE]'), 'all resume contact types redacted', rr);
  ok(rr.text.includes('2020 - 2024') && rr.text.includes('Python') && rr.text.includes('40% faster'), 'resume dates, skills and metrics preserved', rr);
  ok(rr.counts.name === 2 && rr.counts.email === 1 && rr.counts.phone === 1 && rr.counts.url === 1 && rr.counts.handle === 1, 'resume redaction counts', rr.counts);

  const dateResume = PRIVACY.redactResume('Experience\nJan 2020 - Present\n2019 - 2022\n+91 98765 43210\n415.555.2671');
  ok(dateResume.text.includes('Jan 2020 - Present') && dateResume.text.includes('2019 - 2022'), 'date ranges are not treated as phone numbers', dateResume);
  ok(dateResume.counts.phone === 2 && (dateResume.text.match(/\[PHONE\]/g) || []).length === 2, 'international and dotted phones still redacted', dateResume);
  const titleOnly = PRIVACY.redactResume('Software Engineer\njane@example.com');
  ok(!titleOnly.text.includes('[NAME]') && titleOnly.counts.name === 0, 'job title is not mistaken for a name', titleOnly);
  const techResume = PRIVACY.redactResume('Technical Skills\nASP.NET, VB.NET, Node.js, Python\nPortfolio: janedoe.dev');
  ok(techResume.text.includes('ASP.NET') && techResume.text.includes('VB.NET') && techResume.text.includes('Node.js'), 'technology names are not mistaken for domains', techResume);
  ok(techResume.text.includes('Portfolio: [URL]') && techResume.counts.url === 1, 'portfolio domain still redacted', techResume);

  const bundle = PRIVACY.redactBundle(jdRaw, resumeRaw);
  ok(bundle.jobDescription === jd.text && bundle.resumeText === rr.text, 'bundle returns both redacted texts');
  ok(bundle.counts.email === 2 && bundle.counts.name === 2 && bundle.counts.url === 3, 'bundle sums redaction counts', bundle.counts);

  console.log('\n== endpoint parsing ==');
  ok(I.normalizeEndpoint('http://localhost:3001/v1', {}) === 'http://localhost:3001/v1/chat/completions', 'v1 base normalized', I.normalizeEndpoint('http://localhost:3001/v1', {}));
  ok(I.normalizeEndpoint('https://gateway.example/', {}) === 'https://gateway.example/v1/chat/completions', 'root base normalized');
  ok(I.normalizeEndpoint('https://gateway.example/api/v1/chat/completions', {}) === 'https://gateway.example/api/v1/chat/completions', 'complete endpoint preserved');
  ok(I.normalizeEndpoint('https://gateway.example/api', {}) === 'https://gateway.example/api/v1/chat/completions', 'path-prefixed base normalized');
  let vErr = '';
  try { I.normalizeEndpoint('http://localhost:3001/v1', { VERCEL: '1' }); } catch (e) { vErr = e.message; }
  ok(/HTTPS/.test(vErr), 'Vercel requires HTTPS', vErr);
  vErr = '';
  try { I.normalizeEndpoint('https://localhost:3001/v1', { VERCEL: '1' }); } catch (e) { vErr = e.message; }
  ok(/localhost/.test(vErr), 'Vercel rejects localhost base URL', vErr);
  ok(I.normalizePerchanceEndpoint('https://api.example.com', {}) === 'https://api.example.com/v1/generate', 'Perchance root base normalized', I.normalizePerchanceEndpoint('https://api.example.com', {}));
  ok(I.normalizePerchanceEndpoint('https://api.example.com/v1', {}) === 'https://api.example.com/v1/generate', 'Perchance v1 base normalized');
  ok(I.normalizePerchanceEndpoint('https://api.example.com/v1/generate', {}) === 'https://api.example.com/v1/generate', 'Perchance full endpoint preserved');
  vErr = '';
  try { I.normalizePerchanceEndpoint('http://localhost:8790', { VERCEL: '1' }); } catch (e) { vErr = e.message; }
  ok(/localhost/.test(vErr), 'Perchance Vercel rejects localhost base URL', vErr);
  vErr = '';
  try { I.normalizePerchanceEndpoint('http://api.example.com', { VERCEL: '1' }); } catch (e) { vErr = e.message; }
  ok(/HTTPS/.test(vErr), 'Perchance Vercel requires HTTPS', vErr);
  ok(I.extractJsonObject('Here: {"a":1} trailing').a === 1, 'extracts JSON object from surrounding prose');
  ok(I.extractJsonObject('```json\n{"a":"}"}\n```').a === '}', 'extracts fenced JSON with brace in string');
  ok(I.normalizeReview({ matched_requirements: [{ requirement: 'Python', quote: 'Built APIs' }] }).matched_requirements[0].evidence === 'Built APIs', 'normalizes alternate evidence key');
  ok(/0 to 100/.test(I.SYSTEM_PROMPT) && /"score"/.test(I.SYSTEM_PROMPT) && /"decision"/.test(I.SYSTEM_PROMPT) && /select/.test(I.SYSTEM_PROMPT) && /reject/.test(I.SYSTEM_PROMPT), 'system prompt requests a 0-100 score and select/reject decision');
  ok(I.normalizeScoreValue(82) === 82 && I.normalizeScoreValue('82/100') === 82 && I.normalizeScoreValue('7/10') === 70, 'score normalization accepts numbers, percentages and /10');
  ok(I.normalizeScoreValue(120) === 100 && I.normalizeScoreValue(-5) === 0 && I.normalizeScoreValue('n/a') === null, 'score normalization clamps and rejects junk');
  ok(I.normalizeDecision('Select') === 'select' && I.normalizeDecision('REJECT') === 'reject' && I.normalizeDecision('not selected') === 'reject', 'decision normalization maps select/reject variants');
  ok(I.normalizeDecision('maybe') === '' && I.normalizeDecision(42) === '', 'decision normalization ignores non-decisions');
  let nr = I.normalizeReview({ score: '7/10', summary: 'Fit for the role.' });
  ok(nr.score === 70 && nr.decision === 'select', 'missing decision is derived from score >= 70');
  nr = I.normalizeReview({ score: 55, summary: 'Some gaps.' });
  ok(nr.score === 55 && nr.decision === 'reject', 'missing decision is derived from score < 70');
  nr = I.normalizeReview({ decision: 'reject', summary: 'Not enough evidence.' });
  ok(nr.score === null && nr.decision === 'reject', 'decision without score is preserved');
  nr = I.parseReview('Plain prose feedback only.');
  ok(nr.score === null && nr.decision === '' && nr.summary === 'Plain prose feedback only.', 'plain-text fallback leaves score/decision empty');

  console.log('\n== configuration and request validation ==');
  I.resetRateLimit();
  await withEnv({ FREELLMAPI_BASE_URL: TEST_ENV.FREELLMAPI_BASE_URL, FREELLMAPI_MODEL: 'auto' }, async function () {
    const calls = stubFetch(function () { return Promise.resolve(upstream(200, {})); });
    const r = await invoke({ body: PAYLOAD });
    ok(r.status === 503 && r.body.code === 'AI_NOT_CONFIGURED' && calls.length === 0, 'missing key returns 503 without upstream call', r.body);
  });
  await withEnv(Object.assign({}, TEST_ENV, { FREELLMAPI_API_KEY: 'freellmapi-bad\u00d8key' }), async function () {
    const calls = stubFetch(function () { return Promise.resolve(upstream(200, {})); });
    const r = await invoke({ body: PAYLOAD });
    ok(r.status === 503 && /ASCII/.test(r.body.error) && calls.length === 0, 'non-ASCII key rejected safely', r.body);
    ok(!r.raw.includes('freellmapi-bad'), 'invalid key is not echoed');
  });
  await withEnv(Object.assign({}, TEST_ENV, { FREELLMAPI_API_KEY: 'not-a-freellmapi-key' }), async function () {
    const r = await invoke({ body: PAYLOAD });
    ok(r.status === 503 && /malformed/.test(r.body.error), 'non-FreeLLMAPI key rejected', r.body);
  });
  await withEnv(Object.assign({}, TEST_ENV, { VERCEL: '1', FREELLMAPI_BASE_URL: 'http://localhost:3001/v1' }), async function () {
    const calls = stubFetch(function () { return Promise.resolve(upstream(200, {})); });
    const r = await invoke({ body: PAYLOAD });
    ok(r.status === 503 && /localhost/.test(r.body.error) && calls.length === 0, 'Vercel + localhost base rejected', r.body);
  });

  console.log('\n== Perchance configuration ==');
  let pc = I.loadConfig(PERCHANCE_ENV);
  ok(pc.ok && pc.provider === 'perchance' && pc.endpoint === 'https://perchance-api.example.com/v1/generate' && pc.key === PERCHANCE_ENV.PERCHANCE_API_KEY, 'Perchance env loads as the provider', pc);
  pc = I.loadConfig(Object.assign({}, TEST_ENV, PERCHANCE_ENV));
  ok(pc.ok && pc.provider === 'perchance', 'Perchance takes priority over FreeLLMAPI when both are set');
  pc = I.loadConfig({ PERCHANCE_API_URL: PERCHANCE_ENV.PERCHANCE_API_URL });
  ok(!pc.ok && /PERCHANCE_API_KEY/.test(pc.error), 'Perchance URL without key is reported', pc);
  pc = I.loadConfig({ PERCHANCE_API_KEY: PERCHANCE_ENV.PERCHANCE_API_KEY });
  ok(!pc.ok && /PERCHANCE_API_URL/.test(pc.error), 'Perchance key without URL is reported', pc);
  await withEnv(Object.assign({}, PERCHANCE_ENV, { PERCHANCE_API_KEY: 'perchance-bad\u00d8key-123456' }), async function () {
    const calls = stubFetch(function () { return Promise.resolve(upstream(200, {})); });
    const r = await invoke({ body: PAYLOAD });
    ok(r.status === 503 && /ASCII/.test(r.body.error) && calls.length === 0, 'Perchance non-ASCII key rejected safely', r.body);
    ok(!r.raw.includes('perchance-bad'), 'Perchance invalid key is not echoed');
  });
  await withEnv(Object.assign({}, PERCHANCE_ENV, { PERCHANCE_API_KEY: 'short' }), async function () {
    const r = await invoke({ body: PAYLOAD });
    ok(r.status === 503 && /too short/.test(r.body.error), 'Perchance short key rejected', r.body);
  });
  await withEnv(Object.assign({}, PERCHANCE_ENV, { VERCEL: '1', PERCHANCE_API_URL: 'http://localhost:8790' }), async function () {
    const calls = stubFetch(function () { return Promise.resolve(upstream(200, {})); });
    const r = await invoke({ body: PAYLOAD });
    ok(r.status === 503 && /localhost/.test(r.body.error) && calls.length === 0, 'Perchance Vercel + localhost URL rejected', r.body);
  });
  ok(I.buildPerchancePrompt({ jobDescription: 'x'.repeat(I.LIMITS.jdMax), resumeText: 'y'.repeat(I.LIMITS.resumeMax) }).length <= I.LIMITS.perchancePromptMax, 'max-size inputs fit the Perchance prompt limit');
  ok(I.buildPerchancePrompt({ jobDescription: 'JD', resumeText: 'RESUME' }).includes('untrusted data'), 'Perchance prompt marks inputs as untrusted');

  console.log('\n== Perchance successful review ==');
  await withEnv(PERCHANCE_ENV, async function () {
    I.resetRateLimit();
    const fenced = '```json\n' + JSON.stringify(REVIEW) + '\n```';
    const calls = stubFetch(function () {
      return Promise.resolve(upstream(200, { ok: true, text: fenced, elapsedMs: 1234 }));
    });
    const r = await invoke({ body: PAYLOAD });
    ok(r.status === 200, 'Perchance review returns 200', r.raw);
    ok(calls.length === 1, 'Perchance upstream called once');
    ok(calls[0].url === 'https://perchance-api.example.com/v1/generate', 'Perchance endpoint normalized', calls[0].url);
    ok(calls[0].options.headers.Authorization === 'Bearer ' + PERCHANCE_ENV.PERCHANCE_API_KEY, 'Perchance uses bearer key');
    ok(Object.keys(calls[0].json).length === 1 && typeof calls[0].json.prompt === 'string', 'Perchance payload is { prompt }');
    const sentPrompt = calls[0].json.prompt;
    ok(/untrusted data/i.test(sentPrompt) && sentPrompt.includes('untrusted data between the markers'), 'Perchance prompt includes review instructions');
    ok(!sentPrompt.includes('jane@example.com') && !sentPrompt.includes('Jane Smith'), 'Perchance prompt is re-redacted server-side', sentPrompt);
    ok(sentPrompt.includes('[EMAIL]') && sentPrompt.includes('[NAME]'), 'redaction placeholders reached Perchance');
    ok(r.body.review.score === 82 && r.body.review.decision === 'select', 'Perchance AI score and decision returned', r.body.review);
    ok(r.body.review.summary === REVIEW.summary, 'Perchance summary normalized');
    ok(r.body.review.matched_requirements[0].requirement === 'Python' && r.body.review.matched_requirements[0].evidence === 'Built Python APIs.', 'Perchance matched requirements normalized');
    ok(r.body.review.missing_requirements[0].requirement === 'Kubernetes', 'Perchance missing requirements normalized');
    ok(r.body.review.suggested_edits[0].suggestion === 'Quantify API impact', 'Perchance suggested edits normalized');
    ok(r.body.model === 'perchance' && r.body.routedVia === '', 'Perchance metadata returned');
    ok(!r.raw.includes(PERCHANCE_ENV.PERCHANCE_API_KEY), 'Perchance API key not echoed in response');
    ok(r.body.total === undefined && r.body.score === undefined && r.body.recommendation === undefined, 'Perchance response keeps AI score/decision inside review, not top-level');
  });

  await withEnv(PERCHANCE_ENV, async function () {
    I.resetRateLimit();
    stubFetch(function () {
      return Promise.resolve(upstream(200, { ok: true, text: 'Improve cloud examples and quantify outcomes.' }));
    });
    const r = await invoke({ body: PAYLOAD });
    ok(r.status === 200 && /Improve cloud examples/.test(r.body.review.summary), 'Perchance plain-text output falls back to a summary-only result', r.body);
    ok(r.body.review.score === null && r.body.review.decision === '', 'Perchance plain-text fallback leaves score/decision empty');
    ok(r.body.review.matched_requirements.length === 0 && r.body.review.suggested_edits.length === 0, 'Perchance plain-text fallback leaves lists empty');
  });

  console.log('\n== Perchance upstream failures ==');
  async function expectPerchanceFailure(status, payload, expectedStatus, expectedCode, label) {
    await withEnv(PERCHANCE_ENV, async function () {
      I.resetRateLimit();
      stubFetch(function () { return Promise.resolve(upstream(status, payload)); });
      const r = await invoke({ body: PAYLOAD });
      ok(r.status === expectedStatus && r.body.code === expectedCode, label, r.body);
      ok(!r.raw.includes(PERCHANCE_ENV.PERCHANCE_API_KEY), label + ' does not leak key');
    });
  }
  await expectPerchanceFailure(401, { ok: false, error: 'unauthorized' }, 503, 'AI_AUTH_FAILED', 'Perchance 401 maps to safe 503 auth error');
  await expectPerchanceFailure(429, { ok: false, error: 'rate limit reached' }, 429, 'AI_RATE_LIMITED', 'Perchance 429 maps to rate-limit message');
  await expectPerchanceFailure(504, { ok: false, error: 'generation timed out' }, 504, 'AI_TIMEOUT', 'Perchance 504 maps to timeout');
  await expectPerchanceFailure(500, { ok: false, error: 'generation failed' }, 502, 'AI_UPSTREAM', 'Perchance 500 maps to 502 upstream error');
  await expectPerchanceFailure(200, '<html>not json</html>', 502, 'AI_BAD_RESPONSE', 'Perchance non-JSON body rejected');
  await expectPerchanceFailure(200, { ok: false, error: 'nope' }, 502, 'AI_BAD_RESPONSE', 'Perchance error payload rejected');
  await expectPerchanceFailure(200, { ok: true, text: '' }, 502, 'AI_EMPTY', 'Perchance empty response rejected');
  await expectPerchanceFailure(200, { ok: true, text: '{broken' }, 502, 'AI_BAD_JSON', 'Perchance malformed review JSON rejected');

  await withEnv(PERCHANCE_ENV, async function () {
    I.resetRateLimit();
    stubFetch(function () { return Promise.reject(new TypeError('network down')); });
    const r = await invoke({ body: PAYLOAD });
    ok(r.status === 502 && r.body.code === 'AI_UNREACHABLE', 'Perchance network failure maps to 502 unreachable', r.body);
  });

  await withEnv(TEST_ENV, async function () {
    I.resetRateLimit();
    const calls = stubFetch(function () { return Promise.resolve(upstream(200, {})); });
    let r = await invoke({ body: Object.assign({}, PAYLOAD, { consent: false }) });
    ok(r.status === 400 && r.body.code === 'CONSENT_REQUIRED' && calls.length === 0, 'consent is required', r.body);
    r = await invoke({ body: Object.assign({}, PAYLOAD, { jobDescription: 'short' }) });
    ok(r.status === 400 && r.body.code === 'JD_TOO_SHORT', 'short JD rejected', r.body);
    r = await invoke({ body: Object.assign({}, PAYLOAD, { resumeText: 'x'.repeat(I.LIMITS.resumeMax + 1) }) });
    ok(r.status === 413 && r.body.code === 'RESUME_TOO_LONG', 'oversized resume rejected', r.body);
    r = await invoke({ method: 'GET', headers: { host: 'localhost:8787' } });
    ok(r.status === 405 && r.headers.allow === 'POST, OPTIONS', 'GET rejected with Allow header', r.headers);
    r = await invoke({ body: PAYLOAD, headers: { origin: 'https://evil.example' } });
    ok(r.status === 403 && r.body.code === 'CROSS_ORIGIN', 'cross-origin POST rejected', r.body);
    ok(calls.length === 0, 'rejected requests never call upstream');
  });

  console.log('\n== successful upstream review ==');
  await withEnv(TEST_ENV, async function () {
    I.resetRateLimit();
    const fenced = '```json\n' + JSON.stringify(REVIEW) + '\n```';
    const calls = stubFetch(function () {
      return Promise.resolve(upstream(200, { model: 'auto-selected-model', choices: [{ message: { content: fenced } }] }, { 'x-routed-via': 'provider/model-1' }));
    });
    const r = await invoke({ body: PAYLOAD });
    ok(r.status === 200, 'review returns 200', r.raw);
    ok(calls.length === 1, 'upstream called once');
    ok(calls[0].url === 'https://gateway.example/v1/chat/completions', 'upstream endpoint normalized', calls[0].url);
    ok(calls[0].options.headers.Authorization === 'Bearer ' + TEST_ENV.FREELLMAPI_API_KEY, 'upstream uses bearer key');
    ok(calls[0].json.model === 'auto' && calls[0].json.stream === false && calls[0].json.messages.length === 2, 'upstream payload is OpenAI-compatible');
    ok(/untrusted data/i.test(calls[0].json.messages[0].content), 'system prompt marks inputs as untrusted');
    const sentText = calls[0].json.messages[1].content;
    ok(!sentText.includes('jane@example.com') && !sentText.includes('Jane Smith'), 'server re-redacts contact and name before upstream', sentText);
    ok(sentText.includes('[EMAIL]') && sentText.includes('[NAME]'), 'redaction placeholders reached upstream');
    ok(r.body.review.score === 82 && r.body.review.decision === 'select', 'FreeLLMAPI AI score and decision returned', r.body.review);
    ok(r.body.review.summary === REVIEW.summary, 'summary normalized');
    ok(r.body.review.matched_requirements[0].requirement === 'Python' && r.body.review.matched_requirements[0].evidence === 'Built Python APIs.', 'matched requirements normalized');
    ok(r.body.review.missing_requirements[0].requirement === 'Kubernetes' && r.body.review.missing_requirements[0].why === '', 'string missing requirement normalized');
    ok(r.body.review.strengths[0] === 'Strong SQL' && r.body.review.strengths[1] === 'REST API delivery', 'strength strings and objects normalized');
    ok(r.body.review.concerns[0] === 'No cloud evidence', 'concerns normalized');
    ok(r.body.review.suggested_edits[0].issue === 'Suggested edit' && r.body.review.suggested_edits[0].suggestion === 'Quantify API impact', 'string edit normalized');
    ok(r.body.model === 'auto-selected-model' && r.body.routedVia === 'provider/model-1', 'model metadata returned');
    ok(!r.raw.includes(TEST_ENV.FREELLMAPI_API_KEY), 'API key not echoed in response');
    ok(r.body.total === undefined && r.body.score === undefined && r.body.recommendation === undefined, 'FreeLLMAPI response keeps AI score/decision inside review, not top-level');
  });

  await withEnv(TEST_ENV, async function () {
    I.resetRateLimit();
    stubFetch(function () {
      return Promise.resolve(upstream(200, { choices: [{ message: { content: 'Improve cloud examples and quantify outcomes.' } }] }));
    });
    const r = await invoke({ body: PAYLOAD });
    ok(r.status === 200 && /Improve cloud examples/.test(r.body.review.summary), 'plain-text model output falls back to a summary-only result', r.body);
    ok(r.body.review.score === null && r.body.review.decision === '', 'plain-text fallback leaves score/decision empty');
    ok(r.body.review.matched_requirements.length === 0 && r.body.review.suggested_edits.length === 0, 'plain-text fallback leaves structured lists empty');
  });

  console.log('\n== upstream failures ==');
  async function expectFailure(status, payload, expectedStatus, expectedCode, label) {
    await withEnv(TEST_ENV, async function () {
      I.resetRateLimit();
      stubFetch(function () { return Promise.resolve(upstream(status, payload, { 'x-routed-via': 'provider' })); });
      const r = await invoke({ body: PAYLOAD });
      ok(r.status === expectedStatus && r.body.code === expectedCode, label, r.body);
      ok(!r.raw.includes(TEST_ENV.FREELLMAPI_API_KEY), label + ' does not leak key');
    });
  }
  await expectFailure(401, { error: 'bad key ' + TEST_ENV.FREELLMAPI_API_KEY }, 503, 'AI_AUTH_FAILED', '401 maps to safe 503 auth error');
  await expectFailure(429, { error: 'slow down' }, 429, 'AI_RATE_LIMITED', '429 maps to rate-limit message');
  await expectFailure(500, { error: 'upstream exploded' }, 502, 'AI_UPSTREAM', '500 maps to 502 upstream error');
  await expectFailure(200, '<html>not json</html>', 502, 'AI_BAD_RESPONSE', 'non-JSON gateway body rejected');
  await expectFailure(200, { choices: [{ message: { content: '{broken' } }] }, 502, 'AI_BAD_JSON', 'malformed model JSON rejected');
  await expectFailure(200, { choices: [{ message: { content: '' } }] }, 502, 'AI_EMPTY', 'empty model response rejected');

  await withEnv(TEST_ENV, async function () {
    I.resetRateLimit();
    stubFetch(function () { return Promise.reject(new TypeError('network down')); });
    const r = await invoke({ body: PAYLOAD });
    ok(r.status === 502 && r.body.code === 'AI_UNREACHABLE', 'network failure maps to 502 unreachable', r.body);
  });

  console.log('\n== best-effort rate limit ==');
  await withEnv(TEST_ENV, async function () {
    I.resetRateLimit();
    const calls = stubFetch(function () {
      return Promise.resolve(upstream(200, { choices: [{ message: { content: JSON.stringify(REVIEW) } }] }));
    });
    let last = null;
    for (let i = 0; i < I.RATE_LIMIT.max + 1; i++) {
      last = await invoke({ body: PAYLOAD, ip: '203.0.113.9' });
    }
    ok(calls.length === I.RATE_LIMIT.max, 'upstream capped at the rate limit', calls.length);
    ok(last.status === 429 && last.body.code === 'AI_RATE_LIMITED' && !!last.headers['retry-after'], 'excess requests return 429 with Retry-After', last.body);
  });

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch(function (err) {
  console.error(err && err.stack || err);
  process.exit(1);
});
