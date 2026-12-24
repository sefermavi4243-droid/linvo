"""Get timed caption fragments for a YouTube video.

Order: YouTube captions (manual > auto) via youtube-transcript-api, then yt-dlp subtitles,
then local Whisper transcription (faster-whisper, GPU if available).
"""
from __future__ import annotations

import json
import re
import urllib.request
from pathlib import Path

NOISE = re.compile(r"\[(music|müzik|applause|alkış|laughter|kahkaha|__)\]|♪+", re.I)


def _clean(fragments: list[dict]) -> list[dict]:
    out = []
    for f in fragments:
        text = NOISE.sub("", f["text"].replace("\n", " ")).strip()
        text = re.sub(r"\s+", " ", text)
        if text:
            out.append({"start": round(float(f["start"]), 3), "dur": round(float(f["dur"]), 3), "text": text})
    return out


def _from_transcript_api(video_id: str) -> tuple[list[dict], str, str]:
    from youtube_transcript_api import YouTubeTranscriptApi

    tl = YouTubeTranscriptApi().list(video_id)
    transcripts = list(tl)
    manual = [t for t in transcripts if not t.is_generated]
    auto = [t for t in transcripts if t.is_generated]
    # Prefer a human-made track in the video's spoken language; auto track tells us that language.
    spoken = auto[0].language_code if auto else None
    pick = None
    if spoken:
        pick = next((t for t in manual if t.language_code.split("-")[0] == spoken.split("-")[0]), None)
    if pick is None:
        pick = next((t for t in manual if t.language_code.startswith("en")), None)
    if pick is None:
        pick = auto[0] if auto else (manual[0] if manual else None)
    if pick is None:
        raise LookupError("no captions")
    data = pick.fetch().to_raw_data()
    frags = [{"start": d["start"], "dur": d["duration"], "text": d["text"]} for d in data]
    return frags, pick.language_code, "auto" if pick.is_generated else "manual"


def _from_ytdlp(video_id: str) -> tuple[list[dict], str, str]:
    import yt_dlp

    with yt_dlp.YoutubeDL({"quiet": True, "skip_download": True, "no_warnings": True}) as ydl:
        info = ydl.extract_info(f"https://www.youtube.com/watch?v={video_id}", download=False)
    lang = (info.get("language") or "en").split("-")[0]
    for kind, tracks in (("manual", info.get("subtitles") or {}), ("auto", info.get("automatic_captions") or {})):
        code = next((c for c in tracks if c.split("-")[0] == lang and "orig" in c), None) or next(
            (c for c in tracks if c.split("-")[0] == lang), None
        )
        if not code:
            continue
        fmt = next((f for f in tracks[code] if f.get("ext") == "json3"), None)
        if not fmt:
            continue
        with urllib.request.urlopen(fmt["url"], timeout=30) as r:
            j = json.load(r)
        frags = []
        for ev in j.get("events", []):
            segs = ev.get("segs")
            if not segs:
                continue
            text = "".join(s.get("utf8", "") for s in segs).strip()
            if text:
                frags.append({"start": ev["tStartMs"] / 1000, "dur": ev.get("dDurationMs", 2000) / 1000, "text": text})
        if frags:
            return frags, code, kind
    raise LookupError("no subtitles via yt-dlp")


def _words_from_json3(video_id: str, lang: str) -> list[dict]:
    """Per-word timestamps from YouTube's auto-caption json3 track ({w, s, e} in seconds).

    Auto captions carry a tOffsetMs for every word; this is what makes sentence boundaries,
    subtitle timing and dubbing start points exact instead of interpolated."""
    import yt_dlp

    with yt_dlp.YoutubeDL({"quiet": True, "skip_download": True, "no_warnings": True}) as ydl:
        info = ydl.extract_info(f"https://www.youtube.com/watch?v={video_id}", download=False)
    tracks = info.get("automatic_captions") or {}
    base = lang.split("-")[0]
    code = next((c for c in tracks if c.split("-")[0] == base and "orig" in c), None) or next(
        (c for c in tracks if c == lang or c.split("-")[0] == base), None)
    fmt = code and next((f for f in tracks[code] if f.get("ext") == "json3"), None)
    if not fmt:
        return []
    with urllib.request.urlopen(fmt["url"], timeout=30) as r:
        j = json.load(r)
    raw = []
    for ev in j.get("events", []):
        t0 = ev.get("tStartMs", 0)
        for sg in ev.get("segs") or []:
            w = NOISE.sub("", sg.get("utf8", "")).strip()
            if w:
                raw.append([w, (t0 + sg.get("tOffsetMs", 0)) / 1000, (t0 + ev.get("dDurationMs", 0)) / 1000])
    for k in range(len(raw) - 1):  # a word ends when the next one starts (max 1 s later)
        raw[k][2] = min(raw[k + 1][1], raw[k][1] + 1.0) if raw[k + 1][1] > raw[k][1] else raw[k][1] + 0.3
    if raw:
        raw[-1][2] = min(raw[-1][2], raw[-1][1] + 1.0) if raw[-1][2] > raw[-1][1] else raw[-1][1] + 0.5
    words = []
    for w, a, e in raw:
        for part in w.split():  # a seg can hold several words: spread its span
            words.append({"w": part, "s": round(a, 3), "e": round(e, 3)})
    return words


_whisper_model = None


def _register_cuda_dlls():
    """pip's nvidia-cublas / nvidia-cudnn wheels ship DLLs that Windows does not find on its own."""
    import os
    import site

    for sp in site.getsitepackages():
        base = Path(sp) / "nvidia"
        if not base.exists():
            continue
        for bin_dir in base.glob("*/bin"):
            os.add_dll_directory(str(bin_dir))
            os.environ["PATH"] = str(bin_dir) + os.pathsep + os.environ.get("PATH", "")


def _from_whisper(video_id: str, cache_dir: Path, progress=None) -> tuple[list[dict], str, str]:
    global _whisper_model
    import yt_dlp
    from faster_whisper import WhisperModel

    audio_dir = cache_dir / "audio"
    audio_dir.mkdir(parents=True, exist_ok=True)
    out_tmpl = str(audio_dir / f"{video_id}.%(ext)s")
    if progress:
        progress("Ses indiriliyor (altyazı yok, Whisper kullanılacak)")
    with yt_dlp.YoutubeDL({"quiet": True, "format": "bestaudio/best", "outtmpl": out_tmpl, "no_warnings": True}) as ydl:
        info = ydl.extract_info(f"https://www.youtube.com/watch?v={video_id}", download=True)
        path = ydl.prepare_filename(info)
    if _whisper_model is None:
        if progress:
            progress("Whisper modeli yükleniyor")
        _register_cuda_dlls()
        try:
            _whisper_model = WhisperModel("large-v3-turbo", device="cuda", compute_type="int8_float16")
        except Exception:
            _whisper_model = WhisperModel("small", device="cpu", compute_type="int8")
    if progress:
        progress("Whisper ile yazıya dökülüyor")
    def run():
        segments, info_w = _whisper_model.transcribe(path, vad_filter=True, beam_size=5, word_timestamps=True)
        total = info_w.duration or 1
        out = []
        for s in segments:  # lazy generator: CUDA errors surface here, not in transcribe()
            out.append({"start": s.start, "dur": s.end - s.start, "text": s.text,
                        "words": [{"w": w.word.strip(), "s": round(w.start, 3), "e": round(w.end, 3)}
                                  for w in (s.words or []) if w.word.strip()]})
            if progress:
                progress(f"Whisper %{int(100 * s.end / total)}")
        return out, info_w

    try:
        frags, info_w = run()
    except RuntimeError:  # CUDA libraries load but fail at run time: fall back to CPU
        _whisper_model = WhisperModel("small", device="cpu", compute_type="int8")
        frags, info_w = run()
    try:
        Path(path).unlink()
    except OSError:
        pass
    return frags, info_w.language, "whisper"


def get_fragments(video_id: str, cache_dir: Path, progress=None, force_whisper: bool = False) -> dict:
    cache = cache_dir / "transcripts" / f"{video_id}{'-w' if force_whisper else ''}.json"
    result = json.loads(cache.read_text(encoding="utf-8")) if cache.exists() else None
    if result is not None and "words" in result:
        return result
    errors = []
    sources = [] if force_whisper else [_from_transcript_api, _from_ytdlp]
    for fn in sources if result is None else []:
        try:
            frags, lang, kind = fn(video_id)
            frags = _clean(frags)
            if frags:
                result = {"fragments": frags, "lang": lang, "source": kind}
                break
        except Exception as e:  # noqa: BLE001 - try the next source
            errors.append(f"{fn.__name__}: {e}")
    if result is None:
        raw, lang, kind = _from_whisper(video_id, cache_dir, progress)
        words = [w for f in raw for w in f.get("words", [])]
        result = {"fragments": _clean(raw), "lang": lang, "source": kind, "words": words}
    if not result["fragments"]:
        raise LookupError("Altyazı bulunamadı. " + " | ".join(errors))
    if "words" not in result:
        result["words"] = []
        if result["source"] == "auto":  # only auto captions carry per-word timing
            if progress:
                progress("Kelime zamanları alınıyor")
            try:
                result["words"] = _words_from_json3(video_id, result["lang"])
            except Exception:  # noqa: BLE001 - fall back to interpolated timing
                pass
    cache.parent.mkdir(parents=True, exist_ok=True)
    cache.write_text(json.dumps(result, ensure_ascii=False), encoding="utf-8")
    return result
