@echo off
cd /d "%~dp0"
rem One-time setup: Python venv + dependencies (+ CUDA libraries if an NVIDIA GPU is present) + Ollama model.
where py >nul 2>nul && (py -3 -m venv .venv) || (python -m venv .venv)
if errorlevel 1 (echo Python 3.11+ gerekli: https://www.python.org/downloads/ & pause & exit /b 1)
.venv\Scripts\python.exe -m pip install --upgrade pip
.venv\Scripts\python.exe -m pip install -r requirements.txt
where nvidia-smi >nul 2>nul && .venv\Scripts\python.exe -m pip install -r requirements-gpu.txt
where ollama >nul 2>nul && (ollama pull qwen3:8b) || (echo Ollama bulunamadi. Istege bagli: https://ollama.com/download)
echo.
echo Kurulum tamam. Sunucuyu baslatmak icin: start.bat
pause
