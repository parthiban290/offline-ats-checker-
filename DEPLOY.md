# Deploy to Vercel — exact steps

This app is a **static website plus small serverless API functions** (`api/status`, `api/analyze`, `api/send`). There is no framework or build step.

- **Framework: Other / No framework** — correct.
- **"Possible configuration mismatch"** may appear because the repo contains `package.json` and `index.html`. It is harmless; Vercel still deploys the static site and `/api/*` functions.
- Leave Build & Output settings empty/default.

## 1. Import from GitHub

1. Log in to https://vercel.com
2. Click **Add New… → Project**
3. Select `parthiban290/offline-ats-checker-`
4. Project name: `offline-ats-checker-` (or your preferred name)
5. Framework Preset: **Other**
6. Root Directory: `./`
7. Build & Output settings: leave empty/default

## 2. Environment Variables

Expand **Environment Variables** and add each key/value for **Production, Preview, and Development**.

### Required — AI analysis

AI analysis is required for Single check and Bulk screening. Without a provider key, analysis buttons stay disabled with a configuration message.

| Key | Value | Environment |
|-----|-------|-------------|
| `AI_API_KEY` | API key from Gemini, OpenAI, OpenRouter, Groq, Anthropic, or DeepSeek | Production, Preview, Development |
| `AI_PROVIDER` | optional override: `gemini`, `openai`, `openrouter`, `groq`, `deepseek`, `anthropic`, or `custom` | Production, Preview, Development |
| `AI_MODEL` | optional model override; defaults are `gemini-3.5-flash-lite`, `gpt-6-luna`, `openai/gpt-6-luna`, `openai/gpt-oss-120b`, `deepseek-flash`, `claude-haiku-5-5` | Production, Preview, Development |
| `AI_TIMEOUT_MS` | optional `50000` (clamped to 1000–55000 ms) | Production, Preview, Development |
| `AI_BASE_URL` | optional custom OpenAI-compatible base URL (public HTTPS; requires `AI_MODEL`) | Production, Preview, Development |

- With `AI_API_KEY` alone, the provider is detected from the prefix: `AIza...` or `AQ...` → Gemini, `sk-...` → OpenAI, `sk-or-...` → OpenRouter, `gsk_...` → Groq, `sk-ant-...` → Anthropic.
- DeepSeek keys also start with `sk-`; set `AI_PROVIDER=deepseek`.
- Provider-specific aliases also work: `GEMINI_API_KEY`/`GOOGLE_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, `GROQ_API_KEY`, `DEEPSEEK_API_KEY`, `ANTHROPIC_API_KEY`.
- For another OpenAI-compatible provider, set `AI_API_KEY`, `AI_BASE_URL`, and `AI_MODEL`. `AI_BASE_URL` must be public HTTPS; Vercel cannot reach `localhost` or `127.0.0.1`.
- Legacy Perchance (`PERCHANCE_API_URL` + `PERCHANCE_API_KEY`) and FreeLLMAPI (`FREELLMAPI_API_KEY` + `FREELLMAPI_BASE_URL`) remain optional fallbacks only when no direct provider key is set; they also require public HTTPS URLs on Vercel.
- Never paste keys into chat, source code, or commits. The key is read only by `/api/analyze` and never reaches the browser.

### Optional — interview meeting links (Google Meet or Jitsi Meet)

Scheduling a Selected candidate emails the interview invitation with an `.ics` calendar attachment to **both the candidate and the interviewer**.

**Jitsi Meet (no account):** works by default. Rooms include the interview name and candidate name followed by a random suffix (for example `https://meet.jit.si/technical-interview-jane-doe-<random>`). Add `MEETING_BASE_URL` (HTTPS) to use a self-hosted Jitsi base.

**Google Meet (Calendar API):** add these server-side variables to make Google Meet the default provider (and selectable per interview in the scheduler modal). The scheduler also lets you pick Jitsi per interview or keep `MEETING_PROVIDER=jitsi` as the default.

| Key | Value | Environment |
|-----|-------|-------------|
| `GOOGLE_CLIENT_ID` | OAuth 2.0 Web client ID | Production, Preview, Development |
| `GOOGLE_CLIENT_SECRET` | OAuth 2.0 Web client secret | Production, Preview, Development |
| `GOOGLE_REFRESH_TOKEN` | Refresh token for the Google account/calendar that creates events | Production, Preview, Development |
| `GOOGLE_CALENDAR_ID` | optional; defaults to `primary` | Production, Preview, Development |
| `MEETING_PROVIDER` | optional: `google` or `jitsi` (default: `google` when Google credentials exist, otherwise `jitsi`) | Production, Preview, Development |

Google OAuth setup (one-time):

1. In https://console.cloud.google.com create/select a project and enable **Google Calendar API**.
2. Configure the OAuth consent screen. Add the scope `https://www.googleapis.com/auth/calendar.events` and add your Google account as a test user if the app is in Testing.
3. Create **Credentials → OAuth client ID → Web application**. Add `https://developers.google.com/oauthplayground` as an authorized redirect URI if you will use the OAuth Playground to mint the refresh token.
4. Open https://developers.google.com/oauthplayground → gear icon → enable **Use your own OAuth credentials** → paste your client ID and secret. In Step 1 enter `https://www.googleapis.com/auth/calendar.events`, authorize with the Google account whose calendar should host the events, then exchange the code in Step 2 and copy the **Refresh token**.
5. Add the three Google variables (and optional calendar ID) in Vercel for all environments, then **Redeploy**.
6. Important: an OAuth app left in **Testing** for an external personal Gmail account gets refresh tokens that expire after about 7 days. For ongoing use, use a Google Workspace **Internal** app or publish/verify the OAuth app. If Google returns `invalid_grant`, generate a new `GOOGLE_REFRESH_TOKEN` and update Vercel.

The app creates a Calendar event with `conferenceData.createRequest` (Meet conference), adds the candidate and interviewer as attendees, and sends its own invitation emails from the configured email sender (`sendUpdates=none` avoids duplicate Google emails). Google Meet links are generated by Google and are random; unlike Jitsi they do not contain the candidate/interview name.

### Optional — save interviews in Supabase (free tier)

Scheduling works without a database (details stay in the browser session). To persist interview records, create a free Supabase project (https://supabase.com), open **SQL Editor**, and run:

```sql
create table if not exists public.interviews (
  id bigint generated by default as identity primary key,
  created_at timestamptz not null default now(),
  event_uid text not null unique,
  provider text not null,
  meet_link text not null,
  calendar_event_id text,
  calendar_html_link text,
  interview_name text not null,
  candidate_name text not null,
  candidate_email text not null,
  interviewer_name text,
  interviewer_email text not null,
  role text,
  company text,
  scheduled_start timestamptz not null,
  scheduled_end timestamptz not null,
  timezone text not null,
  duration_minutes integer not null,
  notes text,
  email_status jsonb not null default '[]'::jsonb,
  status text not null default 'scheduled'
);
alter table public.interviews enable row level security;
```

Then add these Vercel variables for all environments and redeploy:

| Key | Value | Environment |
|-----|-------|-------------|
| `SUPABASE_URL` | `https://YOUR-PROJECT.supabase.co` (Project Settings → API) | Production, Preview, Development |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase **service_role / secret** key (server-only; never the anon key) | Production, Preview, Development |

- RLS stays enabled with no public policies; `/api/interview` writes with the server-side service role key, which bypasses RLS. Never put the service role key in frontend code.
- View saved rows in Supabase **Table Editor → interviews**. Each row stores candidate/interviewer names and emails, interview round, schedule, Meet link, provider, per-recipient email status, and `scheduled` or `invite_failed`.
- A database failure does not hide a successfully created meeting/email: the response reports the database error so the user can still copy the link.
- Free-tier note: Supabase free projects can pause after about a week without activity; Neon is a comparable free Postgres alternative, but this app's built-in persistence uses Supabase REST.

### Optional — email sending

Email sending and exports are optional; analysis works without email configuration. To send real email from the app:

**Recommended — Brevo:**

| Key | Value | Environment |
|-----|-------|-------------|
| `BREVO_API_KEY` | `xkeysib-...` (Brevo API key) | Production, Preview, Development |
| `BREVO_SENDER_EMAIL` | `hr@yourcompany.com` (verified in Brevo) | Production, Preview, Development |
| `BREVO_SENDER_NAME` | `HR Team` (optional) | Production, Preview, Development |
| `DRY_RUN` | `true` for testing, then `false` | Production, Preview, Development |

**Or Resend:** `RESEND_API_KEY` and a verified sender domain.

**Or SMTP:**

```
SMTP_HOST=smtp.yourcompany.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=hr@yourcompany.com
SMTP_PASS=your-password-or-app-password
SMTP_FROM=HR Team <hr@yourcompany.com>
```

- `Key` field is the variable name (no quotes/spaces); `Value` is the value.
- Select all three environments when adding variables.
- `BREVO_SENDER_EMAIL` must be verified in Brevo (Settings → Senders & Domains).
- Values are encrypted by Vercel and never shown to HR users.

If you add or change variables later: **Project Settings → Environment Variables**, then **Deployments → Redeploy** (using existing source).

## 3. Deploy

Click **Deploy** and wait 30–60 seconds. You will get a URL like:

```
https://offline-ats-checker-abc123.vercel.app
```

The static page parses resumes inside the browser and calls same-origin `/api/status`, `/api/analyze`, `/api/send`, and `/api/interview`.

## 4. Get a Brevo API key (optional email)

1. Sign up at https://www.brevo.com
2. Verify sender: **Settings → Senders & Domains → Add a sender**
3. Create a key: **Settings → API Keys → Generate new API key** with SMTP + marketing access
4. Copy the `xkeysib-...` value into `BREVO_API_KEY`, then redeploy

## 5. Test first

1. Open the Vercel URL.
2. Confirm AI is configured: the Single check hint should be ready and **Analyze resume** should enable when a valid JD + resume are loaded. If it reports not configured, add `AI_API_KEY` for all environments and redeploy.
3. Optional email check: in **Bulk screen & email**, the Emails panel should show `Email ready ... (DRY RUN)` when `DRY_RUN=true`.
4. Add a valid JD and a small test resume/ZIP, run analysis, and confirm scores/decisions appear correctly in Single and Pending → Selected/Rejected in Bulk.
5. If testing email, click **Send outcome emails**, review the checklist, confirm, and verify the log reports `dry run - not sent`.
6. Test limits: JD must be 20–12,000 chars; resumes must be 40–16,000 chars. Bulk resumes outside the range stay Pending with `RESUME_LIMIT`.

**Single resume email:** after analysis, use the result's candidate/email tools to choose the outcome, correct the email address if needed, and send.

## 6. Go live

1. Vercel → **Project Settings → Environment Variables**
2. Edit `DRY_RUN` → `false`
3. **Deployments → Redeploy** using existing source
4. Emails now send through Brevo/Resend/SMTP. Keep API keys secret and rotate them if exposed.

## Troubleshooting

| Symptom | Fix |
|---------|-----|
| "Possible configuration mismatch" | Harmless for this static app + `api/` functions |
| "AI analysis is not configured" | Add `AI_API_KEY` (or alias) for all environments and redeploy; check `/api/status` |
| "AI provider rejected the API key" | Verify the key value and `AI_PROVIDER`; redeploy after editing |
| "Could not find the configured model" | Check `AI_MODEL`/`AI_PROVIDER` or remove `AI_MODEL` to use the default |
| "Could not reach" AI provider | Check provider status, key permissions/quota, and `AI_TIMEOUT_MS`; retry |
| "Too many requests" | Wait for the retry window (120 requests / 10 minutes per IP) or provider limit reset; use **Retry failed AI** in Bulk later |
| Bulk AI stops mid-run | Fatal config/auth/rate-limit errors stop the remainder of the batch; fix the config or wait, then screen again or retry failed candidates |
| "points to localhost, which Vercel cannot reach" | Use a public HTTPS URL in `AI_BASE_URL` (or legacy fallback URL); Vercel cannot reach your PC |
| "must use HTTPS on Vercel" | Use a full `https://...` base URL with no credentials/query/fragment |
| "AI returned an incomplete analysis" | Provider output missed required fields or was malformed; retry. Check model quality/limits |
| Identifying details still sent to AI | Redaction is best-effort; remove company names, addresses, or unusual names from source text before analysis |
| Email button grey after screening | No analyzed candidate has a valid email, or email is not configured; check status line |
| Google Meet error `invalid_grant` | Refresh token expired/revoked; regenerate `GOOGLE_REFRESH_TOKEN` (Testing-mode tokens expire after ~7 days) and redeploy |
| Google Meet option disabled | Add `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN` for all environments and redeploy; check `/api/status` |
| `Google Calendar could not create the calendar event` | Confirm Google Calendar API is enabled, the account has Meet access, and `GOOGLE_CALENDAR_ID` is accessible |
| Interview not shown in Supabase | Add `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY`, run the `interviews` table SQL, and redeploy; check the result modal's Database field |
| "Email sending is not configured yet" | Add email environment variables for all environments and redeploy |
| Smart App Control on laptop | Use the hosted Vercel URL instead of local `.bat` files |
| ZIP upload error | Use `.zip` with PDF/DOCX/TXT files; legacy `.doc` and scanned PDFs without OCR are unsupported |
| External AI takes up to a minute | Upstream is capped at 55 s and the Vercel function at 60 s per request; Bulk runs up to 3 concurrent requests |
| Candidates' replies | Go to `BREVO_SENDER_EMAIL` / sender domain configuration |
