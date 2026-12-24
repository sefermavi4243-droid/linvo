@echo off
cd /d "%~dp0"
rem Optional: natural voice cloning (Chatterbox Multilingual, MIT). Needs an NVIDIA GPU, ~5 GB disk and ffmpeg.
where py >nul 2>nul && (py -3 -m venv .venv-voice) || (python -m venv .venv-voice)
.venv-voice\Scripts\python.exe -m pip install --upgrade pip
.venv-voice\Scripts\python.exe -m pip install torch==2.6.0 torchaudio==2.6.0 --index-url https://download.pytorch.org/whl/cu124
.venv-voice\Scripts\python.exe -m pip install -r requirements-voice.txt
where ffmpeg >nul 2>nul || echo WARNING: ffmpeg not found. Install it with: winget install Gyan.FFmpeg
echo.
echo Voice cloning installed. start.bat starts it automatically.
pause
