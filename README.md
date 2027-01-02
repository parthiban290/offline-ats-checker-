# The Hiring Desk — AI Resume Screening

Review resumes against a job description with one AI analysis workflow. Resume files are extracted in the browser, and the job description plus resume text are sent as a redacted bundle to a server-side AI provider. There is no local ATS score, no local fallback, and no account system.

## What it does

- **Single check:** add a job description and one resume (PDF/DOCX/TXT) → **Analyze resume** → AI score out of 100, Selected/Rejected shortlist decision, summary, skills breakdown (matched, gap, required, tools, languages, technical), matched and missing requirements, strengths, and concerns. From the result you can email the candidate, copy the report, download a `.txt`, or print it.
- **Bulk screen:** add a job description and a ZIP of resumes → **Screen all resumes**. Each resume is extracted in the browser and analyzed by AI against the JD. Candidates stay in **Pending** while queued, running, or failed, and automatically move to **Selected** or **Rejected** when analysis completes. You can move completed cards manually or drag them between Selected and Rejected. **Stop AI analysis** and **Retry failed AI** are available during/after a run.
- **Outcome emails:** build a ZIP of ready-to-send `.eml` files (`selected/` and `rejected/`) plus `queue.csv`, or send through the office SMTP/Brevo/Resend setup from the app.
- **Workspace sidebar:** the four workspace views sit in a wider, compact card-style left sidebar on desktop (**Single check**, **Bulk screen & email**, **Interview scheduler**, **Add interviewer**), without numeric step labels. On smaller screens it becomes a horizontal scrollable nav.
- **Interview scheduler:** the **Interview scheduler** view lists **Selected** candidates only (from Single check and the Bulk Selected lane). Choose a candidate, pick an interview type/round (with common presets or a custom name), enter date/time, time zone, duration, role, and choose a saved interviewer (or enter interviewer name, role, and required email manually), meeting provider, and optional notes. Saved interviewers can be managed in **Add interviewer**. The app generates either a **Google Meet** link (when Google Calendar OAuth is configured) or a **Jitsi Meet** link whose room includes the interview and candidate name, emails **both the candidate and interviewer** the link plus an `.ics` calendar invitation with both attendees, and shows scheduled details and copy/open/reschedule actions in the scheduler view, on the candidate card, and in Details. Rejected and pending candidates never appear in the scheduler. Add optional **Supabase** env vars to persist scheduled interview records; otherwise interviews stay in the browser session only.
- **Add interviewer:** maintain a browser-local interviewer directory (name, role, email) in the **Add interviewer** view. Then choose a **Selected** candidate from Single check or Bulk screen (or enter a candidate manually), pick a saved interviewer, and click **Schedule interview**. It uses the same meeting link, dual invite emails, `.ics` attachment, and optional Supabase save as the scheduler. Interviewer profiles are stored in this browser under `ats.interviewers.v1`; added interviews stay under `ats.manualInterviews.v1` until removed and can be rescheduled or deleted from the Added interviews list.
- **Schedule from results:** Selected candidates also keep their quick **Schedule interview** action in the single result and on Selected bulk cards; all entries share the same interview details.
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

Incomplete or malformed provider output is rejected instead of being silently shown as a partial result. AI scores can be wrong; check the evidence before making a hiring decision.

Limits: job description **20–12,000 characters**; resume **40–16,000 characters**. Outside those ranges the app reports an error (Bulk keeps that candidate in Pending with an error status; it is not scored).

## Setup

### 1. Install dependencies

```bash
npm install
```

### 2. Configure email (optional; only for sending from the app)

Copy `.env.example` to `.env` for local use, or add the variables in Vercel (Project Settings → Environment Variables). Local `server.js` sends through SMTP; Brevo and Resend HTTP sending are available in the Vercel deployment.

**Brevo (recommended on Vercel):**

```
BREVO_API_KEY=xkeysib-...
BREVO_SENDER_EMAIL=hr@yourcompany.com
BREVO_SENDER_NAME=HR Team
DRY_RUN=true
```

Verify the sender in Brevo. `DRY_RUN=true` rehearses sends without delivering; set it to `false` when ready. Resend and SMTP (`SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, `SMTP_FROM`) are also supported. See `.env.example`.

### 3. Configure AI (required for analysis)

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

### 4. Run

Double-click **`Open ATS Checker.bat`** to start the local server and open `http://127.0.0.1:8787/`.

Or run `node server.js` and open `http://127.0.0.1:8787/`. Opening `index.html` directly over `file://` can extract resumes, but AI calls are disabled with a clear message; use the local server or a hosted deployment for analysis.

## Deploy to Vercel

The app is a static site plus four serverless functions (`api/status`, `api/send`, `api/analyze`, `api/interview`). Vercel serves the static files and functions without a build step. Add `AI_API_KEY` (required) and the email variables (optional) for all environments, then redeploy.

See **`DEPLOY.md`** for the exact import, environment-variable, dry-run, and go-live checklist.

## How to use

| Task | Steps |
|------|-------|
| **Single analysis** | Paste JD → upload a PDF/DOCX/TXT → click **Analyze resume** → review the AI score, decision, and supporting sections |
| **Bulk screening** | Open **Bulk screen & email** → paste JD → drop a ZIP → click **Screen all resumes** → wait for Pending cards to move to Selected/Rejected |
| **Override a decision** | Move a completed card with its buttons, or drag it between Selected and Rejected |
| **Send email** | Bulk: **Send outcome emails**. Single: use the email tools after analysis. Or **Build .eml files (ZIP)** for drafts |
| **Schedule interview** | Open **Interview scheduler** (or click **Schedule interview** on a Selected single result/card) → choose a Selected candidate → choose interview type/round, date/time/timezone/duration, role, saved interviewer (or enter name, role, and email manually), Google Meet or Jitsi Meet, and optional notes → **Generate meeting link & send invites**. Both the candidate and interviewer receive the link and `.ics` calendar invite by email. Google Meet and Supabase saving need the optional env vars in `DEPLOY.md` |
| **Add interviewer + schedule** | Open **Add interviewer** in the sidebar → enter interviewer name, role, and email → **Add interviewer** → choose a Selected candidate from Single check or Bulk screen (or **Enter candidate manually**) → pick the saved interviewer → **Schedule interview** → confirm interview type, date/time/timezone/duration, role, provider, and notes → **Generate meeting link & send invites**. Saved interviewers and added interviews stay in this browser until removed |
| **Export results** | **Download results CSV** |

## Privacy and security

- PDF/DOCX/TXT parsing happens in the browser; ZIP contents are not uploaded as files.
- AI analysis sends a **redacted text bundle** of the JD and resume to `/api/analyze`. Redaction replaces emails, phone numbers, URLs/domains, handles, and the likely top resume name with placeholders such as `[EMAIL]` and `[NAME]`. It is best-effort: company names, addresses, unusual names, and other identifying details may remain. Remove sensitive text before analyzing if needed.
- The AI key stays in server-side environment variables and never reaches the browser.
- `/api/analyze` enforces POST-only same-origin requests, a JSON body limit, input length limits, and a best-effort in-memory rate limit of **120 AI requests per 10 minutes per IP**. A large bulk ZIP can hit this cap; the batch stops and can be retried later.
- The configured AI provider and email provider receive the data needed for their step. Review their privacy terms before use. The app does not log request text or keys.
- Redaction and OCR behavior are described in `AI.md`.

## Tech and files

- Vendored libraries: PDF.js, Mammoth.js, fflate. Scanned PDFs can lazily use Tesseract.js from a CDN for OCR; the page image stays in a local worker. See `data/SOURCES.md`.

| File | Purpose |
|------|---------|
| `index.html` | Single-page workspace UI with the four-view sidebar |
| `app.css` | Responsive styling, including the desktop sidebar and mobile horizontal nav |
| `app.js` | Resume extraction + AI-only Single check UI, report export, workspace view switching |
| `bulk.js` | Bulk ZIP screening, AI queue, lanes, CSV/EML/email workflow, shared interview scheduling modal |
| `interviews.js` | Interview scheduler (Selected candidates only), browser-local interviewer directory, candidate picker, and added-interviews list |
| `api/analyze.js` | Server-side AI proxy + strict result validation |
| `api/status.js` | Safe AI/email/meeting/database readiness summary |
| `api/send.js` | Hosted email sending endpoint (Brevo, Resend, or SMTP) |
| `api/interview.js` | Interview scheduling: Jitsi or Google Meet link, dual-recipient `.ics` invites, optional Supabase persistence |
| `privacy.js` | Best-effort contact/name redaction shared by browser and server |
| `server.js` | Local static + email + AI bridge on `127.0.0.1:8787` |
| `vendor/` | PDF.js, Mammoth.js, fflate |
| `data/SOURCES.md` | Third-party source/attribution notes |
| `test/client.test.js` | Client helper/UI contract checks |
| `test/analyze.test.js` | API/redaction/strict-output checks |
| `test/interview.test.js` | Scheduling, timezone, ICS, Google Meet, dual email, and Supabase checks |

Run the automated checks with:

```bash
npm test
```
