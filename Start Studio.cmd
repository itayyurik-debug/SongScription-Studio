@echo off
cd /d "%~dp0"
powershell.exe -NoProfile -Command "try { $response = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:5173' -TimeoutSec 2; if ($response.Content -match 'SongScription Studio') { exit 0 } } catch {} ; exit 1"
if not errorlevel 1 (
    start "" "http://127.0.0.1:5173"
    exit /b
)
call npm.cmd run dev -- --host 127.0.0.1 --port 5173 --strictPort --open
if errorlevel 1 pause
