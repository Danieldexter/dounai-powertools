@echo off
cd /d "%~dp0"
python monitor.py serve --open
pause