@echo off
cd /d "%~dp0"
rem Optional: natural voice cloning (Chatterbox Multilingual, MIT). Needs an NVIDIA GPU, ~5 GB disk and ffmpeg.
where py >/dev/null 2>/dev/null && (py -3 -m venv .venv-voice) || (python -m venv .venv-voice)
.venv-voice\Scripts\python.exe -m pip install --upgrade pip
.venv-voice\Scripts\python.exe -m pip install torch==2.6.0 torchaudio==2.6.0 --index-url https://download.pytorch.org/whl/cu124
.venv-voice\Scripts\python.exe -m pip install -r requirements-voice.txt
where ffmpeg >/dev/null 2>/dev/null || echo UYARI: ffmpeg bulunamadi. Kur: winget install Gyan.FFmpeg
echo.
echo Ses klonlama kuruldu. start.bat bunu otomatik baslatir.
pause
