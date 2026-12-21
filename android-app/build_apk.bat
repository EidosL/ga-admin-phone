@echo off
setlocal EnableExtensions

rem Build the debug APK. Prerequisites (JDK 21 + Android SDK) are resolved
rem in this order:
rem   1. JAVA_HOME / ANDROID_HOME already set in the environment
rem   2. a portable toolchain shipped next to this script:
rem        toolchain\jdk21\jdk-21.0.13.1+2   (any "jdk-*" subdir is accepted)
rem        toolchain\android-sdk
rem Set JAVA_HOME / ANDROID_HOME yourself to override either default.

if not defined JAVA_HOME (
    for /d %%J in ("%~dp0toolchain\jdk21\jdk-*") do set "JAVA_HOME=%%~fJ"
)
if not defined ANDROID_HOME (
    set "ANDROID_HOME=%~dp0toolchain\android-sdk"
)
set "ANDROID_SDK_ROOT=%ANDROID_HOME%"

if not defined JAVA_HOME (
    echo [build_apk] ERROR: JAVA_HOME not set and no toolchain\jdk21\jdk-* found.
    exit /b 1
)
if not exist "%JAVA_HOME%\bin\java.exe" (
    echo [build_apk] ERROR: %JAVA_HOME%\bin\java.exe not found.
    exit /b 1
)
if not exist "%ANDROID_HOME%" (
    echo [build_apk] ERROR: ANDROID_HOME %ANDROID_HOME% not found.
    exit /b 1
)

set "PATH=%JAVA_HOME%\bin;%PATH%"

cd /d "%~dp0android"

call gradlew.bat --no-daemon assembleDebug > "%~dp0build.log" 2>&1

echo EXITCODE=%ERRORLEVEL% >> "%~dp0build.log"

echo DONE > "%~dp0build.done"
endlocal
