@echo off
rem Run by AntroStudioSetup.exe after it copies the files: %1 = studio home, %2 = version.
rem Verifies the signed download, copies the starter library and Claude skills, writes the launchers.
set "STUDIO_HOME=%~1"
set "PATH=%~1\runtime;%PATH%"
set "CLAUDECODE="
set "STUDIO_ACTOR="
"%~1\runtime\node.exe" "%~1\app\%~2\dist\cli\main.js" update setup --home "%~1" > "%~1\setup.log" 2>&1
exit /b %errorlevel%
