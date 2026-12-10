@echo off
net session >nul 2>&1 || (powershell -NoProfile -Command "Start-Process '%~f0' -Verb RunAs" & exit /b)
netsh advfirewall firewall delete rule name="Passport Photo Offline 5006" >nul 2>&1
netsh advfirewall firewall add rule name="Passport Photo Offline 5006" dir=in action=allow protocol=TCP localport=5006 profile=any
echo.
echo Done: port 5006 is now open for the phone (offline mode).
echo Your PC WiFi address is one of these - the QR must use the 192.168.x.x one:
ipconfig | findstr /i "IPv4"
echo.
pause
