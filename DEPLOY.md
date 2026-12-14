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

**These four variables are all that is needed.** Nobody types a sender email or name in the website — all emails use these values as From and Reply-To.

**Important:**
- The `Key` field is the variable name — no quotes, no spaces.
- The `Value` field is the value (API key, email address, name, or `true`/`false`).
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
| Button grey after screening | No candidate has a valid email, OR email not configured — check status line |
| Smart App Control on laptop | Use the Vercel URL instead of `.bat` — no local files needed |
| ZIP upload error | Only use `.zip`; PDF/DOCX/TXT inside; skip `.doc`/scanned PDFs |
| Deep analysis says "model not loaded" | You are on `file://` — open `http://127.0.0.1:8787/` or the Vercel URL |
| Deep analysis feels slow on first run | The ~46 MB MiniLM + cross-encoder models are loading; later runs use the cached models and embeddings |
| Candidates' replies | Go to BREVO_SENDER_EMAIL (From / Reply-To) |
