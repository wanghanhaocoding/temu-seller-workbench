@echo off
rem ============================================================
rem  Temu Seller Workbench - unified launcher (just double-click)
rem
rem  ASCII-only ON PURPOSE: cmd.exe reads a .bat/.cmd byte-wise
rem  and re-reads after each command, so changing the codepage
rem  (chcp 65001) would corrupt any non-ASCII bytes further down.
rem  All user-facing text is printed by scripts\launch.mjs (UTF-8).
rem
rem  Extra flags are forwarded as-is, e.g.:
rem      启动.cmd --check
rem      启动.cmd --dry-run
rem      启动.cmd --no-open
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

node "scripts\launch.mjs" %*
set "RC=%ERRORLEVEL%"

if "%RC%"=="0" (
  rem success: give the user a moment to read the result, then close.
  rem Abs paths + ping (not timeout): a Git Bash / MSYS PATH could shadow them,
  rem and timeout.exe refuses to run when stdin is not a console.
  "%SystemRoot%\System32\ping.exe" -n 2 -w 1000 127.0.0.1 >nul 2>nul
  exit /b 0
)

echo.
echo Launcher exited with code %RC%. Window kept open so you can read the error.
pause
exit /b %RC%
