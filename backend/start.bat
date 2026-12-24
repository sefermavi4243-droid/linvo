@echo off
cd /d "%~dp0"
if not exist .venv\Scripts\python.exe (echo Once setup.bat calistir. & pause & exit /b 1)
rem Start Ollama in the background if it is installed and not already listening on 11434.
rem Flash attention + 8-bit KV cache keep qwen3:8b fully on an 8 GB GPU; one slot is fastest there.
set OLLAMA_FLASH_ATTENTION=1
set OLLAMA_KV_CACHE_TYPE=q8_0
set OLLAMA_NUM_PARALLEL=1
powershell -NoProfile -Command "try { Invoke-RestMethod http://127.0.0.1:11434/api/tags -TimeoutSec 2 | Out-Null } catch { $o = Join-Path $env:LOCALAPPDATA 'Programs\Ollama\ollama.exe'; if (Test-Path $o) { Start-Process $o -ArgumentList serve -WindowStyle Hidden } }"
rem Optional voice-cloning server (installed by setup-voice.bat) on 127.0.0.1:8766.
if exist .venv-voice\Scripts\python.exe start "Tercuman ses" /min .venv-voice\Scripts\python.exe voice_server.py
echo Tercuman backend: http://127.0.0.1:8765  (kapatmak icin bu pencereyi kapat)
.venv\Scripts\python.exe app.py
