@echo off
rem Fallback launcher: start local services through a hidden wscript.
start "" /b wscript.exe //B "%~dp0start-services.vbs"
exit /b 0
