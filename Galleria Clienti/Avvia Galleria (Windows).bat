@echo off
title Galleria Clienti
cd /d "%~dp0"
set "NODE="
where node >nul 2>nul && set "NODE=node"
if not defined NODE if exist "app\runtime\node.exe" set "NODE=app\runtime\node.exe"
if not defined NODE (
  echo.
  echo   Primo avvio: scarico il motore Node.js ^(circa 30 MB, una volta sola^)...
  powershell -NoProfile -ExecutionPolicy Bypass -File "app\scarica-node.ps1"
  if errorlevel 1 (
    echo.
    echo   Download non riuscito: controlla la connessione e riprova.
    pause
    exit /b 1
  )
  set "NODE=app\runtime\node.exe"
)
"%NODE%" "app\server.js"
echo.
echo   La galleria e' spenta.
pause
