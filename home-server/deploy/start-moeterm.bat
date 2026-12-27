@echo off
rem Windows home desktop: run under Task Scheduler ("At startup", restart on
rem failure) or NSSM as a service, so it survives crashes and reboots.
rem Edit TEACHER_KEY before use. Keep this file out of any public repo.
set PORT=8788
set TEACHER_KEY=change-me
set ALLOWED_ORIGINS=https://moeterm.stemunleashed.org,http://127.0.0.1:8788,http://localhost:8788
cd /d %~dp0..
:loop
node local\server.mjs
rem Auto-restart after 2 s if the server ever exits.
timeout /t 2 /nobreak >nul
goto loop
