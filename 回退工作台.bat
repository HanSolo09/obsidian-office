@echo off
setlocal DisableDelayedExpansion
chcp 65001 >nul
(
  powershell.exe -NoLogo -NoProfile -STA -ExecutionPolicy RemoteSigned -File "%~dp0update.ps1" -Action Rollback
  if errorlevel 1 (
    echo.
    echo Operation stopped. Check the message above.
    pause
    exit /b 1
  )
  echo.
  pause
  exit /b 0
)
