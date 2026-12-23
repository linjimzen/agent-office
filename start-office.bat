@echo off
rem agent-office launcher (ASCII only on purpose: cmd.exe mangles Chinese in .bat files)
cd /d "%~dp0"
set PORT=4317

where node >nul 2>&1
if errorlevel 1 (
  echo Node.js not found. Please install Node.js first.
  pause
  exit /b 1
)

if not exist node_modules (
  echo First run: installing packages...
  call npm install || (pause & exit /b 1)
)
if not exist dist\index.html (
  echo Building the front end...
  call npm run build || (pause & exit /b 1)
)

rem If already running, just open the page - never start a second server.
netstat -ano | findstr /R /C:"127.0.0.1:%PORT% .*LISTENING" >nul
if %errorlevel%==0 (
  echo agent-office is already running. Opening the page.
) else (
  echo Starting agent-office server. Closing the minimized window stops ALL agents.
  start "agent-office server" /min cmd /c "node server\index.js || pause"
  ping -n 3 127.0.0.1 >nul
)
if not defined AGENT_OFFICE_NO_BROWSER start "" http://127.0.0.1:%PORT%/
