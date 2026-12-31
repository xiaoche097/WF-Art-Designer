@echo off
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start-helper.ps1"
exit /b %errorlevel%
