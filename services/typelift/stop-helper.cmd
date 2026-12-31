@echo off
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0stop-helper.ps1"
exit /b 0
