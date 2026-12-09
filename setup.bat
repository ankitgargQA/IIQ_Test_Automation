@echo off
setlocal
title SailPoint Automation Framework Setup
cd /d "%~dp0"
where node >nul 2>&1 || (echo ERROR: Node.js not found & pause & exit /b 1)
where python >nul 2>&1 || (echo ERROR: Python not found & pause & exit /b 1)
cd /d "%~dp0playwright"
call npm.cmd ci || goto :error
call npx.cmd playwright install || goto :error
cd /d "%~dp0automation-ui"
if not exist ".venv\Scripts\python.exe" python -m venv .venv
if errorlevel 1 goto :error
call ".venv\Scripts\python.exe" -m pip install -r requirements.txt || goto :error
if not exist "logs" mkdir "logs"
if not exist "reports" mkdir "reports"
rem [EXISTING - REUSED] Use existing Flask create-admin command.
rem [NEW - FRAMEWORK] Create an admin only when none exists.

if not exist "portal.db" goto :create_admin

".venv\Scripts\python.exe" -c "import sqlite3,sys; c=sqlite3.connect('portal.db'); sys.exit(0 if c.execute('SELECT COUNT(*) FROM users WHERE role=?', ('admin',)).fetchone()[0] else 1)" >nul 2>&1

if errorlevel 1 goto :create_admin

echo Portal administrator already exists.
goto :setup_complete

:create_admin
echo.
echo First-time administrator setup
".venv\Scripts\python.exe" -m flask --app app create-admin
if errorlevel 1 goto :error

:setup_complete
echo.
echo Setup completed successfully.
pause
exit /b 0
:error
echo Setup failed.
pause
exit /b 1
