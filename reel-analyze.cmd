@echo off
set PYTHONUTF8=1
set HF_HUB_DISABLE_SYMLINKS_WARNING=1
"%~dp0.tools\reel-venv\Scripts\python.exe" "%~dp0tools\reel-analyze\reel_analyze.py" %*
exit /b %ERRORLEVEL%
