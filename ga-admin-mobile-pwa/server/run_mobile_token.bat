@echo off
cd /d "%~dp0"
set /p GA_MOBILE_TOKEN=<"%~dp0.mobile_token"
python "%~dp0app.py" > "%~dp0mobile_run.log" 2>&1
