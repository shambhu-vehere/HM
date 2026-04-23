@echo off
setlocal EnableExtensions
cd /d "%~dp0.."
set "ROOT=%CD%"

:: Must match config.yml api.port and gui.port (change both if you change YAML)
set "API_PORT=7777"
set "GUI_PORT=8888"

:: Temporary demo mode: boot the backend against an in-memory stub instead
:: of a real Elasticsearch cluster so the UI can be reviewed without the
:: ES service. Unset VEHERE_SKIP_ES (or set it to 0) to go back to the
:: normal "ES required" behaviour.
set "VEHERE_SKIP_ES=1"

echo =====================================================
echo  Vehere HM - Dev Launcher
echo  API port : %API_PORT%
echo  GUI port : %GUI_PORT%
echo =====================================================
echo.

echo [1/3] Stopping any previous instances...

:: Close prior cmd windows opened by this launcher (npm/vite/nodemon die with the window)
taskkill /FI "WINDOWTITLE eq Frontend" /T /F >nul 2>&1
taskkill /FI "WINDOWTITLE eq Backend"  /T /F >nul 2>&1

:: Kill any process still listening on our ports (covers cases where the
:: title was changed, or node.exe was orphaned by a crashed nodemon).
call :kill_port %API_PORT%
call :kill_port %GUI_PORT%

:: Let the OS release the TCP sockets before we rebind. Using ping instead
:: of "timeout" so the delay works even when this script is invoked from a
:: parent process whose stdin is not a console (e.g. cmd /c from PowerShell).
ping -n 3 127.0.0.1 >nul

:: Final sanity check. If something we can't kill (e.g. Windows "System"
:: PID 4 holding the port) is still bound, warn loudly and abort so the
:: user doesn't get a confusing EADDRINUSE deep inside npm output.
call :assert_free %API_PORT% || goto :port_busy
call :assert_free %GUI_PORT% || goto :port_busy

echo.
echo [2/3] Launching Frontend (Vite) on port %GUI_PORT%...
start "Frontend" cmd /k "cd /d "%ROOT%\frontend" && npm run dev"

echo [3/3] Launching Backend (Node) on port %API_PORT%...
start "Backend" cmd /k "cd /d "%ROOT%\backend" && set VEHERE_SKIP_ES=1 && npm run dev"

echo.
echo Waiting for Backend to bind port %API_PORT% (up to 60s)...
call :wait_for_port %API_PORT% 60 || (
  echo.
  echo WARNING: Backend did not start listening on port %API_PORT% in time.
  echo          Check the "Backend" window for errors. The UI will show
  echo          "Could not reach the backend" on login until it is up.
)

echo.
echo Done. Open http://localhost:%GUI_PORT% in your browser and log in with:
echo   Username: admin
echo   Password: 123
echo.
goto :eof

:wait_for_port
:: :wait_for_port <port> <max_seconds>
:: Returns 0 once something is LISTENING on <port>, or 1 after <max_seconds>.
set "WP_PORT=%~1"
set "WP_MAX=%~2"
if "%WP_MAX%"=="" set "WP_MAX=30"
set /a WP_ELAPSED=0
:wait_for_port_loop
for /f "tokens=5" %%P in ('netstat -ano ^| findstr /r /c:":%WP_PORT% .*LISTENING"') do (
  if not "%%P"=="0" (
    echo    - Backend is up on port %WP_PORT% ^(PID %%P^).
    exit /b 0
  )
)
set /a WP_ELAPSED+=1
if %WP_ELAPSED% GEQ %WP_MAX% exit /b 1
:: ping is used as a portable 1-second delay that does not depend on a
:: console stdin (timeout /t fails when invoked from cmd /c via PowerShell).
ping -n 2 127.0.0.1 >nul
goto :wait_for_port_loop

:kill_port
:: Kills every LISTENING process on the given TCP port.
set "PORT=%~1"
if "%PORT%"=="" exit /b 0
for /f "tokens=5" %%P in ('netstat -ano ^| findstr /r /c:":%PORT% .*LISTENING"') do (
  if not "%%P"=="0" (
    echo    - Port %PORT% held by PID %%P, terminating...
    taskkill /F /T /PID %%P >nul 2>&1
  )
)
exit /b 0

:assert_free
:: Returns 0 if nothing is listening on %1, 1 otherwise.
set "PORT=%~1"
for /f "tokens=5" %%P in ('netstat -ano ^| findstr /r /c:":%PORT% .*LISTENING"') do (
  echo    ! Port %PORT% is STILL in use by PID %%P and cannot be freed.
  exit /b 1
)
echo    - Port %PORT% is free.
exit /b 0

:port_busy
echo.
echo ERROR: A required port is still in use. Close the owning process ^(see
echo        PID above^) or run this script from an elevated terminal, then
echo        try again.
echo.
pause
exit /b 1
