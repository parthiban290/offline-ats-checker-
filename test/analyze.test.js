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
const GEMINI_KEY = 'AIzaSyFakeKeyForTests1234567890';
const GEMINI_AQ_KEY = 'AQ.' + 'a'.repeat(50);
const OPENAI_KEY = 'sk-proj-fake-key-for-tests-1234567890';
const OPENROUTER_KEY = 'sk-or-v1-fake-key-for-tests-1234567890';
const GROQ_KEY = 'gsk_fake_key_for_tests_1234567890';
const ANTHROPIC_KEY = 'sk-ant-api03-fake-key-for-tests-1234567890';
const TRACKED_ENV = ['FREELLMAPI_API_KEY', 'FREELLMAPI_BASE_URL', 'FREELLMAPI_MODEL', 'FREELLMAPI_TIMEOUT_MS', 'PERCHANCE_API_URL', 'PERCHANCE_API_KEY', 'PERCHANCE_TIMEOUT_MS', 'AI_API_KEY', 'AI_PROVIDER', 'AI_MODEL', 'AI_BASE_URL', 'AI_TIMEOUT_MS', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'OPENAI_API_KEY', 'OPENROUTER_API_KEY', 'GROQ_API_KEY', 'DEEPSEEK_API_KEY', 'ANTHROPIC_API_KEY', 'VERCEL', 'VERCEL_ENV', 'NOW_REGION'];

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
  suggested_edits: ['Quantify API impact'],
  skills: {
    tools: ['Docker', 'Git'],
    languages: ['Python', 'SQL'],
    technical: ['REST APIs', 'API design'],
    required: ['Python', 'SQL', 'REST APIs', 'Kubernetes'],
    matched: ['Python', 'SQL', 'REST APIs'],
    gaps: ['Kubernetes']
  }
};

function completeReview(overrides) {
  return Object.assign({
    score: 70,
    decision: 'select',
    summary: 'Complete AI review.',
    matched_requirements: [],
    missing_requirements: [],
    strengths: [],
    concerns: [],
    suggested_edits: [],
    skills: {
      tools: [],
      languages: [],
      technical: [],
      required: [],
      matched: [],
      gaps: []
    }
  }, overrides || {});
}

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
  ok(I.normalizeReview(completeReview({ matched_requirements: [{ requirement: 'Python', quote: 'Built APIs' }] })).matched_requirements[0].evidence === 'Built APIs', 'normalizes alternate evidence key');
  ok(/0 to 100/.test(I.SYSTEM_PROMPT) && /"score"/.test(I.SYSTEM_PROMPT) && /"decision"/.test(I.SYSTEM_PROMPT) && /select/.test(I.SYSTEM_PROMPT) && /reject/.test(I.SYSTEM_PROMPT), 'system prompt requests a 0-100 score and select/reject decision');
  ok(/All nine keys are required/.test(I.SYSTEM_PROMPT) && /never omit a field/.test(I.SYSTEM_PROMPT), 'system prompt requires a complete result with no omitted fields');
  ok(/"skills"/.test(I.SYSTEM_PROMPT) && /"tools"/.test(I.SYSTEM_PROMPT) && /"languages"/.test(I.SYSTEM_PROMPT) && /"technical"/.test(I.SYSTEM_PROMPT) && /"required"/.test(I.SYSTEM_PROMPT) && /"matched"/.test(I.SYSTEM_PROMPT) && /"gaps"/.test(I.SYSTEM_PROMPT), 'system prompt requests categorized skills');
  ok(I.normalizeScoreValue(82) === 82 && I.normalizeScoreValue('82/100') === 82 && I.normalizeScoreValue('7/10') === 70, 'score normalization accepts numbers, percentages and /10');
  ok(I.normalizeScoreValue(120) === 100 && I.normalizeScoreValue(-5) === 0 && I.normalizeScoreValue('n/a') === null, 'score normalization clamps and rejects junk');
  ok(I.normalizeDecision('Select') === 'select' && I.normalizeDecision('REJECT') === 'reject' && I.normalizeDecision('not selected') === 'reject', 'decision normalization maps select/reject variants');
  ok(I.normalizeDecision('maybe') === '' && I.normalizeDecision(42) === '', 'decision normalization ignores non-decisions');
  let nr = I.normalizeReview(completeReview({ skills: {
    tools: [' Python ', 'python', 'Git'],
    languages: ['Python'],
    technical: ['REST APIs'],
    required: ['Python', 'SQL'],
    matched: ['Python'],
    gaps: ['SQL']
  } }));
  ok(nr.skills.tools.length === 2 && nr.skills.tools[0] === 'Python' && nr.skills.tools[1] === 'Git', 'skills are normalized and de-duplicated', nr.skills);
  ok(nr.skills.languages[0] === 'Python' && nr.skills.technical[0] === 'REST APIs' && nr.skills.required.length === 2 && nr.skills.gaps[0] === 'SQL', 'categorized skills are preserved', nr.skills);
  nr = I.normalizeReview(completeReview({
    matched_requirements: [{ requirement: 'Python', evidence: 'Built APIs' }],
    missing_requirements: ['SQL'],
    skills: { tools: [], languages: [], technical: [], required: [], matched: [], gaps: [] }
  }));
  ok(nr.skills.matched[0] === 'Python' && nr.skills.gaps[0] === 'SQL' && nr.skills.required.length === 2, 'empty skill lists fall back to matched and missing requirements', nr.skills);
  nr = I.normalizeReview(completeReview({ score: '7/10', decision: undefined }));
  ok(nr.score === 70 && nr.decision === 'select', 'missing decision is derived from score >= 70');
  nr = I.normalizeReview(completeReview({ score: 55, decision: undefined }));
  ok(nr.score === 55 && nr.decision === 'reject', 'missing decision is derived from score < 70');
  let incompleteErr = '';
  try { I.normalizeReview(completeReview({ score: undefined })); } catch (e) { incompleteErr = e.message; }
  ok(/valid score/.test(incompleteErr), 'missing score is rejected as incomplete', incompleteErr);
  incompleteErr = '';
  const missingField = completeReview();
  delete missingField.matched_requirements;
  try { I.normalizeReview(missingField); } catch (e) { incompleteErr = e.message; }
  ok(/omitted "matched_requirements"/.test(incompleteErr), 'missing section is rejected as incomplete', incompleteErr);
  incompleteErr = '';
  const missingSkills = completeReview();
  delete missingSkills.skills;
  try { I.normalizeReview(missingSkills); } catch (e) { incompleteErr = e.message; }
  ok(/field "skills"/.test(incompleteErr), 'missing skills section is rejected as incomplete', incompleteErr);
  incompleteErr = '';
  const missingSkillKey = completeReview();
  delete missingSkillKey.skills.tools;
  try { I.normalizeReview(missingSkillKey); } catch (e) { incompleteErr = e.message; }
  ok(/omitted "skills.tools"/.test(incompleteErr), 'missing skill category is rejected as incomplete', incompleteErr);
  incompleteErr = '';
  try { I.normalizeReview(completeReview({ skills: Object.assign({}, completeReview().skills, { languages: 'Python' }) })); } catch (e) { incompleteErr = e.message; }
  ok(/skills.languages" must be an array/.test(incompleteErr), 'non-array skill category is rejected as incomplete', incompleteErr);
  incompleteErr = '';
  try { I.normalizeReview(completeReview({ strengths: 'not-an-array' })); } catch (e) { incompleteErr = e.message; }
  ok(/must be an array/.test(incompleteErr), 'non-array section is rejected as incomplete', incompleteErr);
  let plainErr = null;
  try { I.parseReview('Plain prose feedback only.'); } catch (e) { plainErr = e; }
  ok(plainErr && plainErr.status === 502 && plainErr.code === 'AI_BAD_JSON', 'plain-text model output is rejected instead of returning a partial review', plainErr && plainErr.code);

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

  console.log('\n== direct AI configuration (Vercel API key) ==');
  let dc = I.loadConfig({ AI_API_KEY: GEMINI_KEY });
  ok(dc.ok && dc.provider === 'gemini' && dc.protocol === 'gemini' && dc.model === 'gemini-3.5-flash-lite', 'Gemini key auto-detected from AIza prefix', dc);
  ok(dc.endpoint === 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent' && dc.key === GEMINI_KEY, 'Gemini default endpoint includes the model');
  dc = I.loadConfig({ AI_API_KEY: GEMINI_AQ_KEY });
  ok(dc.ok && dc.provider === 'gemini' && dc.protocol === 'gemini' && dc.key === GEMINI_AQ_KEY, 'Gemini auth key auto-detected from AQ. prefix', dc);
  dc = I.loadConfig({ AI_API_KEY: OPENAI_KEY });
  ok(dc.ok && dc.provider === 'openai' && dc.endpoint === 'https://api.openai.com/v1/chat/completions' && dc.model === 'gpt-6-luna', 'OpenAI key auto-detected from sk- prefix', dc);
  dc = I.loadConfig({ AI_API_KEY: OPENROUTER_KEY });
  ok(dc.ok && dc.provider === 'openrouter' && dc.endpoint === 'https://openrouter.ai/api/v1/chat/completions' && dc.model === 'openai/gpt-6-luna', 'OpenRouter key auto-detected from sk-or- prefix', dc);
  dc = I.loadConfig({ AI_API_KEY: GROQ_KEY });
  ok(dc.ok && dc.provider === 'groq' && dc.endpoint === 'https://api.groq.com/openai/v1/chat/completions' && dc.model === 'openai/gpt-oss-120b', 'Groq key auto-detected from gsk_ prefix', dc);
  dc = I.loadConfig({ AI_API_KEY: ANTHROPIC_KEY });
  ok(dc.ok && dc.provider === 'anthropic' && dc.endpoint === 'https://api.anthropic.com/v1/messages' && dc.model === 'claude-haiku-5-5', 'Anthropic key auto-detected from sk-ant- prefix', dc);
  dc = I.loadConfig({ AI_API_KEY: OPENAI_KEY, AI_PROVIDER: 'deepseek' });
  ok(dc.ok && dc.provider === 'deepseek' && dc.endpoint === 'https://api.deepseek.com/v1/chat/completions' && dc.model === 'deepseek-flash', 'AI_PROVIDER overrides key auto-detection (DeepSeek sk- key)', dc);
  dc = I.loadConfig({ AI_API_KEY: 'custom-fake-key-1234567890', AI_BASE_URL: 'https://ai.example.com/v1', AI_MODEL: 'my-model' });
  ok(dc.ok && dc.provider === 'custom' && dc.protocol === 'openai' && dc.endpoint === 'https://ai.example.com/v1/chat/completions' && dc.model === 'my-model', 'custom OpenAI-compatible provider loads from base URL + model', dc);
  dc = I.loadConfig({ GEMINI_API_KEY: GEMINI_KEY });
  ok(dc.ok && dc.provider === 'gemini' && dc.key === GEMINI_KEY, 'GEMINI_API_KEY alias works without AI_API_KEY', dc);
  dc = I.loadConfig({ OPENAI_API_KEY: OPENAI_KEY });
  ok(dc.ok && dc.provider === 'openai' && dc.key === OPENAI_KEY, 'OPENAI_API_KEY alias works without AI_API_KEY', dc);
  dc = I.loadConfig({
    AI_API_KEY: OPENAI_KEY,
    PERCHANCE_API_URL: PERCHANCE_ENV.PERCHANCE_API_URL,
    PERCHANCE_API_KEY: PERCHANCE_ENV.PERCHANCE_API_KEY,
    FREELLMAPI_API_KEY: TEST_ENV.FREELLMAPI_API_KEY,
    FREELLMAPI_BASE_URL: TEST_ENV.FREELLMAPI_BASE_URL
  });
  ok(dc.ok && dc.provider === 'openai', 'direct AI key takes priority over Perchance and FreeLLMAPI');
  dc = I.loadConfig({ AI_API_KEY: 'unknown-provider-key-1234567890' });
  ok(!dc.ok && /AI_PROVIDER/.test(dc.error), 'unknown key format asks for AI_PROVIDER', dc);
  ok(!dc.error.includes('unknown-provider-key'), 'unknown provider error does not echo the key', dc);
  dc = I.loadConfig({ AI_API_KEY: 'short' });
  ok(!dc.ok && /too short/.test(dc.error), 'short direct key rejected', dc);
  dc = I.loadConfig({ AI_API_KEY: 'sk-bad\u00d8key-1234567890' });
  ok(!dc.ok && /invalid characters/.test(dc.error), 'non-ASCII direct key rejected safely', dc);
  ok(!dc.error.includes('sk-bad'), 'invalid direct key is not echoed', dc);
  dc = I.loadConfig({ AI_API_KEY: OPENAI_KEY, AI_MODEL: 'bad model!' });
  ok(!dc.ok && /AI_MODEL contains invalid characters/.test(dc.error), 'invalid direct model rejected', dc);
  dc = I.loadConfig({ AI_API_KEY: 'custom-fake-key-1234567890', AI_BASE_URL: 'https://ai.example.com/v1' });
  ok(!dc.ok && /AI_MODEL is required/.test(dc.error), 'custom base URL requires AI_MODEL', dc);
  dc = I.loadConfig({ AI_API_KEY: 'custom-fake-key-1234567890', AI_BASE_URL: 'http://127.0.0.1:9999/v1', AI_MODEL: 'my-model', VERCEL: '1' });
  ok(!dc.ok && /localhost/.test(dc.error), 'Vercel rejects localhost AI_BASE_URL', dc);
  dc = I.loadConfig({ AI_API_KEY: OPENAI_KEY, AI_BASE_URL: 'http://127.0.0.1:9999/v1', AI_MODEL: 'my-model', VERCEL: '1' });
  ok(!dc.ok && /AI_BASE_URL/.test(dc.error) && /HTTPS/.test(dc.error), 'Vercel requires HTTPS for direct base URL override', dc);
  dc = I.loadConfig({ AI_PROVIDER: 'unknown' });
  ok(!dc.ok && /AI_PROVIDER is not recognized/.test(dc.error), 'unknown AI_PROVIDER is reported cleanly', dc);
  dc = I.loadConfig({});
  ok(!dc.ok && /AI_API_KEY/.test(dc.error) && dc.configured === false, 'empty env reports the direct Vercel setup message', dc);

  console.log('\n== public AI status ==');
  const statusOff = I.publicAiStatus({});
  ok(statusOff.configured === false && /AI_API_KEY/.test(statusOff.message || '') && statusOff.provider === undefined, 'public AI status reports missing key without provider data', statusOff);
  const statusGemini = I.publicAiStatus({ AI_API_KEY: GEMINI_KEY });
  ok(statusGemini.configured === true && statusGemini.provider === 'gemini' && statusGemini.label === 'Gemini' && statusGemini.model === 'gemini-3.5-flash-lite', 'public AI status describes the configured provider and model', statusGemini);
  ok(!JSON.stringify(statusGemini).includes(GEMINI_KEY), 'public AI status never includes the API key');
  const statusAnthropic = I.publicAiStatus({ ANTHROPIC_API_KEY: ANTHROPIC_KEY });
  ok(statusAnthropic.configured === true && statusAnthropic.provider === 'anthropic' && statusAnthropic.model === 'claude-haiku-5-5', 'public AI status supports provider key aliases', statusAnthropic);
  const statusBroken = I.publicAiStatus({ AI_API_KEY: GEMINI_KEY, AI_PROVIDER: 'custom' });
  ok(statusBroken.configured === false && /AI_MODEL/.test(statusBroken.message || '') && !JSON.stringify(statusBroken).includes(GEMINI_KEY), 'public AI status reports invalid direct config safely', statusBroken);

  const statusHandler = require('../api/status.js');
  function callStatus() {
    const res = {
      statusCode: 0,
      headers: {},
      body: null,
      setHeader: function (key, value) { this.headers[String(key).toLowerCase()] = value; },
      status: function (code) { this.statusCode = code; return this; },
      json: function (body) { this.body = body; return this; },
      end: function (chunk) {
        if (chunk !== undefined) {
          try { this.body = JSON.parse(String(chunk)); } catch (e) { this.body = null; }
        }
      }
    };
    return statusHandler({ method: 'GET', headers: {} }, res).then(function () { return res; });
  }
  await withEnv({ AI_API_KEY: GEMINI_KEY }, async function () {
    const res = await callStatus();
    ok(res.statusCode === 200 && res.body.ai && res.body.ai.configured === true && res.body.ai.provider === 'gemini', 'api/status exposes public AI configuration', res.body && res.body.ai);
    ok(!JSON.stringify(res.body).includes(GEMINI_KEY), 'api/status never leaks the AI key');
  });
  await withEnv({}, async function () {
    const res = await callStatus();
    ok(res.statusCode === 200 && res.body.ai && res.body.ai.configured === false && /AI_API_KEY/.test(res.body.ai.message || ''), 'api/status reports unconfigured AI safely', res.body && res.body.ai);
  });

  console.log('\n== direct AI requests ==');
  await withEnv({ AI_API_KEY: GROQ_KEY }, async function () {
    I.resetRateLimit();
    const fenced = '```json\n' + JSON.stringify(REVIEW) + '\n```';
    const calls = stubFetch(function () {
      return Promise.resolve(upstream(200, {
        model: 'openai/gpt-oss-120b',
        choices: [{ message: { content: fenced } }]
      }));
    });
    const r = await invoke({ body: PAYLOAD });
    ok(r.status === 200, 'direct OpenAI-compatible review returns 200', r.raw);
    ok(calls.length === 1 && calls[0].url === 'https://api.groq.com/openai/v1/chat/completions', 'Groq endpoint called once');
    ok(calls[0].options.headers.Authorization === 'Bearer ' + GROQ_KEY, 'direct provider uses Bearer key');
    ok(calls[0].json.model === 'openai/gpt-oss-120b' && calls[0].json.stream === false && calls[0].json.messages.length === 1, 'Groq GPT-OSS sends one combined user message');
    ok(calls[0].json.reasoning_effort === 'low' && calls[0].json.include_reasoning === false && calls[0].json.max_completion_tokens === I.MAX_OUTPUT_TOKENS && calls[0].json.response_format.type === 'json_object', 'Groq GPT-OSS uses low reasoning, hidden reasoning, JSON mode and max_completion_tokens');
    const sent = calls[0].json.messages[0].content;
    ok(/untrusted data/i.test(sent), 'direct provider prompt marks inputs as untrusted');
    ok(!sent.includes('jane@example.com') && !sent.includes('Jane Smith'), 'direct provider receives re-redacted text');
    ok(sent.includes('[EMAIL]') && sent.includes('[NAME]'), 'redaction placeholders reached direct provider');
    ok(r.body.review.score === 82 && r.body.review.decision === 'select' && r.body.review.summary === REVIEW.summary, 'direct AI review normalized');
    ok(r.body.model === 'openai/gpt-oss-120b' && r.body.routedVia === '', 'direct AI metadata returned');
    ok(!r.raw.includes(GROQ_KEY), 'direct AI key not echoed');
  });

  await withEnv({ AI_API_KEY: GEMINI_KEY }, async function () {
    I.resetRateLimit();
    const calls = stubFetch(function () {
      return Promise.resolve(upstream(200, {
        candidates: [{ content: { parts: [{ text: 'internal reasoning', thought: true }, { text: JSON.stringify(REVIEW) }] } }]
      }));
    });
    const r = await invoke({ body: PAYLOAD });
    ok(r.status === 200, 'Gemini review returns 200', r.raw);
    ok(calls[0].url === 'https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent', 'Gemini endpoint includes model action', calls[0].url);
    ok(calls[0].options.headers['x-goog-api-key'] === GEMINI_KEY && !calls[0].options.headers.Authorization, 'Gemini uses x-goog-api-key not Bearer');
    ok(calls[0].json.systemInstruction.parts[0].text.includes('untrusted data'), 'Gemini system instruction carries review rules');
    const gc = calls[0].json.generationConfig;
    ok(gc.responseMimeType === 'application/json' && gc.maxOutputTokens === I.MAX_OUTPUT_TOKENS, 'Gemini requests JSON output with bounded tokens');
    ok(!('temperature' in gc) && !gc.thinkingConfig, 'Gemini 3.5 Flash-Lite omits unsupported temperature and thinking config');
    const sent = calls[0].json.contents[0].parts[0].text;
    ok(!sent.includes('jane@example.com') && !sent.includes('Jane Smith') && sent.includes('[EMAIL]') && sent.includes('[NAME]'), 'Gemini receives re-redacted inputs');
    ok(r.body.review.score === 82 && r.body.review.decision === 'select' && r.body.review.summary === REVIEW.summary, 'Gemini review normalized');
    ok(r.body.review.missing_requirements[0].requirement === 'Kubernetes', 'Gemini skips thought parts and parses only final JSON');
    ok(r.body.model === 'gemini-3.5-flash-lite' && !r.raw.includes(GEMINI_KEY), 'Gemini metadata returned without leaking key');
  });

  await withEnv({ AI_API_KEY: GEMINI_AQ_KEY }, async function () {
    I.resetRateLimit();
    const calls = stubFetch(function () {
      return Promise.resolve(upstream(200, {
        candidates: [{ content: { parts: [{ text: JSON.stringify(REVIEW) }] } }]
      }));
    });
    const r = await invoke({ body: PAYLOAD });
    ok(r.status === 200, 'Gemini AQ. auth key review returns 200', r.raw);
    ok(calls.length === 1 && calls[0].options.headers['x-goog-api-key'] === GEMINI_AQ_KEY && !calls[0].options.headers.Authorization, 'Gemini AQ. auth key uses x-goog-api-key not Bearer');
    ok(r.body.model === 'gemini-3.5-flash-lite' && !r.raw.includes(GEMINI_AQ_KEY), 'Gemini AQ. key metadata returned without leaking key');
  });
  let flash25Config = I.loadConfig({ AI_API_KEY: GEMINI_KEY, AI_MODEL: 'gemini-2.5-flash' });
  let flash25Request = I.buildDirectRequest(flash25Config, { jobDescription: 'JD', resumeText: 'RESUME' });
  ok(flash25Request.body.generationConfig.thinkingConfig && flash25Request.body.generationConfig.thinkingConfig.thinkingBudget === 0, 'Gemini 2.5 Flash disables thinking so output is not truncated');
  let proConfig = I.loadConfig({ AI_API_KEY: GEMINI_KEY, AI_MODEL: 'gemini-2.5-pro' });
  let proRequest = I.buildDirectRequest(proConfig, { jobDescription: 'JD', resumeText: 'RESUME' });
  ok(proRequest.body.generationConfig.maxOutputTokens === 8192 && !proRequest.body.generationConfig.thinkingConfig, 'Gemini 2.5 Pro leaves thinking enabled with a larger output cap');

  let openaiRequest = I.buildDirectRequest(I.loadConfig({ AI_API_KEY: OPENAI_KEY }), { jobDescription: 'JD', resumeText: 'RESUME' });
  ok(openaiRequest.body.model === 'gpt-6-luna' && openaiRequest.body.reasoning_effort === 'none' && openaiRequest.body.max_completion_tokens === I.MAX_OUTPUT_TOKENS && openaiRequest.body.messages[0].role === 'developer' && !('temperature' in openaiRequest.body) && !('max_tokens' in openaiRequest.body), 'OpenAI GPT-6 Luna uses developer role, no reasoning, max_completion_tokens and no temperature');
  ok(I.supportsNoReasoningEffort('gpt-6-luna') && I.supportsNoReasoningEffort('openai/gpt-6-luna') && I.supportsNoReasoningEffort('gpt-5.2') && I.supportsNoReasoningEffort('gpt-5.4-mini') && !I.supportsNoReasoningEffort('gpt-5') && !I.supportsNoReasoningEffort('gpt-6-sol') && !I.supportsNoReasoningEffort('o3') && !I.supportsNoReasoningEffort('gpt-5.1-chat-latest') && !I.supportsNoReasoningEffort('gpt-5.4-pro'), 'reasoning_effort none only sent to compatible models');
  let openaiReasoningRequest = I.buildDirectRequest(I.loadConfig({ AI_API_KEY: OPENAI_KEY, AI_MODEL: 'gpt-6-sol' }), { jobDescription: 'JD', resumeText: 'RESUME' });
  ok(openaiReasoningRequest.body.messages[0].role === 'developer' && !('reasoning_effort' in openaiReasoningRequest.body) && openaiReasoningRequest.body.max_completion_tokens === I.LONG_MAX_OUTPUT_TOKENS && !('temperature' in openaiReasoningRequest.body), 'OpenAI models that reject none omit reasoning_effort and get a larger output cap');
  let openaiLegacyRequest = I.buildDirectRequest(I.loadConfig({ AI_API_KEY: OPENAI_KEY, AI_MODEL: 'gpt-4.1-mini' }), { jobDescription: 'JD', resumeText: 'RESUME' });
  ok(openaiLegacyRequest.body.messages[0].role === 'system' && openaiLegacyRequest.body.temperature === 0.2 && openaiLegacyRequest.body.max_tokens === I.MAX_OUTPUT_TOKENS && !('reasoning_effort' in openaiLegacyRequest.body), 'legacy OpenAI models keep system role, temperature and max_tokens');

  let openrouterRequest = I.buildDirectRequest(I.loadConfig({ AI_API_KEY: OPENROUTER_KEY }), { jobDescription: 'JD', resumeText: 'RESUME' });
  ok(openrouterRequest.body.model === 'openai/gpt-6-luna' && openrouterRequest.body.reasoning_effort === 'none' && openrouterRequest.body.max_completion_tokens === I.MAX_OUTPUT_TOKENS && openrouterRequest.body.messages[0].role === 'developer' && !('temperature' in openrouterRequest.body), 'OpenRouter GPT-6 Luna omits unsupported temperature and uses max_completion_tokens');
  let openrouterReasoningRequest = I.buildDirectRequest(I.loadConfig({ AI_API_KEY: OPENROUTER_KEY, AI_MODEL: 'openai/gpt-6-sol' }), { jobDescription: 'JD', resumeText: 'RESUME' });
  ok(openrouterReasoningRequest.body.messages[0].role === 'developer' && !('reasoning_effort' in openrouterReasoningRequest.body) && openrouterReasoningRequest.body.max_completion_tokens === I.LONG_MAX_OUTPUT_TOKENS, 'OpenRouter reasoning models that reject none omit reasoning_effort and get a larger output cap');

  let deepseekRequest = I.buildDirectRequest(I.loadConfig({ AI_API_KEY: OPENAI_KEY, AI_PROVIDER: 'deepseek' }), { jobDescription: 'JD', resumeText: 'RESUME' });
  ok(deepseekRequest.body.model === 'deepseek-flash' && deepseekRequest.body.thinking.type === 'disabled' && deepseekRequest.body.response_format.type === 'json_object' && deepseekRequest.body.messages[0].role === 'system' && deepseekRequest.body.max_tokens === I.MAX_OUTPUT_TOKENS, 'DeepSeek Flash disables thinking and requests JSON output');

  await withEnv({ AI_API_KEY: ANTHROPIC_KEY }, async function () {
    I.resetRateLimit();
    const calls = stubFetch(function () {
      return Promise.resolve(upstream(200, {
        model: 'claude-haiku-5-5',
        content: [{ type: 'text', text: JSON.stringify(REVIEW) }]
      }));
    });
    const r = await invoke({ body: PAYLOAD });
    ok(r.status === 200, 'Anthropic review returns 200', r.raw);
    ok(calls[0].url === 'https://api.anthropic.com/v1/messages', 'Anthropic messages endpoint called');
    ok(calls[0].options.headers['x-api-key'] === ANTHROPIC_KEY && calls[0].options.headers['anthropic-version'] === '2023-06-01' && !calls[0].options.headers.Authorization, 'Anthropic uses x-api-key and version header');
    ok(calls[0].json.model === 'claude-haiku-5-5' && calls[0].json.max_tokens === I.MAX_OUTPUT_TOKENS && calls[0].json.system.includes('untrusted data'), 'Anthropic payload uses system prompt and bounded tokens');
    ok(calls[0].json.thinking && calls[0].json.thinking.type === 'disabled' && !('temperature' in calls[0].json), 'Claude Haiku 5.5 disables adaptive thinking and omits temperature');
    const sent = calls[0].json.messages[0].content;
    ok(!sent.includes('jane@example.com') && !sent.includes('Jane Smith') && sent.includes('[EMAIL]') && sent.includes('[NAME]'), 'Anthropic receives re-redacted inputs');
    ok(r.body.review.score === 82 && r.body.review.decision === 'select', 'Anthropic review normalized');
    ok(r.body.model === 'claude-haiku-5-5' && !r.raw.includes(ANTHROPIC_KEY), 'Anthropic metadata returned without leaking key');
  });

  await withEnv({ AI_API_KEY: 'custom-fake-key-1234567890', AI_BASE_URL: 'https://ai.example.com/v1', AI_MODEL: 'custom-model' }, async function () {
    I.resetRateLimit();
    const calls = stubFetch(function () {
      return Promise.resolve(upstream(200, { choices: [{ message: { content: JSON.stringify(REVIEW) } }] }));
    });
    const r = await invoke({ body: PAYLOAD });
    ok(r.status === 200 && calls[0].url === 'https://ai.example.com/v1/chat/completions', 'custom OpenAI-compatible endpoint returns 200', r.raw);
    ok(calls[0].json.model === 'custom-model' && calls[0].options.headers.Authorization === 'Bearer custom-fake-key-1234567890', 'custom endpoint uses configured model and key');
  });

  console.log('\n== direct AI failures ==');
  async function expectDirectFailure(status, payload, expectedStatus, expectedCode, label) {
    await withEnv({ AI_API_KEY: OPENAI_KEY }, async function () {
      I.resetRateLimit();
      stubFetch(function () { return Promise.resolve(upstream(status, payload)); });
      const r = await invoke({ body: PAYLOAD });
      ok(r.status === expectedStatus && r.body.code === expectedCode, label, r.body);
      ok(!r.raw.includes(OPENAI_KEY), label + ' does not leak key');
    });
  }
  await expectDirectFailure(401, { error: 'bad key' }, 503, 'AI_AUTH_FAILED', 'direct 401 maps to safe auth error');
  await expectDirectFailure(429, { error: 'slow down' }, 429, 'AI_RATE_LIMITED', 'direct 429 maps to rate-limit error');
  await expectDirectFailure(404, { error: 'model not found' }, 502, 'AI_UPSTREAM', 'direct 404 maps to model configuration error');
  await expectDirectFailure(500, { error: 'upstream exploded' }, 502, 'AI_UPSTREAM', 'direct 500 maps to upstream error');
  await expectDirectFailure(200, '<html>not json</html>', 502, 'AI_BAD_RESPONSE', 'direct non-JSON body rejected');
  await expectDirectFailure(200, { choices: [{ message: { content: '{broken' } }] }, 502, 'AI_BAD_JSON', 'direct malformed review JSON rejected');
  await expectDirectFailure(200, { choices: [{ message: { content: '' } }] }, 502, 'AI_EMPTY', 'direct empty response rejected');
  await expectDirectFailure(200, { error: { message: 'bad request' } }, 502, 'AI_UPSTREAM', 'direct 200 error payload rejected');

  await withEnv({ AI_API_KEY: OPENAI_KEY }, async function () {
    I.resetRateLimit();
    stubFetch(function () { return Promise.reject(new TypeError('network down')); });
    const r = await invoke({ body: PAYLOAD });
    ok(r.status === 502 && r.body.code === 'AI_UNREACHABLE', 'direct network failure maps to 502 unreachable', r.body);
  });

  await withEnv({ AI_API_KEY: OPENAI_KEY }, async function () {
    I.resetRateLimit();
    let calls = 0;
    stubFetch(function () {
      calls++;
      if (calls === 1) return Promise.resolve(upstream(503, { error: 'overloaded' }));
      return Promise.resolve(upstream(200, { choices: [{ message: { content: JSON.stringify(REVIEW) } }] }));
    });
    const r = await invoke({ body: PAYLOAD });
    ok(r.status === 200 && calls === 2 && r.body.review.score === 82, 'direct 503 retries and succeeds', { status: r.status, calls: calls, body: r.body });
  });

  await withEnv({ AI_API_KEY: OPENAI_KEY }, async function () {
    I.resetRateLimit();
    let calls = 0;
    stubFetch(function () {
      calls++;
      return Promise.resolve(upstream(503, { error: 'overloaded' }));
    });
    const r = await invoke({ body: PAYLOAD });
    ok(r.status === 502 && r.body.code === 'AI_UPSTREAM' && calls === 3, 'persistent direct 503 retries twice then returns AI_UPSTREAM', { status: r.status, calls: calls, body: r.body });
    ok(/temporarily unavailable \(HTTP 503\)/i.test(r.body.error), 'persistent 503 gives clear temporary-unavailable message', r.body);
    ok(!r.raw.includes(OPENAI_KEY), 'persistent 503 does not leak key');
  });

  await withEnv({ AI_API_KEY: OPENAI_KEY }, async function () {
    I.resetRateLimit();
    const r404 = await (async function () {
      stubFetch(function () { return Promise.resolve(upstream(404, { error: 'no such model' })); });
      return invoke({ body: PAYLOAD });
    })();
    ok(/AI_MODEL/.test(r404.body.error), 'direct 404 message points to AI_MODEL', r404.body);
  });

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
    ok(r.status === 502 && r.body.code === 'AI_BAD_JSON', 'Perchance plain-text output is rejected as incomplete', r.body);
    ok(!r.raw.includes('Improve cloud examples'), 'rejected plain text is not returned as a review');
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
    ok(r.status === 502 && r.body.code === 'AI_BAD_JSON', 'plain-text model output is rejected as incomplete', r.body);
    ok(!r.raw.includes('Improve cloud examples'), 'rejected plain text is not returned as a review');
  });

  await withEnv(TEST_ENV, async function () {
    I.resetRateLimit();
    stubFetch(function () {
      return Promise.resolve(upstream(200, { choices: [{ message: { content: JSON.stringify({ score: 80, summary: 'Partial result.' }) } }] }));
    });
    const r = await invoke({ body: PAYLOAD });
    ok(r.status === 502 && r.body.code === 'AI_INCOMPLETE', 'partial JSON model output is rejected as incomplete', r.body);
    ok(/incomplete analysis/.test(r.body.error), 'incomplete result returns a clear error message', r.body);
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
