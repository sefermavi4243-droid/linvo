"""Optional natural-voice server: Chatterbox Multilingual (MIT) clones the original speaker's voice.

Runs in its own venv (.venv-voice: PyTorch + chatterbox-tts) so the main backend stays light.
Run:  .venv-voice\\Scripts\\python voice_server.py   (listens on 127.0.0.1:8766, used by app.py)
"""
from __future__ import annotations

import io
import threading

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

app = FastAPI(title="Tercüman voice")
_model = None
_lock = threading.Lock()  # one GPU: synthesise one line at a time
_cond_ref: str | None = None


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
    ref: str  # path to a ~10 s WAV of the original speaker


@app.get("/health")
def health():
    return {"ok": True, "loaded": _model is not None, "cuda": torch.cuda.is_available(), "languages": sorted(SUPPORTED)}


@app.post("/synth")
def synth(body: SynthBody):
    global _cond_ref
    lang = body.lang.split("-")[0].lower()
    if lang not in SUPPORTED:
        raise HTTPException(400, f"unsupported language: {body.lang}")
    with _lock:
        m = model()
        if _cond_ref != body.ref:  # speaker embedding is reused for every line of the same video
            m.prepare_conditionals(body.ref, exaggeration=0.5)
            _cond_ref = body.ref
        with torch.inference_mode():
            # Reference is usually another language; a lower cfg_weight limits accent transfer (Chatterbox docs).
            wav = m.generate(body.text, language_id=lang, exaggeration=0.5, cfg_weight=0.3, temperature=0.7)
    buf = io.BytesIO()
    torchaudio.save(buf, wav.cpu(), m.sr, format="wav")
    return Response(buf.getvalue(), media_type="audio/wav")


if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=PORT, log_level="warning")
