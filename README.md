# ATS Resume Checker — Office Use (100% free)

Screen resumes against a job description without uploading anything by default. Local ATS scoring runs in the browser; there are no accounts and no cloud storage. When you add an AI provider key to Vercel Environment Variables, both **Analyze resume** (Single check) and **Screen all resumes** (Bulk screen) also run AI analysis on redacted copies and return an AI score, SELECT/REJECT decision, and supporting reasons.

## What it does

- **Single check:** paste a job description + one resume (PDF/DOCX/TXT) → score out of 100 with grade, missing/matched keywords, section & format warnings, and exactly what an ATS extracts.
- **Screening recommendation:** an evidence-backed **Shortlist / Review / Do not shortlist yet** result with must-have gates and quoted resume lines. It always requires human review — no automatic rejection.
- **AI resume analysis:** works in both modes with one server-side API key in Vercel Environment Variables (no gateway or localhost service needed). In **Single check**, click **Analyze resume** with the JD and resume already entered; the AI match score (0–100), **SELECT / REJECT** decision, and supporting reasons appear above the local result. In **Bulk screen**, AI analysis starts automatically after local screening for every readable resume: the AI score and decision drive the lanes, sorting, summary, CSV, and email score/grade fields, while local scores remain as fallback/reference. Only redacted copies are sent. AI output can be wrong, so verify the evidence before deciding. Setup is optional; the core app works without it.
- **Bulk screen:** drop a ZIP of many resumes → each is scored and sorted into **Selected** / **Rejected** lanes. Move cards manually or drag them between lanes. Adjust the cut-off slider; non-manual candidates re-sort live. With provider AI configured, bulk runs up to 3 AI requests at a time, with **Stop AI analysis** and **Retry failed AI** controls.
- **Outcome emails:** generate one ready-to-send `.eml` per candidate (`selected/` / `rejected/`) plus a `queue.csv` — zero setup. Or connect your office SMTP and send them all from inside the app.
- **Export:** shortlist CSV.

## How scoring works

The total is 100 points across five sub-scores:

| Sub-score | Weight | What it measures |
|-----------|-------:|------------------|
| Keyword & skills match | 30 | Dictionary + O*NET software terms, certifications, acronyms and posting phrases found in the resume (required terms weigh more than "nice to have") |
| Requirement match | 20 | Sentence-level matching: structured requirement lines from the posting vs resume bullets using lexical word overlap and synonym normalization |
| Experience match | 25 | Years vs the posting's minimum, seniority, domain and job-title alignment |
| Sections & contact | 15 | Standard headings plus email, phone, LinkedIn, location, metrics and action verbs |
| Format safety | 10 | Parser hazards: scanned PDFs, columns, tables, exotic bullets, keyword stuffing |

Local scores stay deterministic and offline. When a provider AI key is configured, AI analysis adds an AI score and SELECT/REJECT verdict on top of the local report; without a key, local scores remain available.

---

## Setup on a new system

### Step 1 — Clone / copy this folder

```bash
git clone https://github.com/parthiban290/offline-ats-checker-.git
cd offline-ats-checker-
```

Or copy the folder to your office PC and run directly — no install needed for checking resumes.

### Step 2 — Install email dependencies (only needed for sending real email)

```bash
npm install
```

*Skip this if you only want to screen resumes locally — no install needed.*

### Step 3 — Configure office email (SMTP)

Create your `.env` file from the example:

```bash
copy .env.example .env
```

Open `.env` in Notepad and fill in your office SMTP details:

```
SMTP_HOST=smtp.yourcompany.com
SMTP_PORT=587
SMTP_SECURE=false
SMTP_USER=hr@yourcompany.com
SMTP_PASS=your-office-email-password
SMTP_FROM=HR Team <hr@yourcompany.com>
SMTP_REPLY_TO=
SEND_DELAY_MS=900
DRY_RUN=false
PORT=8787
```

**Gmail users:** Use an [App Password](https://myaccount.google.com/apppasswords), not your normal Gmail password (requires 2FA).

### Step 4 — Run

Double-click **`Open ATS Checker.bat`** — it opens the checker in your browser and starts the local email server so sending works.

Or run separately:
- `start-email-server.bat` — starts the local mail server (`http://127.0.0.1:8787`)
- `index.html` — open in your browser directly (offline local scoring only; AI analysis needs the local server or hosted URL)

### Optional — AI resume analysis (Vercel API key)

Core checking stays local. AI analysis is optional setup: when a provider key is configured on the server, **Analyze resume** in **Single check** and **Screen all resumes** in **Bulk screen** both request AI scores and select/reject decisions for the entered JD and resumes (no extra input boxes or consent checkbox). Bulk only sends resumes that pass local parsing and the 40–16,000 character AI limit.

**Recommended setup — one key in Vercel:**

1. Get an API key from Gemini, OpenAI, OpenRouter, Groq, Anthropic, or DeepSeek. Never paste it into chat, source files, or commits.
2. In Vercel → Project Settings → Environment Variables, add `AI_API_KEY` for Production, Preview, and Development, then redeploy. The provider is auto-detected from the key prefix:

| Key prefix | Provider | Default model | Optional override |
|---|---|---|---|
| `AIza...` | Gemini | `gemini-3.5-flash-lite` | `AI_MODEL=...` |
| `sk-...` | OpenAI | `gpt-6-luna` | `AI_MODEL=...` |
| `sk-or-...` | OpenRouter | `openai/gpt-6-luna` | `AI_MODEL=...` |
| `gsk_...` | Groq | `openai/gpt-oss-120b` | `AI_MODEL=...` |
| `sk-ant-...` | Anthropic | `claude-haiku-5-5` | `AI_MODEL=...` |

```
AI_API_KEY=your-api-key
# Optional:
# AI_PROVIDER=openai       # gemini | openai | openrouter | groq | deepseek | anthropic | custom
# AI_MODEL=gpt-6-luna
# AI_TIMEOUT_MS=50000      # clamped to 1000–55000 ms
```

- DeepSeek keys also start with `sk-`, so set `AI_PROVIDER=deepseek` (default model `deepseek-flash`, optional `AI_MODEL=...`) to use DeepSeek.
- Provider-specific names also work instead of `AI_API_KEY`: `GEMINI_API_KEY` / `GOOGLE_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, `GROQ_API_KEY`, `DEEPSEEK_API_KEY`, `ANTHROPIC_API_KEY`.
- For another OpenAI-compatible provider, set `AI_API_KEY`, `AI_BASE_URL=https://your-provider.example.com/v1`, and `AI_MODEL=your-model-name`. `AI_BASE_URL` must be public HTTPS on Vercel.
- No gateway, localhost service, or extra URL variable is required for the direct providers above. The key stays server-side in `/api/analyze` and never reaches the browser.

**Legacy fallbacks:** if no direct AI config exists, `/api/analyze` still accepts the earlier Perchance (`PERCHANCE_API_URL` + `PERCHANCE_API_KEY`) and FreeLLMAPI (`FREELLMAPI_API_KEY` + `FREELLMAPI_BASE_URL`) configurations. These require publicly reachable HTTPS URLs on Vercel; localhost/quick tunnels do not work there. See `.env.example` for the variable names.

3. Open the app over `http://127.0.0.1:8787/` or your hosted URL.
   - **Single check:** add the JD and resume, then click **Analyze resume**. The local report appears immediately and the AI score/decision card loads above it (usually 10–25 seconds).
   - **Bulk screen:** open **Bulk screen & email**, add the JD and ZIP, then click **Screen all resumes**. Local screening appears first, then AI analysis runs automatically at up to 3 concurrent requests. When each result lands, the candidate's AI score, verdict, lane, and summary update; **Stop AI analysis** cancels the batch and pending candidates fall back to local scores, while **Retry failed AI** retries errors (except resumes outside the length limit). The note near the button shows whether AI is on and which provider/model is active.
   - Bulk AI rules: JD must be 20–12,000 characters; resumes outside 40–16,000 characters are skipped by length with their local score kept; fatal provider errors (`AI_CONFIG`, auth, rate-limit) stop the remaining queue with a clear message. The shortlist cut-off still applies to local/pending scores, and manual lane moves stay locked.
   - The AI result provides the headline AI score and SELECT/REJECT recommendation; local ATS detail remains available below it and in the details modal. The local improvement suggestions and keyword gaps stay in the local report.

**What is redacted:** emails, phone numbers, URLs/domains, handles, and the likely top resume name are replaced with bracketed placeholders in the browser and again on the server before forwarding. Redaction is best-effort: company names, addresses, unusual names, and other identifying details can remain, so remove sensitive details from your source text before clicking **Analyze resume** or screening a ZIP. Only the same-origin browser UI can call `/api/analyze`; requests are not logged by the app, but your configured AI provider receives the redacted text. The server applies a best-effort in-memory limit of **120 external AI requests per 10 minutes per IP** (bulk sends one request per readable resume, so a single large ZIP can reach the cap; the batch stops and reports the rate limit, and you can retry later). Offline `file://` mode and deployments without a direct key or legacy endpoint do not send anything to an external AI provider.

---

## Rebrand for your office

Change the branding so candidates see your company name instead of generic text:

### 1. Change the app title
Edit `index.html`:
- Line `<title>ATS Resume Checker</title>` → `ATS Resume Checker — [Your Company Name]`
- Header text `ATS Resume Checker` → `ATS Resume Checker — [Your Company Name]`

### 2. Change the email sender
Set these Environment Variables on the host (Vercel) or in `.env` locally:
```
BREVO_SENDER_EMAIL = hr@yourcompany.com   # verified in Brevo
BREVO_SENDER_NAME  = HR Team
```
All emails use these as From and Reply-To. Nobody types a sender in the website.

### 3. Change company placeholder in email templates
Click **Edit email templates** in the app, set:
- `{{company}}` → your company name
- `{{sender}}` → your recruiter/HR name
- `{{role}}` → default job title (optional)

These are saved automatically in your browser (localStorage) and persist across sessions.

---

## How to use

| Task | Steps |
|------|-------|
| **Single check** | Paste JD → upload one PDF/DOCX/TXT → Analyze → view score + missing keywords; AI auto-runs when configured |
| **Bulk screen** | Switch to "Bulk screen & email" tab → paste JD → drop a ZIP of resumes → Screen all → Selected/Rejected lanes; AI auto-runs when configured, with Stop/Retry controls |
| **Override a decision** | Click "Move to selected/rejected" on any card, or drag cards between lanes |
| **Send emails** | Bulk: "Send outcome emails". Single: after Analyze, use "Email this candidate". Or "Build .eml files (ZIP)" for drafts |
| **Export list** | "Export shortlist CSV" |

---

## Deploy to Vercel (share one URL with HR)

The app is a static site plus three serverless functions (`api/status`, `api/send`, `api/analyze`). Once hosted, HR just opens the URL — no install, no `.bat`, no Smart App Control errors, and resume ZIPs are still parsed **in the browser** (nothing is uploaded to a server). AI analysis runs automatically in **Single check** (on Analyze) and **Bulk screen** (after Screen all) once `AI_API_KEY` (or a legacy provider configuration) is set in Vercel; `/api/status` reports only whether AI is configured plus provider/model, never the key. Offline `file://` mode stays local.

### 1. Deploy

```bash
npm i -g vercel
vercel login
vercel --prod
```

Or push to GitHub and **Import Project** at vercel.com/new — Vercel auto-detects `index.html` and the `api/` folder.

### 2. Add email Environment Variables (Vercel dashboard → Settings → Environment Variables)

**Recommended — Brevo** (free tier, HTTPS, works reliably on Vercel):
```
BREVO_API_KEY       = xkeysib-xxxxxxxxxxxxxxxx
BREVO_SENDER_EMAIL  = hr@yourcompany.com   # verified in Brevo
BREVO_SENDER_NAME   = HR Team              # optional
DRY_RUN             = true                # set to false when ready
```
All emails use the sender above as From and Reply-To. Nobody types a sender in the website.

Setup:
1. Sign up free at https://www.brevo.com
2. Verify your sender email or domain: https://app.brevo.com/settings/senders
3. Create an API key (SMTP + marketing access): https://app.brevo.com/settings/keys/api
4. Add the 2 variables above in Vercel, then redeploy

**Or Resend**:
```
RESEND_API_KEY = re_xxxxxxxxxxxx
```
From email is also entered in the website; verify your domain first at https://resend.com/domains

**Or SMTP**:
```
SMTP_HOST   = smtp.yourcompany.com
SMTP_PORT   = 587
SMTP_SECURE = false
SMTP_USER   = hr@yourcompany.com
SMTP_PASS   = your-password-or-app-password
SMTP_FROM   = HR Team <hr@yourcompany.com>
```

Optional: `DRY_RUN=true` to rehearse (nothing actually sent). Set `DRY_RUN=false` when ready.

**AI analysis — one provider key in Vercel (recommended):**
```
AI_API_KEY     = your-ai-provider-api-key
# Optional:
# AI_PROVIDER  = openai        # gemini | openai | openrouter | groq | deepseek | anthropic | custom
# AI_MODEL     = gpt-6-luna
# AI_TIMEOUT_MS = 50000
# For another OpenAI-compatible provider:
# AI_BASE_URL  = https://your-provider.example.com/v1
# AI_MODEL     = your-model-name
```
`AI_API_KEY` is auto-detected by prefix: `AIza...` → Gemini, `sk-...` → OpenAI, `sk-or-...` → OpenRouter, `gsk_...` → Groq, `sk-ant-...` → Anthropic. DeepSeek keys also start with `sk-`, so set `AI_PROVIDER=deepseek`. Default models are `gemini-3.5-flash-lite`, `gpt-6-luna`, `openai/gpt-6-luna`, `openai/gpt-oss-120b`, `deepseek-flash`, and `claude-haiku-5-5`. `AI_TIMEOUT_MS` is clamped to 1000–55000 ms (default 50000). The key is used only by the server-side `/api/analyze` function and is never sent to the browser. `AI_BASE_URL` must be public HTTPS on Vercel.

Provider-specific aliases also work: `GEMINI_API_KEY`/`GOOGLE_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, `GROQ_API_KEY`, `DEEPSEEK_API_KEY`, `ANTHROPIC_API_KEY`.

**Legacy fallbacks (optional, only when no direct AI key is set):**
```
# Perchance API — requires a public HTTPS URL reachable from Vercel:
# PERCHANCE_API_URL    = https://your-perchance-api.example.com
# PERCHANCE_API_KEY    = your-perchance-api-key

# FreeLLMAPI gateway — requires a public HTTPS URL reachable from Vercel:
# FREELLMAPI_API_KEY    = freellmapi-xxxxxxxxxxxxxxxx
# FREELLMAPI_BASE_URL   = https://your-public-gateway.example.com/v1
# FREELLMAPI_MODEL      = auto
```
Vercel cannot reach `http://localhost:8790` or `http://localhost:3001/v1`; quick tunnels must stay running and change URL when restarted. Without any direct key or legacy configuration the app still works normally and the AI card shows a configuration message while the local report loads.

Redeploy after changing variables.

### 3. How HR uses the hosted URL

1. Open the Vercel URL in Chrome/Edge
2. **Bulk screen & email** tab → paste JD → drop `resumes.zip` → **Screen all resumes**
3. Move candidates between Selected/Rejected as needed
4. Click **Send outcome emails** → check the pre-send list → confirm
5. For a single resume: **Single check** → Analyze → "Email this candidate" block → set outcome → **Send outcome email**

The app auto-detects hosted vs local: on a URL it calls same-origin `/api/status` and `/api/send`; on `file://` it calls the local `server.js` bridge.

### 4. Rebrand before hosting

Edit `index.html` title/header, then in the app click **Edit email templates** to set company name, sender, and role. See "Rebrand for your office" above.

---

## What works without any setup

- ✅ Single resume check (PDF/DOCX/TXT)
- ✅ Bulk ZIP screening (local scoring, lanes, manual overrides, CSV/EML export)
- ✅ `.eml` email draft export (open in Outlook/Mail/Gmail drafts)
- ✅ CSV export
- AI resume analysis: optional setup; runs automatically on **Analyze resume** in Single check and after **Screen all resumes** in Bulk screen when `AI_API_KEY` (or a legacy Perchance/FreeLLMAPI configuration) is set as documented above
- ❌ Real email sending via SMTP (needs `.env` + `start-email-server.bat`)

---

## File types

PDF (selectable text — scanned PDFs are flagged), DOCX, TXT/MD. Legacy `.doc`, `.rtf`, `.pages`, `.odt` are not supported; export to PDF/DOCX first.

---

## Privacy

By default, everything runs in this browser tab. Resume/JD parsing, local scoring, and bulk screening happen in the browser. In local mode, the only network activity is the optional local mail server (`127.0.0.1:8787`) when you choose to send email.

**AI resume analysis is the only feature that can send resume/JD text off your device.** When an AI provider key is configured, **Analyze resume** in **Single check** builds a redacted copy of the JD and resume and posts it to `/api/analyze`. In **Bulk screen**, **Screen all resumes** first scores locally, then automatically queues one `/api/analyze` request per readable resume (up to 3 at a time) with redacted JD and resume text; resumes outside 40–16,000 characters are skipped and keep local scores. There are no separate AI input boxes or consent checkbox. The server re-redacts the inputs before forwarding them to your configured AI provider (Gemini, OpenAI, OpenRouter, Groq, DeepSeek, Anthropic, or a custom OpenAI-compatible endpoint; legacy Perchance/FreeLLMAPI if used). The API key stays in server-side environment variables. Redaction is best-effort and may miss company names, addresses, unusual names, or other identifying details, so remove sensitive details from your source text before analyzing or screening a ZIP. Offline `file://` mode and deployments without an AI provider configured do not forward text to an external AI. AI output (score, select/reject decision, and reasons) can be wrong, is subject to your provider's privacy terms, and should be checked against the quoted evidence before a hiring decision; the local analysis stays available below it and in the details modal. The app does not log these requests.

---

## Tech

PDF.js + Mammoth.js + fflate + compromise, all vendored locally under `vendor/`. The skill taxonomy at `data/onet-skills.js` is generated from the O*NET 31.0 Software Skills list (see attribution below).

---

## Data attribution

`data/onet-skills.js` is derived from the **O*NET 31.0 Database — Software Skills** (U.S. Department of Labor, Employment and Training Administration), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). O*NET® is a trademark of the U.S. Department of Labor. The list is filtered to software/skill names and embedded for offline matching; regenerate it with:

```bash
node tools/build-onet-skills.mjs "path/to/db_31_0_text/Software Skills.txt"
```

---

## Files included

| File | Purpose |
|------|---------|
| `index.html` | Single-page UI |
| `app.css` | Styling |
| `app.js` | Scoring engine + single-check UI + automatic AI analysis card |
| `bulk.js` | Bulk ZIP screening, lanes, manual override, emails, provider AI batch (concurrency 3, Stop/Retry, AI-aware CSV/EML) |
| `privacy.js` | Best-effort contact/name redaction shared by the browser and `/api/analyze` |
| `api/analyze.js` | Same-origin serverless AI proxy using `AI_API_KEY` (Gemini/OpenAI/OpenRouter/Groq/DeepSeek/Anthropic/custom) with legacy Perchance/FreeLLMAPI fallbacks, 120-request rate limit, and safe `publicAiStatus()` |
| `api/status.js` | Email readiness plus safe public AI configuration state (no key) |
| `server.js` | Local mail bridge + static server + local `/api/analyze` and `/api/status` routes (`127.0.0.1:8787`) |
| `start-email-server.bat` | Starts mail server + installs nodemailer once |
| `Open ATS Checker.bat` | Starts the local server and opens `http://127.0.0.1:8787/` |
| `data/onet-skills.js` | Generated O*NET 31.0 software/skill taxonomy |
| `tools/build-onet-skills.mjs` | Regenerates the taxonomy from the O*NET text file |
| `.env.example` | Email + optional AI provider config template (copy to `.env` or Vercel Environment Variables) |
| `package.json` | Node dependencies (nodemailer) |
| `vendor/` | PDF.js, Mammoth.js, fflate, compromise |
| `test/` | 119 engine checks + 221 privacy/API checks + sample resumes/ZIP (`npm test`) |
