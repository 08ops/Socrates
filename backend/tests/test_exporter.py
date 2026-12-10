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


def _float_doc(image_url):
    t = lambda s, *marks: {"type": "text", "text": s, **({"marks": list(marks)} if marks else {})}
    para = lambda *c: {"type": "paragraph", "content": list(c)}
    words = "Text that sits beside the picture. " * 12
    return {
        "type": "doc",
        "content": [
            para(),  # empty lines at the start and end are dropped
            {"type": "image", "attrs": {"src": image_url, "alt": "p. 4", "width": 200, "align": "left"}},
            para(t("Next to it: "), t("yellow", {"type": "highlight"}), t(" and "), t("green", {"type": "highlight", "attrs": {"color": "#a6e3a1"}})),
            para(t(words)),
            {"type": "image", "attrs": {"src": image_url, "alt": "p. 5", "width": 200, "align": "right"}},
            para(t(words)),
            para(), para(), para(t(" ")), para(),
        ],
    }


def test_pictures_with_text_beside_them_in_pdf():
    url = _image()
    data = to_pdf(_float_doc(url), "Wrapped")
    with pymupdf.open(stream=data, filetype="pdf") as pdf:
        assert pdf.page_count == 1  # no blank page for the empty lines at the end
        page = pdf[0]
        left, right = sorted(page.get_image_info(), key=lambda i: i["bbox"][1])
        line = next(b for b in page.get_text("blocks") if "Next to it" in b[4])
        assert line[0] > left["bbox"][2]  # the text starts right of the left picture...
        assert line[1] < left["bbox"][3]  # ...beside it, not under it
        assert right["bbox"][0] > page.rect.width / 2  # the second picture is at the right
        fills = {tuple(round(c * 255) for c in d["fill"]) for d in page.get_drawings() if d.get("fill")}
        assert {(0xFF, 0xE0, 0x66), (0xA6, 0xE3, 0xA1)} <= fills  # both highlights, in their own colours


def test_pictures_with_text_beside_them_in_word():
    import io, docx
    from docx.enum.text import WD_COLOR_INDEX

    data = to_docx(_float_doc(_image()), "Wrapped")
    d = docx.Document(io.BytesIO(data))
    xml = d.element.xml
    assert xml.count("<wp:anchor") == 2 and "<wp:wrapSquare" in xml
    assert "<wp:align>left</wp:align>" in xml and "<wp:align>right</wp:align>" in xml
    colours = {r.font.highlight_color for p in d.paragraphs for r in p.runs if r.font.highlight_color}
    assert colours == {WD_COLOR_INDEX.YELLOW, WD_COLOR_INDEX.BRIGHT_GREEN}
    assert d.paragraphs[-1].text.strip()  # no empty lines left at the end
