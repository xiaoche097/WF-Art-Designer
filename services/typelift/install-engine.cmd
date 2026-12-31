@echo off
title WF-Art-Designer - Layer Text Engine Setup
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0install-engine.ps1" %*
echo.
pause
