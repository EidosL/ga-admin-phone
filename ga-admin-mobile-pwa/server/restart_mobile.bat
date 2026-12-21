@echo off
rem restart_mobile.bat — PWA server restart with explicit interpreter path.
rem Reads the token from .mobile_token into GA_MOBILE_TOKEN (never echoed).
setlocal EnableExtensions
cd /d "%~dp0"

set "GA_MOBILE_TOKEN="
for /f "usebackq delims=" %%T in (".mobile_token") do set "GA_MOBILE_TOKEN=%%T"
if not defined GA_MOBILE_TOKEN (
  echo [restart] no token found in .mobile_token
  exit /b 1
)

set "PYTHONPATH=E:\AI_Project\GenericAgent"
"C:\Users\LEE\AppData\Local\Programs\Python\Python312\python.exe" app.py >> mobile_run.log 2>&1
endlocal