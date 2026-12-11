@echo off
setlocal
cd /d "%~dp0"

echo.
echo Starting ATS Resume Checker...

rem ---- start the local server in the background (static files + email API) ----
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js not found. Opening the offline version instead.
  echo Deep semantic analysis needs Node.js + the local server.
  goto openfile
)
if not exist "node_modules\nodemailer" (
  echo Installing mail helper (one time)...
  call npm install --no-audit --no-fund
)
echo Starting local server on http://127.0.0.1:8787 ...
start "ATS Mail Server" /b node server.js > "%TEMP%\ats-mail.log" 2>&1

rem ---- wait until the server answers (usually under a second) ----
set "READY="
for /L %%i in (1,1,15) do (
  if not defined READY (
    curl -s -o nul --max-time 1 http://127.0.0.1:8787/api/status && set "READY=1"
    if not defined READY timeout /t 1 >nul
  )
)

if defined READY (
  echo Opening http://127.0.0.1:8787/ ...
  start "" "http://127.0.0.1:8787/"
  echo.
  echo Deep semantic analysis is available over this local URL.
  echo The email server keeps running while you screen and send.
  echo Close the browser tab to stop it (best effort), or close the mail-server window manually.
  echo If port 8787 is busy, set PORT=8788 in .env and re-run.
  exit /b 0
)

echo The local server did not answer; opening the offline file instead.
echo (Deep semantic analysis is unavailable over file:// - just upload the resume and use the normal score.)

:openfile
echo Opening ATS Checker...
start "" "%~dp0index.html"
exit /b 0
