# AI resume analysis (server-side, redacted)

The checker is **offline by default** for parsing and local ATS scoring: PDF/DOCX
extraction, keyword/section/format checks, and bulk screening run in the browser
with no ML model downloads. The optional **AI resume analysis** path is the only
feature that sends text off-device. It runs when the user clicks **Analyze resume**
in Single check or **Screen all resumes** in Bulk screen, and sends only redacted
copies of the existing JD and resume(s) to the configured AI provider.

## AI resume analysis

A server-side AI analysis path requests an AI match score, select/reject decision,
and supporting review. It uses a direct AI provider key from Vercel Environment Variables by default; Perchance and
FreeLLMAPI remain optional legacy fallbacks. Single check requests AI on **Analyze
resume**; bulk screening queues AI automatically after local screening for every
readable resume (up to 3 concurrent requests).

1. `privacy.js` exposes `window.ATS_PRIVACY.redactBundle(jobDescription, resumeText)`,
   which replaces emails, phone numbers, URLs/domains, handles, and the likely top
   resume name with `[EMAIL]`, `[PHONE]`, `[URL]`, `[HANDLE]`, and `[NAME]`. Skills,
   dates, metrics, and titles are kept. Single check uses the existing JD and resume
   fields; Bulk screen reuses the entered JD and each candidate's extracted text.
   There are no separate AI input boxes or preview panels.
2. In Single check, any JD/resume/file change or Reset cancels an in-flight request
   and clears the previous AI card; clicking **Analyze resume** again starts fresh.
   In Bulk screen, accepting a new ZIP, changing the JD, re-screening, or clearing the
   board cancels the active AI batch; **Stop AI analysis** cancels pending requests
   and returns pending candidates to local scores, while **Retry failed AI** retries
   failed candidates (except resumes outside the 40–16,000 character limit).
3. The browser posts redacted JD/resume payloads and `consent: true` to same-origin
   `/api/analyze` (one request per candidate in Bulk). No external AI request is made
   from offline `file://` mode. The client waits up to 65 s per bulk request.
4. `api/analyze.js` (also routed by local `server.js`) enforces POST-only,
   same-origin requests, JSON body ≤ 128 KB, JD 20–12,000 chars, resume 40–16,000
   chars, and `consent === true`. Bulk pre-checks the JD and marks out-of-range
   resumes as skipped (`RESUME_LIMIT`) without sending them. The handler re-runs
   `privacy.js` defensively, applies a best-effort in-memory limit of **120 requests
   per 10 minutes per IP** (one request per resume, so a large ZIP can reach the cap;
   the bulk batch stops on a fatal rate-limit response and can be retried later), and
   only then forwards the redacted bundle to the configured provider.
5. **Provider selection (direct first):** `AI_API_KEY` (or a provider-specific alias
   such as `GEMINI_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, `GROQ_API_KEY`,
   `DEEPSEEK_API_KEY`, or `ANTHROPIC_API_KEY`) configures a direct provider. With
   `AI_API_KEY` alone, the provider is detected from the key prefix: `AIza` →
   Gemini, `sk-or-` → OpenRouter, `gsk_` → Groq, `sk-ant-` → Anthropic, `sk-` →
   OpenAI. `AI_PROVIDER` overrides detection (needed for DeepSeek `sk-` keys or
   other providers); `AI_MODEL` overrides the default model; `AI_BASE_URL` points at
   a custom OpenAI-compatible endpoint and requires `AI_MODEL`.
   - Gemini: native `POST https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent`
     with `x-goog-api-key`, `systemInstruction`, `contents`, and
      `generationConfig.responseMimeType = "application/json"`, `maxOutputTokens: 4096`.
      Gemini 3+ models omit unsupported `temperature` and `thinkingConfig`; Gemini
      2.5 Flash disables thinking (`thinkingBudget: 0`) so output is not
      truncated; Gemini 2.5 Pro leaves thinking enabled with an 8192-token cap.
      Thought parts (`thought: true`) are skipped when extracting JSON. Default
      model `gemini-3.5-flash-lite`.
   - OpenAI: `POST` to `/chat/completions` with `Authorization: Bearer <key>`,
      `stream: false`. GPT-5/6 and o-series models send a `developer` + user
      message, `max_completion_tokens`, and no `temperature`. GPT-6 Luna and
      GPT-5.1+ (excluding chat/pro/search variants) add `reasoning_effort: "none"`
      with a 4096-token cap; GPT-5, GPT-6 Astra/Sol, o-series, and other models
      that reject `none` omit `reasoning_effort` and use an 8192-token cap so
      thinking tokens do not truncate JSON. Legacy models (e.g. GPT-4.1) use
      system + user messages, `temperature: 0.2`, and `max_tokens: 4096`.
      Default model `gpt-6-luna`.
   - OpenRouter: same `/chat/completions` endpoint; GPT-5/6 and o-series models
      use the developer message and `max_completion_tokens` with no `temperature`.
      GPT-6 Luna and GPT-5.1+ add `reasoning_effort: "none"` at 4096 tokens;
      models that reject `none` omit it and get an 8192-token cap. Other models
      use system + user messages, `max_tokens: 4096`, `stream: false`. Default
      model `openai/gpt-6-luna`.
   - Groq: `openai/gpt-oss-120b` (default) sends one combined user message
      containing the system instructions and JSON payload, `reasoning_effort:
      "low"`, `include_reasoning: false`, `max_completion_tokens: 4096`,
      `response_format: {"type":"json_object"}`, `stream: false`. Other Groq
      models use system + user messages, `temperature: 0.2`, `max_tokens: 4096`.
   - DeepSeek: `/chat/completions` with system + user messages, `thinking:
      {"type":"disabled"}`, `response_format: {"type":"json_object"}`,
      `temperature: 0.2`, `max_tokens: 4096`. Default model `deepseek-flash`;
      `AI_PROVIDER=deepseek` is required because its key prefix matches OpenAI.
   - Custom OpenAI-compatible: `/chat/completions` with system + user messages,
      `temperature: 0.2`, `max_tokens: 4096`, `stream: false`.
   - Anthropic: `POST https://api.anthropic.com/v1/messages` with `x-api-key`,
      `anthropic-version: 2023-06-01`, `system`, and a user message. No
      `temperature` is sent. Claude Haiku 5.5 (default) disables adaptive thinking
      (`thinking: {"type":"disabled"}`) with `max_tokens: 4096`; other Claude
      models use `max_tokens: 8192`. Default model `claude-haiku-5-5`.
   - Keys are sent only in the provider-specific auth header and are never returned
     to the browser. Upstream timeout uses `AI_TIMEOUT_MS` (default 50 s, clamped to
     1–55 s); Vercel function `maxDuration` is 60 s.
   - Legacy fallbacks when no direct AI config exists: Perchance (`PERCHANCE_API_URL`
     + `PERCHANCE_API_KEY`, Bearer auth, `{"prompt": ...}` to `.../v1/generate`) and
     then FreeLLMAPI (`FREELLMAPI_API_KEY` + `FREELLMAPI_BASE_URL`). Their contract is
     unchanged from earlier releases.
6. The normalized AI result contains `score` (0–100 or `null`), `decision`
   (`"select"`, `"reject"`, or `""`), `summary`, `matched_requirements`,
   `missing_requirements`, `strengths`, `concerns`, `suggested_edits`, plus optional
   `model`/`routedVia`. The system prompt asks for both a 0–100 score and a
   select/reject decision (select when core must-haves and required years are
   evidenced, normally score 70+). If the model returns a score without a decision,
   the handler derives `select` at 70+ and `reject` otherwise. In Single check the
   result adds `#aiReview` above the local report, shows the AI score and
   SELECT/REJECT badge, syncs the email Outcome dropdown, and keeps the local ATS
   analysis below for reference. In Bulk screen each candidate stores
   `ai = {status, score, decision, review, model, routedVia}` or an error record; an
   AI score/decision replaces the local headline score and cut-off decision for
   lanes, sorting, summary, CSV, templates, and EML score/grade, while the local
   score stays visible as a reference chip and local detail remains in the details
   modal (with AI review above it). Manual lane moves stay locked. Candidates with
   no AI result keep local scores. Failed AI requests fall back to local score/decision
   and can be retried. JSON is extracted even when wrapped in prose or Markdown
   fences; plain-text model output falls back to a summary-only card. Malformed JSON
   is rejected. Output is HTML-escaped.

Configuration (optional; core app works without it):

```dotenv
# Primary Vercel setup: one key, provider auto-detected from its prefix.
AI_API_KEY=...
# Optional overrides:
# AI_PROVIDER=openai       # gemini | openai | openrouter | groq | deepseek | anthropic | custom
# AI_MODEL=gpt-6-luna
# AI_TIMEOUT_MS=50000
# Custom OpenAI-compatible endpoint:
# AI_BASE_URL=https://your-provider.example.com/v1
# AI_MODEL=your-model-name

# Legacy fallbacks only when no direct AI key is configured:
# PERCHANCE_API_URL=https://your-perchance-api.example.com
# PERCHANCE_API_KEY=...
# FREELLMAPI_API_KEY=freellmapi-...
# FREELLMAPI_BASE_URL=https://your-public-gateway.example.com/v1
```

- The direct API key must be ASCII and at least 16 characters. Invalid keys are not
  echoed in errors or logs. Add it in Vercel → Project Settings → Environment
  Variables for all environments, then redeploy.
- `AI_BASE_URL` must be a public HTTPS URL on Vercel; `localhost` is rejected because
  serverless functions cannot reach the user's PC. Provider endpoints are fixed
  public HTTPS URLs; local `server.js` can use a local custom base for testing.
- If a direct key was added but is invalid, the handler returns a configuration error
  instead of silently falling back to legacy Perchance/FreeLLMAPI.
- The browser and server share `privacy.js`; redaction is **best-effort** and can
  miss company names, addresses, unusual names, or other identifying text. The UI
  notes under the Analyze button and in the Bulk screen AI note that a redacted
  copy is sent; users should remove sensitive details from the source text before
  analyzing.
- The AI result (score and select/reject decision) is shown as the primary analysis
  output at the top of the results; the local deterministic analysis remains below
  for reference. AI scoring can be wrong, so the UI tells the recruiter to verify
  the evidence before making a hiring decision. The handler does not log request
  text or keys; the configured AI provider still receives the redacted text.
- Failures return safe codes/messages such as `AI_NOT_CONFIGURED`,
  `CONSENT_REQUIRED`, `JD_TOO_LONG`, `RESUME_TOO_LONG`, `CROSS_ORIGIN`,
  `AI_RATE_LIMITED`, `AI_AUTH_FAILED`, `AI_UPSTREAM`, `AI_BAD_RESPONSE`,
  `AI_BAD_JSON`, `AI_TIMEOUT`, and `AI_UNREACHABLE` without exposing credentials.
- Bulk treats `AI_NOT_CONFIGURED`, `AI_AUTH_FAILED`, `AI_RATE_LIMITED`,
  `JD_TOO_SHORT`, `JD_TOO_LONG`, `CROSS_ORIGIN`, and `CONSENT_REQUIRED` as fatal
  for the batch: pending candidates switch to local scores, remaining requests are
  aborted, and the hint explains that AI stopped. Other failures are per-candidate
  and retryable. `RESUME_LIMIT` skips are not retryable.
- `/api/status` exposes only a safe AI summary (`configured`, `provider`, `label`,
  `model`, `message`), never the key. The bulk panel shows whether AI is on and
  which provider/model is active; it refreshes on tab show and resets after a new
  screen.

## OCR for scanned PDFs (Tesseract.js)

**Active by default (lazy).** `index.html` ships a loader that defines
`window.ATS_OCR.ocrPdf`. Tesseract.js is **not** downloaded until a PDF with no text
layer is uploaded, so normal use stays fast. OCR runs in a local worker; the page
image never leaves the browser. If Tesseract cannot load (offline/CDN blocked), the
app falls back to the PDF's own text layer and flags the file as scanned.

For reference, the adapter's core is:

```js
window.ATS_OCR.ocrPdf = async (pdf, opts) => {
  const worker = await Tesseract.createWorker('eng');
  const parts = [];
  for (let p = 1; p <= (opts.numPages || pdf.numPages); p++) {
    const page = await pdf.getPage(p);
    const viewport = page.getViewport({ scale: 2 });
    const canvas = document.createElement('canvas');
    canvas.width = viewport.width; canvas.height = viewport.height;
    await page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    const { data } = await worker.recognize(canvas);
    parts.push(data.text);
  }
  await worker.terminate();
  return parts.join('\n\n');
};
```

## Notes

- Local parsing and ATS scoring never send text off-device. Only the AI analysis
  path sends redacted JD/resume text off-device, in Single when the user clicks
  Analyze resume and in Bulk after Screen all resumes when AI is configured.
- `compromise` (bundled at `vendor/compromise.min.js`) is a *local* NLP library used
  for candidate-name extraction — it never makes a network call either.
- The O*NET software taxonomy at `data/onet-skills.js` is embedded at build time; it
  is not fetched at runtime.
