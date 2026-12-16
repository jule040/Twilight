@echo off
chcp 65001 >nul
rem Doppelklick startet Twilight. Node.js ist im Ordner "runtime" schon dabei.
cd /d "%~dp0"
set "NODE=runtime\windows\node.exe"
if not exist "%NODE%" set "NODE=node"
rem Läuft Twilight schon? Dann nur das Fenster öffnen
curl -s -o NUL --max-time 1 http://localhost:3000/ && (start "" http://localhost:3000 & exit /b 0)
start "" /min cmd /c "timeout /t 2 /nobreak >nul && start http://localhost:3000"
"%NODE%" server.js
rem Nur bei einem Fehler offen lassen, sonst schließt sich das Fenster mit Twilight
if errorlevel 1 pause
