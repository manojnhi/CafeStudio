@echo off
title Scanner Check
cd /d "%~dp0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0check-scanner.ps1"
echo.
pause
