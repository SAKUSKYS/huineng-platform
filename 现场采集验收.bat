@echo off
setlocal
cd /d "%~dp0"
python -B -X utf8 scripts\rehearse_field.py --open
if errorlevel 1 pause
