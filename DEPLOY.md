# Deploy to Vercel — exact steps (office use)

This app is a **static website + small API functions**. Vercel shows:

- **Framework: No framework / Other** — correct. There is no React/Next/Vite build step.
- **"Possible configuration mismatch"** — harmless. It appears because the repo contains `package.json` (for the optional local mail server) and `index.html`. Vercel still deploys both the site and `/api/*` functions correctly.

Do **not** change the framework to Next/Vite/etc. Leave it as **Other / No framework**.

---

## 1. Import from GitHub

1. Log in to https://vercel.com
2. Click **Add New… → Project**
3. Select `parthiban290/offline-ats-checker-`
4. Project name: `offline-ats-checker-`
5. Framework Preset: **Other** (leave as-is)
6. Root Directory: `./` (leave as-is)
7. Build & Output settings: leave **empty/default** — nothing to build

---

## 2. Environment Variables (Key + Value fields)

On the import screen, expand **Environment Variables**. You will see two boxes: **Key** and **Value**, plus an environment picker.

Add these **one at a time**:

| Key | Value | Environment |
|-----|-------|-------------|
| `BREVO_API_KEY` | `xkeysib-...` (your Brevo API key) | Production, Preview, Development |
| `BREVO_SENDER_EMAIL` | `hr@yourcompany.com` (verified in Brevo) | Production, Preview, Development |
| `BREVO_SENDER_NAME` | `HR Team` (optional) | Production, Preview, Development |
| `DRY_RUN` | `true` (test) → `false` (live) | Production, Preview, Development |

**These four variables are all that is needed for email.** Nobody types a sender email or name in the website — all emails use these values as From and Reply-To.

### Optional — AI resume analysis (one API key in Vercel)

Core scoring, bulk screening, exports, and email work without these variables. Add them if you want automatic AI scores and SELECT/REJECT decisions in **Single check** (on **Analyze resume**) and **Bulk screen** (after **Screen all resumes**). `/api/analyze` calls your AI provider directly using a server-side key; no gateway or localhost service is required.

| Key | Value | Environment |
|-----|-------|-------------|
| `AI_API_KEY` | API key from Gemini, OpenAI, OpenRouter, Groq, Anthropic, or DeepSeek | Production, Preview, Development |
| `AI_PROVIDER` | optional override: `gemini`, `openai`, `openrouter`, `groq`, `deepseek`, `anthropic`, or `custom` | Production, Preview, Development |
| `AI_MODEL` | optional model override, e.g. `gpt-6-luna`; defaults are `gemini-3.5-flash-lite`, `gpt-6-luna`, `openai/gpt-6-luna`, `openai/gpt-oss-120b`, `deepseek-flash`, `claude-haiku-5-5` | Production, Preview, Development |
| `AI_TIMEOUT_MS` | optional `50000` (clamped to 1000–55000 ms) | Production, Preview, Development |
| `AI_BASE_URL` | optional custom OpenAI-compatible base URL (public HTTPS; requires `AI_MODEL`) | Production, Preview, Development |

- With `AI_API_KEY` alone, the provider is detected from the key prefix: `AIza...` → Gemini, `sk-...` → OpenAI, `sk-or-...` → OpenRouter, `gsk_...` → Groq, `sk-ant-...` → Anthropic.
- DeepSeek keys also start with `sk-`; set `AI_PROVIDER=deepseek` (default model `deepseek-flash`, optional `AI_MODEL=...`).
- Provider-specific aliases also work: `GEMINI_API_KEY`/`GOOGLE_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, `GROQ_API_KEY`, `DEEPSEEK_API_KEY`, `ANTHROPIC_API_KEY`.
- **Vercel cannot reach `localhost`**. For a custom provider, `AI_BASE_URL` must be publicly reachable HTTPS. Legacy Perchance/FreeLLMAPI fallbacks also require public HTTPS URLs (`PERCHANCE_API_URL` + `PERCHANCE_API_KEY`, or `FREELLMAPI_API_KEY` + `FREELLMAPI_BASE_URL`); they are used only when no direct AI key is set.
- Never paste keys into chat, source code, or commits. The key is used only by the server-side `/api/analyze` function and never reaches the browser.
- Clicking **Analyze resume** in Single check or **Screen all resumes** in Bulk screen automatically sends redacted copies of the existing JD and resume(s) to `/api/analyze`; there are no extra AI input boxes or consent step. In Bulk screen one request is sent per readable resume, up to 3 concurrently, with **Stop AI analysis** and **Retry failed AI** controls. The server re-redacts inputs before forwarding. Redaction is best-effort (company names, addresses, or unusual names may remain), so remove sensitive details from source text before analyzing or screening a ZIP.
- The AI returns a match score (0–100), a SELECT/REJECT recommendation, and supporting reasons. In Single check it is shown above the local ATS analysis and syncs the email outcome; in Bulk screen it drives lanes, sorting, summary, CSV, and EML score/grade fields while local scores remain as fallback/reference. Verify the evidence before a hiring decision. Requests are best-effort limited to **120 per 10 minutes per IP** (a bulk run sends one request per candidate, so a large ZIP can reach the cap; the batch stops safely and can be retried later). Upstream timeout is capped at 55 seconds (bulk browser wait 65 seconds) and `vercel.json` sets the function `maxDuration` to 60 seconds.
- Bulk AI skips resumes outside 40–16,000 characters (keeping their local scores) and requires a JD of 20–12,000 characters. Auth/config/rate-limit errors stop the remaining batch with a clear hint; per-candidate errors can be retried. `/api/status` reports only whether AI is configured plus provider/model — never the key.

**Important:**
- The `Key` field is the variable name — no quotes, no spaces.
- The `Value` field is the value (API key, email address, name, URL, or `true`/`false`).
- Select **all three environments** (Production / Preview / Development), otherwise the deployed site won't see them.
- `BREVO_SENDER_EMAIL` must be verified in Brevo (Settings → Senders & Domains).
- These values are encrypted by Vercel and never shown to HR users.

If you miss this step, go to **Project Settings → Environment Variables** after deploy, add them, then **Deployments → Redeploy** (with "Use existing source").

---

## 3. Deploy

Click **Deploy**. Wait 30–60 seconds. You'll get a URL like:

```
https://offline-ats-checker-abc123.vercel.app
```

**Optional AI analysis** uses the same-origin `/api/analyze` function. It runs automatically on **Analyze resume** in Single check and after **Screen all resumes** in Bulk screen, and needs `AI_API_KEY` (or a provider-specific alias) in Vercel Environment Variables. Without a key or legacy provider configuration, the Single AI card shows a clear configuration message while local ATS results still work.

---

## 4. Get a Brevo API key (free)

1. Sign up at https://www.brevo.com (free plan)
2. Verify your sender: **Settings → Senders & Domains → Add a sender** → verify `hr@yourcompany.com`
3. Create API key: **Settings → API Keys → Generate new API key**
   - Give it **SMTP** and **Marketing** permissions
4. Copy the key (starts with `xkeysib-...`) and paste it as the `BREVO_API_KEY` value above

---

## 5. Test first (DRY_RUN=true)

1. Open the Vercel URL
2. Go to **Bulk screen & email**
3. The Emails panel should show **"Email ready — sender: hr@yourcompany.com (DRY RUN)"**
   - If it says "not configured", your env vars are missing or not selected for Production — check Settings → Environment Variables and redeploy
4. Paste a JD → drop a small test ZIP (run `node test/build-fixtures.js` to regenerate `test/sample-bulk.zip` if needed) → **Screen all resumes**
5. Click **Send outcome emails** → review checklist → confirm
6. Result: "All sent" with `dry run - not sent` in the log (no real mail sent)

7. Optional AI check — **Single check:** fill JD + resume and click **Analyze resume**. Verify the AI score and SELECT/REJECT card loads above the local ATS analysis and the email Outcome dropdown matches the AI decision. **Bulk screen:** paste a valid JD (20–12,000 chars) and drop a small test ZIP (for example the generated `test/sample-bulk.zip`), then click **Screen all resumes**. Verify AI scoring appears on the result cards and resumes outside 40–16,000 chars are skipped by length. If the Single AI card says AI is not configured, add `AI_API_KEY` (or a legacy fallback) for all environments and redeploy.

**Single resume:** in **Single check**, after analyzing a resume, use the "Email this candidate" block under the report — set outcome (Selected/Rejected), correct the candidate email if needed, and click **Send outcome email**.

---

## 6. Go live

1. Vercel → **Project Settings → Environment Variables**
2. Edit `DRY_RUN` → set value to `false`
3. **Deployments → Redeploy** (Use existing source)
4. Now emails really send through Brevo (free plan: 300/day)

---

## Troubleshooting

| Symptom | Fix |
|---------|-----|
| "Possible configuration mismatch" | Ignore — expected for a static app with `package.json` |
| "Email sending is not configured yet" | Env vars missing/wrong environment — add & redeploy |
| "AI analysis is not configured" | Add `AI_API_KEY` (or a legacy fallback) for all environments, then redeploy; `/api/status` shows the same state |
| "AI provider rejected the API key" | Check the key value in `AI_API_KEY` (or provider alias), ensure it matches the selected `AI_PROVIDER`, then redeploy |
| "could not find the configured model" | Check `AI_MODEL` and `AI_PROVIDER`; remove `AI_MODEL` to use the provider default |
| "Could not reach" the AI provider | Check the provider status, API key permissions/quota, and `AI_TIMEOUT_MS`; retry after redeploying |
| "Too many requests" | Wait for the retry window (120 requests / 10 minutes per IP best-effort) or the provider's rate limit reset; in Bulk screen use **Retry failed AI** after the window |
| Bulk AI stopped mid-run | Auth, configuration, or rate-limit errors stop the remainder of the batch; fix the key/config or wait, then screen again or **Retry failed AI**. Per-candidate failures can be retried immediately; resumes outside 40–16,000 chars stay skipped by length |
| "points to localhost, which Vercel cannot reach" | Use a publicly reachable HTTPS URL in `AI_BASE_URL`, `PERCHANCE_API_URL`, or `FREELLMAPI_BASE_URL`; Vercel cannot reach `127.0.0.1` or `localhost` on your PC |
| "must use HTTPS on Vercel" or bad endpoint URL | Use a full `https://...` base URL with no credentials, query string, or fragment |
| Legacy Perchance/FreeLLMAPI credentials rejected | Check the matching `PERCHANCE_*` or `FREELLMAPI_*` variables; for a direct `AI_API_KEY` setup these legacy variables are ignored |
| Identifying details still sent to AI | Redaction is best-effort (e.g., company names, addresses, unusual names); remove them from source text before clicking Analyze resume or screening a ZIP, or leave the AI provider unconfigured |
| Button grey after screening | No candidate has a valid email, OR email not configured — check status line |
| Smart App Control on laptop | Use the Vercel URL instead of `.bat` — no local files needed |
| ZIP upload error | Only use `.zip`; PDF/DOCX/TXT inside; skip `.doc`/scanned PDFs |
| External AI takes up to a minute | Upstream is capped at 55s and the function at 60s per request; a bulk batch runs up to 3 requests concurrently and can take longer overall. Check the bulk hint/progress and use Stop or Retry failed AI as needed |
| Candidates' replies | Go to BREVO_SENDER_EMAIL (From / Reply-To) |
