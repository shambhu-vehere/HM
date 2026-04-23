@echo off
setlocal EnableExtensions
cd /d "%~dp0.."
set "ROOT=%CD%"
set "API_PORT=7777"
set "GUI_PORT=8888"

echo =====================================================
echo  Vehere HM - Diagnostics
echo =====================================================
echo.

echo [A] Listeners on API port %API_PORT%:
netstat -ano | findstr /r /c:":%API_PORT% .*LISTENING"
if errorlevel 1 echo   (none - Backend window is not running!)
echo.

echo [B] Listeners on GUI port %GUI_PORT%:
netstat -ano | findstr /r /c:":%GUI_PORT% .*LISTENING"
if errorlevel 1 echo   (none - Frontend window is not running!)
echo.

echo [C] Hitting http://localhost:%API_PORT%/config (backend reachability):
curl -sS -m 5 -o - -w "\n  HTTP %%{http_code}\n" http://localhost:%API_PORT%/config
echo.

echo [D] Hitting http://localhost:%API_PORT%/health_monitoring/login with admin/123:
curl -sS -m 5 -o - -w "\n  HTTP %%{http_code}\n" -H "Content-Type: application/json" -H "Origin: http://localhost:%GUI_PORT%" -d "{\"username\":\"admin\",\"password\":\"123\"}" http://localhost:%API_PORT%/health_monitoring/login
echo.

echo [E] Hitting http://localhost:%GUI_PORT%/ (frontend reachability):
curl -sS -m 5 -o nul -w "  HTTP %%{http_code}  bytes=%%{size_download}\n" http://localhost:%GUI_PORT%/
echo.

echo [F] config.yml (api.port / gui.port / gui.https):
for /f "tokens=*" %%L in ('findstr /r /c:"port:" /c:"https:" "%ROOT%\config.yml"') do echo   %%L
echo.

echo Legend:
echo   [C] should print apiUrl JSON and HTTP 200. If "curl: (7)" = backend not up.
echo   [D] should print {"ok":true,...} and HTTP 200. If 401 = wrong password.
echo                                                If curl fails = backend not up.
echo   [E] should print HTTP 200. If fails = Frontend window not up.
echo.
pause
