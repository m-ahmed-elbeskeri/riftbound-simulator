@echo off
rem Start Riftbound Gauntlet and open it in the browser. Close this window to stop the game server.
cd /d "%~dp0"
if not exist dist\server.mjs call npm run build:sim >nul
start "" http://localhost:5174
node dist\server.mjs
