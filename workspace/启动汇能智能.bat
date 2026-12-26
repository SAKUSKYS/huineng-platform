@echo off
setlocal
chcp 65001 >nul
if exist "%~dp0汇能智能\启动汇能智能.bat" goto launch
echo [错误] 找不到汇能智能目录。请将此文件与汇能智能文件夹放在同一目录。
pause
exit /b 1

:launch
"%~dp0汇能智能\启动汇能智能.bat" --no-open
