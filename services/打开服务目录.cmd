@echo off
rem 打开服务目录（UXP 允许 .cmd，但直接开文件夹/lnk 可能被扩展名白名单挡住）
start "" explorer.exe "%~dp0"
exit /b 0
