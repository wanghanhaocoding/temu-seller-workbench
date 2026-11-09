@echo off
rem ============================================================
rem  Temu Seller Workbench - stopper (just double-click)
rem
rem  Stops the backend (8787) and frontend (5173) started by
rem  启动.cmd / npm run start:app, and closes their service windows.
rem
rem  Safety rule: it only kills processes whose identity matches
rem  (api-server.mjs for the backend, vite for the frontend) or
rem  whose command line carries the launcher signature
rem  ("chcp 65001>nul && "). Anything else is SKIPPED and reported,
rem  so processes you started yourself in another terminal survive.
rem
rem  ASCII-only ON PURPOSE (see the header of 启动.cmd for why:
rem  cmd.exe re-reads .bat/.cmd byte-wise and chcp breaks non-ASCII).
rem
rem  Extra flags are forwarded as-is, e.g.:
rem      停止.cmd --dry-run
rem ============================================================
chcp 65001 >nul
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 (
  echo.
  echo [ERROR] "node" was not found in PATH.
  echo         Please install Node.js ^(v22 or newer^) first.
  echo.
  pause
  exit /b 1
)

node "scripts\stop.mjs" %*
set "RC=%ERRORLEVEL%"

echo.
echo ------------------------------------------------------------
echo Done. Press any key to close this window.
pause >nul
exit /b %RC%
