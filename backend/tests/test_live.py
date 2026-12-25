"""Live captions: the energy detector cuts sentences at pauses and sends partials and finals."""
import asyncio

import numpy as np

import live


def pcm(seconds: float, loud: bool) -> bytes:
    n = int(live.SR * seconds)
    x = 0.3 * np.sin(2 * np.pi * 200 * np.arange(n) / live.SR) if loud else np.zeros(n)
    return (x * 32767).astype(np.int16).tobytes()


def run_session(chunks, monkeypatch):
    calls = []
    monkeypatch.setattr(live, "_transcribe", lambda audio, lang, beam: (calls.append(len(audio)) or "hello world", "en", 0.95))
    monkeypatch.setattr(live, "_translate", lambda text, target: "merhaba dünya")
    sent = []

    async def send(msg):
        sent.append(msg)

    async def go():
        s = live.LiveSession("tr", send)
        for c in chunks:
            s.feed(c)
            await s.step()
        return s

    return asyncio.run(go()), sent, calls


def test_pause_after_speech_sends_final(monkeypatch):
    s, sent, _ = run_session([pcm(1.5, True), pcm(0.4, False), pcm(0.4, False)], monkeypatch)
    finals = [m for m in sent if m["type"] == "final"]
    assert finals and finals[-1] == {"type": "final", "src": "hello world", "tr": "merhaba dünya", "lang": "en"}
    assert s.lang == "en"  # locked in once Whisper is sure


def test_silence_alone_sends_nothing(monkeypatch):
    _, sent, calls = run_session([pcm(1.0, False)] * 4, monkeypatch)
    assert sent == [] and calls == []


def test_same_language_is_not_translated(monkeypatch):
    monkeypatch.setattr(live, "_transcribe", lambda a, l, b: ("merhaba", "tr", 0.99))
    called = []
    monkeypatch.setattr(live, "_translate", lambda t, g: called.append(t) or "x")
    sent = []

    async def go():
        async def send(m):
            sent.append(m)
        s = live.LiveSession("tr", send)
        for c in [pcm(1.5, True), pcm(0.8, False)]:
            s.feed(c)
            await s.step()

    asyncio.run(go())
    assert called == [] and sent[-1]["tr"] == "merhaba"
