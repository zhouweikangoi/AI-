@echo off
cd /d %~dp0
echo Starting sync server...
node server.mjs
pause
