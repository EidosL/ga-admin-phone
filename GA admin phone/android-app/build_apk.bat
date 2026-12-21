@echo off

set "JAVA_HOME=E:\AI_Project\GenericAgent\temp\projects\GA admin phone\android-app\toolchain\jdk21\jdk-21.0.13.1+2"

set "ANDROID_HOME=E:\AI_Project\GenericAgent\temp\projects\GA admin phone\android-app\toolchain\android-sdk"

set "ANDROID_SDK_ROOT=E:\AI_Project\GenericAgent\temp\projects\GA admin phone\android-app\toolchain\android-sdk"

set "PATH=%JAVA_HOME%\bin;%PATH%"

cd /d "%~dp0android"

call gradlew.bat --no-daemon assembleDebug > "%~dp0build.log" 2>&1

echo EXITCODE=%ERRORLEVEL% >> "%~dp0build.log"

echo DONE > "%~dp0build.done"

