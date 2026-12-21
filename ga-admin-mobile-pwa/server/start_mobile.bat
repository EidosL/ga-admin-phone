@echo off
setlocal EnableExtensions
rem ===========================================================================
rem  start_mobile.bat - ga-admin-mobile-pwa reverse-proxy / PWA host launcher.
rem
rem  Usage:
rem      start_mobile.bat                 defaults: listen 0.0.0.0:51775, no token
rem      start_mobile.bat 51776           override listen port
rem      start_mobile.bat 51776 mytoken   override port AND enable token gate
rem
rem  You may also pre-set these env vars (app.py reads them as defaults):
rem      GA_MOBILE_HOST  GA_MOBILE_PORT  GA_UPSTREAM_URL  GA_MOBILE_TOKEN  WEB_DIR
rem
rem  NOTE: the proxy listens on 0.0.0.0:51775 by default (override with the
rem  first argument or GA_MOBILE_PORT). stop_mobile.bat no longer matches
rem  command lines: it looks up the exact PID LISTENING on :51775 via netstat
rem  and kills only that PID, so ga-admin.exe on 51772 and other projects'
rem  uvicorn instances can never be hit. If you start on a different port,
rem  stop it with "stop_mobile.bat <port>".
rem ===========================================================================

rem Project root = parent of this script's folder (...\ga-admin-mobile-pwa).
set "ROOT=%~dp0.."
for %%I in ("%ROOT%") do set "ROOT=%%~fI"

rem Optional positional overrides -> env vars that app.py reads as defaults.
if not "%~1"=="" set "GA_MOBILE_PORT=%~1"
if not "%~2"=="" set "GA_MOBILE_TOKEN=%~2"

where python >nul 2>&1
if errorlevel 1 (
    echo [start_mobile] ERROR: 'python' was not found on PATH.
    exit /b 11
)

echo [start_mobile] launching: python "%ROOT%\server\app.py"
python "%ROOT%\server\app.py"
set "RC=%ERRORLEVEL%"
echo [start_mobile] app.py exited with code %RC%
endlocal & exit /b %RC%