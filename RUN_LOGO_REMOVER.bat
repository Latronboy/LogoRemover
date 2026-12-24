@echo off
title LogoRemover - Local AI Image and PDF Toolkit
cd /d "%~dp0"

echo ========================================================
echo   LogoRemover - Local AI Logo, Image ^& PDF Toolkit
echo ========================================================
echo.

REM Prefer a Python version supported by onnxruntime (3.12 > 3.13 > 3.11 > 3.14 > 3.10)
set "PY_CMD="
for %%V in (3.12 3.13 3.11 3.14 3.10) do (
    if not defined PY_CMD (
        py -%%V -c "import sys" >nul 2>nul
        if not errorlevel 1 set "PY_CMD=py -%%V"
    )
)

if not defined PY_CMD (
    where python >nul 2>nul
    if errorlevel 1 (
        echo [ERROR] Python is not installed or not in PATH.
        echo Please install Python 3.12 from https://www.python.org/downloads/
        echo Make sure to check "Add Python to PATH" during installation.
        pause
        exit /b 1
    )
    set "PY_CMD=python"
)

echo Using Python: %PY_CMD%
%PY_CMD% --version
echo.

echo Checking required packages...
%PY_CMD% -c "import cv2, numpy, PIL, pypdf, pymupdf" >nul 2>nul
if errorlevel 1 (
    echo Installing core packages ^(opencv-python, numpy, pillow, pypdf, pymupdf^)...
    %PY_CMD% -m pip install opencv-python numpy pillow pypdf pymupdf
    if errorlevel 1 (
        echo [ERROR] Failed to install core packages. Check your internet connection.
        pause
        exit /b 1
    )
)

%PY_CMD% -c "import onnxruntime" >nul 2>nul
if errorlevel 1 (
    echo Installing onnxruntime for LaMa AI...
    %PY_CMD% -m pip install onnxruntime
    if errorlevel 1 (
        echo.
        echo [WARNING] Could not install onnxruntime on this Python version.
        echo           onnxruntime supports Python 3.10 - 3.14 ^(recommended: Python 3.12^).
        echo           OpenCV Logo Removal, Image Tools, and PDF Tools will still work!
        echo           To enable LaMa AI, install Python 3.12 and re-run this script.
        echo.
    )
)

if not exist "models\lama_fp32.onnx" goto :download_models
if not exist "models\isnet-general-use.onnx" goto :download_models
goto :start_server

:download_models
echo Downloading AI models ^(first run only: LaMa ~198 MB + IS-Net BG Remover ~170 MB^)...
%PY_CMD% scripts\download_model.py
if errorlevel 1 (
    echo [WARNING] Could not download one or more AI models. OpenCV fallback and Image/PDF tools will still work.
)

:start_server

echo.
echo Starting server at http://127.0.0.1:8765 ...
echo Keep this window open while using LogoRemover.
echo.
start "" "http://127.0.0.1:8765"
%PY_CMD% server.py
pause
