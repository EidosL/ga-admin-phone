@echo off
rem restart_mobile.bat - PWA server restart.
rem Reads the token from .mobile_token into GA_MOBILE_TOKEN (never echoed)
rem and runs app.py with the 'python' found on PATH (override with the
rem PYTHON_EXE environment variable if you use a specific interpreter).
setlocal EnableExtensions
cd /d "%~dp0"

set "GA_MOBILE_TOKEN="
for /f "usebackq delims=" %%T in (".mobile_token") do set "GA_MOBILE_TOKEN=%%T"
if not defined GA_MOBILE_TOKEN (
  echo [restart] no token found in .mobile_token
  exit /b 1
)

if not defined PYTHON_EXE set "PYTHON_EXE=python"
"%PYTHON_EXE%" app.py >> mobile_run.log 2>&1
endlocal
