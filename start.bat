@echo off
setlocal
title SailPoint Automation Control Center
cd /d "%~dp0automation-ui"
if not exist ".venv\Scripts\python.exe" (echo Run setup.bat first. & pause & exit /b 1)
if not exist "logs" mkdir "logs"
if not exist "reports" mkdir "reports"
echo Open http://127.0.0.1:5050 in your browser.
echo Keep this window open. Ctrl+C stops the server.
".venv\Scripts\python.exe" app.py
if errorlevel 1 (echo Server stopped unexpectedly. & pause)
