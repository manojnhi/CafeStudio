@echo off
title Scan Bridge
cd /d "%~dp0"

rem 1) Pick the newest scan-bridge*.ps1 (scan-bridge.ps1 / scan-bridge_1.ps1 / scan-bridge (1).ps1 all work)
set "PS1="
for /f "delims=" %%F in ('dir /b /a-d /o-d "scan-bridge*.ps1" 2^>nul') do if not defined PS1 set "PS1=%%F"
if not defined PS1 goto noPs1

rem 2) Passport tool: ALWAYS refresh passport-photo-tool.html from the newest *passport*.html (the Sender page and the copy itself are skipped), so an updated file is never ignored
set "HT="
for /f "delims=" %%H in ('dir /b /a-d /o-d "*passport*.html" 2^>nul ^| findstr /v /i "sender passport-photo-tool.html"') do if not defined HT set "HT=%%H"
if defined HT copy /y "%HT%" "passport-photo-tool.html" >nul 2>nul
if not exist "passport-photo-tool.html" goto noHtml

rem 3) WhatsApp Print: same - always refresh whatsapp-print.html from the newest *whatsapp*print*.html
set "WP="
for /f "delims=" %%H in ('dir /b /a-d /o-d "*whatsapp*print*.html" 2^>nul ^| findstr /v /i "sender whatsapp-print.html"') do if not defined WP set "WP=%%H"
if defined WP copy /y "%WP%" "whatsapp-print.html" >nul 2>nul

rem 4) Stop the old scan bridge (port 8765)
powershell -NoProfile -ExecutionPolicy Bypass -Command "Get-NetTCPConnection -LocalPort 8765 -State Listen -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue }"
timeout /t 1 >nul

rem 4b) BG remover server (port 5005): start it together with the bridge. Skipped if already running. Details go to scan_bridge_log.txt
set "LOG=%~dp0scan_bridge_log.txt"
> "%LOG%" echo Scan Bridge run at %date% %time%
>> "%LOG%" echo Folder: "%~dp0"
set "BGDIR="
if exist "%~dp0bg_server.py" set "BGDIR=%~dp0"
if not defined BGDIR if exist "%~dp0BG_Server\bg_server.py" set "BGDIR=%~dp0BG_Server\"
if not defined BGDIR if exist "%~dp0..\BG_Server\bg_server.py" set "BGDIR=%~dp0..\BG_Server\"
if not defined BGDIR if exist "%USERPROFILE%\Downloads\Passport Photo Studio\BG_Server\bg_server.py" set "BGDIR=%USERPROFILE%\Downloads\Passport Photo Studio\BG_Server\"
if not defined BGDIR for /r "%~dp0" %%F in (bg_server.p?) do if not defined BGDIR set "BGDIR=%%~dpF"
>> "%LOG%" echo BG folder: "%BGDIR%"
if defined BGDIR goto bgFound
>> "%LOG%" echo bg_server.py NOT FOUND - put bg_server.py and Start_BG_Server.bat in the same folder as scan_bridge.bat
goto bgDone
:bgFound
if exist "%BGDIR%Start_BG_Server.bat" goto bgHaveBat
>> "%LOG%" echo Start_BG_Server.bat NOT FOUND in the BG folder
goto bgDone
:bgHaveBat
rem Always restart the BG server so updated offline upload / encryption code is loaded.
powershell -NoProfile -ExecutionPolicy Bypass -Command "@(5006,5005) | ForEach-Object { Get-NetTCPConnection -LocalPort $_ -State Listen -ErrorAction SilentlyContinue | ForEach-Object { Stop-Process -Id $_.OwningProcess -Force -ErrorAction SilentlyContinue } }" >nul 2>nul
timeout /t 1 >nul
:bgStart
if not exist "%BGDIR%Start_BG_Server_Hidden.vbs" goto bgStartDirect
>> "%LOG%" echo Starting BG server with Start_BG_Server_Hidden.vbs
wscript.exe "%BGDIR%Start_BG_Server_Hidden.vbs"
goto bgDone
:bgStartDirect
>> "%LOG%" echo Starting BG server with start /min
start "BG Remover Server" /min cmd /c ""%BGDIR%Start_BG_Server.bat""
:bgDone

rem 5) Start the bridge: Passport Photo Tool (http://127.0.0.1:8765/) and WhatsApp Print (http://127.0.0.1:8765/print) open by themselves
powershell.exe -NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File "%~dp0%PS1%"
exit /b 0

:noPs1
echo scan-bridge.ps1 was not found in this folder: "%~dp0"
pause
exit /b 1

:noHtml
echo The Passport Photo HTML file was not found in this folder: "%~dp0"
pause
exit /b 1
