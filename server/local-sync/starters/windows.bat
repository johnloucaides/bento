@echo off
rem Double-click to start the bento sync server on Windows.
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node is not installed. Get the LTS version from https://nodejs.org, then double-click this again.
) else (
  node "__FILE__" %*
)
echo.
pause
