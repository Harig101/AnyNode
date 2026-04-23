@echo off
echo Starting AnyNode...

:: Install Python deps if needed
cd /d "%~dp0"
pip install -r requirements.txt -q

:: Start backend
start "AnyNode API" cmd /k "cd /d %~dp0 && python api/main.py"

:: Wait a moment then start frontend
timeout /t 2 /nobreak >nul
start "AnyNode Web" cmd /k "cd /d %~dp0\web && npm run dev"

echo.
echo Backend: http://localhost:8500
echo Frontend: http://localhost:5173
echo.
pause
