@echo off
setlocal
set "PSModulePath=%SystemRoot%\System32\WindowsPowerShell\v1.0\Modules"
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -File "%~dp0mobile\android\connect-usb.ps1" -AllProjects %*
if errorlevel 1 (
    pause
    exit /b 1
)
