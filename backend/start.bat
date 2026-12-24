@echo off
cd /d "%~dp0"
if not exist .venv\Scripts\python.exe (echo Run setup.bat first. & pause & exit /b 1)
rem Start Ollama in the background if it is installed and not already listening on 11434.
rem Flash attention + 8-bit KV cache keep qwen3:8b fully on an 8 GB GPU; one slot is fastest there.
set OLLAMA_FLASH_ATTENTION=1
set OLLAMA_KV_CACHE_TYPE=q8_0
set OLLAMA_NUM_PARALLEL=1
rem One model on the GPU at a time, freed 2 minutes after the last request (an 8 GB card cannot
rem hold an LLM, Whisper and Chatterbox together without the whole PC stuttering).
set OLLAMA_MAX_LOADED_MODELS=1
set OLLAMA_KEEP_ALIVE=2m
powershell -NoProfile -Command "try { Invoke-RestMethod http://127.0.0.1:11434/api/tags -TimeoutSec 2 | Out-Null } catch { $o = Join-Path $env:LOCALAPPDATA 'Programs\Ollama\ollama.exe'; if (Test-Path $o) { Start-Process $o -ArgumentList serve -WindowStyle Hidden } }"
rem Below-normal CPU priority for Ollama too (its model runners inherit it), so games and the desktop come first.
powershell -NoProfile -Command "Start-Sleep 1; Get-Process ollama*,llama-server -ErrorAction SilentlyContinue | %% { try { $_.PriorityClass = 'BelowNormal' } catch {} }"
rem Optional voice-cloning server (installed by setup-voice.bat) on 127.0.0.1:8766.
if exist .venv-voice\Scripts\python.exe start "Voxlate voice" /min .venv-voice\Scripts\python.exe voice_server.py
echo Voxlate backend: http://127.0.0.1:8765  (close this window to stop)
.venv\Scripts\python.exe app.py
