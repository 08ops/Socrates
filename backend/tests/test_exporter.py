import pymupdf

from app.config import IMAGES_DIR
from app.services.exporter import to_docx, to_pdf


def _doc(image_url):
    t = lambda s, *marks: {"type": "text", "text": s, **({"marks": [{"type": m} for m in marks]} if marks else {})}
    return {
        "type": "doc",
        "content": [
            {"type": "heading", "attrs": {"level": 1}, "content": [t("Chapter 1 notes")]},
            {"type": "paragraph", "content": [t("Plain, "), t("bold", "bold"), t(" and "), t("code", "code"), t(" — Δ ≈ π <tag> & more")]},
            {"type": "bulletList", "content": [
                {"type": "listItem", "content": [{"type": "paragraph", "content": [t("one")]},
                    {"type": "orderedList", "attrs": {"start": 1}, "content": [
                        {"type": "listItem", "content": [{"type": "paragraph", "content": [t("nested")]}]}]}]},
            ]},
            {"type": "blockquote", "content": [{"type": "paragraph", "content": [t("A quote")]}]},
            {"type": "codeBlock", "content": [t("x = 1\nprint(x)")]},
            {"type": "horizontalRule"},
            {"type": "image", "attrs": {"src": image_url, "alt": "diagram"}},
            {"type": "image", "attrs": {"src": "/api/images/missing.png"}},
            {"type": "paragraph"},
        ],
    }


def _image():
    pix = pymupdf.Pixmap(pymupdf.csRGB, pymupdf.IRect(0, 0, 600, 300), 0)
    pix.clear_with(200)
    (IMAGES_DIR / "test.png").write_bytes(pix.tobytes("png"))
    return "http://localhost:8000/api/images/test.png"


def test_docx_export():
    data = to_docx(_doc(_image()), "My Notes")
    assert data[:2] == b"PK"
    import io, docx
    d = docx.Document(io.BytesIO(data))
    text = "\n".join(p.text for p in d.paragraphs)
    assert "Chapter 1 notes" in text and "1. nested" in text
    assert len(d.inline_shapes) == 1


def test_pdf_export():
    data = to_pdf(_doc(_image()), "My Notes")
    assert data[:4] == b"%PDF"
    with pymupdf.open(stream=data, filetype="pdf") as pdf:
        text = "".join(p.get_text() for p in pdf)
        assert "Chapter 1 notes" in text and "Δ ≈ π <tag> & more" in text
        assert len(pdf[0].get_images()) == 1
