# Deploy to Vercel — exact steps

This app is a **static website plus serverless API functions**: `api/status`, `api/analyze`, `api/send`, `api/candidates`, `api/interviewers`, `api/interviews`, and `api/send-due`. There is no framework or build step. `vercel.json` gives `api/analyze`, `api/interviews`, and `api/send-due` up to 60 seconds.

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

### Required — PostgreSQL candidate and interview database

All candidate, interviewer, and interview records are saved in PostgreSQL. The app requires `DATABASE_URL` for the **Interview scheduler** and **Add interviewer** views; it does not fall back to browser storage.

| Key | Value | Environment |
|-----|-------|-------------|
| `DATABASE_URL` | PostgreSQL connection string, including SSL parameters required by your provider | Production, Preview, Development |

Create a PostgreSQL database (local PostgreSQL, Supabase, Neon, or another host), then apply the schema once:

```bash
psql "$DATABASE_URL" -f db/schema.sql
```

- With **Supabase**: open the project's **SQL Editor**, paste the contents of `db/schema.sql`, and run it. Copy the Postgres **connection string** from **Project Settings → Database**. Use the pooled connection string for the app's `DATABASE_URL` and the direct connection for running schema/DDL when required.
- With **Neon**: run `psql` with the project's direct connection string to apply `db/schema.sql`, then set `DATABASE_URL` to the pooled connection string.
- The schema creates `public.candidates`, `public.interviewers`, and `public.interviews`, plus constraints, indexes, and enabled RLS with no public policies. The server connects with `DATABASE_URL` using a single pooled connection per serverless instance (`max: 1`).
- Never prefix `DATABASE_URL` with `NEXT_PUBLIC_` or expose it in frontend code. The browser only calls same-origin `/api/*` routes.
- There are no database migration scripts beyond `db/schema.sql`; re-running it is safe for the current tables and indexes.

### Required — Google Calendar / Google Meet

Scheduling requires Google Calendar. Both **Google Meet** (default) and **Jitsi Meet** create an event on the configured Google calendar, because Google Calendar sends the invitation to both attendees. The app creates one event per interview and sends invitations/updates through Google Calendar with `sendUpdates=all`. There is no separate interview-email send through Brevo/Resend/SMTP.

| Key | Value | Environment |
|-----|-------|-------------|
| `GOOGLE_CLIENT_ID` | OAuth 2.0 Web client ID | Production, Preview, Development |
| `GOOGLE_CLIENT_SECRET` | OAuth 2.0 Web client secret | Production, Preview, Development |
| `GOOGLE_REFRESH_TOKEN` | Refresh token for the Google account/calendar that creates events | Production, Preview, Development |
| `GOOGLE_CALENDAR_ID` | optional; defaults to `primary` | Production, Preview, Development |
| `MEETING_BASE_URL` | optional self-hosted Jitsi HTTPS base; defaults to `https://meet.jit.si` | Production, Preview, Development |

Google OAuth setup (one-time):

1. In https://console.cloud.google.com create/select a project and enable **Google Calendar API**.
2. Configure the OAuth consent screen. Add the scope `https://www.googleapis.com/auth/calendar.events` and add your Google account as a test user if the app is in Testing.
3. Create **Credentials → OAuth client ID → Web application**. Add `https://developers.google.com/oauthplayground` as an authorized redirect URI if you will use the OAuth Playground to mint the refresh token.
4. Open https://developers.google.com/oauthplayground → gear icon → enable **Use your own OAuth credentials** → paste your client ID and secret. In Step 1 enter `https://www.googleapis.com/auth/calendar.events`, authorize with the Google account whose calendar should host the events, then exchange the code in Step 2 and copy the **Refresh token**.
5. Add `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN`, and optional `GOOGLE_CALENDAR_ID` in Vercel for all environments, then **Redeploy**.
6. Important: an OAuth app left in **Testing** for an external personal Gmail account gets refresh tokens that expire after about 7 days. For ongoing use, use a Google Workspace **Internal** app or publish/verify the OAuth app. If Google returns `invalid_grant`, generate a new `GOOGLE_REFRESH_TOKEN` and update Vercel.

How delivery works:

- **Google Meet:** the Calendar event includes `conferenceData.createRequest` (`hangoutsMeet`); the server extracts the Google-generated Meet link. Meet links are random and do not contain candidate or interviewer names.
- **Jitsi Meet:** the server creates a room URL containing the round, candidate name, and part of the interview ID, then stores it as the Calendar event location. Set `MEETING_BASE_URL` only if you use a self-hosted Jitsi instance.
- **Invitations:** the candidate and interviewer are both Calendar attendees. Creation, successful retries, and cancellation use `sendUpdates=all`. A failed delivery keeps the event ID and retries by updating that event, never by creating a duplicate.
- **Timing:** creating an interview with a send time in the past/present attempts immediate delivery. A future send time leaves the interview `pending` until `/api/send-due` runs.
- **`DRY_RUN`:** this applies to outcome emails from `/api/send` only. It does **not** stop Calendar invitations, database writes, or interview status changes.

### Required — scheduled invitation sender

Future-dated interview invitations need a scheduler to call the protected endpoint. Add:

| Key | Value | Environment |
|-----|-------|-------------|
| `CRON_SECRET` | long random string, for example from `openssl rand -hex 32` | Production, Preview, Development |

Configure an external scheduler (GitHub Actions scheduled workflow, cron-job.org, or your own cron) to call every 1–5 minutes:

```bash
curl -fsS -H "Authorization: Bearer $CRON_SECRET" \
  https://YOUR-DEPLOYMENT.vercel.app/api/send-due
```

- The endpoint accepts `GET` or `POST`; it requires exactly `Authorization: Bearer <CRON_SECRET>` and returns `401` otherwise.
- Each call claims at most five due `pending` interviews (or stale `sending` rows older than 10 minutes) with `FOR UPDATE SKIP LOCKED`, then creates/updates their Calendar events.
- `vercel.json` intentionally has no `crons` entry: Vercel's built-in cron does not send a custom `Authorization` header. Use an external caller that can set the Bearer header, and keep `CRON_SECRET` only in server-side environment variables and the scheduler's secret store.
- Without this caller, future invitations stay `pending` indefinitely unless you retry them from the UI after a failure. The status panel shows whether `CRON_SECRET` is configured.

### Optional — outcome emails

Outcome emails (Selected/Rejected messages from Bulk or Single) are optional and independent of interview invitations. `DRY_RUN=true` makes `/api/send` report success without delivering anything; it does not affect scheduling.

**Recommended — Brevo:**

| Key | Value | Environment |
|-----|-------|-------------|
| `BREVO_API_KEY` | `xkeysib-...` (Brevo API key) | Production, Preview, Development |
| `BREVO_SENDER_EMAIL` | `hr@yourcompany.com` (verified in Brevo) | Production, Preview, Development |
| `BREVO_SENDER_NAME` | `HR Team` (optional) | Production, Preview, Development |
| `DRY_RUN` | `true` for testing, then `false` | Production, Preview, Development |

**Or Resend:** `RESEND_API_KEY` and a verified sender (`BREVO_SENDER_EMAIL` or `EMAIL_FROM`).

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

The static page calls same-origin `/api/status`, `/api/analyze`, `/api/send`, `/api/candidates`, `/api/interviewers`, `/api/interviews`, and `/api/send-due` (the last one from your scheduler, not the browser).

## 4. Get a Brevo API key (optional outcome email)

1. Sign up at https://www.brevo.com
2. Verify sender: **Settings → Senders & Domains → Add a sender**
3. Create a key: **Settings → API Keys → Generate new API key** with SMTP + marketing access
4. Copy the `xkeysib-...` value into `BREVO_API_KEY`, then redeploy

## 5. Test first

1. Open the Vercel URL.
2. Check `GET https://YOUR-DEPLOYMENT/api/status`: `database.status` should be `connected`, `google.configured` should be `true`, `cron.configured` should be `true`, and `ai.configured` should be `true` (the response never contains secret values).
3. Open **Add interviewer**, add a test interviewer, then edit and confirm the changes persist.
4. Add a test candidate from a Single/Bulk Selected result or **Add candidate manually**, then open **Interview scheduler** and confirm the candidate appears in the waiting list with the correct summary counts.
5. Schedule an interview with a future start and a **future invite send time**. Confirm the row appears in **Added interviews** as Pending.
6. Run the scheduler `curl` command against `/api/send-due` and confirm the response reports `processed`/`sent` and the invitation changes to Sent. Check the Calendar event and both attendees' inboxes/calendars.
7. Schedule a second interview with a send time already due (present or past) and confirm immediate delivery. Try cancelling an interview and confirm the Calendar event is removed. Try deleting an interviewer with an upcoming interview and confirm it is blocked.
8. If testing outcome emails, confirm the Emails panel shows `Email ready ... (DRY RUN)` when `DRY_RUN=true`, send a test, and verify the log reports `dry run - not sent`.
9. Test limits: JD must be 20–12,000 chars; resumes must be 40–16,000 chars. Bulk resumes outside the range stay Pending with `RESUME_LIMIT`.

**Single resume email:** after analysis, use the result's candidate/email tools to choose the outcome, correct the email address if needed, and send. This sends an outcome email, not an interview invitation.

## 6. Go live

1. Vercel → **Project Settings → Environment Variables**
2. Confirm `DATABASE_URL`, Google OAuth variables, `CRON_SECRET`, and `AI_API_KEY` are set for Production.
3. Optionally set `DRY_RUN=false` for real outcome emails.
4. **Deployments → Redeploy** using existing source.
5. Confirm the external scheduler is active and calling `/api/send-due` with the Bearer secret.
6. Keep all credentials secret and rotate them if exposed.

## Troubleshooting

| Symptom | Fix |
|---------|-----|
| "Possible configuration mismatch" | Harmless for this static app + `api/` functions |
| "Database is not configured" | Add `DATABASE_URL` for all environments and redeploy |
| "Database schema is missing or outdated" | Run `db/schema.sql` against the database used by `DATABASE_URL` |
| "Could not connect to the database" | Check `DATABASE_URL`, host/port/password, SSL settings, provider project status, and connection limits |
| Scheduler says database unavailable | Check `/api/status` → `database`; apply `db/schema.sql`; ensure the pooled URL is reachable from Vercel |
| "A record with this email already exists" | Interviewer emails are unique; edit the existing interviewer instead |
| "Cannot delete ... because they have an upcoming interview" | Cancel the upcoming interview first, then delete the interviewer |
| Candidate is missing from the scheduler | Candidate must be `selected` or `interviewed` (not rejected or already scheduled). Re-mark them Selected or use **Add candidate manually** |
| "This candidate is already scheduled" | Cancel the current interview before scheduling another round |
| "Rejected candidates cannot be scheduled" | Move the candidate to Selected in Single/Bulk and wait for sync, or add them manually as Selected |
| Candidate/interviewer overlap error | Choose a non-overlapping time; cancelled interviews do not block |
| "Google Calendar is not configured" | Add `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN` for all environments and redeploy; check `/api/status` |
| Google error `invalid_grant` | Refresh token expired/revoked; regenerate `GOOGLE_REFRESH_TOKEN` (Testing-mode tokens expire after ~7 days) and redeploy |
| "Google Calendar could not create the calendar event" | Confirm Google Calendar API is enabled, the account has Meet access, and `GOOGLE_CALENDAR_ID` is accessible |
| Invites stay Pending past their send time | Confirm `CRON_SECRET` is set and the external scheduler is calling `/api/send-due` with `Authorization: Bearer ...`; inspect the JSON response |
| `401 Unauthorized` from `/api/send-due` | Scheduler header does not match `CRON_SECRET` |
| `503 CRON_NOT_CONFIGURED` from `/api/send-due` | Add `CRON_SECRET` and redeploy |
| "The invitation could not be sent" / Failed row | Read the error on the card; fix Google/Calendar access, then click **Retry invite** |
| "currently being sent" when cancelling | Wait a moment and retry cancel |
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
| Outcome email button grey after screening | No analyzed candidate has a valid email, or email is not configured; check status line |
| "Email sending is not configured yet" | Add outcome-email environment variables for all environments and redeploy |
| Smart App Control on laptop | Use the hosted Vercel URL instead of local `.bat` files |
| ZIP upload error | Use `.zip` with PDF/DOCX/TXT files; legacy `.doc` and scanned PDFs without OCR are unsupported |
| External AI takes up to a minute | Upstream is capped at 55 s and the Vercel function at 60 s per request; Bulk runs up to 3 concurrent requests |
| Candidates' replies | Go to `BREVO_SENDER_EMAIL` / sender domain configuration |
