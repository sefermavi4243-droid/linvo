"""Readable text from a PDF: paragraphs and headings in reading order, for article translation.

pdfium gives text runs with their boxes. Runs on the same baseline become lines; lines become
paragraphs where the vertical gap grows, a column ends or a short line closes a sentence.
Running headers, page numbers and footnote marks are dropped; everything after the References
heading is marked "ref" so it is shown but not translated.
"""
from __future__ import annotations

import re
import statistics
from collections import Counter

import pypdfium2 as pdfium

HEADING_NUM = re.compile(r"^(?:\d+(?:\.\d+)*\.?|[IVX]+\.|[A-Z]\.)\s+[A-Z]")
HEADING_WORDS = re.compile(
    r"^(?:abstract|introduction|background|related work|method(?:s|ology)?|materials and methods|"
    r"experiments?|results?(?: and discussion)?|discussion|conclusions?|acknowledge?ments?|appendix|"
    r"references|bibliography|özet|giriş|sonuç|kaynakça)\b",
    re.I,
)
REFS = re.compile(r"^(?:\d+\.?\s+)?(?:references|bibliography|kaynakça|literature cited)\s*$", re.I)


def _lines(page) -> tuple[list[dict], float]:
    """Text lines of one page: {l, b, r, t, h, text}, in pdfium's (reading) order."""
    tp = page.get_textpage()
    runs = []
    for i in range(tp.count_rects()):
        l, b, r, t = tp.get_rect(i)
        text = tp.get_text_bounded(l, b, r, t).replace("\r", " ").replace("\n", " ").replace("\ufffe", SOFT).replace("\x02", SOFT)
        if text.strip():
            runs.append({"l": l, "b": b, "r": r, "t": t, "h": t - b, "text": text})
    if not runs:
        tp.close()
        return [], 0.0
    body_h = statistics.median(x["h"] for x in runs)
    lines: list[dict] = []
    for run in runs:
        if run["h"] < body_h * 0.6 and len(run["text"].strip()) <= 3:
            continue  # footnote marks and superscript numbers
        cur = lines[-1] if lines else None
        same_line = cur and run["l"] >= cur["r"] - 2 and min(cur["t"], run["t"]) - max(cur["b"], run["b"]) > 0.3 * body_h
        if same_line:
            gap = run["l"] - cur["r"]
            # Runs split inside a word (kerning) sit closer than a space is wide.
            join = "" if cur["text"].endswith(" ") or run["text"].startswith(" ") or gap < body_h * 0.2 else " "
            cur["text"] += join + run["text"]
            cur["r"] = max(cur["r"], run["r"])
            cur["b"], cur["t"] = min(cur["b"], run["b"]), max(cur["t"], run["t"])
            cur["hs"].append(run["h"])
        else:
            lines.append({**run, "hs": [run["h"]]})
    for ln in lines:
        # Re-read the whole line box: pdfium's own spacing keeps justified words whole ("transformer",
        # not "trans former"). Fall back to the joined runs if the box picks up nothing.
        h = ln["t"] - ln["b"]
        boxed = tp.get_text_bounded(ln["l"] - 0.5, ln["b"] + h * 0.15, ln["r"] + 0.5, ln["t"] - h * 0.15)
        # \ufffe / \x02 mark a word pdfium found broken at a line end: keep a soft hyphen so _join glues it.
        boxed = re.sub(r"[\ufffe\x02]\s*$", SOFT, boxed.strip()).replace("\ufffe", "").replace("\x02", "")
        boxed = boxed.replace("\r", " ").replace("\n", " ")
        if len(boxed.strip()) >= len(ln["text"].strip()) * 0.8:
            ln["text"] = boxed
        ln["text"] = re.sub(r"\s+", " ", ln["text"]).strip()
        ln["h"] = statistics.median(ln.pop("hs"))  # brackets and superscripts make single runs taller
    tp.close()
    return [ln for ln in lines if ln["text"]], body_h


def _is_heading(ln: dict, body_h: float) -> bool:
    text = ln["text"]
    if not re.search(r"[^\W\d_]{3}", text):
        return False  # "0 0", "(a)": labels inside figures
    if text[:1].islower() or text.endswith(":") or text.startswith("(") or "]" in text:
        return False  # a list item or the tail of a sentence
    rest = text.split(" ", 1)[1] if " " in text else ""
    if re.search(r"[.,:;] ", rest):
        return False  # "Y. Bengio. Maxout networks.", "34. Right: a block": a sentence, not a title
    if len(text) > 90 or text.endswith((".", ",", ";")) and not HEADING_NUM.match(text):
        return False
    if HEADING_WORDS.match(text) and len(text.split()) <= 6:
        return True
    if HEADING_NUM.match(text) and len(text.split()) <= 12 and not re.search(r"\d\s*[=<>]", text):
        return True
    return ln["h"] > body_h * 1.3 and len(text.split()) <= 14


SOFT = "\u00ad"  # a word broken over two lines


def _join(prev: str, nxt: str) -> str:
    if prev.endswith(SOFT):
        return prev[:-1] + nxt  # "trans-" + "former"
    if prev.endswith("-") and prev[-2:-1].isalnum():
        return prev + nxt  # a real hyphen at the line end: "ResNet-" + "34", "multi-" + "layer"
    return prev + " " + nxt


def extract(data: bytes) -> dict:
    """{"title", "pages", "blocks": [{"kind": "h" | "p" | "raw" | "authors" | "ref", "text", "page"}]}"""
    doc = pdfium.PdfDocument(data)
    try:
        pages = []
        for i in range(len(doc)):
            page = doc[i]
            _, height = page.get_size()
            lines, body_h = _lines(page)
            pages.append((height, lines, body_h))
            page.close()
        title = (doc.get_metadata_dict().get("Title") or "").strip()
    finally:
        doc.close()

    # Running headers / footers: short lines near the top or bottom edge repeated on several pages.
    edge = Counter()
    for height, lines, _ in pages:
        for ln in lines:
            if ln["b"] > height - 70 or ln["t"] < 70:
                edge[re.sub(r"\d+", "#", ln["text"])] += 1
    repeated = {k for k, n in edge.items() if n >= max(3, len(pages) // 3)}

    # Body text size of the whole document: pages full of figures or tables have small text.
    all_h = [ln["h"] for _, lines, _ in pages for ln in lines if len(ln["text"]) > 40]
    doc_h = statistics.median(all_h) if all_h else 0.0

    blocks: list[dict] = []
    in_refs = False
    for pno, (height, lines, page_h) in enumerate(pages, 1):
        body_h = doc_h or page_h
        if not lines:
            continue
        pitches = [a["b"] - b["b"] for a, b in zip(lines, lines[1:]) if 0 < a["b"] - b["b"] < body_h * 3]
        # Line pitch: the lower quartile, so paragraph gaps on short pages do not inflate it.
        pitch = sorted(pitches)[len(pitches) // 4] if pitches else body_h * 1.2
        widths = sorted(ln["r"] - ln["l"] for ln in lines)
        full = widths[int(len(widths) * 0.8)] if widths else 0
        para: dict | None = None
        prev = None
        for ln in lines:
            text = ln["text"]
            near_edge = ln["b"] > height - 70 or ln["t"] < 70
            if re.match(r"arXiv:\d{4}\.\d{4,5}", text):
                continue  # arXiv's vertical stamp in the margin
            if near_edge and (re.fullmatch(r"[\divxlc\s.\-–/]+", text, re.I) or re.sub(r"\d+", "#", text) in repeated):
                continue
            heading = _is_heading(ln, body_h)
            new_block = (
                para is None or heading or para["kind"] == "h"
                or prev is None
                or prev["b"] - ln["b"] > pitch * 1.45  # bigger gap than a line break
                or ln["b"] > prev["b"] + body_h  # went back up: next column
                or ((prev["r"] - prev["l"]) < full * 0.8 and prev["text"].endswith((".", ":", "?", "!")))
            )
            if new_block:
                if para:
                    blocks.append(para)
                if heading:
                    in_refs = bool(REFS.match(text))  # an appendix heading ends the reference list
                kind = "h" if heading else "ref" if in_refs else "p"
                para = {"kind": kind, "text": text, "page": pno}
            else:
                para["text"] = _join(para["text"], text)
            prev = ln
        if para:
            blocks.append(para)

    blocks = _mend([b for b in (_classify(b) for b in blocks) if b])
    for b in blocks:
        b["text"] = b["text"].replace(SOFT, "")
    # Authors and affiliations sit between the title and the first section heading on page 1.
    # Names must not be translated (a model reorders and "translates" them), so keep them as they are.
    for i, b in enumerate(blocks):
        if b["kind"] == "h" or b["page"] != 1:
            if i:
                break
            continue
        if b["kind"] == "p" and not re.search(r"[a-z]{3,}[.!?](\s|$)", b["text"]):  # no sentence ends: names, emails
            b["kind"] = "authors"
    if not title:
        first = [b for b in blocks if b["page"] == 1]
        title = first[0]["text"][:200] if first else ""
    return {"title": title, "pages": len(pages), "blocks": blocks}


def _classify(block: dict) -> dict | None:
    """Drop figure fragments; keep tables and other number-heavy text untranslated ("raw")."""
    if block["kind"] in ("h", "ref"):
        return block
    tokens = block["text"].split()
    words = [t for t in tokens if re.search(r"[^\W\d_]{2}", t)]
    if len(words) < 3 and not block["text"].endswith((".", ":", "?", "!")):
        return None
    numeric = sum(1 for t in tokens if re.fullmatch(r"[\d.,%±()\-–+]+|\w*_\w*", t))
    if len(tokens) >= 8 and numeric / len(tokens) > 0.35:
        block["kind"] = "raw"
    return block


def _mend(blocks: list[dict]) -> list[dict]:
    """Join paragraphs cut by a column or page break, also across a figure or table placed between."""
    out: list[dict] = []
    for b in blocks:
        if b["kind"] == "p" and b["text"][:1].islower():
            # the paragraph this continues: the last "p" not closed by a full stop, skipping figures/tables
            for k in range(len(out) - 1, max(-1, len(out) - 6), -1):
                prev = out[k]
                if prev["kind"] == "raw" or re.match(r"(?:Figure|Fig\.|Table)\s*\d", prev["text"]):
                    continue
                if prev["kind"] == "p" and not prev["text"].endswith((".", "?", "!", ":")):
                    prev["text"] = _join(prev["text"], b["text"])
                    b = None
                break
        if b:
            out.append(b)
    return out
