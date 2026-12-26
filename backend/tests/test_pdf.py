"""PDF reader: paragraphs, headings and references from a PDF; the /pdf endpoint."""
from fastapi.testclient import TestClient

import app as server
import pdf_text

H = {"X-Linvo": "1"}


def make_pdf(lines: list[tuple[float, float, str]]) -> bytes:
    """A one-page PDF with Helvetica text lines (x, y, size, text)."""
    ops = "".join(f"BT /F1 {size} Tf {x} {y} Td ({text}) Tj ET\n" for x, y, size, text in lines)
    stream = ops.encode("latin-1")
    objs = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
        b"<< /Length %d >>\nstream\n" % len(stream) + stream + b"endstream",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    ]
    out, offsets = b"%PDF-1.4\n", []
    for i, o in enumerate(objs, 1):
        offsets.append(len(out))
        out += b"%d 0 obj\n" % i + o + b"\nendobj\n"
    xref = len(out)
    out += b"xref\n0 %d\n0000000000 65535 f \n" % (len(objs) + 1)
    out += b"".join(b"%010d 00000 n \n" % o for o in offsets)
    out += b"trailer\n<< /Size %d /Root 1 0 R >>\nstartxref\n%d\n%%%%EOF\n" % (len(objs) + 1, xref)
    return out


SAMPLE = make_pdf([
    (72, 700, 11, "1 Introduction"),
    (72, 680, 10, "Transformers changed sequence modeling because attention looks at every"),
    (72, 667, 10, "token at once, which makes training fast on modern accelerators."),
    (72, 640, 10, "We study a linear variant of attention that keeps accuracy while it cuts"),
    (72, 627, 10, "memory use on long documents by a large margin in our experiments."),
    (72, 600, 11, "References"),
    (72, 580, 10, "[1] A. Author. Attention is useful. Journal of Examples, 2020."),
])


def test_extract_paragraphs_headings_and_refs():
    doc = pdf_text.extract(SAMPLE)
    kinds = [(b["kind"], b["text"][:20]) for b in doc["blocks"]]
    assert kinds[0] == ("h", "1 Introduction")
    paras = [b["text"] for b in doc["blocks"] if b["kind"] == "p"]
    assert len(paras) == 2 and paras[0].endswith("modern accelerators.")
    assert ("h", "References") in kinds
    assert doc["blocks"][-1]["kind"] == "ref"


def test_pdf_endpoint_reads_local_file(tmp_path, monkeypatch):
    monkeypatch.setattr(server, "PDF_DIR", tmp_path)
    f = tmp_path / "paper.pdf"
    f.write_bytes(SAMPLE)
    with TestClient(server.app) as c:
        r = c.post("/pdf", json={"url": f.as_uri()}, headers=H)
        assert r.status_code == 200 and r.json()["pages"] == 1
        other = tmp_path / "notes.txt"
        other.write_text("x")
        assert c.post("/pdf", json={"url": other.as_uri()}, headers=H).status_code == 400
        assert c.post("/pdf", json={"url": "ftp://example.org/a.pdf"}, headers=H).status_code == 400


def test_join_keeps_real_hyphens_and_glues_broken_words():
    assert pdf_text._join("trans" + pdf_text.SOFT, "former") == "transformer"
    assert pdf_text._join("ResNet-", "34") == "ResNet-34"
    assert pdf_text._join("the", "model") == "the model"
