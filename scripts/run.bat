@echo off
cd /d "%~dp0.."
set "ROOT=%CD%"

:: Must match config.yml api.port and gui.port (change both if you change YAML)
set "API_PORT=7777"
set "GUI_PORT=8080"

:: Temporary demo mode: boot the backend against an in-memory stub instead
:: of a real Elasticsearch cluster so the UI can be reviewed without the
:: ES service. Unset VEHERE_SKIP_ES (or set it to 0) to go back to the
:: normal "ES required" behaviour.
set "VEHERE_SKIP_ES=1"

echo Stopping older instances (same titled windows + listeners on ports %API_PORT%, %GUI_PORT%)...

:: Terminate prior cmd trees opened by this script (npm/vite/nodemon die with the window)
taskkill /FI "WINDOWTITLE eq Frontend" /T /F >nul 2>&1
taskkill /FI "WINDOWTITLE eq Backend" /T /F >nul 2>&1

:: Anything still bound to dev ports (e.g. title was changed by npm)
call :kill_listen %API_PORT%
call :kill_listen %GUI_PORT%

timeout /t 1 /nobreak >nul

echo Launching two apps in separate terminals and directories...

:: Terminal 1: Run Frontend from frontend/
start "Frontend" cmd /k "cd /d "%ROOT%\frontend" && npm run dev --host"

:: Terminal 2: Run Backend from backend/ (inherits VEHERE_SKIP_ES=1)
start "Backend" cmd /k "cd /d "%ROOT%\backend" && set VEHERE_SKIP_ES=1 && npm run dev --host"

echo Done launching both terminals.
goto :eof

:kill_listen
if "%~1"=="" exit /b 1
for /f "tokens=5" %%P in ('netstat -ano ^| findstr /r ":%~1 .*LISTENING"') do (
  taskkill /F /PID %%P >nul 2>&1
)
exit /b 0
