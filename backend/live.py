"""Live translation of a browser tab's audio (live streams, meetings, any playing tab).

The extension streams 16 kHz mono 16-bit PCM over a WebSocket. Speech is cut at natural pauses
with a simple energy detector, transcribed with the shared faster-whisper model and translated
with the instant Google draft. While someone is still talking, a partial line is sent every
~1.2 s so captions appear without waiting for the sentence to end.

Protocol (server -> client JSON):
  {"type": "partial", "src", "tr"}       replaceable line for the sentence in progress
  {"type": "final", "src", "tr", "lang"} finished sentence
  {"type": "status", "message"}          model loading / errors
"""
from __future__ import annotations

import asyncio
import threading
import time

import numpy as np

import translator
from transcript import whisper_in_use

SR = 16000
FRAME = int(SR * 0.03)          # 30 ms energy frames
PAUSE_S = 0.6                   # this much silence ends a sentence
MIN_SPEECH_S = 0.8              # shorter bursts are ignored (coughs, clicks)
MAX_SEGMENT_S = 12.0            # long run-on speech is cut here anyway
PARTIAL_EVERY_S = 1.2
NOISE_FLOOR = 0.006             # RMS below this always counts as silence

# Whisper's known hallucinations on silence and music.
JUNK = {"thank you.", "thanks for watching!", "thank you for watching.", "you", ".", "bye.",
        "altyazı m.k.", "subtitles by the amara.org community"}

_gpu = threading.Lock()  # one transcription at a time on the shared model


def _transcribe(audio: np.ndarray, lang: str | None, beam: int) -> tuple[str, str, float]:
    with _gpu, whisper_in_use() as model:
        segs, info = model.transcribe(
            audio, language=lang, beam_size=beam, vad_filter=True, condition_on_previous_text=False,
            no_speech_threshold=0.6)
        text = " ".join(s.text.strip() for s in segs if s.no_speech_prob < 0.6).strip()
    if text.lower() in JUNK:
        text = ""
    return text, info.language, info.language_probability


def _translate(text: str, target: str) -> str:
    try:
        return translator.google_draft([text], target)[0]
    except Exception:  # noqa: BLE001 - show the original rather than nothing
        return ""


class LiveSession:
    def __init__(self, target: str, send):
        self.target = target
        self.send = send
        self.buf = np.zeros(0, dtype=np.float32)
        self.speech = 0.0          # seconds of speech in the current buffer
        self.silence = 0.0         # trailing silence, seconds
        self.noise = NOISE_FLOOR   # adaptive noise level
        self.lang: str | None = None
        self.last_partial = 0.0
        self.busy = False
        self.closed = False

    def feed(self, pcm: bytes) -> None:
        x = np.frombuffer(pcm, dtype=np.int16).astype(np.float32) / 32768.0
        for i in range(0, len(x) - FRAME + 1, FRAME):
            rms = float(np.sqrt(np.mean(x[i:i + FRAME] ** 2)))
            loud = rms > max(NOISE_FLOOR, self.noise * 2.5)
            if loud:
                self.speech += 0.03
                self.silence = 0.0
            else:
                self.silence += 0.03
                self.noise = 0.98 * self.noise + 0.02 * rms  # track background level during pauses
        if self.speech > 0 or len(self.buf) < SR * 0.3:
            self.buf = np.concatenate([self.buf, x])
        else:
            self.buf = np.concatenate([self.buf, x])[-int(SR * 0.3):]  # keep a little lead-in only

    async def step(self) -> None:
        """Called every ~0.3 s: finalize at pauses, send partials while speech continues."""
        if self.busy or self.closed:
            return
        dur = len(self.buf) / SR
        ended = self.speech >= MIN_SPEECH_S and self.silence >= PAUSE_S
        if ended or dur >= MAX_SEGMENT_S:
            audio, self.buf = self.buf, np.zeros(0, dtype=np.float32)
            self.speech = self.silence = 0.0
            await self._run(audio, final=True)
        elif self.speech >= MIN_SPEECH_S and time.monotonic() - self.last_partial >= PARTIAL_EVERY_S:
            self.last_partial = time.monotonic()
            await self._run(self.buf.copy(), final=False)
        elif self.speech < MIN_SPEECH_S and self.silence >= PAUSE_S * 2 and dur > 1:
            self.buf = self.buf[-int(SR * 0.3):]  # a short noise burst: drop it
            self.speech = 0.0

    async def _run(self, audio: np.ndarray, final: bool) -> None:
        self.busy = True
        try:
            text, lang, prob = await asyncio.to_thread(_transcribe, audio, self.lang, 5 if final else 1)
            if final and self.lang is None and prob > 0.8:
                self.lang = lang  # lock the language once Whisper is sure: fewer flips on short lines
            if not text:
                if final:
                    await self.send({"type": "partial", "src": "", "tr": ""})
                return
            same = lang.split("-")[0] == self.target.split("-")[0]
            tr = text if same else await asyncio.to_thread(_translate, text, self.target)
            await self.send({"type": "final" if final else "partial", "src": text, "tr": tr, "lang": lang})
        except Exception as e:  # noqa: BLE001
            await self.send({"type": "status", "message": f"Canlı çeviri hatası: {e}"})
        finally:
            self.busy = False
