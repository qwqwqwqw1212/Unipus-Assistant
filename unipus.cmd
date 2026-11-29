@echo off
node "%~dp0app\cli.mjs" %*
exit /b %errorlevel%
