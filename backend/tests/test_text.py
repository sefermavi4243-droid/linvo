"""Pure text helpers: caption parsing, sentence segmentation, range repair."""
import pytest

import translator
from transcript import _parse_vtt


def test_parse_vtt_strips_tags_and_rolling_duplicates():
    vtt = """WEBVTT

00:00:01.000 --> 00:00:03.500 align:start
<c>Hello</c> world

00:00:03.500 --> 00:00:05.000
Hello world

00:01:02,250 --> 00:01:04,000
Second line
"""
    frags = _parse_vtt(vtt)
    assert [f["text"] for f in frags] == ["Hello world", "Second line"]
    assert frags[0]["start"] == 1.0 and frags[0]["dur"] == 2.5
    assert frags[1]["start"] == pytest.approx(62.25)


def test_segment_heuristic_splits_at_punctuation_and_keeps_every_word():
    frags = [
        {"start": 0.0, "dur": 2.0, "text": "Neural networks learn."},
        {"start": 2.0, "dur": 2.0, "text": "They use gradient descent to"},
        {"start": 4.0, "dur": 2.0, "text": "minimize a loss."},
    ]
    sents = translator.segment_heuristic(frags)
    assert [s["src"] for s in sents] == ["Neural networks learn.", "They use gradient descent to minimize a loss."]
    assert all(s["end"] > s["start"] for s in sents)
    assert all(a["end"] <= b["start"] + 1e-6 for a, b in zip(sents, sents[1:]))


def test_segment_heuristic_caps_sentence_length():
    frags = [{"start": float(i), "dur": 1.0, "text": "word " * 5} for i in range(10)]
    sents = translator.segment_heuristic(frags, max_words=16)
    assert all(len(s["src"].split()) <= 16 + 12 for s in sents)  # hard cap = max_words + 12
    assert sum(len(s["src"].split()) for s in sents) == 50


def test_repair_ranges_closes_gaps_and_overlaps():
    out = translator._repair_ranges(
        [{"from": 3, "to": 5, "tr": "b"}, {"from": 0, "to": 1, "tr": "a"}, {"from": 4, "to": 4, "tr": "dup"},
         {"from": 7, "to": 20, "tr": "c"}, {"from": 6, "to": 6, "tr": "  "}],
        first_id=0, last_id=9)
    assert [(s["from"], s["to"], s["tr"]) for s in out] == [(0, 1, "a"), (2, 5, "b"), (6, 9, "c")]


def test_repair_ranges_rejects_empty_translation():
    with pytest.raises(translator.TranslationError):
        translator._repair_ranges([{"from": 0, "to": 0, "tr": ""}], 0, 0)


def test_is_local():
    assert translator.is_local("ollama:qwen3:8b")
    assert not translator.is_local("claude-opus-5-5")
