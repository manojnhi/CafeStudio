@echo off
title BG Server - one time setup
set "PYV="
for %%V in (3.13 3.12 3.11 3.10) do (
  if not defined PYV (
    py -%%V --version >nul 2>&1 && set "PYV=%%V"
  )
)
if not defined PYV (
  echo.
  echo Python 3.13 / 3.12 / 3.11 / 3.10 was not found.
  echo NOTE: Python 3.15 does NOT work with rembg yet. Please install Python 3.13
  echo from https://www.python.org/downloads/  ^(tick "Add Python to PATH" and keep the "py launcher"^).
  echo You can keep 3.15 installed too - this tool will use 3.13 automatically.
  echo.
  pause
  exit /b 1
)
echo Using Python %PYV%
echo Installing packages (internet needed, one time only)...
py -%PYV% -m pip install --upgrade pip
py -%PYV% -m pip install "rembg[cpu]" flask flask-cors pillow
echo.
echo Setup finished. Now press Start next to BG Remover in Cafe Studio.
pause
