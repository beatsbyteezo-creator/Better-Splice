@echo off
setlocal
cd /d "%~dp0"
set "ELECTRON_RUN_AS_NODE="
if not exist "node_modules\electron\dist\electron.exe" (
  where npm.cmd >nul 2>&1
  if errorlevel 1 (
    echo Instale o Node.js com npm para preparar o Better Splice.
    pause
    exit /b 1
  )
  call npm.cmd ci
  if errorlevel 1 (
    echo Nao foi possivel preparar o Better Splice.
    pause
    exit /b 1
  )
  call npm.cmd start
  if errorlevel 1 pause
  exit /b
)
start "" "%~dp0node_modules\electron\dist\electron.exe" "%~dp0."
