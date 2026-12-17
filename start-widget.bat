@echo off
cd /d "%~dp0"
set "PYW=%LOCALAPPDATA%\Programs\Python\Python312\pythonw.exe"
if exist "%PYW%" (
  start "" "%PYW%" widget.py
) else (
  start "" pythonw widget.py
)