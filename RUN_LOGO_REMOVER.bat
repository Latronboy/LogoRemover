@echo off
title LogoRemover (LaMa AI + Image & PDF Toolkit)
cd /d "%~dp0"

echo ========================================================
echo   LogoRemover - Local AI Logo, Image ^& PDF Toolkit
echo ========================================================
echo.

where python >nul 2>nul
if errorlevel 1 (
    echo [ERROR] Python is not installed or not in PATH.
    echo Please install Python 3.10+ from https://www.python.org/downloads/
    echo Make sure to check "Add Python to PATH" during installation.
    pause
    exit /b 1
)

echo Checking required Python packages...
python -c "import cv2, numpy, PIL, onnxruntime, pypdf, pymupdf" >nul 2>nul
if errorlevel 1 (
    echo Installing missing packages from requirements.txt...
    python -m pip install -r requirements.txt
    if errorlevel 1 (
        echo [ERROR] Failed to install packages. Check your internet connection.
        pause
        exit /b 1
    )
)

if not exist "models\lama_fp32.onnx" (
    echo Downloading LaMa AI model (~198 MB, first run only)...
    python scripts\download_model.py
    if errorlevel 1 (
        echo [WARNING] Could not download LaMa model. OpenCV fallback and Image/PDF tools will still work.
    )
)

echo.
echo Starting server at http://127.0.0.1:8765 ...
echo Keep this window open while using LogoRemover.
echo.
start "" "http://127.0.0.1:8765"
python server.py
pause
