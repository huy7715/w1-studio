@echo off
title W1 Studio
cd /d "%~dp0"
where node >nul 2>nul || (echo Node.js is not installed. Download it from https://nodejs.org and try again. & pause & exit /b 1)
echo Starting W1 Studio... your browser will open automatically.
node studio\server.cjs --open
set "W1_EXIT=%ERRORLEVEL%"
if not "%W1_EXIT%"=="0" pause
exit /b %W1_EXIT%
