@echo off
title BG Remover Server (keep this window open)
cd /d "%~dp0"
set "PYV="
for %%V in (3.13 3.12 3.11 3.10) do (
  if not defined PYV (
    py -%%V --version >nul 2>&1 && set "PYV=%%V"
  )
)
if not defined PYV (
  echo Python 3.13 / 3.12 / 3.11 / 3.10 not found. Run Setup_BG_Server.bat first.
  pause
  exit /b 1
)
echo Using Python %PYV%
py -%PYV% -c "import rembg, flask, flask_cors, PIL" >nul 2>&1
if errorlevel 1 (
  echo Packages missing - installing now ^(internet needed^)...
  py -%PYV% -m pip install "rembg[cpu]" flask flask-cors pillow
)
py -%PYV% bg_server.py
pause
