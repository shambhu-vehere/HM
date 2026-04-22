@echo off
setlocal
cd /d "%~dp0"

echo Building offline release (frontend + backend)...
node "%~dp0build-release-exe.mjs"

echo Done. Output: "%~dp0..\release"
endlocal

