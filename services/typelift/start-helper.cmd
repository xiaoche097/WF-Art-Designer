@echo off
setlocal
set "TLHOME=%ProgramData%\WF美工助手\typelift"
if not exist "%TLHOME%\python\pythonw.exe" exit /b 2
set "WFA_TYPELIFT_HOME=%TLHOME%"
start "" "%TLHOME%\python\pythonw.exe" -B "%~dp0bridge.py"
exit /b 0
