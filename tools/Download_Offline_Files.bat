@echo off
title Download offline files (one time, internet needed)
cd /d "%~dp0"
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0download-offline-files.ps1"
echo.
pause
