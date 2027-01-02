# The Hiring Desk — AI Resume Screening & Interview Scheduling

Review resumes against a job description with one AI analysis workflow, then move selected candidates into a PostgreSQL-backed interview scheduler with Google Calendar invitations and Google Meet links. Resume files are extracted in the browser; only a redacted text bundle is sent to the server-side AI provider. There is no local ATS score, no local fallback, and no account system.

## What it does

- **Single check:** add a job description and one resume (PDF/DOCX/TXT) → **Analyze resume** → AI score out of 100, Selected/Rejected shortlist decision, summary, skills breakdown (matched, gap, required, tools, languages, technical), matched and missing requirements, strengths, and concerns. From the result you can email the candidate, copy the report, download a `.txt`, or print it.
- **Bulk screen:** add a job description and a ZIP of resumes → **Screen all resumes**. Each resume is extracted in the browser and analyzed by AI against the JD. Candidates stay in **Pending** while queued, running, or failed, and automatically move to **Selected** or **Rejected** when analysis completes. You can move completed cards manually or drag them between Selected and Rejected. **Stop AI analysis** and **Retry failed AI** are available during/after a run.
- **Outcome emails:** build a ZIP of ready-to-send `.eml` files (`selected/` and `rejected/`) plus `queue.csv`, or send through Brevo, Resend, or SMTP from the app. Outcome emails are separate from interview invitations.
- **Workspace sidebar:** **Single check**, **Bulk screen & email**, **Interview scheduler**, and **Add interviewer** sit in a collapsible card-style sidebar on desktop. At 860px and below it becomes a slide-out drawer with a backdrop.
- **PostgreSQL records:** every Single/Bulk decision is upserted into `public.candidates` by normalized email. The **Interview scheduler** lists only waiting candidates (`selected` and `interviewed`) from that database; rejected and already-scheduled candidates are excluded. Summary counts show waiting, scheduled, and interviewed candidates.
- **Interview scheduler:** choose a waiting candidate, a saved interviewer, an interview round, date/start time, IANA time zone, duration, invite send date/time, and **Google Meet** or **Jitsi Meet**. The server validates the request, checks candidate/interviewer overlaps, creates a `pending` interview, and marks the candidate `scheduled`. If the invite send time is now or earlier, it attempts delivery immediately; future invitations are sent by the protected cron endpoint.
- **Google Calendar invitations:** scheduling requires Google Calendar OAuth. The server creates or updates one Calendar event with the candidate and interviewer as attendees and sends the invitation through Google Calendar (`sendUpdates=all`). Google Meet adds a Meet conference to the event; Jitsi Meet stores a generated room URL as the event location. Retries update the existing event rather than creating a duplicate. Cancelling removes the Calendar event.
- **Invitation statuses:** added interviews show **Pending**, **Sending**, **Sent**, **Failed**, or **Cancelled**. Pending invitations can be cancelled; failed invitations can be retried immediately; sent interviews can be cancelled; pending/sending/sent rows have a meeting link once available.
- **Add interviewer:** save, edit, and delete interviewers in `public.interviewers` (name, role, email). Interviewers with an upcoming non-cancelled interview cannot be deleted. Saved interviewers are immediately available in the scheduler.
- **Schedule from results:** Selected candidates keep their **Schedule interview** action in the Single result and on Selected bulk cards. Those actions open the same database-backed scheduler.
- **Exports:** download a results CSV containing every candidate and the full AI review fields.

AI analysis is required for both Single and Bulk. Without a configured provider, the app explains what is missing and does not produce local scores.

## How analysis works

1. PDF/DOCX/TXT extraction runs in the browser (PDF.js + Mammoth.js; fflate unpacks ZIPs).
2. Contact details are redacted best-effort in the browser and again on the server.
3. `/api/analyze` sends the redacted JD + resume to the configured AI provider with a strict JSON contract.
4. The result contains:

| Field | Meaning |
|-------|---------|
| `score` | Match score, 0–100 |
| `decision` | `select` or `reject` |
| `summary` | Short overall assessment |
| `matched_requirements` / `missing_requirements` | Up to 8 each |
| `strengths` / `concerns` / `suggested_edits` | Up to 5 each |
| `skills` | `tools`, `languages`, `technical`, `required`, `matched`, `gaps` arrays |

Incomplete or malformed provider output is rejected instead of being silently shown as a partial result. AI scores can be wrong; check the evidence before making a hiring decision.

Limits: job description **20–12,000 characters**; resume **40–16,000 characters**. Outside those ranges the app reports an error (Bulk keeps that candidate in Pending with an error status; it is not scored).

## Setup

### 1. Install dependencies

```bash
npm install
```

### 2. Create the PostgreSQL database (required for scheduling)

Create a PostgreSQL database (local PostgreSQL, Supabase, or Neon), then apply the schema once:

```bash
psql "$DATABASE_URL" -f db/schema.sql
```

For Supabase, you can paste `db/schema.sql` into the **SQL Editor** instead. The schema creates `public.candidates`, `public.interviewers`, and `public.interviews`, including overlap/status constraints, lookup indexes, and enabled RLS with no public policies. The server connects directly with `DATABASE_URL`; never expose that URL in the browser.

```
DATABASE_URL=postgresql://user:password@host:5432/database
```

Use a pooled PostgreSQL connection string for serverless deployments when your host offers one. Apply the schema with a direct connection if the pooler rejects DDL.

### 3. Configure Google Calendar (required for scheduling)

Scheduling requires a Google OAuth refresh token with the `https://www.googleapis.com/auth/calendar.events` scope:

```
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...
GOOGLE_REFRESH_TOKEN=...
GOOGLE_CALENDAR_ID=primary
```

The scheduling form offers **Google Meet** (default) and **Jitsi Meet**. Both create an event on the configured Google calendar because Google Calendar sends the invitations to both attendees. Jitsi uses `https://meet.jit.si` by default; set `MEETING_BASE_URL` to use a self-hosted HTTPS base. See **`DEPLOY.md`** for the OAuth Playground steps and token-expiry notes.

### 4. Configure the scheduled sender (`CRON_SECRET`)

Future-dated invitations stay `pending` until a scheduler calls `/api/send-due`. Generate a long random secret and set it as `CRON_SECRET`, then configure an external scheduler to send:

```
Authorization: Bearer <CRON_SECRET>
```

to `https://YOUR-DEPLOYMENT/api/send-due` every few minutes. The endpoint accepts `GET` or `POST`, processes at most five due interviews per call, and returns counts plus per-interview results. It is not exposed in the UI. Without a scheduler, only invites whose send time is already due when created are delivered immediately.

### 5. Configure AI (required for analysis)

Get an API key from one of the supported providers and set it server-side. Never put a key in frontend code or commits.

| Provider | Key format | Default model | Optional overrides |
|----------|------------|---------------|--------------------|
| Gemini | `AIza...` or `AQ...` | `gemini-3.5-flash-lite` | `AI_MODEL=...` |
| OpenAI | `sk-...` | `gpt-6-luna` | `AI_MODEL=...` |
| OpenRouter | `sk-or-...` | `openai/gpt-6-luna` | `AI_MODEL=...` |
| Groq | `gsk_...` | `openai/gpt-oss-120b` | `AI_MODEL=...` |
| Anthropic | `sk-ant-...` | `claude-haiku-5-5` | `AI_MODEL=...` |
| DeepSeek | `sk-...` | `deepseek-flash` | set `AI_PROVIDER=deepseek` |

```
AI_API_KEY=your-api-key
# Optional:
# AI_PROVIDER=openai       # gemini | openai | openrouter | groq | deepseek | anthropic | custom
# AI_MODEL=gpt-6-luna
# AI_TIMEOUT_MS=50000      # clamped to 1000–55000 ms
```

- Provider-specific aliases also work: `GEMINI_API_KEY`/`GOOGLE_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, `GROQ_API_KEY`, `DEEPSEEK_API_KEY`, `ANTHROPIC_API_KEY`.
- For another OpenAI-compatible provider, set `AI_API_KEY`, `AI_BASE_URL=https://provider.example.com/v1` (public HTTPS on Vercel), and `AI_MODEL`.
- DeepSeek keys start with `sk-` like OpenAI keys, so set `AI_PROVIDER=deepseek`.
- Legacy Perchance (`PERCHANCE_API_URL` + `PERCHANCE_API_KEY`) and FreeLLMAPI (`FREELLMAPI_API_KEY` + `FREELLMAPI_BASE_URL`) configurations remain supported only when no direct provider key is set. See `.env.example`.

### 6. Configure outcome email (optional)

Outcome emails use Brevo (recommended on Vercel), Resend, or SMTP. `DRY_RUN=true` rehearses outcome emails without delivering them; it does not affect Google Calendar invitations, interview records, or database writes. Set `DRY_RUN=false` when you want real outcome emails. See `.env.example` and `DEPLOY.md`.

### 7. Run locally

Copy `.env.example` to `.env`, fill the values, and run:

```bash
node server.js
```

Then open `http://127.0.0.1:8787/`. On Windows you can also double-click **`Open ATS Checker.bat`**. Opening `index.html` directly over `file://` can extract resumes, but AI and database-backed scheduling calls are disabled; use `node server.js` or the hosted deployment.

## Deploy to Vercel

The app is a static site plus serverless functions: `api/status`, `api/analyze`, `api/send`, `api/candidates`, `api/interviewers`, `api/interviews`, and `api/send-due`. Vercel serves the static files and functions without a build step. Set `DATABASE_URL`, the Google Calendar variables, `AI_API_KEY`, and `CRON_SECRET` for all environments, then configure the external cron caller and redeploy.

See **`DEPLOY.md`** for the exact import, schema, OAuth, environment-variable, cron, dry-run, and go-live checklist.

## How to use

| Task | Steps |
|------|-------|
| **Single analysis** | Paste JD → upload a PDF/DOCX/TXT → click **Analyze resume** → review the AI score, decision, and supporting sections |
| **Bulk screening** | Open **Bulk screen & email** → paste JD → drop a ZIP → click **Screen all resumes** → wait for Pending cards to move to Selected/Rejected |
| **Override a decision** | Move a completed card with its buttons, or drag it between Selected and Rejected. Decisions sync to the candidate database. |
| **Send outcome email** | Bulk: **Send outcome emails**. Single: use the email tools after analysis. Or **Build .eml files (ZIP)** for drafts. These are outcome emails, not interview invites. |
| **Add interviewer** | Open **Add interviewer** → enter name, role, and email → **Add interviewer** (or edit/delete an existing one) |
| **Schedule interview** | Open **Interview scheduler** → choose a waiting candidate → **Schedule interview** → choose interviewer, round, date/time/timezone, duration, invite send time, provider → **Schedule interview**. Or click **Schedule interview** from a Selected Single/Bulk result. |
| **Track or fix invites** | In **Added interviews**, check Pending/Sent/Failed/Cancelled, copy/open the meeting link, retry a failed invite, or cancel an interview to remove its Calendar event |
| **Export results** | **Download results CSV** |

## Privacy and security

- PDF/DOCX/TXT parsing happens in the browser; ZIP contents are not uploaded as files. Resume text is never stored in PostgreSQL.
- PostgreSQL stores only candidate name, email, role, score, and status; interviewer name, role, and email; and interview scheduling details (candidate/interviewer names and emails, round, start/end/send times, timezone, provider, meeting link, Google event ID, status, and error message).
- AI analysis sends a **redacted text bundle** of the JD and resume to `/api/analyze`. Redaction replaces emails, phone numbers, URLs/domains, handles, and the likely top resume name with placeholders such as `[EMAIL]` and `[NAME]`. It is best-effort: company names, addresses, unusual names, and other identifying details may remain. Remove sensitive text before analyzing if needed.
- AI and email keys, `DATABASE_URL`, Google OAuth secrets, and `CRON_SECRET` stay in server-side environment variables and never reach the browser. `/api/status` returns only safe readiness booleans/messages.
- `/api/analyze` enforces POST-only same-origin requests, a JSON body limit, input length limits, and a best-effort in-memory rate limit of **120 AI requests per 10 minutes per IP**. A large bulk ZIP can hit this cap; the batch stops and can be retried later.
- Google Calendar receives the candidate and interviewer names/emails and schedules an event; Google sends calendar invitations to both attendees. The configured AI and outcome-email providers receive the data needed for their step. Review their privacy terms before use. The app does not log request text or keys.
- `DRY_RUN` applies only to outcome emails sent from `/api/send`; it does not prevent Calendar invitations or database writes.
- Redaction and OCR behavior are described in `AI.md`.

## Tech and files

- Vendored libraries: PDF.js, Mammoth.js, fflate. Scanned PDFs can lazily use Tesseract.js from a CDN for OCR; the page image stays in a local worker. See `data/SOURCES.md`.

| File | Purpose |
|------|---------|
| `index.html` | Single-page workspace UI with the four-view sidebar |
| `app.css` | Responsive styling, including the collapsible sidebar, mobile drawer, scheduler, interviewer cards, and toasts |
| `app.js` | Resume extraction, AI-only Single check UI, report export, workspace sidebar/navigation, Single candidate sync |
| `bulk.js` | Bulk ZIP screening, AI queue, lanes, CSV/EML/outcome-email workflow, candidate sync, scheduler handoff |
| `interviews.js` | Database-backed scheduler, candidate status lists, interviewer management, added-interviews list |
| `privacy.js` | Best-effort contact/name redaction shared by browser and server |
| `db/schema.sql` | PostgreSQL schema, constraints, indexes, and RLS |
| `lib/db.js` | Server-only PostgreSQL pool, transactions, safe status/error mapping |
| `lib/http.js` | Shared validation, CORS, body parsing, and bearer helpers |
| `lib/time.js` | Strict instant parsing, IANA timezone validation, display formatting |
| `lib/google.js` | OAuth token exchange, Google Calendar event create/update/delete, Meet link extraction |
| `lib/interview-pipeline.js` | Status refresh, due-interview claiming, delivery, retries, candidate summaries |
| `api/analyze.js` | Server-side AI proxy + strict result validation |
| `api/status.js` | Safe AI/email/Google/database/cron readiness summary |
| `api/send.js` | Hosted outcome-email sending endpoint (Brevo, Resend, or SMTP) |
| `api/candidates.js` | Candidate upsert and waiting-candidate/summary listing |
| `api/interviewers.js` | Interviewer CRUD with delete protection |
| `api/interviews.js` | Interview create/list/retry/cancel endpoints |
| `api/send-due.js` | `CRON_SECRET`-protected sender for due invitations |
| `server.js` | Local static + API bridge on `127.0.0.1:8787` |
| `vendor/` | PDF.js, Mammoth.js, fflate |
| `data/SOURCES.md` | Third-party source/attribution notes |
| `test/client.test.js` | Client helper, rendering, and UI contract checks |
| `test/analyze.test.js` | AI API/redaction/strict-output checks |
| `test/interview.test.js` | PostgreSQL/Google pipeline, timezones, candidate/interviewer/interview APIs, cron and status checks |

Run the automated checks with:

```bash
npm test
```
