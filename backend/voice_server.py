"""Optional natural-voice server: Chatterbox Multilingual (MIT) clones the original speaker's voice.

Runs in its own venv (.venv-voice: PyTorch + chatterbox-tts) so the main backend stays light.
Run:  .venv-voice\\Scripts\\python voice_server.py   (listens on 127.0.0.1:8766, used by app.py)
"""
from __future__ import annotations

import gc
import io
import os
import threading
import time

import torch
import torchaudio
import uvicorn
from fastapi import FastAPI, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel

PORT = 8766
# Languages Chatterbox Multilingual speaks (target codes from translator.LANGUAGES map onto these).
SUPPORTED = {"ar", "da", "de", "el", "en", "es", "fi", "fr", "he", "hi", "it", "ja", "ko", "ms", "nl",
             "no", "pl", "pt", "ru", "sv", "sw", "tr", "zh"}

app = FastAPI(title="Voxlate voice")
_model = None
_lock = threading.Lock()  # one GPU: synthesise one line at a time
_cond_ref: str | None = None
_last_use = 0.0
IDLE_UNLOAD_S = float(os.environ.get("YTT_IDLE_UNLOAD", "180"))

torch.set_num_threads(4)  # leave CPU cores for the desktop and the browser
if os.name == "nt":  # below normal priority: the PC stays responsive while lines are generated
    import ctypes

    _k = ctypes.windll.kernel32
    _k.GetCurrentProcess.restype = ctypes.c_void_p  # 64-bit pseudo-handle; the default int truncates it
    _k.SetPriorityClass.argtypes = [ctypes.c_void_p, ctypes.c_uint32]
    _k.SetPriorityClass(_k.GetCurrentProcess(), 0x4000)


def _idle_sweeper():
    """Free the ~3 GB model from the GPU after a quiet period; it reloads on the next line."""
    global _model, _cond_ref
    while True:
        time.sleep(30)
        with _lock:
            if _model is not None and time.time() - _last_use > IDLE_UNLOAD_S:
                _model, _cond_ref = None, None
                gc.collect()  # the model's submodules reference each other; free them before emptying the cache
                torch.cuda.empty_cache()
                torch.cuda.ipc_collect()


threading.Thread(target=_idle_sweeper, daemon=True).start()


def model():
    global _model
    if _model is None:
        from chatterbox.mtl_tts import ChatterboxMultilingualTTS

        device = "cuda" if torch.cuda.is_available() else "cpu"
        _model = ChatterboxMultilingualTTS.from_pretrained(device=device)
    return _model


class SynthBody(BaseModel):
    text: str
    lang: str = "tr"
    ref: str  # path to a ~10 s WAV of the voice to imitate
    cfg: float = 0.3  # 0.3 when the reference speaks another language (less accent), ~0.5 for a native one


@app.get("/health")
def health():
    return {"ok": True, "loaded": _model is not None, "cuda": torch.cuda.is_available(), "languages": sorted(SUPPORTED)}


@app.post("/synth")
def synth(body: SynthBody):
    global _cond_ref, _last_use
    lang = body.lang.split("-")[0].lower()
    if lang not in SUPPORTED:
        raise HTTPException(400, f"unsupported language: {body.lang}")
    with _lock:
        _last_use = time.time()
        m = model()
        # The speaker embedding is reused for every line; the file's mtime catches a re-recorded custom voice.
        key = f"{body.ref}|{os.path.getmtime(body.ref)}"
        if _cond_ref != key:
            m.prepare_conditionals(body.ref, exaggeration=0.5)
            _cond_ref = key
        with torch.inference_mode():
            # A foreign-language reference needs a lower cfg_weight to limit accent transfer (Chatterbox docs).
            wav = m.generate(body.text, language_id=lang, exaggeration=0.5,
                             cfg_weight=max(0.0, min(1.0, body.cfg)), temperature=0.7)
        _last_use = time.time()
    buf = io.BytesIO()
    torchaudio.save(buf, wav.cpu(), m.sr, format="wav")
    return Response(buf.getvalue(), media_type="audio/wav")


if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=PORT, log_level="warning")
