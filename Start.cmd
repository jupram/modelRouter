@echo off
cd /d "%~dp0"
curl.exe -fsS http://127.0.0.1:3210/status >nul 2>nul
if not errorlevel 1 goto open
if exist node_modules\marked goto launch
call npm ci
if errorlevel 1 goto fail
:launch
start "Switchboard" cmd /k node server.js
timeout /t 2 /nobreak >nul
:open
start "" http://127.0.0.1:3210
exit /b
:fail
echo Could not install dependencies.
pause
