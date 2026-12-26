@echo off
setlocal
pushd "%~dp0" || exit /b 1
py -3.12 -c "pass" >nul 2>&1
if errorlevel 1 (
    python -X utf8 "%~dp0platform_stack.py" stop
) else (
    py -3.12 -X utf8 "%~dp0platform_stack.py" stop
)
if errorlevel 1 pause
popd
