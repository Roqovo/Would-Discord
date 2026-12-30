@echo off
cd /d "%~dp0"
if "%1"=="--launch" (
    powershell -NoProfile -WindowStyle Hidden -Command "Start-Process -FilePath 'node' -ArgumentList 'src\launcher\launcher.mjs','--launch' -WorkingDirectory (Get-Location).Path -WindowStyle Hidden"
) else (
    powershell -NoProfile -WindowStyle Hidden -Command "Start-Process -FilePath 'node' -ArgumentList 'src\launcher\app.mjs' -WorkingDirectory (Get-Location).Path -WindowStyle Hidden"
)
