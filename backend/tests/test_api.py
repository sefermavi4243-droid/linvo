"""HTTP API: auth header, voice reference upload, ElevenLabs guard, clone fitting."""
import io
import math
import shutil
import struct
import wave

import pytest
from fastapi.testclient import TestClient

import app as server

H = {"X-Linvo": "1"}
needs_ffmpeg = pytest.mark.skipif(not shutil.which("ffmpeg"), reason="ffmpeg not installed")


def tone_wav(seconds: float, rate: int = 24000, freq: float = 220.0) -> bytes:
    """A speech-like signal: a tone that pauses 0.1 s every 0.5 s (so silence trimming keeps it)."""
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(rate)
        frames = bytearray()
        for i in range(int(seconds * rate)):
            on = (i / rate) % 0.5 < 0.4
            frames += struct.pack("<h", int(12000 * math.sin(2 * math.pi * freq * i / rate)) if on else 0)
        w.writeframes(bytes(frames))
    return buf.getvalue()


@pytest.fixture(scope="module")
def client():
    with TestClient(server.app) as c:
        yield c


def test_health_is_public(client):
    assert client.get("/health").status_code == 200


def test_endpoints_need_extension_header(client):
    assert client.get("/config").status_code == 403
    assert client.get("/voice/ref").status_code == 403
    assert client.post("/voice/ref", content=b"x").status_code == 403


def test_config_reports_no_keys(client):
    cfg = client.get("/config", headers=H).json()
    assert cfg["has_key"] is False and cfg["has_eleven"] is False


def test_eleven_usage_without_key(client):
    r = client.get("/eleven/usage", headers=H)
    assert r.status_code == 400


def test_wav_seconds_counts_pcm_bytes():
    assert server._wav_seconds(tone_wav(2.0)) == pytest.approx(2.0, abs=0.01)


@needs_ffmpeg
def test_voice_ref_rejects_junk_and_short_audio(client):
    assert client.post("/voice/ref", headers=H, content=b"\x00" * 100).status_code == 400
    r = client.post("/voice/ref", headers=H, content=tone_wav(2.0))
    assert r.status_code == 400 and "kısa" in r.json()["detail"]


@needs_ffmpeg
def test_voice_ref_upload_trims_to_12s(client):
    r = client.post("/voice/ref", headers=H, content=tone_wav(20.0, rate=44100))
    assert r.status_code == 200, r.text
    assert 4 <= r.json()["seconds"] <= 12.1
    info = client.get("/voice/ref", headers=H).json()
    assert info["exists"] is True
    audio = client.get("/voice/ref/audio", headers=H)
    assert audio.headers["content-type"] == "audio/wav"
    with wave.open(io.BytesIO(audio.content)) as w:
        assert w.getframerate() == 24000 and w.getnchannels() == 1


@needs_ffmpeg
def test_fit_clone_respects_tempo_cap():
    src = tone_wav(6.0)
    fitted = server._fit_clone(src, slot=5.5)  # needs about 1.09x, inside the cap
    assert server._wav_seconds(fitted) <= 5.6  # fits the slot
    capped = server._fit_clone(src, slot=2.0)  # would need 3x: capped at CLONE_MAX_TEMPO
    assert server._wav_seconds(capped) >= 6.0 / server.CLONE_MAX_TEMPO * 0.75
