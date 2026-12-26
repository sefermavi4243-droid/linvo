"""Article mode: tagged output parsing, marker checks, glossed terms, endpoint cache."""
from fastapi.testclient import TestClient

import app as server
import translator

H = {"X-Linvo": "1"}


def test_parse_tagged_tolerates_model_quirks():
    out = translator.parse_tagged("<1>\nBir.\n\n<n>2>\nİki.\n<4>\nDört.", 3)
    assert out == ["Bir.", "İki.", ""]
    assert translator.parse_tagged("<1> Bir.\n<2> İki.", 2) == ["Bir.", "İki."]


def test_markers_ok():
    src = "Loss ⟦1⟧ drops with <g2>Adam</g2>."
    assert translator.markers_ok(src, "Kayıp ⟦1⟧, <g2>Adam</g2> ile düşer.")
    assert not translator.markers_ok(src, "Kayıp düşer <g2>Adam</g2>.")
    assert not translator.markers_ok(src, "Kayıp ⟦1⟧ ⟦1⟧ <g2>Adam</g2>.")


def test_introduced_terms_picks_english_terms_only():
    found = translator.introduced_terms(["Model self-attention (öz-dikkat) kullanır; doğruluk (accuracy) arttı."])
    assert "Model self-attention" in found or "self-attention" in " ".join(found)
    assert not any("doğruluk" in f for f in found)


def test_article_endpoint_caches_and_retries(tmp_path, monkeypatch):
    monkeypatch.setattr(server, "ARTICLE_DIR", tmp_path)
    calls = []

    async def fake(model, title, mode, glossary, blocks, context, seen):
        calls.append(list(blocks))
        if len(blocks) > 1:
            return ["Birinci.", ""]  # second block lost in the batch answer
        return ["İkinci ⟦1⟧."]

    monkeypatch.setattr(translator, "translate_article", fake)
    body = {"url": "https://example.org/a", "model": "ollama:gemma3:4b", "blocks": ["First.", "Second ⟦1⟧."]}
    with TestClient(server.app) as c:
        r = c.post("/article/translate", json=body, headers=H).json()
        assert r["tr"] == ["Birinci.", "İkinci ⟦1⟧."]
        assert calls == [["First.", "Second ⟦1⟧."], ["Second ⟦1⟧."]]
        again = c.post("/article/translate", json=body, headers=H).json()
    assert again["tr"] == r["tr"] and len(calls) == 2  # served from the disk cache


def test_article_endpoint_needs_header():
    with TestClient(server.app) as c:
        assert c.post("/article/translate", json={}).status_code == 403


def test_google_falls_back_when_rate_limited(monkeypatch):
    import io
    import urllib.error

    monkeypatch.setattr(translator, "_google_blocked", {})
    seen = []

    def post(url, text):
        seen.append(url)
        if "client=gtx" in url:
            raise urllib.error.HTTPError(url, 429, "Too Many Requests", {}, io.BytesIO(b""))
        return [["Model hızlı.\nÇalışıyor.", "en"]]

    monkeypatch.setattr(translator, "_google_post", post)
    assert translator.google_draft(["Model is fast.", "It works."], "tr") == ["Model hızlı.", "Çalışıyor."]
    assert translator._google_blocked.get("gtx")  # the rate-limited endpoint rests
    seen.clear()
    translator._google_one("Hi", "tr")
    assert all("client=gtx" not in u for u in seen)
