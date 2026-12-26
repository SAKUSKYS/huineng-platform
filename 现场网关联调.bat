@echo off
setlocal
cd /d "%~dp0"
python -B -X utf8 scripts\field_pair.py --local --simulate-meter
if errorlevel 1 pause
