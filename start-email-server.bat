@echo off
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo Node.js was not found on this computer.
  echo Install the free LTS build from https://nodejs.org and run this file again.
  echo Nothing is required if you only want to use .eml drafts - just open index.html.
  echo.
  pause
  exit /b 1
)

if not exist "node_modules\nodemailer" (
  echo Installing the mail helper - one time only...
  call npm install --no-audit --no-fund
  echo.
)

set /p OPEN_BROWSER=Open the app in your browser too? [Y/n]:
if /i "%OPEN_BROWSER%"=="n" goto run
start "" "http://127.0.0.1:8787/"

:run
echo.
echo Leave this window open while sending. Press Ctrl+C to stop.
echo.
node server.js
pause
