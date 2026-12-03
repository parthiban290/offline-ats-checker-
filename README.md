# ATS Resume Checker — Office Use (100% free, fully offline)

Screen resumes against a job description without uploading anything. No accounts, no API keys, no cloud — resumes never leave this computer.

## What it does

- **Single check:** paste a job description + one resume (PDF/DOCX/TXT) → score out of 100 with grade, missing/matched keywords, section & format warnings, and exactly what an ATS extracts.
- **Bulk screen:** drop a ZIP of many resumes → each is scored and sorted into **Selected** (above cut-off) / **Rejected** lanes. Move cards manually or drag them between lanes. Adjust the cut-off slider; non-manual candidates re-sort live.
- **Outcome emails:** generate one ready-to-send `.eml` per candidate (`selected/` / `rejected/`) plus a `queue.csv` — zero setup. Or connect your office SMTP and send them all from inside the app.
- **Export:** shortlist CSV.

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

*Skip this if you only want to screen resumes — the app works offline with zero install.*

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
- `index.html` — open in your browser directly

---

## Rebrand for your office

Change the branding so candidates see your company name instead of generic text:

### 1. Change the app title
Edit `index.html`:
- Line `<title>ATS Resume Checker — offline</title>` → `ATS Resume Checker — [Your Company Name]`
- Header text `ATS Resume Checker` → `ATS Resume Checker — [Your Company Name]`

### 2. Change the email sender
Open `bulk.js` and edit the default sender:
```javascript
sender: 'HR Team',
```
Change `'HR Team'` to your company/recruiter name.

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
| **Send emails** | Select candidates → "Build .eml files (ZIP)" (zero setup) OR "Send now via local mail server" (needs SMTP config) |
| **Export list** | "Export shortlist CSV" |

---

## Deploy to Vercel (share one URL with HR)

The app is a static site plus two serverless functions. Once hosted, HR just opens the URL — no install, no `.bat`, no Smart App Control errors, and resume ZIPs are still parsed **in the browser** (nothing uploaded to a server).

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
BREVO_API_KEY = xkeysib-xxxxxxxxxxxxxxxx
DRY_RUN       = true          # set to false when ready to send real mail
```
Only the API key goes in Vercel. **HR name and HR email are entered in the website** (Bulk screen → Emails panel) — the HR email is used as the Brevo sender and receives candidate replies, so it must be a sender verified in Brevo.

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

Redeploy after changing variables.

### 3. How HR uses the hosted URL

1. Open the Vercel URL in Chrome/Edge
2. **Bulk screen & email** tab → paste JD → drop `resumes.zip` → **Screen all resumes**
3. Move candidates between Selected/Rejected as needed
4. Enter **their own HR email** in the "Your HR email (replies come here)" box — candidate replies go there
5. Click **Send outcome emails** → check the pre-send list → confirm

The app auto-detects hosted vs local: on a URL it calls same-origin `/api/status` and `/api/send`; on `file://` it calls the local `server.js` bridge.

### 4. Rebrand before hosting

Edit `index.html` title/header, then in the app click **Edit email templates** to set company name, sender, and role. See "Rebrand for your office" above.

---

## What works without any setup

- ✅ Single resume check (PDF/DOCX/TXT)
- ✅ Bulk ZIP screening
- ✅ `.eml` email draft export (open in Outlook/Mail/Gmail drafts)
- ✅ CSV export
- ❌ Real email sending via SMTP (needs `.env` + `start-email-server.bat`)

---

## File types

PDF (selectable text — scanned PDFs are flagged), DOCX, TXT/MD. Legacy `.doc`, `.rtf`, `.pages`, `.odt` are not supported; export to PDF/DOCX first.

---

## Privacy

Everything runs in this browser tab. The only network activity is the optional local mail server (`127.0.0.1:8787`) when you choose to send email.

---

## Tech

PDF.js + Mammoth.js + fflate, all vendored locally under `vendor/`.

---

## Files included

| File | Purpose |
|------|---------|
| `index.html` | Single-page UI |
| `app.css` | Styling |
| `app.js` | Scoring engine + single-check UI |
| `bulk.js` | Bulk ZIP screening, lanes, manual override, emails |
| `server.js` | Local mail bridge (`127.0.0.1:8787`) |
| `start-email-server.bat` | Starts mail server + installs nodemailer once |
| `Open ATS Checker.bat` | Opens app in browser |
| `.env.example` | SMTP config template (copy to `.env`) |
| `package.json` | Node dependencies (nodemailer) |
| `vendor/` | PDF.js, Mammoth.js, fflate (offline, vendored) |
| `test/` | 27/27 engine tests + sample resumes/ZIP |
