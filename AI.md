# Semantic analysis (fully client-side, privacy-preserving)

The checker is **offline by default** — nothing leaves the browser. An optional
embedding + cross-encoder pass upgrades accuracy when you ask for it. It is exposed
as the global `window.ATS_AI`, defined before `app.js` runs. If it is absent (or the
models cannot load), the synchronous offline engine is used instead and the report
says so. The separate **AI screening** path is the only
feature that can send text off-device; it runs when the user clicks **Analyze resume**
and sends only a redacted copy of the existing JD and resume. It is documented below.

## AI screening (separate from the local semantic stack)

The local semantic stack never sends text. A separate AI screening path requests an
AI match score, select/reject decision, and supporting review from a Perchance API
(preferred when configured) or a FreeLLMAPI gateway:

1. When the user clicks **Analyze resume**, `privacy.js` exposes
   `window.ATS_PRIVACY.redactBundle(jobDescription, resumeText)`, which replaces
   emails, phone numbers, URLs/domains, handles, and the likely top resume name with
   `[EMAIL]`, `[PHONE]`, `[URL]`, `[HANDLE]`, and `[NAME]`. Skills, dates, metrics,
   and titles are kept. There are no separate AI input boxes or preview panels: the
   existing JD and resume fields are used.
2. Any JD/resume/file change or Reset cancels an in-flight request and clears the
   previous AI card. Clicking **Analyze resume** again starts a fresh request.
3. The browser posts the redacted JD/resume and `consent: true` to same-origin
   `/api/analyze`. No external AI request is made from offline `file://` mode.
4. `api/analyze.js` (also routed by local `server.js`) enforces POST-only,
   same-origin requests, JSON body ≤ 128 KB, JD 20–12,000 chars, resume 40–16,000
   chars, and `consent === true`. It re-runs `privacy.js` defensively, applies a
   best-effort in-memory limit of 12 requests per 10 minutes per IP, and only then
   forwards the redacted bundle to the configured provider.
5. Provider selection: when `PERCHANCE_API_URL` or `PERCHANCE_API_KEY` is set,
   Perchance is used. The handler POSTs `.../v1/generate` with
   `Authorization: Bearer <PERCHANCE_API_KEY>` and `{"prompt": ...}`; the prompt is
   `SYSTEM_PROMPT` followed by the redacted JD and resume between explicit
   untrusted-data markers, capped at 36,000 chars (`AI_PROMPT_TOO_LONG`). It expects
   `{"ok": true, "text": "..."}` and parses `text` as the review JSON. Otherwise it
   calls FreeLLMAPI: OpenAI-compatible POST `.../chat/completions` with `model`
   (from `FREELLMAPI_MODEL`, default `auto`), `temperature: 0.2`, `max_tokens: 1600`,
   `stream: false`, and the same system prompt. In both cases the key is sent only
   as a Bearer header, and the upstream timeout defaults to 50 s
   (`PERCHANCE_TIMEOUT_MS` or `FREELLMAPI_TIMEOUT_MS`, clamped to 1–55 s); Vercel
   function `maxDuration` is 60 s.
6. The normalized AI result adds `#aiReview` above the local report: `score`
   (0–100 or `null`), `decision` (`"select"`, `"reject"`, or `""`), `summary`,
   `matched_requirements`, `missing_requirements`, `strengths`, `concerns`,
   `suggested_edits`, plus optional `model`/`routedVia`. The system prompt asks for
   both a 0–100 score and a select/reject decision (select when core must-haves and
   required years are evidenced, normally score 70+). If the model returns a score
   without a decision, the handler derives `select` at 70+ and `reject` otherwise.
   The UI shows the AI score and SELECT/REJECT badge at the top of the results,
   syncs the email Outcome dropdown, and keeps the local ATS analysis below for
   reference. JSON is extracted even when wrapped in prose or Markdown fences;
   plain-text model output falls back to a summary-only card. Malformed JSON is
   rejected. Output is HTML-escaped.

Configuration (optional; core app works without it):

```dotenv
PERCHANCE_API_URL=https://your-perchance-api.example.com
PERCHANCE_API_KEY=...
PERCHANCE_TIMEOUT_MS=50000

# Fallback provider when Perchance is not configured:
# FREELLMAPI_API_KEY=freellmapi-...
# FREELLMAPI_BASE_URL=https://your-public-gateway.example.com/v1
# FREELLMAPI_MODEL=auto
# FREELLMAPI_TIMEOUT_MS=50000
```

- `PERCHANCE_API_KEY` must be ASCII and at least 16 characters; it is the Bearer key
  configured in the Perchance API's `.env`. Invalid keys are not echoed.
- `FREELLMAPI_API_KEY` must be ASCII and start with `freellmapi-`; provider keys are
  configured inside FreeLLMAPI, not in this app.
- On Vercel, `PERCHANCE_API_URL` and `FREELLMAPI_BASE_URL` must be publicly reachable
  HTTPS; `localhost` URLs are rejected because serverless functions cannot reach the
  user's PC. Local `server.js` may use a local Perchance API
  (`http://127.0.0.1:8790`) or gateway (`http://127.0.0.1:3001/v1`).
- The browser and server share `privacy.js`; redaction is **best-effort** and can
  miss company names, addresses, unusual names, or other identifying text. The UI
  notes under the Analyze button that a redacted copy is sent; users should remove
  sensitive details from the source text before analyzing.
- The AI result (score and select/reject decision) is shown as the primary screening
  output at the top of the results; the local deterministic analysis remains below
  for reference. AI scoring can be wrong, so the UI tells the recruiter to verify
  the evidence before making a hiring decision. The handler does not log request
  text or keys; the configured endpoint/provider (Perchance API or FreeLLMAPI
  gateway) still receives the redacted text.
- Failures return safe codes/messages such as `AI_NOT_CONFIGURED`,
  `CONSENT_REQUIRED`, `JD_TOO_LONG`, `RESUME_TOO_LONG`, `CROSS_ORIGIN`,
  `AI_RATE_LIMITED`, `AI_AUTH_FAILED`, `AI_UPSTREAM`, `AI_BAD_RESPONSE`,
  `AI_BAD_JSON`, `AI_TIMEOUT`, and `AI_UNREACHABLE` without exposing credentials.

## When the deep pass is available

The MiniLM and ms-marco models plus the ONNX runtime are vendored in the repo, but
browsers block the model fetch on `file://`. Deep analysis therefore needs one of:

- `http://127.0.0.1:8787` (run `Open ATS Checker.bat` or `node server.js`)
- the deployed Vercel URL

On `file://` the app still scores resumes normally with the offline engine.

## What the deep pass adds

`app.js` exposes `analyzeDeep(jdText, resumeText, meta, opts)` (also on
`window.ATS_ENGINE`). It starts from the normal report and then:

1. Parses the posting with `extractJdRequirements`: requirement sections only,
   with must/nice importance, years/degree metadata, and canonical skill anchors.
   It ignores About, benefits, EEO, and most responsibilities prose.
2. Extracts candidate keyphrases from the posting's requirement lines
   (`keyphraseCandidates`) and ranks them KeyBERT-style with **MMR** over MiniLM
   vectors (`mmrSelect`, diversity 0.5). The top phrases are added to the keyword
   ledger, so wording the dictionary missed still counts.
3. Embeds each requirement sentence and each resume bullet/sentence, then checks
   the top 10–20 requirement/evidence pairs with the `ms-marco-MiniLM-L-6-v2`
   cross-encoder. Cosine similarity alone sets **≥ 0.56 = covered, ≥ 0.40 =
   partial**; a lexical match is used as a floor so exact/alias evidence is never
   downgraded by a weak embedding score. The meaning score becomes
   `16 × coverage + 4 × normalised document similarity`.
4. Records the reranked resume line as evidence for every requirement sentence
   (`rep.meaning.units`), shown in the report.

Bulk mode uses a cheap variant first: `applyDocSimilarity` embeds the JD once and
each resume once to refine the wording-similarity half of the meaning score. The
**Deep AI pass** button then runs the full per-resume analysis on demand.

`analyze()` itself stays synchronous and fully offline, so command-line tests and
`file://` use never depend on the model.

## Adapter contract

The bundled adapter in `index.html` defines:

```js
window.ATS_AI.embed(text) -> Promise<number[]>
window.ATS_AI.embedBatch(texts) -> Promise<number[][]>
window.ATS_AI.ready() -> Promise<boolean>
window.ATS_AI.rerankPairs(pairs) -> Promise<number[]>
window.ATS_AI.rerankReady() -> Promise<boolean>
```

The embedding methods cache results by text, so repeated phrases (and the JD in bulk
mode) are embedded once. `rerankPairs` accepts `{query, passage}` objects and
returns one raw logit per pair; app.js uses those scores only to choose evidence,
with cosine/lexical matching as the fallback. `env.allowRemoteModels = false`,
`env.localModelPath = './vendor/models'` and
`env.backends.onnx.wasm.wasmPaths = './vendor/'` keep all model traffic on the same
origin. The models are `Xenova/all-MiniLM-L6-v2` and
`Xenova/ms-marco-MiniLM-L-6-v2` (quantized ONNX); inference runs in-browser via
WASM. No resume or job text is sent anywhere.

Any other adapter that implements the same contract can replace it — for example, a
different local model or an in-house embedding service.

## OCR for scanned PDFs (Tesseract.js)

**Active by default (lazy).** `index.html` ships a loader that defines
`window.ATS_AI.ocrPdf`. Tesseract.js is **not** downloaded until a PDF with no text
layer is uploaded, so normal use stays fast. OCR runs in a local worker; the page
image never leaves the browser. If Tesseract cannot load (offline/CDN blocked), the
app falls back to the PDF's own text layer and flags the file as scanned.

For reference, the adapter's core is:

```js
window.ATS_AI.ocrPdf = async (pdf, opts) => {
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

- The local semantic pass is **opt-in** in single mode (checkbox) and background/optional
  in bulk mode. Its privacy promise ("nothing leaves the browser") holds in all
  local modes. Only the separate AI screening path sends a redacted copy of the
  JD and resume off-device, and it does so when the user clicks Analyze resume.
- `compromise` (bundled at `vendor/compromise.min.js`) is a *local* NLP library used
  for candidate-name extraction — it never makes a network call either.
- The O*NET software taxonomy at `data/onet-skills.js` is embedded at build time; it
  is not fetched at runtime.
