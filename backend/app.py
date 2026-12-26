"""Linvo backend: captions -> instant draft + local/Claude translation -> subtitles, dubbing, summary.

Run:  .venv\\Scripts\\python app.py   (listens on 127.0.0.1:8765)
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import os
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import OrderedDict
from contextlib import asynccontextmanager
from pathlib import Path

import edge_tts
import uvicorn
from dotenv import load_dotenv, set_key
from fastapi import Depends, FastAPI, Header, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import PlainTextResponse, Response
from pydantic import BaseModel, Field

import translator
from transcript import get_fragments, get_fragments_url

ROOT = Path(__file__).parent
# Overridable so tests (and portable installs) never touch the real key file or cache.
ENV_FILE = Path(os.environ.get("YTT_ENV_FILE", ROOT / ".env"))
CACHE = Path(os.environ.get("YTT_CACHE_DIR", ROOT / "cache"))
(CACHE / "translations").mkdir(parents=True, exist_ok=True)
load_dotenv(ENV_FILE)

PORT = 8765
PARALLEL_CHUNKS = 4



def lower_priority() -> None:
    """Run below normal CPU priority so the desktop, browser and games always come first."""
    if os.name == "nt":
        import ctypes

        k = ctypes.windll.kernel32
        k.GetCurrentProcess.restype = ctypes.c_void_p  # 64-bit pseudo-handle; the default int truncates it
        k.SetPriorityClass.argtypes = [ctypes.c_void_p, ctypes.c_uint32]
        BELOW_NORMAL_PRIORITY_CLASS = 0x4000
        k.SetPriorityClass(k.GetCurrentProcess(), BELOW_NORMAL_PRIORITY_CLASS)


lower_priority()
IDLE_UNLOAD_S = float(os.environ.get("YTT_IDLE_UNLOAD", "180"))


@asynccontextmanager
async def lifespan(_app):
    """Every 30 s: drop Whisper from the GPU once it has been unused for IDLE_UNLOAD_S."""
    import transcript

    async def loop():
        while True:
            await asyncio.sleep(30)
            transcript.release_whisper_if_idle(IDLE_UNLOAD_S)

    sweeper = asyncio.create_task(loop())
    yield
    sweeper.cancel()


app = FastAPI(title="Linvo", lifespan=lifespan)

# Only the extension may call us. The custom header forces a CORS preflight, so ordinary web pages
# cannot trigger paid translation jobs on this local server.
app.add_middleware(
    CORSMiddleware,
    allow_origin_regex=r"chrome-extension://.*",
    allow_methods=["*"],
    allow_headers=["*"],
)


def require_ext_header(x_linvo: str | None = Header(default=None)):
    if x_linvo != "1":
        raise HTTPException(403, "missing X-Linvo header")


# ---------------------------------------------------------------- jobs

class StartBody(BaseModel):
    # source: {"type": "youtube", "id"} | {"type": "url", "url"} | {"type": "cues", "id", "fragments"}
    source: dict = Field(default_factory=dict)
    target: str = "tr"
    title: str = ""
    model: str = translator.DEFAULT_MODEL
    term_mode: str = "hybrid"
    glossary: dict[str, str] = Field(default_factory=dict)
    t: float = 0.0
    whisper: bool = False
    refine: bool = True  # local: improve the instant draft with the LLM in the background


class Job:
    def __init__(self, vid: str, key: str, body: StartBody):
        self.vid, self.key, self.body = vid, key, body
        self.status = "starting"  # starting|transcript|translating|done|error
        self.message = ""
        self.version = 0
        self.fragments: list[dict] = []
        self.lang = ""
        self.source = ""
        self.chunks: list[tuple[int, int]] = []
        self.chunk_sentences: dict[int, list[dict]] = {}
        self.sentences: list[dict] = []
        self.terms: list[dict] = []
        self.domain = ""
        self.summary: dict | None = None
        self.errors: list[str] = []
        self.task: asyncio.Task | None = None
        self.playhead = body.t  # updated by polling; the LLM refines the chunk being watched first
        self.refined: set[int] = set()

    def bump(self, message: str | None = None):
        if message is not None:
            self.message = message
        self.version += 1

    def snapshot(self) -> dict:
        return {
            "status": self.status,
            "message": self.message,
            "version": self.version,
            "progress": {"done": len(self.refined) if self.refined or self.status == "translating"
                         else len(self.chunk_sentences), "total": len(self.chunks)},
            "lang": self.lang,
            "source": self.source,
            "sentences": self.sentences,
            "terms": self.terms,
            "domain": self.domain,
            "summary": self.summary,
            "errors": self.errors[-5:],
        }


JOBS: dict[str, Job] = {}


def source_id(b: StartBody) -> str:
    src = b.source
    if src.get("type") == "youtube":
        return src["id"]
    if src.get("type") == "cues":
        return "cues-" + hashlib.sha1(json.dumps(src.get("fragments", [])[:50]).encode()).hexdigest()[:12]
    return "url-" + hashlib.sha1(src.get("url", "").encode()).hexdigest()[:12]


def job_key(vid: str, b: StartBody) -> str:
    raw = json.dumps([vid, b.target, b.model, b.term_mode, sorted(b.glossary.items()), b.whisper, b.refine, "v3"],
                     ensure_ascii=False)
    return vid + "-" + hashlib.sha1(raw.encode()).hexdigest()[:12]


def make_chunks(frags: list[dict], target: int = 60, hard_max: int = 85) -> list[tuple[int, int]]:
    """Split fragments into chunks, preferring to cut after sentence punctuation or a pause."""
    chunks, i, n = [], 0, len(frags)
    while i < n:
        end = min(i + target, n) - 1
        if end < n - 1:
            best = None
            for j in range(end, min(i + hard_max, n) - 1):
                cur, nxt = frags[j], frags[j + 1]
                gap = nxt["start"] - (cur["start"] + cur["dur"])
                if cur["text"].rstrip().endswith((".", "?", "!")) or gap > 0.8:
                    best = j
                    break
            end = best if best is not None else min(i + hard_max, n) - 1
        if n - 1 - end < 15:  # do not leave a tiny tail chunk
            end = n - 1
        chunks.append((i, end))
        i = end + 1
    return chunks


def rebuild_sentences(job: Job):
    frags = job.fragments
    all_s = []
    for idx in sorted(job.chunk_sentences):
        for s in job.chunk_sentences[idx]:
            if "start" in s:  # local pipeline: already timed
                all_s.append({"start": s["start"], "end": s["end"], "src": s["src"], "tr": s["tr"],
                              **({"draft": True} if s.get("draft") else {})})
                continue
            a, b = frags[s["from"]], frags[s["to"]]
            all_s.append({"start": a["start"], "end": b["start"] + b["dur"], "src": s["src"], "tr": s["tr"]})
    all_s.sort(key=lambda s: s["start"])
    for k in range(len(all_s) - 1):
        nxt = all_s[k + 1]["start"]
        if all_s[k]["end"] > nxt:
            all_s[k]["end"] = max(nxt, all_s[k]["start"] + 0.5)
    job.sentences = all_s


async def run_job(job: Job):
    b = job.body
    translator.TARGET.set(b.target)  # child tasks inherit this context
    try:
        job.status = "transcript"
        job.bump("Altyazı alınıyor")
        loop = asyncio.get_running_loop()

        def progress(msg):
            loop.call_soon_threadsafe(job.bump, msg)

        src = b.source
        if src.get("type") == "url":
            data = await asyncio.to_thread(get_fragments_url, src["url"], CACHE, progress, b.whisper)
        elif src.get("type") == "cues" and not b.whisper:
            frags = [{"start": float(f["start"]), "dur": max(0.2, float(f["dur"])), "text": str(f["text"])}
                     for f in src.get("fragments", []) if str(f.get("text", "")).strip()]
            data = {"fragments": frags, "lang": src.get("lang", ""), "source": "page", "words": []}
        elif src.get("type") == "cues":  # Whisper re-run of a page video: transcribe from the page URL
            data = await asyncio.to_thread(get_fragments_url, src.get("url", ""), CACHE, progress, True)
        else:
            data = await asyncio.to_thread(get_fragments, job.vid, CACHE, progress, b.whisper)
        job.fragments, job.lang, job.source = data["fragments"], data["lang"], data["source"]
        frags = job.fragments

        if job.lang and job.lang.lower().split("-")[0] == b.target.lower().split("-")[0]:
            job.chunks = [(0, len(frags) - 1)]
            job.chunk_sentences[0] = [
                {"from": i, "to": i, "src": f["text"], "tr": f["text"]} for i, f in enumerate(frags)
            ]
            rebuild_sentences(job)
            job.status = "done"
            job.bump("Video zaten hedef dilde")
            return

        local = translator.is_local(b.model)
        if local:
            # Local: code segments sentences (exact per-word times when available), an instant Google
            # draft covers the whole video in seconds, then the LLM refines 20-line chunks.
            segs = translator.segment_heuristic(frags, word_times=data.get("words"))
            job.chunks = [(i, min(i + 19, len(segs) - 1)) for i in range(0, len(segs), 20)]
            job.bump("Anında çeviri hazırlanıyor")
            try:
                draft = await asyncio.to_thread(translator.google_draft, [x["src"] for x in segs], b.target)
            except Exception as e:  # noqa: BLE001 - offline: LLM only
                draft = []
                job.errors.append(f"Taslak çeviri: {e}")
            if draft and sum(1 for d in draft if d) > len(segs) * 0.8:
                for k, (a, z) in enumerate(job.chunks):
                    job.chunk_sentences[k] = [{**x, "tr": d or x["src"], "draft": True}
                                              for x, d in zip(segs[a:z + 1], draft[a:z + 1])]
                rebuild_sentences(job)
                if not b.refine:
                    job.status = "done"
                    job.bump("Tamamlandı (hızlı çeviri)")
                    _save(job)
                    return
            job.status = "translating"
            job.bump("Yapay zeka iyileştiriyor" if job.chunk_sentences else "Çevriliyor")
            await _run_local(job, segs)
            return
        segs = []
        job.chunks = make_chunks(frags)
        start_idx = next(
            (k for k, (a, z) in enumerate(job.chunks) if frags[z]["start"] + frags[z]["dur"] >= b.t), 0
        )
        order = list(range(start_idx, len(job.chunks))) + list(range(0, start_idx))
        job.status = "translating"
        job.bump(f"Çevriliyor (0/{len(job.chunks)})")

        sem = asyncio.Semaphore(1 if local else PARALLEL_CHUNKS)  # one GPU: run local chunks in order
        glossary_holder = {"g": dict(b.glossary)}

        async def do_chunk(idx: int):
            a, z = job.chunks[idx]
            if local:
                part = segs[a:z + 1]
                ctx = " ".join(x["src"] for x in segs[max(0, a - 3):a])
                async with sem:
                    trs = await translator.translate_sentences(
                        b.model, b.title, job.domain, b.term_mode, glossary_holder["g"],
                        [x["src"] for x in part], ctx,
                    )
                job.chunk_sentences[idx] = [{**x, "tr": t} for x, t in zip(part, trs)]
                rebuild_sentences(job)
                job.bump(f"Çevriliyor ({len(job.chunk_sentences)}/{len(job.chunks)})")
                return
            ctx = " ".join(f["text"] for f in frags[max(0, a - 12):a])
            async with sem:
                for attempt in range(2):
                    try:
                        sents = await translator.translate_chunk(
                            b.model, b.title, job.domain, b.term_mode, glossary_holder["g"],
                            frags[a:z + 1], a, ctx,
                        )
                        break
                    except translator.TranslationError as e:
                        if attempt == 1 or "anahtar" in str(e) or "kapalı" in str(e):
                            raise
                    except Exception as e:  # noqa: BLE001 - JSON or network glitch: retry once
                        if attempt == 1:
                            raise translator.TranslationError(str(e)) from e
            job.chunk_sentences[idx] = sents
            rebuild_sentences(job)
            job.bump(f"Çevriliyor ({len(job.chunk_sentences)}/{len(job.chunks)})")

        async def safe_chunk(idx: int):
            try:
                await do_chunk(idx)
            except Exception as e:  # noqa: BLE001
                a, z = job.chunks[idx]
                job.errors.append(f"Bölüm {idx + 1}: {e}")
                if local:
                    job.chunk_sentences[idx] = [{**x, "tr": "⚠ " + x["src"]} for x in segs[a:z + 1]]
                else:
                    job.chunk_sentences[idx] = [
                        {"from": i, "to": i, "src": frags[i]["text"], "tr": "⚠ " + frags[i]["text"]}
                        for i in range(a, z + 1)
                    ]
                rebuild_sentences(job)
                job.bump()
                if "anahtar" in str(e) or "kapalı" in str(e):
                    raise

        # First chunk (where the user is watching) starts right away; term pass runs in parallel.
        first = asyncio.create_task(safe_chunk(order[0]))

        async def term_pass():
            try:
                res = await translator.extract_terms(b.model, b.title, frags, b.glossary)
                job.terms = res.get("terms", [])
                job.domain = res.get("domain", "")
                g = {t["en"]: t["tr"] for t in job.terms if t.get("en") and t.get("tr")}
                g.update(b.glossary)  # user glossary wins
                glossary_holder["g"] = g
                job.bump()
            except Exception as e:  # noqa: BLE001 - terms are a nice-to-have
                job.errors.append(f"Terim çıkarma: {e}")

        terms = asyncio.create_task(term_pass())
        await asyncio.gather(first, terms)
        await asyncio.gather(*(safe_chunk(i) for i in order[1:]))

        job.status = "done"
        job.bump("Tamamlandı" + (f" ({len(job.errors)} hata)" if job.errors else ""))
        if not job.errors:
            _save(job)
    except Exception as e:  # noqa: BLE001
        job.status = "error"
        job.bump(str(e))


def _save(job: Job):
    (CACHE / "translations" / f"{job.key}.json").write_text(
        json.dumps({"fragments_source": job.source, "lang": job.lang, "sentences": job.sentences,
                    "terms": job.terms, "domain": job.domain}, ensure_ascii=False),
        encoding="utf-8",
    )


async def _run_local(job: Job, segs: list[dict]):
    """One GPU, one worker: always refine the untranslated chunk closest ahead of the playhead,
    so seeking re-prioritises work. The term pass runs after the first chunk."""
    b = job.body
    glossary = dict(b.glossary)
    pending = set(range(len(job.chunks)))

    def next_chunk() -> int:
        ahead = [k for k in pending if segs[job.chunks[k][1]]["end"] >= job.playhead - 2]
        return min(ahead) if ahead else min(pending)

    async def refine(k: int):
        a, z = job.chunks[k]
        part = segs[a:z + 1]
        ctx = " ".join(x["src"] for x in segs[max(0, a - 3):a])
        try:
            trs = await translator.translate_sentences(
                b.model, b.title, job.domain, b.term_mode, glossary, [x["src"] for x in part], ctx)
            job.chunk_sentences[k] = [{**x, "tr": t} for x, t in zip(part, trs)]
        except Exception as e:  # noqa: BLE001
            job.errors.append(f"Bölüm {k + 1}: {e}")
            if k not in job.chunk_sentences:
                job.chunk_sentences[k] = [{**x, "tr": "⚠ " + x["src"]} for x in part]
            if "kapalı" in str(e):
                raise
        job.refined.add(k)
        pending.discard(k)
        rebuild_sentences(job)
        job.bump(f"Yapay zeka iyileştiriyor ({len(job.refined)}/{len(job.chunks)})")

    await refine(next_chunk())
    try:
        res = await translator.extract_terms(b.model, b.title, job.fragments, b.glossary)
        job.terms, job.domain = res.get("terms", []), res.get("domain", "")
        glossary = {t["en"]: t["tr"] for t in job.terms if t.get("en") and t.get("tr")}
        glossary.update(b.glossary)  # user glossary wins
        job.bump()
    except Exception as e:  # noqa: BLE001 - terms are a nice-to-have
        if "kapalı" in str(e):
            raise
        job.errors.append(f"Terim çıkarma: {e}")
    while pending:
        await refine(next_chunk())
    job.status = "done"
    job.bump("Tamamlandı" + (f" ({len(job.errors)} hata)" if job.errors else ""))
    if not any(e.startswith("Bölüm") for e in job.errors):
        _save(job)


def load_cached(vid: str, key: str, body: StartBody) -> Job | None:
    f = CACHE / "translations" / f"{key}.json"
    if not f.exists():
        return None
    d = json.loads(f.read_text(encoding="utf-8"))
    job = Job(vid, key, body)
    job.sentences, job.terms, job.domain = d["sentences"], d["terms"], d["domain"]
    job.lang, job.source = d["lang"], d.get("fragments_source", "")
    job.status = "done"
    job.chunks = [(0, 0)]
    job.chunk_sentences = {0: []}
    job.bump("Önbellekten yüklendi")
    return job


@app.post("/video/{vid}/start", dependencies=[Depends(require_ext_header)])
async def start_youtube(vid: str, body: StartBody):
    body.source = {"type": "youtube", "id": vid}
    return await start(body)


@app.post("/start", dependencies=[Depends(require_ext_header)])
async def start(body: StartBody):
    if body.source.get("type") not in ("youtube", "url", "cues"):
        raise HTTPException(400, "source.type must be youtube, url or cues")
    if body.target not in translator.LANGUAGES:
        raise HTTPException(400, f"Desteklenmeyen dil: {body.target}")
    vid = source_id(body)
    key = job_key(vid, body)
    job = JOBS.get(key)
    if job and job.status != "error":
        return {"key": key, **job.snapshot()}
    job = load_cached(vid, key, body)
    if job is None:
        if not translator.is_local(body.model) and not os.environ.get("ANTHROPIC_API_KEY"):
            raise HTTPException(400, "API anahtarı ayarlı değil. Eklenti simgesine tıklayıp anahtarı gir.")
        job = Job(vid, key, body)
        job.task = asyncio.create_task(run_job(job))
    JOBS[key] = job
    return {"key": key, **job.snapshot()}


@app.get("/job/{key}", dependencies=[Depends(require_ext_header)])
async def job_state(key: str, v: int = -1, t: float = -1):
    job = JOBS.get(key)
    if not job:
        raise HTTPException(404, "job not found")
    if t >= 0:
        job.playhead = t
    if v == job.version:
        return {"unchanged": True, "version": job.version}
    return job.snapshot()


@app.post("/job/{key}/summary", dependencies=[Depends(require_ext_header)])
async def summary(key: str):
    job = JOBS.get(key)
    if not job:
        raise HTTPException(404, "job not found")
    if job.summary is None:
        if job.sentences:
            timed = "\n".join(f"[{int(s['start'])}] {s['src']}" for s in job.sentences)
        elif job.fragments:
            timed = "\n".join(f"[{int(f['start'])}] {f['text']}" for f in job.fragments)
        else:
            raise HTTPException(409, "Önce altyazı yüklenmeli")
        translator.TARGET.set(job.body.target)
        try:
            job.summary = await translator.summarize(job.body.model, job.body.title, timed)
        except translator.TranslationError as e:
            raise HTTPException(502, str(e)) from e
        job.bump()
    return job.summary


def _fmt_srt_time(t: float) -> str:
    ms = int(round(t * 1000))
    h, ms = divmod(ms, 3_600_000)
    m, ms = divmod(ms, 60_000)
    s, ms = divmod(ms, 1000)
    return f"{h:02}:{m:02}:{s:02},{ms:03}"


@app.get("/job/{key}/srt", dependencies=[Depends(require_ext_header)])
async def srt(key: str, mode: str = "tr"):
    job = JOBS.get(key)
    if not job:
        raise HTTPException(404, "job not found")
    out = []
    for i, s in enumerate(job.sentences, 1):
        text = s["tr"] if mode == "tr" else f"{s['tr']}\n{s['src']}"
        out.append(f"{i}\n{_fmt_srt_time(s['start'])} --> {_fmt_srt_time(s['end'])}\n{text}\n")
    return PlainTextResponse("\n".join(out), media_type="application/x-subrip")


class ExplainBody(BaseModel):
    target: str = "tr"
    term: str
    context: str = ""
    title: str = ""
    model: str = translator.DEFAULT_MODEL


EXPLAIN_CACHE: OrderedDict[str, str] = OrderedDict()


@app.post("/explain", dependencies=[Depends(require_ext_header)])
async def explain(body: ExplainBody):
    k = f"{body.target}|{body.model}|{body.term.lower()}|{body.context}"
    if k not in EXPLAIN_CACHE:
        translator.TARGET.set(body.target)
        try:
            EXPLAIN_CACHE[k] = await translator.explain_term(body.model, body.term, body.context, body.title)
        except translator.TranslationError as e:
            raise HTTPException(502, str(e)) from e
        if len(EXPLAIN_CACHE) > 500:
            EXPLAIN_CACHE.popitem(last=False)
    return {"text": EXPLAIN_CACHE[k]}


# ---------------------------------------------------------------- articles (web pages)

ARTICLE_DIR = CACHE / "article"
ARTICLE_DIR.mkdir(parents=True, exist_ok=True)
ARTICLE_SEEN: OrderedDict[str, list[str]] = OrderedDict()  # url -> terms already glossed on that page
_article_gate = {"local": asyncio.Semaphore(1), "cloud": asyncio.Semaphore(4)}
ARTICLE_RETRIES = 3  # blocks per request re-asked one by one when the batch answer lost them


class ArticleBody(BaseModel):
    url: str = ""
    title: str = ""
    target: str = "tr"
    model: str = "ollama:gemma3:4b"
    term_mode: str = "hybrid"
    glossary: dict[str, str] = Field(default_factory=dict)
    blocks: list[str] = Field(default_factory=list, max_length=60)
    context: str = ""


class DraftBody(BaseModel):
    target: str = "tr"
    blocks: list[str] = Field(default_factory=list, max_length=400)


def _article_file(body: ArticleBody, text: str) -> Path:
    k = f"{translator.ARTICLE_PROMPT_VERSION}|{body.model}|{body.target}|{body.term_mode}|{json.dumps(body.glossary, sort_keys=True)}|{text}"
    return ARTICLE_DIR / (hashlib.sha1(k.encode()).hexdigest() + ".txt")


@app.post("/article/translate", dependencies=[Depends(require_ext_header)])
async def article_translate(body: ArticleBody):
    """Translate a batch of page blocks with the LLM; finished blocks are cached on disk."""
    if body.target not in translator.LANGUAGES:
        raise HTTPException(400, f"Desteklenmeyen dil: {body.target}")
    local = translator.is_local(body.model)
    if not local and not os.environ.get("ANTHROPIC_API_KEY"):
        raise HTTPException(400, "API anahtarı ayarlı değil. Eklenti simgesine tıklayıp anahtarı gir.")
    out = [""] * len(body.blocks)
    todo = []
    for i, text in enumerate(body.blocks):
        f = _article_file(body, text)
        if f.exists():
            out[i] = f.read_text(encoding="utf-8")
        elif text.strip():
            todo.append(i)
    if not todo:
        return {"tr": out}
    translator.TARGET.set(body.target)
    seen = ARTICLE_SEEN.setdefault(body.url, [])
    ARTICLE_SEEN.move_to_end(body.url)
    if len(ARTICLE_SEEN) > 200:
        ARTICLE_SEEN.popitem(last=False)
    async with _article_gate["local" if local else "cloud"]:
        try:
            res = await translator.translate_article(body.model, body.title, body.term_mode, body.glossary,
                                                     [body.blocks[i] for i in todo], body.context, seen)
            retries = 0
            for k, i in enumerate(todo):
                src = body.blocks[i]
                bad = not res[k] or not translator.markers_ok(src, res[k]) or translator.untranslated(src, res[k])
                if bad and retries < ARTICLE_RETRIES:
                    retries += 1
                    prev = body.blocks[i - 1] if i else body.context
                    one = await translator.translate_article(body.model, body.title, body.term_mode,
                                                             body.glossary, [src], prev[-400:], seen)
                    if one[0] and (not res[k] or (translator.markers_ok(src, one[0])
                                                  and not translator.untranslated(src, one[0]))):
                        res[k] = one[0]
        except translator.TranslationError as e:
            raise HTTPException(502, str(e)) from e
    for k, i in enumerate(todo):
        out[i] = res[k]
        if res[k] and translator.markers_ok(body.blocks[i], res[k]) and not translator.untranslated(body.blocks[i], res[k]):
            _article_file(body, body.blocks[i]).write_text(res[k], encoding="utf-8")
    for term in translator.introduced_terms(res):
        if term not in seen:
            seen.append(term)
    return {"tr": out}


class SummaryBody(BaseModel):
    title: str = ""
    target: str = "tr"
    model: str = "ollama:gemma3:4b"
    text: str = Field("", max_length=400_000)


ARTICLE_SUMMARIES: OrderedDict[str, str] = OrderedDict()


@app.post("/article/summary", dependencies=[Depends(require_ext_header)])
async def article_summary(body: SummaryBody):
    """A short reading guide for the whole article (problem, method, results, key terms)."""
    if not translator.is_local(body.model) and not os.environ.get("ANTHROPIC_API_KEY"):
        raise HTTPException(400, "API anahtarı ayarlı değil. Eklenti simgesine tıklayıp anahtarı gir.")
    k = hashlib.sha1(f"{body.model}|{body.target}|{body.text}".encode()).hexdigest()
    if k not in ARTICLE_SUMMARIES:
        translator.TARGET.set(body.target)
        async with _article_gate["local" if translator.is_local(body.model) else "cloud"]:
            try:
                ARTICLE_SUMMARIES[k] = await translator.summarize_article(body.model, body.title, body.text)
            except translator.TranslationError as e:
                raise HTTPException(502, str(e)) from e
        if len(ARTICLE_SUMMARIES) > 100:
            ARTICLE_SUMMARIES.popitem(last=False)
    return {"text": ARTICLE_SUMMARIES[k]}


@app.post("/article/draft", dependencies=[Depends(require_ext_header)])
async def article_draft(body: DraftBody):
    """Instant machine draft (Google) shown until the LLM translation of a block arrives."""
    if body.target not in translator.LANGUAGES:
        raise HTTPException(400, f"Desteklenmeyen dil: {body.target}")
    return {"tr": await asyncio.to_thread(translator.google_draft, body.blocks, body.target)}


# ---------------------------------------------------------------- PDF (article mode reader)

PDF_DIR = CACHE / "pdf"
PDF_DIR.mkdir(parents=True, exist_ok=True)
PDF_MAX_BYTES = 80 * 1024 * 1024


class PdfBody(BaseModel):
    url: str


def _pdf_bytes(url: str) -> tuple[bytes, str]:
    """The PDF behind a tab's address: downloaded for http(s), read from disk for file:// (.pdf only)."""
    parsed = urllib.parse.urlparse(url)
    if parsed.scheme == "file":
        path = Path(urllib.request.url2pathname(parsed.path))
        if path.suffix.lower() != ".pdf" or not path.is_file():
            raise HTTPException(400, "Yalnızca .pdf dosyaları açılabilir.")
        return path.read_bytes(), f"{path}|{path.stat().st_mtime}"
    if parsed.scheme not in ("http", "https"):
        raise HTTPException(400, "Bu adres bir PDF değil.")
    req = urllib.request.Request(url, headers={"User-Agent": "Mozilla/5.0", "Accept": "application/pdf,*/*"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            data = r.read(PDF_MAX_BYTES + 1)
    except urllib.error.HTTPError as e:
        raise HTTPException(502, f"PDF indirilemedi (HTTP {e.code}). Site giriş istiyor olabilir.") from e
    except urllib.error.URLError as e:
        raise HTTPException(502, f"PDF indirilemedi: {e.reason}") from e
    if len(data) > PDF_MAX_BYTES:
        raise HTTPException(413, "PDF 80 MB'tan büyük.")
    return data, url


@app.post("/pdf", dependencies=[Depends(require_ext_header)])
async def pdf_open(body: PdfBody):
    """Paragraphs and headings of a PDF, for the extension's reader page."""
    data, key = await asyncio.to_thread(_pdf_bytes, body.url)
    if not data.lstrip()[:5].startswith(b"%PDF"):
        raise HTTPException(415, "Bu adres bir PDF döndürmedi. Normal bir sayfaysa sayfayı yenileyip tekrar dene; PDF ise site giriş istiyor olabilir.")
    f = PDF_DIR / (hashlib.sha1((key + "|" + hashlib.sha1(data).hexdigest()).encode()).hexdigest() + ".json")
    if f.exists():
        return json.loads(f.read_text(encoding="utf-8"))
    import pdf_text

    try:
        doc = await asyncio.to_thread(pdf_text.extract, data)
    except Exception as e:  # noqa: BLE001 - damaged or encrypted files
        raise HTTPException(422, f"PDF okunamadı: {e}") from e
    if not doc["blocks"]:
        raise HTTPException(422, "Bu PDF'te metin yok (taranmış görüntü olabilir).")
    f.write_text(json.dumps(doc, ensure_ascii=False), encoding="utf-8")
    return doc


# ---------------------------------------------------------------- TTS

TTS_DIR = CACHE / "tts"
TTS_DIR.mkdir(parents=True, exist_ok=True)
EDGE_BYTES_PER_SEC = 48000 / 8  # edge-tts streams 24 kHz 48 kbit/s mono MP3 (constant bitrate)


async def _synth(text: str, voice: str, rate: int) -> bytes:
    f = TTS_DIR / (hashlib.sha1(f"{voice}|{rate}|{text}".encode()).hexdigest() + ".mp3")
    if f.exists():
        return f.read_bytes()
    buf = bytearray()
    for attempt in range(2):
        try:
            buf.clear()
            async for chunk in edge_tts.Communicate(text, voice, rate=f"{rate:+d}%").stream():
                if chunk["type"] == "audio":
                    buf.extend(chunk["data"])
            break
        except Exception as e:  # noqa: BLE001
            if attempt == 1:
                raise HTTPException(502, f"TTS hatası: {e}") from e
    f.write_bytes(buf)
    return bytes(buf)


VOICE_URL = os.environ.get("YTT_VOICE_URL", "http://127.0.0.1:8766")
VOICE_REFS = CACHE / "voices"
VOICE_REFS.mkdir(parents=True, exist_ok=True)
REF_LOCKS: dict[str, asyncio.Lock] = {}


def _voice_server_up() -> bool:
    try:
        with urllib.request.urlopen(VOICE_URL + "/health", timeout=1.5) as r:
            return r.status == 200
    except Exception:  # noqa: BLE001
        return False


def _make_ref_clip(job: Job) -> Path:
    """~10 s of the original speaker, cut from the video's audio, used as the voice-cloning reference."""
    import shutil

    import yt_dlp

    out = VOICE_REFS / f"{job.vid}.wav"
    if out.exists():
        return out
    if not shutil.which("ffmpeg"):
        raise RuntimeError("Ses klonlama için ffmpeg gerekli")
    src = job.body.source
    url = src.get("url") or f"https://www.youtube.com/watch?v={job.vid}"
    # Pick a stretch of continuous speech after the intro.
    sents = job.sentences or []
    best = next((s for s in sents if s["start"] > 20 and 6 <= s["end"] - s["start"] <= 14), None)
    best = best or next((s for s in sents if s["end"] - s["start"] >= 4), sents[0] if sents else None)
    a = best["start"] if best else 30.0
    b = min(a + 10.0, best["end"] + 0.3) if best else a + 10.0
    tmpl = str(VOICE_REFS / f"{job.vid}.raw.%(ext)s")
    opts = {"quiet": True, "no_warnings": True, "format": "bestaudio/best", "outtmpl": tmpl,
            "download_ranges": yt_dlp.utils.download_range_func(None, [(a, b)]),
            "postprocessors": [{"key": "FFmpegExtractAudio", "preferredcodec": "wav"}]}
    with yt_dlp.YoutubeDL(opts) as ydl:
        ydl.extract_info(url, download=True)
    raw = VOICE_REFS / f"{job.vid}.raw.wav"
    import subprocess
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(raw), "-t", "10", "-ac", "1", "-ar", "24000", str(out)], check=True)
    raw.unlink(missing_ok=True)
    return out


CUSTOM_REF = VOICE_REFS / "custom.wav"  # the user's own recording or chosen file (voice.html)


class StaleLine(Exception):
    """The player has already moved past this line: making it would only delay the next ones."""


class _NearestFirst:
    """One GPU job at a time, the line closest to the playhead first.

    Voice cloning makes about one line per second or two. A plain FIFO keeps working through lines
    queued before a seek while the lines now on screen wait; this picks again every time the GPU
    frees up and drops lines the player has already passed."""

    def __init__(self):
        self.busy = False
        self.waiting: list[tuple[object, asyncio.Future]] = []

    async def run(self, rank, fn):
        """rank() -> float (lower goes first) or None when the line is stale."""
        fut = asyncio.get_running_loop().create_future()
        self.waiting.append((rank, fut))
        self._grant()
        try:
            await fut
        except asyncio.CancelledError:  # request dropped while waiting: never leave the GPU marked busy
            if fut.done() and not fut.cancelled() and fut.exception() is None:
                self.busy = False
                self._grant()
            raise
        try:
            return await fn()
        finally:
            self.busy = False
            self._grant()

    def _grant(self):
        while not self.busy and self.waiting:
            ranked = []
            for rank, fut in self.waiting:
                if fut.done():  # cancelled while waiting
                    continue
                r = rank()
                if r is None:
                    fut.set_exception(StaleLine())
                else:
                    ranked.append((r, rank, fut))
            if not ranked:
                self.waiting = []
                return
            ranked.sort(key=lambda x: x[0])
            _, _, fut = ranked[0]
            self.waiting = [(rk, f) for _, rk, f in ranked[1:]]
            self.busy = True
            fut.set_result(None)


CLONE_QUEUE = _NearestFirst()


def _line_rank(job: Job, text: str):
    """Seconds from the playhead to the line's start; None once the line is well behind it."""
    def rank():
        s = next((x for x in job.sentences or [] if x.get("tr") == text), None)
        if s is None:
            return 1e6  # a shortened line: no index, keep it at the back
        if s["end"] < job.playhead - 1.5:
            return None
        return max(-1.0, s["start"] - job.playhead)
    return rank


async def _clone_synth(job: Job, text: str, ref_kind: str = "speaker") -> bytes:
    """ref_kind "speaker": imitate the video's speaker; "custom": the user's chosen native voice."""
    if ref_kind == "custom" and CUSTOM_REF.exists():
        ref, cfg, tag = CUSTOM_REF, 0.5, f"custom{int(CUSTOM_REF.stat().st_mtime)}"
    else:
        lock = REF_LOCKS.setdefault(job.vid, asyncio.Lock())
        async with lock:  # one download per video even when several lines are requested at once
            ref = await asyncio.to_thread(_make_ref_clip, job)
        cfg, tag = 0.3, job.vid
    f = TTS_DIR / ("clone-" + hashlib.sha1(f"{tag}|{job.body.target}|{text}".encode()).hexdigest() + ".wav")
    if f.exists():
        return f.read_bytes()

    def call():
        body = json.dumps({"text": text, "lang": job.body.target, "ref": str(ref), "cfg": cfg}).encode()
        req = urllib.request.Request(VOICE_URL + "/synth", data=body, headers={"Content-Type": "application/json"})
        with urllib.request.urlopen(req, timeout=120) as r:
            return r.read()

    async def make():
        if f.exists():  # made while this request waited
            return f.read_bytes()
        audio = await asyncio.to_thread(call)
        f.write_bytes(audio)
        return audio

    return await CLONE_QUEUE.run(_line_rank(job, text), make)


@app.get("/voice/ref", dependencies=[Depends(require_ext_header)])
async def voice_ref_info():
    if not CUSTOM_REF.exists():
        return {"exists": False}
    return {"exists": True, "seconds": round(_wav_seconds_any(CUSTOM_REF), 1)}


@app.get("/voice/ref/audio", dependencies=[Depends(require_ext_header)])
async def voice_ref_audio():
    if not CUSTOM_REF.exists():
        raise HTTPException(404, "no custom voice")
    return Response(CUSTOM_REF.read_bytes(), media_type="audio/wav")


@app.post("/voice/ref", dependencies=[Depends(require_ext_header)])
async def voice_ref_upload(request: Request):
    """Save the user's voice sample (any audio format) as the custom cloning reference: silence
    trimmed, best 10 s kept, 24 kHz mono."""
    import shutil
    import subprocess
    import tempfile

    data = await request.body()
    if not data or len(data) > 25_000_000:
        raise HTTPException(400, "Ses dosyası boş ya da 25 MB'tan büyük")
    if not shutil.which("ffmpeg"):
        raise HTTPException(500, "ffmpeg gerekli")
    with tempfile.TemporaryDirectory() as tmp:
        src = Path(tmp) / "in"
        src.write_bytes(data)
        out = Path(tmp) / "out.wav"
        p = await asyncio.to_thread(subprocess.run, ["ffmpeg", "-v", "error", "-y", "-i", str(src), "-af",
                            "silenceremove=start_periods=1:start_threshold=-45dB:stop_periods=-1:stop_duration=0.4:stop_threshold=-45dB:stop_silence=0.2,"
                            "loudnorm=I=-20:TP=-2", "-t", "12", "-ac", "1", "-ar", "24000", str(out)],
                           capture_output=True)
        if p.returncode != 0 or not out.exists():
            raise HTTPException(400, "Ses dosyası okunamadı: " + p.stderr.decode("utf-8", "replace")[-200:])
        secs = _wav_seconds_any(out)
        if secs < 4:
            raise HTTPException(400, f"Konuşma çok kısa ({secs:.1f} sn). En az 5-10 sn konuş.")
        shutil.copyfile(out, CUSTOM_REF)
    return {"ok": True, "seconds": round(secs, 1)}


def _wav_seconds_any(path: Path) -> float:
    import wave

    with wave.open(str(path)) as w:
        return w.getnframes() / w.getframerate()


# Speed limits for fitting a line into its slot. Past about 1.15x speech sounds rushed, so a line
# that is still too long is shortened by the model (or allowed to spill into the next pause).
CLONE_MAX_TEMPO = 1.12  # atempo on cloned speech; the client may add up to CLIENT_MAX_FIT more
EDGE_MAX_RATE = 18  # Edge rate in percent over normal speech when fitting (the base rate may be higher)
CONDENSE_AT = 1.08  # a fitted line still this much longer than its slot gets a shorter version


def _fit_clone(audio: bytes, slot: float) -> bytes:
    """Make a cloned line fit its time slot without changing pitch.

    Chatterbox pads lines with silence and pauses between clauses, and Turkish/German renderings
    often run 30-70 % longer than the English original. First cut the padding and shorten inner
    pauses to 0.12 s (costs nothing in naturalness), then speed up with ffmpeg atempo if still long.
    Returns 16-bit PCM WAV."""
    import subprocess

    trim = ("silenceremove=start_periods=1:start_threshold=-42dB:"
            "stop_periods=-1:stop_duration=0.25:stop_threshold=-42dB:stop_silence=0.12")

    def run(filters: str) -> bytes:
        p = subprocess.run(["ffmpeg", "-v", "error", "-f", "wav", "-i", "pipe:0", "-af", filters,
                            "-ac", "1", "-ar", "24000", "-c:a", "pcm_s16le", "-f", "wav", "pipe:1"],
                           input=audio, capture_output=True, check=True)
        return p.stdout

    out = run(trim)
    dur = _wav_seconds(out)  # piped WAV headers carry no length, so count PCM bytes
    if slot > 0.3 and dur > slot * 1.02:
        tempo = min(CLONE_MAX_TEMPO, dur / slot)
        out = run(f"{trim},atempo={tempo:.3f}")
    return out


@app.get("/voice/status", dependencies=[Depends(require_ext_header)])
async def voice_status():
    up = await asyncio.to_thread(_voice_server_up)
    return {"clone": up}


CONDENSED: OrderedDict[str, str] = OrderedDict()
CONDENSING: dict[str, asyncio.Task] = {}
CLIENT_MAX_FIT = 1.06  # extra speed-up the client may apply on top (content.js dubTick)
_condense_gate = {"local": asyncio.Semaphore(1), "cloud": asyncio.Semaphore(3)}
LOOKAHEAD_LINES = 10  # lines after the one being dubbed whose length is checked ahead of time
EST_CHARS_PER_SEC = 13.0  # Turkish neural Edge voices at normal rate (measured 12-14)


def _condense_key(job: Job, text: str, model: str) -> str:
    return f"{job.body.target}|{model}|{text}"


def _start_condense(job: Job | None, text: str, ratio: float, model: str) -> asyncio.Task | None:
    """Start (or reuse) a background request for a shorter line. Never blocks the caller."""
    if not model or job is None:
        return None
    k = _condense_key(job, text, model)
    if k in CONDENSED:
        return None
    if k in CONDENSING:
        return CONDENSING[k]

    async def run():
        src = next((x["src"] for x in job.sentences or [] if x.get("tr") == text), "")
        translator.TARGET.set(job.body.target)
        try:
            async with _condense_gate["local" if translator.is_local(model) else "cloud"]:
                CONDENSED[k] = await translator.condense_for_dub(model, src, text, ratio)
        except Exception as e:  # noqa: BLE001 - keep the long line rather than fail the dub
            job.errors.append(f"Dublaj kısaltma: {e}")
            CONDENSED[k] = text
        finally:
            CONDENSING.pop(k, None)
        if len(CONDENSED) > 2000:
            CONDENSED.popitem(last=False)

    CONDENSING[k] = asyncio.create_task(run())
    return CONDENSING[k]


def _condensed_now(job: Job | None, text: str, model: str) -> str | None:
    if not model or job is None:
        return None
    short = CONDENSED.get(_condense_key(job, text, model))
    return short if short and short != text else None


async def _condensed(job: Job | None, text: str, ratio: float, model: str, wait: float) -> str | None:
    """A shorter line if one is ready within `wait` seconds; otherwise it keeps coming in the background."""
    if (short := _condensed_now(job, text, model)) or not (task := _start_condense(job, text, ratio, model)):
        return short
    try:
        await asyncio.wait_for(asyncio.shield(task), wait)
    except TimeoutError:
        return None
    return _condensed_now(job, text, model)


def _slot_of(sentences: list[dict], i: int) -> float:
    """Same rule as slotOf in content.js: until the next line starts, at most 1.2 s past this one's end."""
    s = sentences[i]
    nxt = sentences[i + 1]["start"] if i + 1 < len(sentences) else s["end"] + 1.2
    return max(0.6, min(nxt, s["end"] + 1.2) - s["start"])


def _look_ahead(job: Job | None, text: str, model: str, rate: int) -> None:
    """Shorten the next lines that will clearly overrun, before the player reaches them."""
    if not model or job is None or not job.sentences:
        return
    sents = job.sentences
    i = next((k for k, x in enumerate(sents) if x.get("tr") == text), -1)
    if i < 0:
        return
    cps = EST_CHARS_PER_SEC * (1 + max(rate, EDGE_MAX_RATE) / 100)
    for k in range(i + 1, min(len(sents), i + 1 + LOOKAHEAD_LINES)):
        tr = (sents[k].get("tr") or "").lstrip("⚠ ").strip()
        ratio = len(tr) / cps / _slot_of(sents, k)
        if tr and ratio > 1.25:
            _start_condense(job, tr, ratio, model)


def _wav_seconds(audio: bytes) -> float:
    return (len(audio) - audio.find(b"data") - 8) / (24000 * 2)


def _wait_for(model: str) -> float:
    """How long a dub request may wait for a shorter line: a cold local model takes far longer."""
    return 0.8 if translator.is_local(model) else 2.5


@app.get("/dub", dependencies=[Depends(require_ext_header)])
async def dub(text: str, voice: str = "tr-TR-AhmetNeural", rate: int = 0, slot: float = 0,
              engine: str = "edge", key: str = "", model: str = "", xmodel: str = "", edge_voice: str = "",
              ref: str = "speaker", t: float = -1):
    """TTS for one subtitle, made to fit its time slot without sounding rushed.

    1. If a shorter version of the line is already known, speak that.
    2. Edge: re-synthesised a little faster inside the TTS engine (at most EDGE_MAX_RATE).
       Clone: padding and long pauses trimmed, then at most CLONE_MAX_TEMPO with atempo.
    3. Still too long: ask the model for a shorter line, waiting only briefly; otherwise it is
       made in the background for next time and the client lets this line spill into the pause.
    Upcoming long lines are shortened ahead of the playhead, so step 1 usually applies."""
    job = JOBS.get(key) if key else None
    if job and t >= 0:
        job.playhead = t  # the nearest-first clone queue and look-ahead follow the player
    if engine == "clone" and translator.is_local(model):
        model = ""  # a local LLM would have to share the 8 GB GPU with Chatterbox
    _look_ahead(job, text, model, rate)
    spoken = _condensed_now(job, text, model) or text
    if engine == "elevenlabs":
        lang = job.body.target if job else "tr"
        xm = xmodel if xmodel in ELEVEN_MODELS else "eleven_multilingual_v2"
        try:
            audio = await _fit_eleven_line(spoken, voice, xm, rate, slot, lang)
            over = len(audio) / ELEVEN_BYTES_PER_SEC / slot if slot > 0.3 else 1
            if over > CONDENSE_AT and spoken == text and (short := await _condensed(job, text, over, model, _wait_for(model))):
                audio = await _fit_eleven_line(short, voice, xm, rate, slot, lang)
            return Response(audio, media_type="audio/mpeg")
        except HTTPException as e:  # bad key / quota: keep dubbing with the free Edge voice
            if job:
                job.errors.append(str(e.detail))
            voice = edge_voice or "tr-TR-AhmetNeural"
    if engine == "clone":
        if job is None:
            raise HTTPException(404, "job not found")
        try:
            audio = await _fit_clone_line(job, spoken, slot, ref)
            over = _wav_seconds(audio) / slot if slot > 0.3 else 1
            if over > CONDENSE_AT and spoken == text and (short := await _condensed(job, text, over, model, _wait_for(model))):
                audio = await _fit_clone_line(job, short, slot, ref)
            return Response(audio, media_type="audio/wav")
        except StaleLine:
            raise HTTPException(410, "line already passed") from None
        except Exception as e:  # noqa: BLE001 - fall back to the neural Edge voice
            job.errors.append(f"Ses klonlama: {e}")
    audio = await _fit_edge_line(spoken, voice, rate, slot)
    over = len(audio) / EDGE_BYTES_PER_SEC / slot if slot > 0.3 else 1
    if over > CONDENSE_AT and spoken == text and (short := await _condensed(job, text, over, model, _wait_for(model))):
        audio = await _fit_edge_line(short, voice, rate, slot)
    return Response(audio, media_type="audio/mpeg")


_last_ollama_free = 0.0


def _free_ollama_vram() -> None:
    """Unload idle Ollama models so Chatterbox has the GPU to itself (at most every 20 s)."""
    global _last_ollama_free
    if time.time() - _last_ollama_free < 20:
        return
    _last_ollama_free = time.time()
    if any(j.status == "running" and translator.is_local(j.body.model) and j.body.refine for j in JOBS.values()):
        return  # a local refine pass is using the model right now
    try:
        with urllib.request.urlopen(translator.OLLAMA_URL + "/api/ps", timeout=2) as r:
            loaded = [m["name"] for m in json.load(r).get("models", [])]
        for name in loaded:
            body = json.dumps({"model": name, "keep_alive": 0}).encode()
            urllib.request.urlopen(urllib.request.Request(translator.OLLAMA_URL + "/api/generate", data=body,
                                                          headers={"Content-Type": "application/json"}), timeout=5).read()
    except Exception:  # noqa: BLE001 - Ollama not running: nothing to free
        pass


async def _fit_clone_line(job: Job, text: str, slot: float, ref: str = "speaker") -> bytes:
    await asyncio.to_thread(_free_ollama_vram)
    audio = await _clone_synth(job, text, ref)
    try:
        return await asyncio.to_thread(_fit_clone, audio, slot)
    except Exception as e:  # noqa: BLE001 - unfitted audio still plays, the client speeds it up
        job.errors.append(f"Ses sığdırma: {e}")
        return audio


def _edge_rate_guess(text: str, rate: int, slot: float) -> int:
    """The Edge rate a line will need, guessed from its length, so most lines are synthesised once.

    Errs towards the base rate (assumes brisk speech); a miss costs one re-take, as before."""
    if slot <= 0.3:
        return rate
    need = len(text) / (EST_CHARS_PER_SEC * 1.1) / slot  # speed factor relative to normal speech
    if need * 100 - 100 <= rate + 4:
        return rate
    return min(max(rate, EDGE_MAX_RATE), int(need * 100 - 100))


async def _fit_edge_line(text: str, voice: str, rate: int, slot: float) -> bytes:
    first = _edge_rate_guess(text, rate, slot)
    audio = await _synth(text, voice, first)
    dur = len(audio) / EDGE_BYTES_PER_SEC
    if first > rate:  # already sped up: re-take only if it still clearly overruns
        need = (1 + first / 100) * dur / slot
        fitted = min(max(rate, EDGE_MAX_RATE), int(need * 100 - 100) + 3)
        if dur > slot * 1.06 and fitted > first:
            audio = await _synth(text, voice, fitted)
        return audio
    if slot > 0.3 and dur > slot * 1.03:
        need = (1 + rate / 100) * dur / slot  # speed factor relative to normal speech
        fitted = min(max(rate, EDGE_MAX_RATE), int(need * 100 - 100) + 3)
        if fitted > rate:
            audio = await _synth(text, voice, fitted)
    return audio


# ---------------------------------------------------------------- ElevenLabs (optional, paid)

ELEVEN_API = "https://api.elevenlabs.io"
ELEVEN_BYTES_PER_SEC = 128000 / 8  # mp3_44100_128 is constant bitrate
ELEVEN_MODELS = {"eleven_multilingual_v2", "eleven_flash_v2_5"}  # both honour voice_settings.speed
ELEVEN_VOICES: list[dict] = []


def _eleven_error(code: int, body: str) -> HTTPException:
    if code == 401:
        return HTTPException(502, "ElevenLabs anahtarı geçersiz")
    if code in (402, 429) or "quota" in body.lower():
        return HTTPException(502, "ElevenLabs kotası doldu ya da hız sınırı aşıldı")
    return HTTPException(502, f"ElevenLabs hatası {code}: {body[:200]}")


def _eleven_get(path: str, key: str | None = None) -> dict:
    key = key or os.environ.get("ELEVENLABS_API_KEY", "")
    req = urllib.request.Request(ELEVEN_API + path, headers={"xi-api-key": key})
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            return json.load(r)
    except urllib.error.HTTPError as e:
        raise _eleven_error(e.code, e.read().decode("utf-8", "replace")) from e
    except urllib.error.URLError as e:
        raise HTTPException(502, f"ElevenLabs'a bağlanılamadı: {e.reason}") from e


def _eleven_post_audio(voice: str, text: str, model: str, speed: float, lang: str) -> bytes:
    body = {"text": text, "model_id": model,
            "voice_settings": {"stability": 0.5, "similarity_boost": 0.75, "style": 0.0,
                               "use_speaker_boost": True, "speed": round(speed, 2)}}
    if model == "eleven_flash_v2_5":
        body["language_code"] = lang.split("-")[0]  # Flash v2.5 accepts an explicit language
    req = urllib.request.Request(
        f"{ELEVEN_API}/v1/text-to-speech/{urllib.parse.quote(voice)}?output_format=mp3_44100_128",
        data=json.dumps(body).encode(), method="POST",
        headers={"xi-api-key": os.environ.get("ELEVENLABS_API_KEY", ""), "Content-Type": "application/json",
                 "Accept": "audio/mpeg"})
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.read()
    except urllib.error.HTTPError as e:
        raise _eleven_error(e.code, e.read().decode("utf-8", "replace")) from e
    except urllib.error.URLError as e:
        raise HTTPException(502, f"ElevenLabs'a bağlanılamadı: {e.reason}") from e


async def _eleven_synth(text: str, voice: str, model: str, speed: float, lang: str) -> bytes:
    """Disk-cached: the same line is never paid for twice."""
    f = TTS_DIR / ("eleven-" + hashlib.sha1(f"{voice}|{model}|{speed:.2f}|{lang}|{text}".encode()).hexdigest() + ".mp3")
    if f.exists():
        return f.read_bytes()
    audio = await asyncio.to_thread(_eleven_post_audio, voice, text, model, speed, lang)
    f.write_bytes(audio)
    return audio


async def _fit_eleven_line(text: str, voice: str, model: str, rate: int, slot: float, lang: str) -> bytes:
    """ElevenLabs speaks 0.7x-1.2x; one slightly faster re-take (at most 1.15x) when the line overruns."""
    speed = max(0.7, min(1.15, 1 + rate / 100))
    audio = await _eleven_synth(text, voice, model, speed, lang)
    dur = len(audio) / ELEVEN_BYTES_PER_SEC
    if slot > 0.3 and dur > slot * 1.03 and speed < 1.15:
        audio = await _eleven_synth(text, voice, model, min(1.15, speed * dur / slot + 0.02), lang)
    return audio


@app.get("/eleven/usage", dependencies=[Depends(require_ext_header)])
async def eleven_usage():
    """Credits used and left this billing period."""
    if not os.environ.get("ELEVENLABS_API_KEY"):
        raise HTTPException(400, "ElevenLabs anahtarı yok")
    sub = await asyncio.to_thread(_eleven_get, "/v1/user/subscription")
    used, limit = sub.get("character_count", 0), sub.get("character_limit", 0)
    return {"used": used, "limit": limit, "left": max(0, limit - used), "tier": sub.get("tier", ""),
            "reset": sub.get("next_character_count_reset_unix")}


@app.get("/voices/elevenlabs", dependencies=[Depends(require_ext_header)])
async def eleven_voices():
    """Voices in the user's ElevenLabs account (premade plus their own library voices)."""
    if not os.environ.get("ELEVENLABS_API_KEY"):
        raise HTTPException(400, "ElevenLabs anahtarı yok")
    if not ELEVEN_VOICES:
        data = await asyncio.to_thread(_eleven_get, "/v1/voices")
        for v in data.get("voices", []):
            labels = v.get("labels") or {}
            ELEVEN_VOICES.append({"id": v["voice_id"], "label": v.get("name", v["voice_id"]),
                                  "gender": (labels.get("gender") or "").capitalize(),
                                  "accent": labels.get("accent") or "", "category": v.get("category", "")})
        ELEVEN_VOICES.sort(key=lambda x: (x["category"] == "premade", x["label"]))
    return ELEVEN_VOICES


@app.get("/tts", dependencies=[Depends(require_ext_header)])
async def tts(text: str, voice: str = "tr-TR-AhmetNeural", rate: int = 0):
    return Response(await _synth(text, voice, rate), media_type="audio/mpeg")


# ---------------------------------------------------------------- config

class ConfigBody(BaseModel):
    api_key: str = ""
    eleven_key: str = ""


def _hint(key: str) -> str:
    return f"…{key[-4:]}" if key else ""


@app.get("/config", dependencies=[Depends(require_ext_header)])
async def get_config():
    key = os.environ.get("ANTHROPIC_API_KEY", "")
    ek = os.environ.get("ELEVENLABS_API_KEY", "")
    return {"has_key": bool(key), "key_hint": _hint(key), "default_model": translator.DEFAULT_MODEL,
            "has_eleven": bool(ek), "eleven_hint": _hint(ek)}


@app.post("/config", dependencies=[Depends(require_ext_header)])
async def set_config(body: ConfigBody):
    """Keys are written only to backend/.env on this computer."""
    ENV_FILE.touch(exist_ok=True)  # noqa: ASYNC240 - a one-off tiny file operation
    if body.api_key.strip():
        key = body.api_key.strip()
        if not key.startswith("sk-ant-"):
            raise HTTPException(400, "Anahtar 'sk-ant-' ile başlamalı")
        set_key(str(ENV_FILE), "ANTHROPIC_API_KEY", key)
        os.environ["ANTHROPIC_API_KEY"] = key
    if body.eleven_key.strip():
        key = body.eleven_key.strip()
        try:
            await asyncio.to_thread(_eleven_get, "/v1/voices", key)
        except HTTPException as e:
            raise HTTPException(400, f"ElevenLabs anahtarı doğrulanamadı: {e.detail}") from e
        set_key(str(ENV_FILE), "ELEVENLABS_API_KEY", key)
        os.environ["ELEVENLABS_API_KEY"] = key
        ELEVEN_VOICES.clear()
    return {"ok": True}


@app.get("/models", dependencies=[Depends(require_ext_header)])
async def models():
    """Local Ollama chat models (embedding models filtered out) plus the Claude models."""
    local, err = [], ""
    try:
        def fetch():
            with urllib.request.urlopen(translator.OLLAMA_URL + "/api/tags", timeout=3) as r:
                return json.load(r)
        tags = await asyncio.to_thread(fetch)
        for m in tags.get("models", []):
            fam = " ".join(m.get("details", {}).get("families") or []) + m["name"]
            if any(x in fam.lower() for x in ("bert", "bge", "embed", "nomic")):
                continue
            local.append({"id": "ollama:" + m["name"], "size_gb": round(m.get("size", 0) / 1e9, 1)})
    except Exception:  # noqa: BLE001
        err = "Ollama kapalı"
    return {"local": local, "ollama_error": err}


@app.get("/languages")
async def languages():
    return [{"code": c, "name": n, "native": nat} for c, (n, nat) in translator.LANGUAGES.items()]


VOICES_CACHE: list[dict] = []


@app.get("/voices", dependencies=[Depends(require_ext_header)])
async def voices(lang: str = "tr"):
    """Edge neural voices for a language, plus the multilingual voices that can read any language."""
    global VOICES_CACHE
    if not VOICES_CACHE:
        VOICES_CACHE = await edge_tts.list_voices()
    base = lang.split("-")[0].lower()
    if lang.startswith("zh"):
        prefixes = ("zh-CN",) if lang == "zh-CN" else ("zh-TW", "zh-HK")
    else:
        prefixes = (base + "-",)
    out = []
    for v in VOICES_CACHE:
        name = v["ShortName"]
        multi = "Multilingual" in name
        if name.startswith(prefixes) or (multi and not name.startswith(prefixes)):
            out.append({"id": name, "gender": v.get("Gender", ""), "multilingual": multi,
                        "label": name.split("-")[-1].replace("Neural", "").replace("Multilingual", " (çok dilli)")})
    out.sort(key=lambda x: (x["multilingual"], x["label"]))
    return out


# ---------------------------------------------------------------- live (tab audio)

@app.websocket("/live")
async def live(ws: WebSocket):
    """Live captions for a tab's audio. Browsers cannot set custom headers on a WebSocket, so the
    extension is recognised by its Origin, which web pages cannot forge."""
    if not (ws.headers.get("origin") or "").startswith("chrome-extension://"):
        await ws.close(code=4403)
        return
    await ws.accept()
    from live import LiveSession

    try:
        hello = await ws.receive_json()
    except Exception:  # noqa: BLE001
        await ws.close()
        return
    target = hello.get("target") if hello.get("target") in translator.LANGUAGES else "tr"
    session = LiveSession(target, ws.send_json)

    async def pump():
        while not session.closed:
            await asyncio.sleep(0.3)
            await session.step()

    await ws.send_json({"type": "status", "message": "ready"})
    task = asyncio.create_task(pump())
    try:
        while True:
            msg = await ws.receive()
            if msg["type"] == "websocket.disconnect":
                break
            if msg.get("bytes"):
                session.feed(msg["bytes"])
            elif msg.get("text"):
                cfg = json.loads(msg["text"])
                if cfg.get("target") in translator.LANGUAGES:
                    session.target = cfg["target"]
    except WebSocketDisconnect:
        pass
    finally:
        session.closed = True
        task.cancel()


@app.get("/health")
async def health():
    return {"ok": True, "time": time.time()}


if __name__ == "__main__":
    uvicorn.run(app, host="127.0.0.1", port=PORT, log_level="warning")
