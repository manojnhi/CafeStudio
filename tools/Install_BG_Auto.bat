@echo off
title BG Server - auto start setup (one time)
set "D=%~dp0"
reg add "HKCU\Software\Classes\bgserver" /ve /d "URL:BG Server" /f >nul
reg add "HKCU\Software\Classes\bgserver" /v "URL Protocol" /d "" /f >nul
reg add "HKCU\Software\Classes\bgserver\shell\open\command" /ve /d "wscript.exe \"%D%BG_Launch.vbs\" \"%%1\"" /f >nul
echo.
echo Done. Now the PRO REMOVE.BG button can start the server by itself.
echo First time Chrome may ask "Open BG Server?" - tick "Always allow" and click Open.
echo Keep this BG_Server folder where it is (do not move it after this step).
echo.
pause
