@echo off
echo ============================================
echo   KAARIGYA - Starting Full Stack Platform
echo ============================================
echo.

echo [1/4] Checking Node.js...
where node >nul 2>nul
if %errorlevel% neq 0 (
    echo ERROR: Node.js is not installed or not in PATH.
    pause
    exit /b 1
)
echo Node.js found!

echo [2/4] Starting Python ML Service (Port 8000)...
if exist "%~dp0Backend\venv\Scripts\python.exe" (
    start "Kaarigya Python ML Engine (Port 8000)" /D "%~dp0Backend" cmd /k "venv\Scripts\python.exe -m uvicorn ml_api:app --host 127.0.0.1 --port 8000"
) else (
    echo WARNING: Backend\venv not found. Attempting global python...
    start "Kaarigya Python ML Engine (Port 8000)" /D "%~dp0Backend" cmd /k "python -m uvicorn ml_api:app --host 127.0.0.1 --port 8000"
)

echo [3/4] Checking Frontend dependencies...
cd /d "%~dp0Frontend"
if not exist "node_modules" (
    call npm install
    if %errorlevel% neq 0 (
        echo ERROR: npm install failed.
        pause
        exit /b 1
    )
)

echo [4/4] Starting Node BFF + React Frontend (Port 3001)...
echo ============================================
echo  ML API:   http://127.0.0.1:8000
echo  Web App:  http://localhost:3001
echo ============================================
echo.
call npm run dev
pause
