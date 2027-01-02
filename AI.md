# AI resume analysis

Resume screening is AI-only. The browser extracts PDF/DOCX/TXT text locally, then sends a redacted JD + resume bundle to the same-origin `/api/analyze` endpoint. The server calls the configured AI provider and returns a strict review object. There is no local ATS score, local keyword engine, or local fallback.

## Flow

### Single check

1. The browser checks `/api/status`. If AI is not configured, **Analyze resume** stays disabled and the hint explains how to configure a provider.
2. Clicking **Analyze resume** validates the inputs: JD **20–12,000 characters**, resume **40–16,000 characters**.
3. `privacy.js` creates a redacted bundle (`redactBundle(jobDescription, resumeText)`), and the browser posts `{ jobDescription, resumeText, consent: true }` to `/api/analyze`.
4. The result is normalized and rendered in `#aiReview`: score out of 100, Selected/Rejected shortlist decision, summary, skills breakdown (matched, gap, required, tools, languages, technical), matched and missing requirements, strengths, and concerns. The email outcome selector follows the AI decision.
5. Changing the JD, resume, file, or pressing Reset cancels an in-flight request and clears the previous analysis.

Offline `file://` mode shows an explicit AI-unavailable message instead of calling an API.

### Bulk screen

1. **Screen all resumes** is enabled only when AI is configured, the JD is **20–12,000 characters**, and a ZIP is loaded.
2. The ZIP is unpacked in the browser. Each readable resume is extracted with `E.extractFile`; extracted text is measured and sent through the AI queue. Resumes shorter than 40 or longer than 16,000 characters remain in Pending with `RESUME_LIMIT` and are not sent to the provider.
3. Analysis runs at most **3 concurrent requests**, with a **65-second** client timeout per request. Candidate states progress while queued/running; completed candidates move to Selected or Rejected based on the AI decision.
4. **Stop AI analysis** aborts in-flight batch requests and marks unfinished candidates with an `AI_STOPPED` status. **Retry failed AI** retries retryable failures (it does not retry length or extraction errors).
5. Manual lane moves set the candidate decision and lock it. Only AI-completed cards can be moved.

Failure handling in Bulk:

- Fatal batch errors stop the queue: `AI_NOT_CONFIGURED`, `AI_AUTH_FAILED`, `AI_RATE_LIMITED`, `JD_TOO_SHORT`, `JD_TOO_LONG`, `CROSS_ORIGIN`, `CONSENT_REQUIRED`.
- Unfinished candidates remain in **Pending** with an explicit error/stopped status; there is no local score fallback.
- Per-candidate failures are shown on the card and can be retried with **Retry failed AI**.

## Interview scheduling (Selected candidates)

The workspace sidebar provides **Single check**, **Bulk screen & email**, **Interview scheduler**, and **Add interviewer** views. It is a wider compact card on desktop and a horizontal scrollable nav on mobile, with no numeric step labels. Selected candidates get a **Schedule interview** action in the single result and on Selected bulk cards, plus the **Interview scheduler** view that lists only Selected candidates from the current Single/Bulk session (Rejected and Pending never appear there).

The **Add interviewer** view keeps a browser-local interviewer directory under `ats.interviewers.v1` (name, role, email; adding an existing email updates that profile). Users then choose a Selected candidate from Single check/Bulk screen or enter a candidate manually, pick a saved interviewer, and open the shared schedule modal. The modal also has a saved-interviewer selector (or manual entry) and an optional interviewer role, and sends them through the same `/api/interview` flow; `/api/interview` validates `interviewerRole` and includes it in the response, emails, and `.ics`. Interviews created from this view are stored under `ats.manualInterviews.v1` and support copy/open, reschedule, and remove. The user chooses an interview type/round (common presets or custom text), date, time, IANA timezone, duration, role, meeting provider, and optional notes.

`POST /api/interview` validates everything, converts the local wall-clock time to UTC, and creates either:

- **Jitsi Meet** (default when Google credentials are absent, or when selected/forced with `MEETING_PROVIDER=jitsi`): a unique room whose name includes interview + candidate + random suffix, for example `https://meet.jit.si/technical-interview-jane-doe-<random>`. Optional `MEETING_BASE_URL` supports a self-hosted Jitsi base.
- **Google Meet** (default when `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, and `GOOGLE_REFRESH_TOKEN` exist, or when `meetingProvider: "google"` is requested): exchange the refresh token at Google OAuth, insert a Google Calendar event with `conferenceData.createRequest` (`type: "hangoutsMeet"`, `conferenceDataVersion=1`, `sendUpdates=none`), optionally poll the event if the conference is pending, and return the Google-generated Meet link plus calendar event references. Google Meet codes are random and do not include names.

It builds a `METHOD:REQUEST` `.ics` attachment with **both candidate and interviewer as attendees**, then sends two emails through the same Brevo/Resend/SMTP configuration as `/api/send`: one to the candidate and one to the interviewer. The response includes the join link, provider, interviewer details, per-recipient email results (`emails`), and the legacy candidate `email` object. If one recipient fails, the link is still returned with HTTP 502 and per-recipient status. The UI shows the scheduled interview in the scheduler view, on the card, and in Details; interviews scheduled from **Add interviewer** appear in its Added interviews list. Scheduling from the selected-candidate flow is saved in the browser session only unless optional Supabase variables (`SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`) are configured; interviews added through **Add interviewer** are also kept in browser localStorage. When Supabase is configured, `/api/interview` inserts a row into `public.interviews` after attempting the emails and reports `{database:{configured,saved,...}}`. Database failure never hides a created link or sent emails. See `DEPLOY.md` for the Google OAuth steps and Supabase SQL.

## Strict AI output contract

The provider must return JSON with these nine keys:

- `score` — integer **0–100**
- `decision` — `"select"` or `"reject"`
- `summary` — non-empty string
- `matched_requirements` — array (max 8)
- `missing_requirements` — array (max 8)
- `strengths` — array (max 5)
- `concerns` — array (max 5)
- `suggested_edits` — array (max 5)
- `skills` — object containing six string arrays (max 12 each): `tools`, `languages`, `technical`, `required`, `matched`, and `gaps`

`api/analyze.js` parses and normalizes the response, enforces the limits, and rejects incomplete or malformed results:

- `AI_BAD_JSON` — provider output was not valid/parseable JSON
- `AI_INCOMPLETE` — required sections were missing or invalid
- `AI_EMPTY` — provider returned no content

If the provider omits `decision`, the server derives it from `score` (`select` at 70+, otherwise `reject`). Empty `skills.required`, `skills.matched`, or `skills.gaps` arrays fall back to the AI's matched and missing requirement names. JSON wrapped in prose or Markdown fences is extracted before parsing. All rendered output is HTML-escaped. Plain-text fallback cards are not used.

## Server endpoint behavior

`/api/analyze.js` (also routed by local `server.js`) enforces:

- `POST` only; cross-origin requests rejected (`CROSS_ORIGIN`)
- JSON body ≤ 128 KB
- JD 20–12,000 characters (`JD_TOO_SHORT` / `JD_TOO_LONG`)
- Resume 40–16,000 characters (`RESUME_TOO_SHORT` / `RESUME_TOO_LONG`)
- `consent === true` (`CONSENT_REQUIRED`)
- re-runs privacy redaction defensively
- best-effort in-memory limit of **120 requests per 10 minutes per IP** (`AI_RATE_LIMITED`)
- upstream timeout via `AI_TIMEOUT_MS` (default 50 s, clamped 1–55 s); `vercel.json` sets function `maxDuration` to 60 s
- transient direct-provider 5xx responses (500, 502, 503, 504, 529) are retried up to twice within the same timeout budget

Errors use safe codes/messages without exposing keys: `AI_NOT_CONFIGURED`, `CONSENT_REQUIRED`, `CROSS_ORIGIN`, `JD_TOO_SHORT`, `JD_TOO_LONG`, `RESUME_TOO_SHORT`, `RESUME_TOO_LONG`, `AI_RATE_LIMITED`, `AI_AUTH_FAILED`, `AI_UPSTREAM`, `AI_BAD_RESPONSE`, `AI_BAD_JSON`, `AI_INCOMPLETE`, `AI_EMPTY`, `AI_PROMPT_TOO_LONG`, `AI_TIMEOUT`, `AI_UNREACHABLE`, and `AI_ERROR`.

## Provider configuration

AI configuration is required for analysis. Add a provider key to server-side environment variables (Vercel or local `.env`). Never expose the key in frontend code or commits.

```dotenv
AI_API_KEY=...
# Optional overrides:
# AI_PROVIDER=openai       # gemini | openai | openrouter | groq | deepseek | anthropic | custom
# AI_MODEL=gpt-6-luna
# AI_TIMEOUT_MS=50000
# Custom OpenAI-compatible endpoint:
# AI_BASE_URL=https://your-provider.example.com/v1
# AI_MODEL=your-model-name
```

### Direct providers

- **Gemini:** `AIza...` or `AQ...` key; default `gemini-3.5-flash-lite`. Both are sent with the `x-goog-api-key` header. Native `generateContent` API with JSON response mode. (`AQ...` auth keys are the default for keys created in Google AI Studio since May 2026 and can take up to a minute to activate.)
- **OpenAI:** `sk-...` key; default `gpt-6-luna`. GPT-5/6 and o-series use `max_completion_tokens` and developer messages; GPT-6 Luna / GPT-5.1+ use `reasoning_effort: "none"` where supported. Other models use `max_tokens` + temperature.
- **OpenRouter:** `sk-or-...` key; default `openai/gpt-6-luna`. OpenAI-compatible `/chat/completions`.
- **Groq:** `gsk_...` key; default `openai/gpt-oss-120b`. OpenAI-compatible, JSON object response mode.
- **DeepSeek:** `sk-...` key; requires `AI_PROVIDER=deepseek` because the prefix matches OpenAI; default `deepseek-flash`.
- **Anthropic:** `sk-ant-...` key; default `claude-haiku-5-5`. Native `/v1/messages` API.
- **Custom OpenAI-compatible:** set `AI_API_KEY`, `AI_BASE_URL` (public HTTPS on Vercel), and `AI_MODEL`. On Vercel, `localhost` base URLs are rejected.

Provider-specific aliases also work instead of `AI_API_KEY`: `GEMINI_API_KEY` / `GOOGLE_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, `GROQ_API_KEY`, `DEEPSEEK_API_KEY`, `ANTHROPIC_API_KEY`.

Legacy fallbacks are used only when no direct provider key is configured:

- Perchance: `PERCHANCE_API_URL` + `PERCHANCE_API_KEY` (public HTTPS on Vercel)
- FreeLLMAPI: `FREELLMAPI_API_KEY` + `FREELLMAPI_BASE_URL` (public HTTPS on Vercel)

If a direct key is present but invalid, the endpoint returns a configuration/auth error instead of silently falling back.

`/api/status` exposes only a safe summary (`configured`, `ok`, provider, label, model, message), never the key. The Single and Bulk UIs use this to gate analysis and explain configuration problems. It also reports safe `meeting` status (active provider, available provider options, missing-config message) and `database` status (Supabase ready or session-only); it never exposes credentials.

## Privacy and redaction

`privacy.js` is shared by browser and server. It replaces emails, phone numbers, URLs/domains, handles, and the likely top resume name with `[EMAIL]`, `[PHONE]`, `[URL]`, `[HANDLE]`, and `[NAME]`. Skills, dates, metrics, and titles are kept.

Redaction is **best-effort**: company names, addresses, unusual names, and other identifying details may remain. Remove sensitive text from the source before analysis if needed. The app does not log request text or keys; the configured AI provider receives the redacted bundle.

## OCR for scanned PDFs (Tesseract.js)

`index.html` lazily loads Tesseract.js from jsDelivr only when a PDF has no usable text layer. OCR runs in a local worker; the page image does not leave the browser. If Tesseract cannot load (offline/CDN blocked), the app falls back to the PDF's own text layer and flags the file as scanned.

## Notes

- No local ATS scoring/semantic model assets are shipped. `compromise` and the O*NET taxonomy were removed.
- Candidate name/email guesses for email tools are simple regex heuristics (`guessResumeName`, `guessEmail`), not local scoring.
- Tests: `node test/client.test.js && node test/analyze.test.js` (or `npm test`).
