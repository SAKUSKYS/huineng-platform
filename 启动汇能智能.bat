@echo off
setlocal
chcp 65001 >nul
pushd "%~dp0"
if errorlevel 1 goto missing_project
echo.
echo   汇能智能   本机站点
echo   ==============================================================
echo   正在启动服务并检查运行状态，请稍候...
echo.
set "open_site=--open"
if /i "%~1"=="--no-open" set "open_site="
py -3.12 -c "pass" >nul 2>&1
if not errorlevel 1 goto launch_py
python -c "import sys; raise SystemExit(sys.version_info[:2] < (3, 12))" >nul 2>&1
if errorlevel 1 goto missing_python
python -X utf8 platform_stack.py start %open_site%
goto finished

:launch_py
py -3.12 -X utf8 platform_stack.py start %open_site%
goto finished

:finished
if errorlevel 1 goto failed
echo.
echo   ==============================================================
echo   复制上方地址即可访问。关闭此窗口后，服务会继续在后台运行。
echo   如需停止服务，请双击汇能智能目录中的「停止汇能智能.bat」。
echo.
popd
echo   按任意键关闭此窗口...
pause >nul
exit /b 0

:missing_python
echo [错误] 找不到 Python 3.12 或更高版本。请安装并启用 py 或 python 命令。
goto failed

:failed
popd
echo.
echo   启动未完成，请检查上方提示。首次从源码部署时请先按 README 初始化项目。
pause
exit /b 1

:missing_project
echo [错误] 无法进入汇能智能目录。
pause
exit /b 1
