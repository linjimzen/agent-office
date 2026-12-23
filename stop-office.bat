@echo off
rem agent-office stopper: stops the server and every agent it started.
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\stop-server.ps1"
ping -n 3 127.0.0.1 >nul
