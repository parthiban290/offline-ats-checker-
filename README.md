# ATS Resume Checker — Office Use (100% free)

Screen resumes against a job description without uploading anything by default. Local scoring and semantic analysis run in the browser; there are no accounts and no cloud storage. Optional AI screening runs automatically when you click **Analyze resume** and sends only a redacted copy of the existing JD and resume to your configured external AI endpoint.

## What it does

- **Single check:** paste a job description + one resume (PDF/DOCX/TXT) → score out of 100 with grade, missing/matched keywords, section & format warnings, and exactly what an ATS extracts.
- **Screening recommendation:** an evidence-backed **Shortlist / Review / Do not shortlist yet** result with must-have gates and quoted resume lines. It always requires human review — no automatic rejection.
- **Deep semantic analysis:** tick the box to run MiniLM embeddings plus a small ms-marco cross-encoder locally — KeyBERT-style keyphrases, structured requirement parsing, and sentence-by-sentence evidence reranking catch paraphrases a keyword check misses. Optional and slower; works over `localhost`/hosted URLs (not `file://`).
- **Optional AI screening:** click **Analyze resume** with the JD and resume already entered. The app automatically sends a redacted copy of those inputs to your configured external AI endpoint (a Perchance API or a FreeLLMAPI gateway) and shows an AI match score (0–100), a **SELECT / REJECT** decision, and supporting reasons above the local results. The local ATS analysis stays below for reference. AI output can be wrong, so verify the evidence before deciding. Setup is optional; the core app works without it.
- **Bulk screen:** drop a ZIP of many resumes → each is scored and sorted into **Selected** (above cut-off) / **Rejected** lanes. Move cards manually or drag them between lanes. Adjust the cut-off slider; non-manual candidates re-sort live. A quick semantic pass refines scores automatically, and a **Deep semantic pass** button runs the full analysis on demand.
- **Outcome emails:** generate one ready-to-send `.eml` per candidate (`selected/` / `rejected/`) plus a `queue.csv` — zero setup. Or connect your office SMTP and send them all from inside the app.
- **Export:** shortlist CSV.

## How scoring works

The total is 100 points across five sub-scores:

| Sub-score | Weight | What it measures |
|-----------|-------:|------------------|
| Keyword & skills match | 30 | Dictionary + O*NET software terms, certifications, acronyms and posting phrases found in the resume (required terms weigh more than "nice to have") |
| Requirement match | 20 | Sentence-level meaning: structured requirement lines from the posting vs resume bullets. Lexical word overlap by default; MiniLM cosine similarity plus ms-marco cross-encoder evidence reranking in the deep pass |
| Experience match | 25 | Years vs the posting's minimum, seniority, domain and job-title alignment |
| Sections & contact | 15 | Standard headings plus email, phone, LinkedIn, location, metrics and action verbs |
| Format safety | 10 | Parser hazards: scanned PDFs, columns, tables, exotic bullets, keyword stuffing |

Scores stay deterministic and offline; the semantic pass only runs when requested (or in bulk) and degrades gracefully when the model cannot load.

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
- `index.html` — open in your browser directly (offline scoring only; deep semantic analysis and external AI screening need the local server or hosted URL)

### Optional — AI screening (Perchance API or FreeLLMAPI)

Core checking stays local. AI screening is optional setup: when an endpoint is configured, clicking **Analyze resume** in **Single check** automatically requests an AI score and select/reject decision for the JD and resume already entered (no extra input boxes). `/api/analyze` supports two providers: **Perchance API** is used when `PERCHANCE_API_URL`/`PERCHANCE_API_KEY` are set; otherwise **FreeLLMAPI** is used as the fallback. Neither is required for the core app.

**Option A — Perchance API (preferred when configured):**

1. Run your Perchance API service and expose it over public HTTPS (or use `http://127.0.0.1:8790` for local testing only). Copy its API key from the Perchance API's `.env` once into an environment variable. Never paste it into chat, source files, or commits.
2. Configure these variables in `.env` (local `node server.js`) or in Vercel → Project Settings → Environment Variables for all environments, then redeploy:

```
PERCHANCE_API_URL=https://your-perchance-api.example.com
PERCHANCE_API_KEY=...
PERCHANCE_TIMEOUT_MS=50000
```

- `PERCHANCE_API_URL` must be the public HTTPS base URL of your Perchance API (`.../v1/generate` is also accepted), **not** a URL containing the API key. `PERCHANCE_TIMEOUT_MS` is optional, clamped to 1000–55000 ms (default 50000).
- **Vercel cannot reach `localhost`.** A `trycloudflare.com` quick tunnel works only while that tunnel process stays running; its URL changes when restarted, so use a permanent public host or named tunnel for production.
- The Perchance API must be reachable from Vercel's servers, and `PERCHANCE_API_KEY` must match the key in the Perchance API's `.env`.

**Option B — FreeLLMAPI (fallback when Perchance is not configured):**

1. Create a fresh FreeLLMAPI unified key and configure your provider key inside your FreeLLMAPI gateway. The key must be ASCII and start with `freellmapi-`.
2. Configure:

```
FREELLMAPI_API_KEY=freellmapi-...
FREELLMAPI_BASE_URL=https://your-public-gateway.example.com/v1
FREELLMAPI_MODEL=auto
FREELLMAPI_TIMEOUT_MS=50000
```

- `FREELLMAPI_BASE_URL` must be the public base URL of your FreeLLMAPI gateway, **not** a URL containing the API key. Locally, a gateway on the same PC may use `http://127.0.0.1:3001/v1`.
- **Vercel cannot reach `localhost`.** A gateway running on your office PC is not reachable from Vercel; use a publicly reachable HTTPS gateway URL.
- `FREELLMAPI_MODEL` is optional (`auto` by default). `FREELLMAPI_TIMEOUT_MS` is optional, clamped to 1000–55000 ms.

3. Open the app over `http://127.0.0.1:8787/` or your hosted URL. In **Single check**, add the JD and resume, then click **Analyze resume**. The local report appears immediately and the AI score/decision card loads above it (usually 10–25 seconds). No extra AI input boxes or consent step are needed.

**What is redacted:** emails, phone numbers, URLs/domains, handles, and the likely top resume name are replaced with bracketed placeholders in the browser and again on the server before forwarding. Redaction is best-effort: company names, addresses, unusual names, and other identifying details can remain, so remove sensitive details from your source text before clicking **Analyze resume**. Only the same-origin browser UI can call `/api/analyze`; requests are not logged by the app, but your configured endpoint (the Perchance API — which in turn sends it to the Perchance AI generator — or your FreeLLMAPI gateway/provider) receives the redacted text. The server applies a best-effort limit of 12 external AI requests per 10 minutes per IP. The AI result provides the headline AI score and SELECT/REJECT recommendation; the local ATS analysis below remains available for reference and detail. Offline `file://` mode and deployments without `PERCHANCE_*`/`FREELLMAPI_*` variables do not send anything to an external AI endpoint.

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
| **Single check** | Paste JD → upload one PDF/DOCX/TXT → Analyze → view score + missing keywords |
| **Bulk screen** | Switch to "Bulk screen & email" tab → paste JD → drop a ZIP of resumes → Screen all → Selected/Rejected lanes |
| **Override a decision** | Click "Move to selected/rejected" on any card, or drag cards between lanes |
| **Send emails** | Bulk: "Send outcome emails". Single: after Analyze, use "Email this candidate". Or "Build .eml files (ZIP)" for drafts |
| **Export list** | "Export shortlist CSV" |

---

## Deploy to Vercel (share one URL with HR)

The app is a static site plus three serverless functions (`api/status`, `api/send`, `api/analyze`). Once hosted, HR just opens the URL — no install, no `.bat`, no Smart App Control errors, and resume ZIPs are still parsed **in the browser** (nothing is uploaded to a server). External AI screening runs automatically on **Analyze resume** in Single check only when the optional `PERCHANCE_*` or `FREELLMAPI_*` variables below are configured; offline `file://` mode stays local.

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

**Optional AI screening — Perchance API (preferred when set):**
```
PERCHANCE_API_URL    = https://your-perchance-api.example.com
PERCHANCE_API_KEY    = your-perchance-api-key
PERCHANCE_TIMEOUT_MS = 50000
```
`PERCHANCE_API_URL` must be reachable from Vercel over **HTTPS** — `http://localhost:8790` will not work there. Use the public URL of your Perchance API (for example a Cloudflare named tunnel or any host that runs the Perchance API server), and set `PERCHANCE_API_KEY` to the same key configured in that server's `.env`. A `trycloudflare.com` quick tunnel only works while that tunnel process is running and its URL changes on restart. Perchance takes priority over FreeLLMAPI whenever it is configured.

**Optional AI screening — FreeLLMAPI (fallback when Perchance is not set):**
```
FREELLMAPI_API_KEY    = freellmapi-xxxxxxxxxxxxxxxx
FREELLMAPI_BASE_URL   = https://your-public-gateway.example.com/v1
FREELLMAPI_MODEL      = auto
FREELLMAPI_TIMEOUT_MS = 50000
```
`FREELLMAPI_BASE_URL` must be reachable from Vercel over **HTTPS** — `http://localhost:3001/v1` will not work there. Configure provider keys inside your FreeLLMAPI gateway. The key must be ASCII and start with `freellmapi-`; create a fresh key if the currently copied value is invalid. Without any of these variables the app still works normally and the external AI button shows a configuration message.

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
- ✅ Bulk ZIP screening
- ✅ Deep semantic analysis over `http://127.0.0.1:8787` or a hosted URL (uses the vendored MiniLM + ms-marco cross-encoder models; `file://` falls back to offline scoring)
- ✅ `.eml` email draft export (open in Outlook/Mail/Gmail drafts)
- ✅ CSV export
- External AI screening: optional setup; runs automatically on **Analyze resume** in Single check when the `PERCHANCE_*` environment variables (or the `FREELLMAPI_*` fallback) documented above are configured
- ❌ Real email sending via SMTP (needs `.env` + `start-email-server.bat`)

---

## File types

PDF (selectable text — scanned PDFs are flagged), DOCX, TXT/MD. Legacy `.doc`, `.rtf`, `.pages`, `.odt` are not supported; export to PDF/DOCX first.

---

## Privacy

By default, everything runs in this browser tab. Resume/JD parsing, scoring, bulk screening, and the local MiniLM/ms-marco semantic pass happen in the browser. In local mode, the only network activity is the optional local mail server (`127.0.0.1:8787`) when you choose to send email.

**External AI screening is the only feature that can send resume/JD text off your device.** When an AI endpoint is configured, clicking **Analyze resume** in **Single check** automatically builds a redacted copy of the JD and resume already entered and posts it to `/api/analyze`; there are no separate AI input boxes or consent checkbox. The server re-redacts the inputs before forwarding them to your configured endpoint (the Perchance API, which passes it to the Perchance AI generator, or your FreeLLMAPI gateway). Redaction is best-effort and may miss company names, addresses, unusual names, or other identifying details, so remove sensitive details from your source text before analyzing. Offline `file://` mode and deployments without an AI endpoint configured do not forward text to an external AI. AI output (score, select/reject decision, and reasons) can be wrong, is subject to your endpoint/provider's privacy terms, and should be checked against the quoted evidence before a hiring decision; the local analysis is shown below for reference. The app does not log these requests.

---

## Tech

PDF.js + Mammoth.js + fflate + compromise, all vendored locally under `vendor/`. The optional semantic pass uses transformers.js with vendored `Xenova/all-MiniLM-L6-v2` embeddings (~23 MB) and `Xenova/ms-marco-MiniLM-L-6-v2` cross-encoder reranking (~23 MB) under `vendor/models/`; inference is in-browser WASM and no text or model traffic leaves the machine. The skill taxonomy at `data/onet-skills.js` is generated from the O*NET 31.0 Software Skills list (see attribution below).

---

## Data attribution

`data/onet-skills.js` is derived from the **O*NET 31.0 Database — Software Skills** (U.S. Department of Labor, Employment and Training Administration), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). O*NET® is a trademark of the U.S. Department of Labor. The list is filtered to software/skill names and embedded for offline matching; regenerate it with:

```bash
node tools/build-onet-skills.mjs "path/to/db_31_0_text/Software Skills.txt"
```

`vendor/models/Xenova/all-MiniLM-L6-v2` is converted from `sentence-transformers/all-MiniLM-L6-v2` (Apache-2.0). `vendor/models/Xenova/ms-marco-MiniLM-L-6-v2` is converted from `cross-encoder/ms-marco-MiniLM-L6-v2` (Apache-2.0); see the vendored `MODEL_CARD.md`.

---

## Files included

| File | Purpose |
|------|---------|
| `index.html` | Single-page UI |
| `app.css` | Styling |
| `app.js` | Scoring engine + single-check UI + local semantic pass + automatic AI score/decision card |
| `bulk.js` | Bulk ZIP screening, lanes, manual override, emails, quick/deep semantic passes |
| `privacy.js` | Best-effort contact/name redaction shared by the browser and `/api/analyze` |
| `api/analyze.js` | Same-origin serverless proxy for optional external AI screening (Perchance API or FreeLLMAPI) |
| `server.js` | Local mail bridge + static server + local `/api/analyze` route (`127.0.0.1:8787`) |
| `start-email-server.bat` | Starts mail server + installs nodemailer once |
| `Open ATS Checker.bat` | Starts the local server and opens `http://127.0.0.1:8787/` |
| `data/onet-skills.js` | Generated O*NET 31.0 software/skill taxonomy |
| `tools/build-onet-skills.mjs` | Regenerates the taxonomy from the O*NET text file |
| `.env.example` | Email + optional external AI config template (copy to `.env`) |
| `package.json` | Node dependencies (nodemailer) |
| `vendor/` | PDF.js, Mammoth.js, fflate, compromise, transformers.js + MiniLM / ms-marco models |
| `test/` | 134 engine checks + 120 privacy/API checks + sample resumes/ZIP (`npm test`) |
