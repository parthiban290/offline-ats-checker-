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

### Optional — AI screening (Perchance API or FreeLLMAPI)

Core scoring, bulk screening, exports, and email work without these variables. Add them only if you want the automatic AI score and SELECT/REJECT decision on **Analyze resume** to work. `/api/analyze` uses the Perchance API when `PERCHANCE_API_URL`/`PERCHANCE_API_KEY` are set; otherwise it falls back to FreeLLMAPI.

| Key | Value | Environment |
|-----|-------|-------------|
| `PERCHANCE_API_URL` | public HTTPS URL of your Perchance API, e.g. `https://your-perchance-api.example.com` | Production, Preview, Development |
| `PERCHANCE_API_KEY` | ASCII API key from your Perchance API `.env` | Production, Preview, Development |
| `PERCHANCE_TIMEOUT_MS` | `50000` (optional; clamped to 1000–55000 ms) | Production, Preview, Development |
| `FREELLMAPI_API_KEY` | fallback: fresh ASCII FreeLLMAPI unified key (`freellmapi-...`) | Production, Preview, Development |
| `FREELLMAPI_BASE_URL` | fallback: your public gateway base URL, e.g. `https://gateway.example.com/v1` | Production, Preview, Development |
| `FREELLMAPI_MODEL` | fallback: `auto` (optional) | Production, Preview, Development |
| `FREELLMAPI_TIMEOUT_MS` | fallback: `50000` (optional; clamped to 1000–55000 ms) | Production, Preview, Development |

- **Vercel cannot reach `localhost`** (`http://127.0.0.1:8790` or `http://localhost:3001/v1`). Use publicly reachable HTTPS URLs; neither URL variable may contain credentials.
- For Perchance, the URL must point to your running Perchance API (for example a permanent host or Cloudflare named tunnel). A `trycloudflare.com` quick tunnel works only while that tunnel process is running, and its URL changes when restarted. `PERCHANCE_API_KEY` must match the key in the Perchance API's `.env`.
- For FreeLLMAPI, copy a fresh key; it must be ASCII and start with `freellmapi-`. A garbled/non-ASCII key or one missing the prefix is rejected. Configure provider keys inside your FreeLLMAPI gateway, not in Vercel.
- Never paste keys into chat, source code, or commits.
- Clicking **Analyze resume** in Single check automatically sends a redacted copy of the existing JD and resume to `/api/analyze`; there are no extra AI input boxes or consent step. The server re-redacts inputs before forwarding. Redaction is best-effort (company names, addresses, or unusual names may remain), so remove sensitive details from source text before analyzing.
- The AI returns a match score (0–100), a SELECT/REJECT recommendation, and supporting reasons, shown above the local ATS analysis; verify the evidence before a hiring decision. Requests are best-effort limited to 12 per 10 minutes per IP; upstream timeout is capped at 55 seconds and `vercel.json` sets the function `maxDuration` to 60 seconds.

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

**Deep semantic analysis works on Vercel automatically.** The MiniLM and ms-marco cross-encoder models plus the ONNX runtime are committed under `vendor/`, so no extra build step or environment variable is needed — the browser downloads them from your own deployment and runs inference locally. Nothing is sent to a third party.

**Optional AI screening** uses the same-origin `/api/analyze` function. It runs automatically when the user clicks **Analyze resume** in Single check and needs the `PERCHANCE_*` variables above plus a publicly reachable HTTPS Perchance API — or the `FREELLMAPI_*` fallback variables plus a public HTTPS gateway. Without those, the AI card shows a clear configuration/reachability message while the local ATS report still works.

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
4. Paste a JD → drop `test/sample-bulk.zip` → **Screen all resumes**
5. Click **Send outcome emails** → review checklist → confirm
6. Result: "All sent" with `dry run - not sent` in the log (no real mail sent)

7. Optional AI check: in **Single check**, fill JD + resume and click **Analyze resume**. Verify the AI score and SELECT/REJECT card loads above the local ATS analysis and the email Outcome dropdown matches the AI decision. If the AI card says "not configured", fix the `PERCHANCE_*` (or `FREELLMAPI_*`) environment variables and redeploy.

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
| "AI screening is not configured" | Add `PERCHANCE_API_URL` + `PERCHANCE_API_KEY` (or the `FREELLMAPI_*` fallback) for all environments, then redeploy |
| "points to localhost, which Vercel cannot reach" | Use a publicly reachable HTTPS URL in `PERCHANCE_API_URL`/`FREELLMAPI_BASE_URL`; Vercel cannot reach `127.0.0.1` or `localhost` on your PC |
| "must use HTTPS on Vercel" or bad endpoint URL | Use a full `https://...` base URL with no credentials, query string, or fragment |
| Perchance API "rejected the credentials" | Copy the exact `API_KEY` from the Perchance API `.env` into `PERCHANCE_API_KEY` and redeploy |
| FreeLLMAPI "rejected the credentials" | Copy a fresh ASCII `freellmapi-...` key into `FREELLMAPI_API_KEY` and check provider keys inside FreeLLMAPI; redeploy |
| External AI "Could not reach"/timed out | Check the Perchance API (or gateway) is public, HTTPS, awake, and responds within 55 seconds. A stopped `trycloudflare.com` tunnel must be restarted and `PERCHANCE_API_URL` updated |
| External AI "Too many requests" | Wait for the retry window (12 requests / 10 minutes per IP best-effort) |
| Identifying details still sent to AI | Redaction is best-effort (e.g., company names, addresses, unusual names); remove them from source text before clicking Analyze resume, or leave the AI endpoint unconfigured |
| Button grey after screening | No candidate has a valid email, OR email not configured — check status line |
| Smart App Control on laptop | Use the Vercel URL instead of `.bat` — no local files needed |
| ZIP upload error | Only use `.zip`; PDF/DOCX/TXT inside; skip `.doc`/scanned PDFs |
| Deep analysis says "model not loaded" | You are on `file://` — open `http://127.0.0.1:8787/` or the Vercel URL |
| Deep analysis feels slow on first run | The ~46 MB MiniLM + cross-encoder models are loading; later runs use the cached models and embeddings |
| External AI takes up to a minute | Upstream is capped at 55s and the function at 60s; gateway/model latency can be high |
| Candidates' replies | Go to BREVO_SENDER_EMAIL (From / Reply-To) |
