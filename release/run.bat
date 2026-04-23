@echo off
setlocal
set "API_PORT=7777"
set "GUI_PORT=8888"
echo Stopping older vhmbe instances (port/API+GUI)...
taskkill /FI "IMAGENAME eq vhmbe.exe" /T /F >nul 2>&1
for /f "tokens=5" %%P in ('netstat -ano ^| findstr /r ":%API_PORT% .*LISTENING"') do taskkill /F /PID %%P >nul 2>&1
for /f "tokens=5" %%P in ('netstat -ano ^| findstr /r ":%GUI_PORT% .*LISTENING"') do taskkill /F /PID %%P >nul 2>&1
set VEHERE_BACKEND_DIR=%~dp0backend
set VEHERE_ROOT_DIR=%~dp0
set SERVE_GUI_DIST=true
set GUI_DIST_DIR=%~dp0frontend\dist
cd /d "%VEHERE_BACKEND_DIR%"
"%VEHERE_BACKEND_DIR%\vhmbe.exe"
endlocal
