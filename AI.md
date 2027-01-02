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

## Interview scheduling and candidate records

The workspace sidebar provides **Single check**, **Bulk screen & email**, **Interview scheduler**, and **Add interviewer** views. It is a collapsible card-style sidebar on desktop and a slide-out drawer with backdrop at 860px and below, with no numeric step labels.

### PostgreSQL records

Candidate, interviewer, and interview data is stored in PostgreSQL through server-side functions using `DATABASE_URL`:

- `public.candidates` stores name, normalized lowercase email (unique), role, AI score, and status (`selected`, `scheduled`, `interviewed`, `rejected`). No resume text or extracted resume content is stored.
- Single/Bulk AI decisions and manual lane changes upsert the candidate by email. A candidate marked Selected from a rejected state is stored as selected; marking Rejected stores rejected. Re-marking a scheduled or interviewed candidate as Selected preserves the status.
- `public.interviewers` stores name, role, and unique email. **Add interviewer** creates, edits, and deletes records; an interviewer with an upcoming non-cancelled interview cannot be deleted.
- `public.interviews` stores candidate/interviewer references plus interviewer snapshots, round, start/end/send times, timezone, provider, status, Meet link, Google Calendar event ID, error, and timestamps. Times are stored as UTC timestamps; the original IANA timezone is stored for display and calendar input.

`db/schema.sql` defines the tables, check constraints, partial unique index on `google_event_id`, overlap lookup indexes, and enabled RLS with no public policies. Apply it once before using scheduling.

### Scheduler behavior

The **Interview scheduler** lists waiting candidates from PostgreSQL: `selected` and `interviewed` only. Rejected candidates and candidates with an upcoming scheduled interview are excluded. Summary counts show waiting, scheduled, and interviewed candidates. A candidate can also be added manually as Selected from the scheduler view.

Scheduling from a Single result, Bulk Selected card, or the scheduler opens the same form: saved candidate, saved interviewer, round, interview date and start time, IANA timezone, duration, invite send date and time, and provider (`google` or `jitsi`). The server validates all fields and checks for overlapping non-cancelled interviews for both the candidate and interviewer.

- `POST /api/interviews` requires `DATABASE_URL` and configured Google Calendar credentials, even when Jitsi Meet is selected. It creates the interview as `pending`, marks the candidate `scheduled`, and rejects rejected candidates, already-scheduled candidates, past start times, invalid timezones/durations, and overlaps.
- A future `sendAt` leaves the row `pending` for `/api/send-due`. A `sendAt` at or before the current time attempts delivery immediately and returns the resulting status.
- `POST /api/candidates` upserts candidate decisions; `GET /api/candidates` refreshes time-based candidate statuses and returns waiting candidates plus summary counts.
- `GET/POST/PATCH/DELETE /api/interviewers` manages the interviewer directory. `PATCH` and `DELETE` use `?id=<uuid>`.
- `GET /api/interviews` lists interviews (with optional `limit`); `GET /api/interviews?id=<uuid>` returns one. `PATCH /api/interviews?id=<uuid>` with `{ "action": "retry" }` retries a failed invitation. `DELETE /api/interviews?id=<uuid>` cancels the interview.

Candidate status transitions are refreshed from interview times before scheduler reads/writes: upcoming non-cancelled interviews make a non-rejected candidate `scheduled`; with only ended non-cancelled interviews the candidate becomes `interviewed`; with none, a previously scheduled/interviewed candidate returns to `selected`. Rejected candidates are never changed by refresh.

### Google Calendar and invitations

Delivery is performed by `lib/google.js` and `lib/interview-pipeline.js`:

- One Google Calendar event is created per interview with the candidate and interviewer as attendees and the round/timezone details in the event.
- **Google Meet** (default) adds a `conferenceData.createRequest` with `hangoutsMeet`; the server polls the event if the Meet link is still pending and stores the Google-generated link.
- **Jitsi Meet** creates a deterministic room URL from the round, candidate name, and part of the interview ID, using `MEETING_BASE_URL` or `https://meet.jit.si`, and stores it as the calendar event location. Google Calendar is still required.
- Calendar create, update, and delete requests use `sendUpdates=all`, so Google Calendar sends invitations/updates/cancellations to both attendees. There is no separate interview invitation sent through `/api/send`.
- Retries reuse the stored `google_event_id` and update the existing event; they never create a duplicate event. Failed delivery keeps the event reference for the next retry.
- Cancelling a non-cancelled interview removes its Calendar event when present, marks the row `cancelled`, and refreshes candidate status. A row currently `sending` cannot be cancelled until its 10-minute stale window passes.

### Scheduled sending

`/api/send-due` (also routed by local `server.js`) is protected by `Authorization: Bearer <CRON_SECRET>` and accepts `GET` or `POST`:

- Claims at most five due interviews per call: `pending` rows with `send_at <= now()`, plus stale `sending` rows whose `updated_at` is older than 10 minutes.
- Uses `FOR UPDATE SKIP LOCKED` so overlapping scheduler calls do not claim the same row.
- Delivers each claimed row, updates it to `sent` or `failed`, and returns `processed`, `sent`, `failed`, and per-interview results.
- `CRON_SECRET` must be configured in server environment variables. Configure an external scheduler to call the endpoint every few minutes with the Bearer header; `vercel.json` does not configure a built-in Vercel cron because those invocations cannot carry a custom Authorization header.
- `DRY_RUN` applies only to outcome emails from `/api/send`. It does not stop Google Calendar delivery, interview status changes, or database writes.

`/api/status` exposes only safe summary data: AI readiness, outcome-email mode, `meeting` options (`google` and `jitsi`), `google` configuration/missing-variable names, `database` connection status, and `cron.configured`. It never returns credential values.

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

## Privacy and redaction

`privacy.js` is shared by browser and server. It replaces emails, phone numbers, URLs/domains, handles, and the likely top resume name with `[EMAIL]`, `[PHONE]`, `[URL]`, `[HANDLE]`, and `[NAME]`. Skills, dates, metrics, and titles are kept.

Redaction is **best-effort**: company names, addresses, unusual names, and other identifying details may remain. Remove sensitive text from the source before analysis if needed. The app does not log request text or keys; the configured AI provider receives the redacted bundle. PostgreSQL stores only candidate name/email/role/score/status, interviewer name/role/email, and interview scheduling data; resume text is never stored in the database.

## OCR for scanned PDFs (Tesseract.js)

`index.html` lazily loads Tesseract.js from jsDelivr only when a PDF has no usable text layer. OCR runs in a local worker; the page image does not leave the browser. If Tesseract cannot load (offline/CDN blocked), the app falls back to the PDF's own text layer and flags the file as scanned.

## Notes

- No local ATS scoring/semantic model assets are shipped. `compromise` and the O*NET taxonomy were removed.
- Candidate name/email guesses for email tools are simple regex heuristics (`guessResumeName`, `guessEmail`), not local scoring.
- Tests: `npm test` runs `node test/client.test.js && node test/analyze.test.js && node test/interview.test.js`.
