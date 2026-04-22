@echo off
setlocal enabledelayedexpansion

echo Starting Vehere Health Monitoring System...
echo ===========================================

:: Port to use
set TARGET_PORT=8888

echo Cleaning up ports 7777 and 8888...
for %%p in (7777 8888) do (
    for /f "tokens=5" %%a in ('netstat -aon ^| findstr ":%%p" ^| findstr "LISTENING"') do (
        echo Found process %%a using port %%p. Terminating...
        taskkill /F /PID %%a >nul 2>&1
    )
)

timeout /t 1 /nobreak >nul

:: Environment Variables
set SERVE_GUI_DIST=true
set GUI_DIST_DIR=frontend\dist
set VEHERE_ROOT_DIR=%~dp0
set VEHERE_BACKEND_DIR=%~dp0

:: Check if data folder exists, create if not
if not exist "data" mkdir "data"

echo.
echo SUCCESS: Ports cleared.
echo Monitoring server is starting on port %TARGET_PORT%...
echo Please open http://localhost:%TARGET_PORT% in your browser.
echo ===========================================
vehere-monitoring.exe
pause
