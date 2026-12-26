@echo off
setlocal
chcp 65001 >nul
pushd "%~dp0汇能智能" || exit /b 1
py -3.12 -c "import tkinter" >nul 2>&1
if errorlevel 1 (
  python -B -X utf8 -m website.inbox
) else (
  py -3.12 -B -X utf8 -m website.inbox
)
if errorlevel 1 pause
popd
endlocal
