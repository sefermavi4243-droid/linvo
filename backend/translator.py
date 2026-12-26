"""Claude-powered subtitle translation: term pass, smart segmentation, summary, term lookup."""
from __future__ import annotations

import asyncio
import contextvars
import json
import os
import re
import urllib.error
import urllib.parse
import urllib.request

import anthropic

DEFAULT_MODEL = "claude-opus-5-5"

# ---------------------------------------------------------------- target languages
# code -> (English name used in prompts, native name for the UI). Codes are Google Translate codes;
# Edge TTS voices are matched by locale prefix.
LANGUAGES: dict[str, tuple[str, str]] = {
    "tr": ("Turkish", "Türkçe"), "en": ("English", "English"), "de": ("German", "Deutsch"),
    "fr": ("French", "Français"), "es": ("Spanish", "Español"), "it": ("Italian", "Italiano"),
    "pt": ("Portuguese", "Português"), "nl": ("Dutch", "Nederlands"), "pl": ("Polish", "Polski"),
    "ru": ("Russian", "Русский"), "uk": ("Ukrainian", "Українська"), "ar": ("Arabic", "العربية"),
    "fa": ("Persian", "فارسی"), "he": ("Hebrew", "עברית"), "hi": ("Hindi", "हिन्दी"),
    "bn": ("Bengali", "বাংলা"), "ur": ("Urdu", "اردو"), "id": ("Indonesian", "Bahasa Indonesia"),
    "ms": ("Malay", "Bahasa Melayu"), "vi": ("Vietnamese", "Tiếng Việt"), "th": ("Thai", "ไทย"),
    "ja": ("Japanese", "日本語"), "ko": ("Korean", "한국어"), "zh-CN": ("Simplified Chinese", "简体中文"),
    "zh-TW": ("Traditional Chinese", "繁體中文"), "el": ("Greek", "Ελληνικά"), "cs": ("Czech", "Čeština"),
    "sk": ("Slovak", "Slovenčina"), "hu": ("Hungarian", "Magyar"), "ro": ("Romanian", "Română"),
    "bg": ("Bulgarian", "Български"), "sr": ("Serbian", "Српски"), "hr": ("Croatian", "Hrvatski"),
    "sv": ("Swedish", "Svenska"), "no": ("Norwegian", "Norsk"), "da": ("Danish", "Dansk"),
    "fi": ("Finnish", "Suomi"), "az": ("Azerbaijani", "Azərbaycanca"), "kk": ("Kazakh", "Қазақ"),
    "uz": ("Uzbek", "Oʻzbek"), "ka": ("Georgian", "ქართული"), "sw": ("Swahili", "Kiswahili"),
}
TARGET: contextvars.ContextVar[str] = contextvars.ContextVar("target", default="tr")


def lang_name(code: str | None = None) -> str:
    return LANGUAGES.get(code or TARGET.get(), (code or "Turkish", ""))[0]


def _localize(text: str) -> str:
    """Prompts are written for Turkish; retarget them to the job's language."""
    code = TARGET.get()
    if code == "tr" or not text:
        return text
    return text.replace("academic / TDK usage", "standard dictionary usage").replace("Turkish", lang_name(code))
FALLBACK_BETA = "server-side-fallback-2026-07-01"

TERM_MODES = {
    "hybrid": (
        "Keep technical terms that Turkish engineers normally say in English "
        "(transformer, embedding, fine-tuning, token, API, backpropagation, pipeline, "
        "framework, deploy, prompt, dataset, GPU, latency, ...) in English. "
        "The first time such a term appears in this batch, add a short Turkish equivalent "
        "in parentheses if a well-known one exists, e.g. 'gradient descent (gradyan inişi)'. "
        "Translate everything else into natural Turkish."
    ),
    "turkish": (
        "Use established Turkish technical equivalents (academic / TDK usage) wherever they exist, "
        "e.g. 'aşırı öğrenme' for overfitting, 'öğrenme oranı' for learning rate. "
        "Keep a term in English only when Turkish has no accepted equivalent."
    ),
    "english": (
        "Keep every technical term, product name, library name and acronym in English exactly "
        "as spoken. Translate only the surrounding sentence into Turkish."
    ),
}

SYSTEM_PROMPT = """You are a professional subtitle translator for engineering, software and AI/ML videos.
You receive raw YouTube captions (often auto-generated: no punctuation, broken mid-sentence, \
speech-recognition mistakes) and produce Turkish subtitles a Turkish engineer can read at a glance.

Rules:
- Fix obvious speech-recognition errors using context (e.g. "pie torch" -> PyTorch, "lama" -> Llama).
- Turkish must be natural and fluent, not word-for-word. Keep the speaker's meaning and tone.
- Keep code identifiers, function names, file names, numbers and units exactly.
- Keep subtitles concise; drop filler words (um, uh, you know, like) unless they carry meaning.
- Never add explanations that the speaker did not say (except the parenthesized term equivalents \
the term policy allows)."""

SEGMENT_SCHEMA = {
    "type": "object",
    "properties": {
        "sentences": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "from": {"type": "integer"},
                    "to": {"type": "integer"},
                    "src": {"type": "string"},
                    "tr": {"type": "string"},
                },
                "required": ["from", "to", "src", "tr"],
                "additionalProperties": False,
            },
        }
    },
    "required": ["sentences"],
    "additionalProperties": False,
}

SEGMENT_SCHEMA_LOCAL = {
    "type": "object",
    "properties": {
        "sentences": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "from": {"type": "integer"},
                    "to": {"type": "integer"},
                    "tr": {"type": "string"},
                },
                "required": ["from", "to", "tr"],
                "additionalProperties": False,
            },
        }
    },
    "required": ["sentences"],
    "additionalProperties": False,
}

TERMS_SCHEMA = {
    "type": "object",
    "properties": {
        "domain": {"type": "string"},
        "terms": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {
                    "en": {"type": "string"},
                    "tr": {"type": "string"},
                    "note": {"type": "string"},
                },
                "required": ["en", "tr", "note"],
                "additionalProperties": False,
            },
        },
    },
    "required": ["domain", "terms"],
    "additionalProperties": False,
}

SUMMARY_SCHEMA = {
    "type": "object",
    "properties": {
        "summary": {"type": "string"},
        "chapters": {
            "type": "array",
            "items": {
                "type": "object",
                "properties": {"t": {"type": "number"}, "title": {"type": "string"}},
                "required": ["t", "title"],
                "additionalProperties": False,
            },
        },
        "takeaways": {"type": "array", "items": {"type": "string"}},
    },
    "required": ["summary", "chapters", "takeaways"],
    "additionalProperties": False,
}


class TranslationError(Exception):
    pass


def _client() -> anthropic.AsyncAnthropic:
    if not os.environ.get("ANTHROPIC_API_KEY"):
        raise TranslationError("ANTHROPIC_API_KEY yok. Eklenti ayarlarından API anahtarını gir.")
    return anthropic.AsyncAnthropic(max_retries=3, timeout=180.0)


OLLAMA_URL = os.environ.get("OLLAMA_URL", "http://127.0.0.1:11434")


# One fixed context size for every local call: Ollama reloads the model whenever num_ctx changes,
# which cost several seconds per switch between the term pass and translation chunks.
LOCAL_CTX = int(os.environ.get("YTT_LOCAL_CTX", "8192"))


def is_local(model: str) -> bool:
    return model.startswith("ollama:")


def _ollama_chat_sync(model: str, system: str, user: str, schema: dict | None, num_ctx: int,
                      max_tokens: int = 4096) -> str:
    body = {
        "model": model.removeprefix("ollama:"),
        "messages": [{"role": "system", "content": system}, {"role": "user", "content": user}],
        "stream": False,
        # Free the GPU soon after the last request: an idle 8B model holding 5 GB of VRAM next to
        # Chatterbox/Whisper pushes Windows into shared memory and the whole PC stutters.
        "keep_alive": os.environ.get("YTT_OLLAMA_KEEP_ALIVE", "2m"),
        "options": {"temperature": 0.2, "num_ctx": LOCAL_CTX, "num_predict": max_tokens, "repeat_penalty": 1.1},
    }
    if schema:
        body["format"] = schema
    if "qwen3" in model:  # thinking only slows subtitle work down
        body["think"] = False
    req = urllib.request.Request(
        OLLAMA_URL + "/api/chat", data=json.dumps(body).encode(), headers={"Content-Type": "application/json"}
    )
    try:
        with urllib.request.urlopen(req, timeout=900) as r:
            data = json.load(r)
    except urllib.error.HTTPError as e:
        raise TranslationError(f"Ollama hatası {e.code}: {e.read().decode(errors='ignore')[:200]}") from e
    except urllib.error.URLError as e:
        raise TranslationError("Ollama kapalı. 'ollama serve' çalıştır.") from e
    return data.get("message", {}).get("content", "")


async def _chat(model: str, effort: str, user: str, schema: dict | None = None,
                max_tokens: int = 16000, num_ctx: int = 8192, system: str = SYSTEM_PROMPT) -> str:
    user, system = _localize(user), _localize(system)
    if is_local(model):
        return await asyncio.to_thread(_ollama_chat_sync, model, system, user, schema, num_ctx, min(max_tokens, 6000))

    client = _client()
    cfg: dict = {"effort": effort}
    if schema:
        cfg["format"] = {"type": "json_schema", "schema": schema}
    try:
        resp = await client.beta.messages.create(
            model=model,
            max_tokens=max_tokens,
            betas=[FALLBACK_BETA],
            fallbacks="default",
            system=system,
            output_config=cfg,
            messages=[{"role": "user", "content": user}],
        )
    except anthropic.AuthenticationError as e:
        raise TranslationError("API anahtarı geçersiz.") from e
    except anthropic.RateLimitError as e:
        raise TranslationError("Claude API hız limiti aşıldı, biraz sonra tekrar dene.") from e
    except anthropic.APIStatusError as e:
        raise TranslationError(f"Claude API hatası {e.status_code}: {e.message}") from e
    except anthropic.APIConnectionError as e:
        raise TranslationError("Claude API'ye bağlanılamadı.") from e

    if resp.stop_reason == "refusal":
        raise TranslationError("Claude bu isteği reddetti.")
    if resp.stop_reason == "max_tokens":
        raise TranslationError("Yanıt max_tokens sınırına takıldı.")
    text = next((b.text for b in resp.content if b.type == "text"), None)
    if text is None:
        raise TranslationError("Claude boş yanıt döndü.")
    return text


async def _call_json(model: str, effort: str, user: str, schema: dict, num_ctx: int = 8192,
                     max_tokens: int = 16000) -> dict:
    text = await _chat(model, effort, user, schema, max_tokens=max_tokens, num_ctx=num_ctx)
    try:
        return json.loads(text)
    except json.JSONDecodeError as e:
        raise TranslationError("Model geçersiz JSON döndürdü.") from e


def _glossary_block(glossary: dict[str, str]) -> str:
    if not glossary:
        return "(none)"
    return "\n".join(f"- {en} => {tr}" for en, tr in glossary.items())


async def extract_terms(model: str, title: str, fragments: list[dict], user_glossary: dict[str, str]) -> dict:
    """One pass over the whole transcript: pick a consistent Turkish rendering for each key term."""
    transcript = " ".join(f["text"] for f in fragments)
    limit = 16_000 if is_local(model) else 400_000  # local: ~4k tokens, fits LOCAL_CTX with room for output
    transcript = transcript[:limit]
    user = f"""Video title: {title or "(unknown)"}

Below is the full raw transcript. List the technical terms, concepts, acronyms, libraries and \
product names a Turkish engineer would need to follow this video (max 60, most important first). \
For each: "en" = canonical spelling (fix recognition errors), "tr" = the Turkish rendering to use \
consistently in subtitles (may stay English if that is how Turkish engineers say it), \
"note" = one short Turkish sentence explaining what it means in this video's context.
Also give "domain": a few words describing the field (Turkish).

User glossary (these renderings are mandatory):
{_glossary_block(user_glossary)}

<transcript>
{transcript}
</transcript>"""
    max_terms = 30 if is_local(model) else 60
    user = user.replace("(max 60,", f"(max {max_terms},")
    return await _call_json(model, "medium", user, TERMS_SCHEMA, num_ctx=12288)


async def translate_chunk(
    model: str,
    title: str,
    domain: str,
    term_mode: str,
    glossary: dict[str, str],
    fragments: list[dict],
    first_id: int,
    context_before: str,
) -> list[dict]:
    """Translate fragments[first_id..] into sentence-level Turkish subtitles.

    Returns validated sentences: {"from", "to", "src", "tr"} with ids covering the chunk contiguously.
    """
    last_id = first_id + len(fragments) - 1
    lines = "\n".join(f"[{first_id + i}] {f['text']}" for i, f in enumerate(fragments))
    user = f"""Video title: {title or "(unknown)"}
Field: {domain or "engineering / AI"}

Term policy: {TERM_MODES.get(term_mode, TERM_MODES["hybrid"])}

Glossary (mandatory renderings, keep them consistent):
{_glossary_block(glossary)}

Preceding captions (context only, do not translate): {context_before or "(start of video)"}

Caption fragments [{first_id}]..[{last_id}]:
{lines}

Task: regroup these fragments into complete, readable subtitle sentences and translate each into Turkish.
- Each sentence covers a contiguous id range "from".."to" (inclusive).
- Ranges must not overlap, must be in order, and together must cover every id from {first_id} to {last_id}.
- Split long run-on speech into sentences of at most ~20 words / ~7 seconds.
- If the last fragments are an unfinished sentence, still output them as a sentence.
- "tr": the Turkish subtitle."""
    local = is_local(model)
    if not local:
        user = user.replace('- "tr": the Turkish subtitle.',
                            '- "src": the cleaned source sentence with punctuation and fixed recognition errors.\n'
                            '- "tr": the Turkish subtitle.')
    data = await _call_json(model, "low", user, SEGMENT_SCHEMA_LOCAL if local else SEGMENT_SCHEMA)
    out = _repair_ranges(data.get("sentences", []), first_id, last_id)
    for s in out:
        if not s["src"]:
            s["src"] = " ".join(f["text"] for f in fragments[s["from"] - first_id:s["to"] - first_id + 1])
    return out


def _repair_ranges(sentences: list[dict], first_id: int, last_id: int) -> list[dict]:
    """Force sentence ranges to be ordered, non-overlapping and to cover first_id..last_id."""
    clean = []
    for s in sorted(sentences, key=lambda s: s.get("from", 0)):
        a = max(first_id, min(int(s.get("from", first_id)), last_id))
        b = max(a, min(int(s.get("to", a)), last_id))
        if not s.get("tr", "").strip():
            continue
        clean.append({"from": a, "to": b, "src": s.get("src", "").strip(), "tr": s["tr"].strip()})
    if not clean:
        raise TranslationError("Çeviri boş geldi.")
    out = []
    cursor = first_id
    for s in clean:
        if s["to"] < cursor:  # fully overlapped by previous one: drop
            continue
        s["from"] = cursor if out else first_id  # close gaps / overlaps by snapping to cursor
        if s["to"] < s["from"]:
            s["to"] = s["from"]
        out.append(s)
        cursor = s["to"] + 1
    out[-1]["to"] = last_id
    return out


async def summarize(model: str, title: str, timed_text: str) -> dict:
    if is_local(model) and len(timed_text) > 20_000:
        # Local context is small: condense each part into timed notes first, then summarize the notes.
        parts, cur = [], []
        for line in timed_text.split("\n"):
            cur.append(line)
            if sum(len(x) for x in cur) > 16_000:
                parts.append("\n".join(cur))
                cur = []
        if cur:
            parts.append("\n".join(cur))
        notes = []
        for part in parts:
            notes.append(await _chat(model, "low", (
                "Condense this transcript part into 5-10 short English bullet notes. "
                "Start each bullet with the [seconds] timestamp where that topic begins.\n\n" + part
            ), num_ctx=8192))
        timed_text = "\n".join(notes)
    user = f"""Video title: {title or "(unknown)"}

Below is the transcript with [seconds] timestamps. Write in Turkish:
- "summary": a technical summary for an engineer (markdown, 5-12 bullet points or short paragraphs, \
keep key terms in English where Turkish engineers would).
- "chapters": 4-15 chapters, "t" = start time in seconds taken from the timestamps, "title" = short Turkish title.
- "takeaways": 3-7 concrete, actionable takeaways.

<transcript>
{timed_text}
</transcript>"""
    return await _call_json(model, "medium", user, SUMMARY_SCHEMA, num_ctx=12288)


async def explain_term(model: str, term: str, context: str, title: str) -> str:
    user = f"""Source (video or article): {title or "(unknown)"}
Sentence: "{context}"

Explain the word/term "{term}" as used in this sentence, in Turkish, for an engineer. Format: first line "**{term}** — <Turkish equivalent>", then 2-3 short sentences: what it means here and (if technical) how it is used in practice. No preamble."""
    text = await _chat(model, "low", user, max_tokens=4000, num_ctx=4096,
                       system="You are a concise technical dictionary for Turkish engineers. Answer in Turkish.")
    return text.strip()


async def condense_for_dub(model: str, source: str, translation: str, ratio: float) -> str:
    """A shorter Turkish line for dubbing, when the spoken translation overruns its time slot.

    The limit is given in words: small local models ignore percentages but keep a word count.
    A rewrite that is not clearly shorter is dropped (the original line is returned)."""
    words = len(translation.split())
    budget = max(2, int(words / max(ratio, 1.1)))
    user = f"""Original: "{source}"
Turkish dubbing line ({words} words): "{translation}"

This line is spoken over the original and is too long. Rewrite it in natural spoken Turkish in at most {budget} words. Keep the core meaning, numbers and technical terms; drop filler, repetition and side details. Reply with the new line only, no quotes."""
    text = await _chat(model, "low", user, max_tokens=300, num_ctx=2048,
                       system="You write tight, natural Turkish dubbing lines. You always meet the word limit.")
    text = text.strip().strip('"').strip()
    return text if text and len(text) <= len(translation) * 0.92 else translation


# ---------------------------------------------------------------- local pipeline
# Small local models are unreliable at regrouping caption fragments by id, so for them sentence
# segmentation is done here in code and the model only translates a numbered list one-to-one.

def segment_heuristic(fragments: list[dict], max_words: int = 16, word_times: list[dict] | None = None) -> list[dict]:
    """Turn caption fragments into timed sentences {start, end, src} using punctuation and pauses.

    word_times (real per-word timestamps from YouTube json3 or Whisper) gives exact sentence
    boundaries; without it, word times are interpolated evenly across each fragment."""
    words = []  # (text, start, end)
    if word_times:
        words = [(w["w"], w["s"], w["e"]) for w in word_times if w["w"].strip()]
    for k, f in enumerate([] if words else fragments):
        toks = f["text"].split()
        if not toks:
            continue
        nxt = fragments[k + 1]["start"] if k + 1 < len(fragments) else f["start"] + f["dur"]
        span = max(0.2, min(f["dur"], nxt - f["start"]) if nxt > f["start"] else f["dur"])
        step = span / len(toks)
        for i, w in enumerate(toks):
            words.append((w, f["start"] + i * step, f["start"] + (i + 1) * step))
    sentences, cur = [], []
    hard_max = max_words + 12

    def emit(ws):
        sentences.append({"start": ws[0][1], "end": ws[-1][2], "src": " ".join(w[0] for w in ws)})

    def best_cut(ws) -> int:
        """Where to split an over-long run: a comma or the longest pause, away from both ends."""
        lo, hi = max(4, len(ws) // 3), len(ws) - 4
        def score(k):
            pause = ws[k + 1][1] - ws[k][2]
            return pause + (0.6 if ws[k][0].endswith((",", ";", ":")) else 0)
        return max(range(lo, hi), key=score) if hi > lo else len(ws) // 2

    for i, w in enumerate(words):
        cur.append(w)
        nxt = words[i + 1] if i + 1 < len(words) else None
        gap = (nxt[1] - w[2]) if nxt else 99
        n = len(cur)
        if w[0].endswith((".", "?", "!", "…")) or (gap > 0.7 and n >= 4):
            emit(cur); cur.clear()
        elif n >= max_words and w[0].endswith((",", ";", ":")) and gap > 0.15:
            emit(cur); cur.clear()
        elif n >= hard_max:
            k = best_cut(cur)
            emit(cur[:k + 1]); del cur[:k + 1]
    if cur:
        emit(cur)

    # Fold tiny pieces ("a 3.", "Okay.") into a neighbour so subtitles and dubbing get real sentences.
    merged: list[dict] = []
    for sn in sentences:
        nw = len(sn["src"].split())
        if merged and nw < 3 and sn["start"] - merged[-1]["end"] < 0.6 and len(merged[-1]["src"].split()) + nw <= hard_max:
            merged[-1]["src"] += " " + sn["src"]
            merged[-1]["end"] = sn["end"]
        else:
            merged.append(sn)
    return merged


async def translate_sentences(
    model: str, title: str, domain: str, term_mode: str, glossary: dict[str, str],
    sentences: list[str], context_before: str,
) -> list[str]:
    n = len(sentences)
    numbered = "\n".join(f"{i + 1}. {s}" for i, s in enumerate(sentences))
    schema = {
        "type": "object",
        "properties": {"tr": {
            "type": "array", "minItems": n, "maxItems": n,
            "items": {
                "type": "object",
                "properties": {"n": {"type": "integer"}, "tr": {"type": "string"}},
                "required": ["n", "tr"],
                "additionalProperties": False,
            },
        }},
        "required": ["tr"],
        "additionalProperties": False,
    }
    user = f"""Video title: {title or "(unknown)"}
Field: {domain or "engineering / AI"}

Term policy: {TERM_MODES.get(term_mode, TERM_MODES["hybrid"])}

Glossary (mandatory renderings):
{_glossary_block(glossary)}

Preceding speech (context only): {context_before or "(start of video)"}

Translate each of the {n} numbered caption lines below into Turkish.
Lines are pieces of continuous speech; a sentence may continue onto the next line - translate each
line so that reading them in order gives natural Turkish, but keep each line's content in its own line.
Keep each translation concise, close to the source's spoken length: lines are dubbed into the same time slot.
Do not merge, skip, add or reorder lines. Return "tr" as an array of exactly {n} objects, in order:
"n" = line number, "tr" = the Turkish translation of exactly that line.

{numbered}"""
    tr: list[str] = []
    for attempt in range(2):
        try:
            data = await _call_json(model, "low", user, schema, num_ctx=8192, max_tokens=180 * n + 200)
        except TranslationError:
            if attempt == 1:
                raise
            continue
        items = data.get("tr", [])
        by_n = {int(x.get("n", 0)): str(x.get("tr", "")).strip()[:400] for x in items if isinstance(x, dict)}
        tr = [by_n.get(i + 1, "") for i in range(n)]
        if all(tr):
            return tr
    # Still wrong count: pad/truncate rather than lose the chunk.
    return [t or src for t, src in zip(tr or [""] * n, sentences)]


# ---------------------------------------------------------------- articles (web pages)
# Pages are translated block by block (paragraphs, headings, list items, captions). The browser
# replaces math, code, citations and images with markers like ⟦3⟧ and links / emphasis with
# <g1>...</g1>, so the model only sees prose and the page keeps its formulas and links.

ARTICLE_TERMS = {
    "hybrid": (
        "Keep established technical terms in English, exactly as written in the source "
        "(e.g. transformer, self-attention, softmax, fine-tuning, batch size, ablation, token, "
        "benchmark, vanilla, baseline, state-of-the-art, knockout, xenograft). The first time a key term appears, you may add a common "
        "Turkish equivalent in parentheses, e.g. \"self-attention (öz-dikkat)\". Never invent Turkish "
        "words for terms and never spell them the Turkish way."
    ),
    "turkish": (
        "Use established Turkish scientific equivalents (academic / TDK usage) wherever they exist; "
        "keep a term in English only when Turkish has no accepted equivalent. Never invent words."
    ),
    "english": (
        "Keep every technical term, method, model, gene, protein, chemical and product name in English "
        "exactly as written, without Turkish equivalents. Translate only the surrounding prose."
    ),
}

# Terms Turkish researchers usually say in English. Those found in a batch are listed to the model
# explicitly: small local models follow a concrete list far better than a general rule.
KEEP_TERMS = [t.strip() for t in """
transformer, attention, self-attention, cross-attention, multi-head attention, embedding, token, tokenizer, encoder,
decoder, backbone, residual, residual learning, skip connection, shortcut connection, bottleneck, dropout, batch,
mini-batch, batch size, batch normalization, layer normalization, softmax, logit, loss function, cross-entropy,
gradient, gradient descent, backpropagation, optimizer, learning rate, weight decay, momentum, epoch, fine-tuning,
pre-training, pretraining, benchmark, baseline, state-of-the-art, ablation, ablation study, dataset, overfitting,
underfitting, regularization, hyperparameter, inference, latency, throughput, pipeline, prompt,
zero-shot, few-shot, in-context learning, chain-of-thought, reinforcement learning, reward model, policy, agent,
diffusion model, autoencoder, variational autoencoder, generative adversarial network, convolution,
convolutional neural network, pooling, stride, kernel, feature map, receptive field, recurrent neural network,
LSTM, GRU, sequence-to-sequence, beam search, perplexity, BLEU, F1, precision, recall, accuracy, AUC, ROC,
clustering, classifier, regression, latent space, embedding space, vector database, retrieval, RAG, checkpoint,
quantization, pruning, knowledge distillation, distillation, mixture of experts, MoE, scaling law, GPU, TPU, CUDA,
KV cache, cache, sliding window attention, rolling buffer, grouped-query attention, open-source, open-weight, API,
deployment, end-to-end, trade-off, robustness, out-of-distribution, knockout, knock-in, xenograft, in vivo,
in vitro, in silico, CRISPR, PCR, qPCR, RNA-seq, single-cell, western blot, p-value, confidence interval,
meta-analysis, cohort, randomized controlled trial, placebo, biomarker
""".replace("\n", " ").split(",") if t.strip()]


def _keep_list(blocks: list[str]) -> list[str]:
    """English terms in these blocks that should stay English: known terms, acronym expansions
    ("Long Short-Term Memory (LSTM)") and hyphenated technical compounds ("zero-shot")."""
    text = " ".join(blocks)
    low = text.lower()
    found: dict[str, None] = {}
    for t in sorted(KEEP_TERMS, key=len, reverse=True):
        if re.search(r"(?<![\w-])" + re.escape(t.lower()) + r"s?(?![\w-])", low) and not any(
                t.lower() in f.lower() for f in found):  # "batch" is covered by "batch normalization"
            found[t] = None
    for m in re.finditer(r"((?:[A-Z][\w-]+ ){1,5}[A-Z][\w-]+) \(([A-Z][A-Za-z0-9-]{1,9})\)", text):
        found[m.group(1)] = None
        found[m.group(2)] = None
    for m in re.finditer(r"(?<![\w-])([a-z]{2,}(?:-[a-z]{2,})+)(?![\w-])", text):
        found[m.group(1)] = None
    return list(found)[:40]


ARTICLE_SYSTEM = """You translate scientific and technical articles into Turkish for a Turkish researcher \
who knows the field's English terminology.
Write fluent, natural academic Turkish, as a Turkish scientist would write it. Restructure sentences \
freely; never translate word for word. Headings stay short headings.
Keep every marker like ⟦1⟧ exactly once and unchanged. Keep <g1>...</g1> style tags around the words \
they mark (move them with those words). Keep numbers, units, symbols, variables, equations, gene and \
protein names, URLs and citations exactly.
Keep acronyms and abbreviations in their original form (NLP, RNN, LLM, GQA, CNN, DNA); never coin Turkish \
acronyms such as DDİ or TSNA.
Translate everything; do not summarize, skip, explain or add content."""

_ARTICLE_TAG = re.compile(r"^[ \t]*<\s*(?:n\s*>\s*)?(\d+)\s*>[ \t]*", re.M)  # text may follow on the same line


def parse_tagged(text: str, n: int) -> list[str]:
    """Split "<1>\ntext\n\n<2>\ntext" into n strings ("" where a block is missing)."""
    out = [""] * n
    parts = _ARTICLE_TAG.split(text.strip())
    for k in range(1, len(parts) - 1, 2):
        i = int(parts[k]) - 1
        if 0 <= i < n and not out[i]:
            out[i] = parts[k + 1].strip()
    return out


def markers_ok(src: str, tr: str) -> bool:
    """Every ⟦n⟧ marker and <gn>/</gn> tag of the source appears exactly once in the translation."""
    toks = re.findall(r"⟦\d+⟧|</?g\d+>", src)
    return all(tr.count(t) == 1 for t in toks)


ARTICLE_PROMPT_VERSION = "3"  # part of the cache key: prompt fixes reach pages translated before


def untranslated(src: str, out: str) -> bool:
    """True when the output carries a run of 6+ source words verbatim: the model left part of the
    block in English ("We introduce Mistral 7B, a 7-billion-parameter dil modeli...")."""
    if not out or TARGET.get() == "en":
        return False
    words = re.findall(r"[A-Za-z]+", re.sub(r"⟦\d+⟧|<\/?g\d+>|https?://\S+", " ", src).lower())
    low = " ".join(re.findall(r"[A-Za-z]+", out.lower()))
    return any(" ".join(words[i:i + 6]) in low for i in range(len(words) - 5))


async def translate_article(model: str, title: str, term_mode: str, glossary: dict[str, str],
                            blocks: list[str], context: str, introduced: list[str]) -> list[str]:
    """Translate page blocks; returns one string per block ("" when the model failed on it)."""
    n = len(blocks)
    numbered = "\n\n".join(f"<{i + 1}>\n{b}" for i, b in enumerate(blocks))
    seen = ", ".join(introduced[-60:]) or "(none)"
    terms = _keep_list(blocks) if term_mode != "turkish" else []
    keep = ("Write these terms exactly as in the source, in English, never translated or spelled the Turkish way "
            f"(a Turkish gloss in parentheses the first time is allowed): {', '.join(terms)}") if terms else ""
    user = f"""Article: {title or "(unknown)"}

Term policy: {ARTICLE_TERMS.get(term_mode, ARTICLE_TERMS["hybrid"])}
Terms already introduced earlier in this article (no parentheses for these again): {seen}
{keep}

Glossary (mandatory renderings):
{_glossary_block(glossary)}

Text just before these blocks (context only, do not translate): {context or "(start of article)"}

Translate the {n} blocks below completely, every sentence. Answer with the same <n> tags, each on its own \
line followed by the {lang_name()} translation of that block, and nothing else.

{numbered}"""
    budget = min(6000, sum(len(b) for b in blocks) // 2 + 300 * n)
    text = await _chat(model, "low", user, max_tokens=budget, num_ctx=LOCAL_CTX, system=ARTICLE_SYSTEM)
    out = parse_tagged(text, n)
    if n == 1 and not out[0] and text.strip():  # a single block answered without its tag
        out[0] = text.strip()
    return out


async def summarize_article(model: str, title: str, text: str) -> str:
    """A Turkish reading guide for a paper: what it does, how, what it found, and key terms."""
    limit = 14_000 if is_local(model) else 120_000
    user = f"""Article: {title or "(unknown)"}

<article>
{text[:limit]}
</article>

Write only in {lang_name()}, for a researcher who wants to understand this article quickly. No preamble: \
start directly with the first heading. Use this markdown layout (translate the headings into {lang_name()}):
**Ne yapıyor?** 2-3 sentences: the problem and the contribution.
**Nasıl?** 3-5 bullets: the method.
**Sonuçlar** 2-4 bullets with the key numbers.
**Önemli terimler** 4-8 bullets "term (English) — one-line explanation".
Keep technical terms in English where Turkish researchers do. Only use what the article says."""
    text = await _chat(model, "medium", user, max_tokens=2500, num_ctx=LOCAL_CTX,
                       system=f"You explain scientific articles clearly and accurately, always in {lang_name()}.")
    text = text.strip()
    first = text.find("**")
    return text[first:] if 0 < first < 300 else text  # drop "Okay, here's a breakdown..."


_TERM_GLOSS = re.compile(r"([A-Za-z][A-Za-z0-9\-]*(?: [A-Za-z][A-Za-z0-9\-]*){0,1}) \(([^()]{2,40})\)")


def introduced_terms(texts: list[str]) -> list[str]:
    """English terms the translation glossed as "term (karşılık)", so later blocks skip the gloss."""
    found = []
    for t in texts:
        for m in _TERM_GLOSS.finditer(t):
            if any(ch in "çğıöşüÇĞİÖŞÜ" for ch in m.group(1)):
                continue  # Turkish words before the parentheses: not an English term
            found.append(m.group(1))
    return found


# ---------------------------------------------------------------- instant draft (Google)

GOOGLE_URL = "https://translate.googleapis.com/translate_a/single?client=gtx&sl=auto&dt=t&tl="
# Second public endpoint, used while the first one answers 429 (it rate-limits bursts).
GOOGLE_URL_2 = "https://clients5.google.com/translate_a/t?client=dict-chrome-ex&sl=auto&tl="
GOOGLE_COOLDOWN = 600.0
_google_blocked: dict[str, float] = {}  # endpoint -> time it may be tried again


def _google_post(url: str, text: str) -> object:
    data = urllib.parse.urlencode({"q": text}).encode()
    req = urllib.request.Request(url, data=data, headers={
        "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8", "User-Agent": "Mozilla/5.0"})
    with urllib.request.urlopen(req, timeout=15) as r:
        return json.load(r)


def _google_one(text: str, tl: str = "tr") -> str:
    import time

    last: Exception | None = None
    for name, url in (("gtx", GOOGLE_URL), ("dict", GOOGLE_URL_2)):
        if _google_blocked.get(name, 0) > time.time():
            continue
        try:
            j = _google_post(url + urllib.parse.quote(tl), text)
        except urllib.error.HTTPError as e:
            if e.code == 429:
                _google_blocked[name] = time.time() + GOOGLE_COOLDOWN
            last = e
            continue
        if name == "gtx":
            return "".join(part[0] for part in (j[0] or []) if part and part[0])
        first = j[0] if isinstance(j, list) and j else ""
        return first[0] if isinstance(first, list) else str(first)
    raise last or RuntimeError("Google Translate is rate-limiting this machine")


def google_draft(sentences: list[str], tl: str = "tr", max_chars: int = 4000) -> list[str]:
    """Machine-translate every sentence in a few seconds. Used as a placeholder that the LLM
    translation replaces chunk by chunk, so subtitles exist for the whole video right away."""
    from concurrent.futures import ThreadPoolExecutor

    batches, cur, size = [], [], 0
    for i, s in enumerate(sentences):
        if cur and size + len(s) > max_chars:
            batches.append(cur)
            cur, size = [], 0
        cur.append(i)
        size += len(s) + 1
    if cur:
        batches.append(cur)
    out = [""] * len(sentences)

    def run(batch):
        try:
            res = _google_one("\n".join(sentences[i] for i in batch), tl).split("\n")
        except Exception:  # noqa: BLE001
            res = []
        if len(res) != len(batch):  # line count drifted: translate this batch one by one
            res = []
            for i in batch:
                try:
                    res.append(_google_one(sentences[i], tl))
                except Exception:  # noqa: BLE001
                    res.append("")
        for i, t in zip(batch, res):
            out[i] = t.strip()

    with ThreadPoolExecutor(3) as ex:  # fewer parallel calls: Google answers bursts with 429
        list(ex.map(run, batches))
    return out
