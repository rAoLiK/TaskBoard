@echo off
setlocal
cd /d "%~dp0"
where node.exe >nul 2>nul
if errorlevel 1 (
  echo Node.js 20+ is required. https://nodejs.org/
  pause
  exit /b 1
)
node.exe board.mjs open
if errorlevel 1 pause
