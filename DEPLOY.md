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

### Optional — interview meeting links

Scheduling a Selected candidate (from the **Interview scheduler** tab or a Selected result/card) generates a Jitsi Meet link by default and needs no key. Link rooms include the interview name and candidate name followed by a random suffix. To use a self-hosted Jitsi base, add `MEETING_BASE_URL` (must be HTTPS) and redeploy. `MEETING_PROVIDER=jitsi` is the default. Invitations use the email variables below and include an `.ics` attachment.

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

The static page parses resumes inside the browser and calls same-origin `/api/status`, `/api/analyze`, and `/api/send`.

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
| "Email sending is not configured yet" | Add email environment variables for all environments and redeploy |
| Smart App Control on laptop | Use the hosted Vercel URL instead of local `.bat` files |
| ZIP upload error | Use `.zip` with PDF/DOCX/TXT files; legacy `.doc` and scanned PDFs without OCR are unsupported |
| External AI takes up to a minute | Upstream is capped at 55 s and the Vercel function at 60 s per request; Bulk runs up to 3 concurrent requests |
| Candidates' replies | Go to `BREVO_SENDER_EMAIL` / sender domain configuration |
