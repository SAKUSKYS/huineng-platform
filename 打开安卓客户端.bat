@echo off
setlocal
rem Use Windows PowerShell modules even when the BAT was invoked from pwsh.
set "PSModulePath=%SystemRoot%\System32\WindowsPowerShell\v1.0\Modules"
"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -File "%~dp0mobile\android\start-emulator.ps1" %*
if errorlevel 1 (
    pause
    exit /b 1
)
