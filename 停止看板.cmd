@echo off
setlocal
cd /d "%~dp0"
node.exe board.mjs stop
if errorlevel 1 pause
