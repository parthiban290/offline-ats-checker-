@echo off
setlocal
cd /d "%~dp0"

echo.
echo Starting ATS Resume Checker...

rem ---- start the email server in the background (silent) ----
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js not found. Email server cannot start; single check still works offline.
  goto openapp
)
if not exist "node_modules\nodemailer" (
  echo Installing mail helper (one time)...
  call npm install --no-audit --no-fund
)
echo Starting local email server on http://127.0.0.1:8787 ...
start "ATS Mail Server" /b node server.js > "%TEMP%\ats-mail.log" 2>&1

rem wait briefly for the server to be ready
for /L %%i in (1,1,20) do (
  timeout /t 1 >nul
  setlocal EnableDelayedExpansion
  set /a tries=%%i
  endlocal
)

:openapp
echo Opening ATS Checker in your default browser...
start "" "%~dp0index.html"
echo.
echo The email server keeps running while you screen and send.
echo Close the browser tab to stop it (best effort), or close the mail-server window manually.
echo If port 8787 is busy, set PORT=8788 in .env and re-run.
exit /b 0
