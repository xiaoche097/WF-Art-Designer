@echo off
rem Fallback launcher: stop local services through a hidden wscript.
start "" /b wscript.exe //B "%~dp0stop-services.vbs"
exit /b 0
