# ATS Resume Checker — 100% free, fully offline

Screen resumes against a job description without uploading anything. No accounts, no API keys, no cloud — resumes never leave this computer.

## What it does

- **Single check:** paste a job description + one resume (PDF/DOCX/TXT) → score out of 100 with grade, missing/matched keywords, section & format warnings, and exactly what an ATS extracts.
- **Bulk screen:** drop a ZIP of many resumes → each is scored and sorted into **Selected** (above cut-off) / **Rejected** lanes. Move cards manually or drag them between lanes. Adjust the cut-off slider; non-manual candidates re-sort live.
- **Outcome emails:** generate one ready-to-send `.eml` per candidate (`selected/` / `rejected/`) plus a `queue.csv` — zero setup. Or connect your own SMTP and send them all from inside the app.
- **Export:** shortlist CSV.

## One-click start

Double-click **`Open ATS Checker.bat`**. It opens the checker in your browser and starts the local email server so sending works. Close the browser tab to stop the server (best effort); otherwise close the mail-server window manually.

## Email sending

**No setup (recommended for occasional use):** click **Build .eml files (ZIP)** → one ready-to-send draft per candidate opens in Outlook/Mail/Gmail drafts.

**Full auto:** run `start-email-server.bat` once, edit `.env` with your SMTP account (see `.env.example`), then click **Send now via local mail server**. A pre-send checklist warns about missing emails, duplicate addresses, empty subjects, and unfilled `{{placeholders}}` before anything leaves.

## File types

PDF (selectable text — scanned PDFs are flagged), DOCX, TXT/MD. Legacy `.doc`, `.rtf`, `.pages`, `.odt` are not supported; export to PDF/DOCX first.

## Privacy

Everything runs in this browser tab. The only network activity is the optional local mail server (`127.0.0.1:8787`) when you choose to send email.

## Tech

PDF.js + Mammoth.js + fflate, all vendored locally under `vendor/`.
