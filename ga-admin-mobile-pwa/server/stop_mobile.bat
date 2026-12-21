@echo off
setlocal EnableExtensions EnableDelayedExpansion
rem ===========================================================================
rem  stop_mobile.bat - stop ONLY the ga-admin-mobile-pwa proxy process.
rem
rem  R19-P1-5 (hardened): finds the EXACT PID that owns the TCP listener on
rem  port 51775 via "netstat -ano" (LISTENING state, local address ending in
rem  :51775) and terminates it with "taskkill /PID <pid> /F".
rem
rem  * No wmic / command-line matching anymore: a process that merely mentions
rem    the project path can never be hit, and ga-admin.exe (the upstream on
rem    127.0.0.1:51772) or any other project's uvicorn is never touched
rem    unless it itself listens on 51775.
rem  * Usage:  stop_mobile.bat         -> stop the listener on :51775
rem            stop_mobile.bat 51776   -> stop the listener on :51776
rem            (start_mobile.bat accepts the same port override)
rem  * If nothing listens on the port, prints a friendly note and exits 0.
rem ===========================================================================

set "PORT=%~1"
if not defined PORT set "PORT=51775"

set "KILLED="
set "FOUND=0"
set "FAILED=0"

for /f "tokens=2,5" %%A in ('netstat -ano -p TCP ^| findstr /i "LISTENING"') do (
    set "ADDR=%%A"
    rem r22 (R21-P0-1): length-agnostic port extraction.  Split the address on
    rem every colon and keep the LAST token, so any port width (1-5+ digits)
    rem matches and IPv6 listeners ("[::]:8080", "[::1]:80") work too.  The
    rem old fixed-width slice only matched 5-digit ports and could mis-match
    rem e.g. 0.0.0.0:18080 when stopping :8080.
    set "ADDR_PORT="
    for %%P in ("!ADDR::=" "!") do set "ADDR_PORT=%%~P"
    if /i "!ADDR_PORT!"=="!PORT!" (
        set /a FOUND+=1
        set "PID=%%B"
        rem de-dup: the same PID may own both the IPv4 and the IPv6 listener
        set "DUP=0"
        if defined KILLED (
            echo !KILLED! | findstr /c:" !PID! " >nul 2>&1 && set "DUP=1"
        )
        if "!DUP!"=="0" (
            echo [stop_mobile] stopping PID !PID! ^(TCP listener on :!PORT!^)
            taskkill /PID !PID! /F >nul 2>&1
            if errorlevel 1 (
                echo [stop_mobile]   FAILED: could not terminate PID !PID!.
                set /a FAILED+=1
            ) else (
                echo [stop_mobile]   stopped.
                set "KILLED=!KILLED! !PID! "
            )
        )
    )
)

if "!FOUND!"=="0" (
    echo [stop_mobile] no process is listening on :!PORT! - nothing to stop.
    endlocal
    exit /b 0
)
if "!FAILED!"=="0" (
    endlocal
    exit /b 0
)
echo [stop_mobile] completed with errors ^(see above^).
endlocal
exit /b 1
