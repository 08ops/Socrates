"""Slides: a deck becomes a PDF (built in when PowerPoint and LibreOffice aren't there), with its titles as contents."""
import io
import zipfile
from pathlib import Path

import pymupdf
import pytest

from app.services import pdf_service, slides

P = 'xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"'
REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
EMU = 12700


def _rels(*items: tuple[str, str, str]) -> str:
    body = "".join(f'<Relationship Id="{i}" Type="{REL}/{kind}" Target="{target}"/>' for i, kind, target in items)
    return f'<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">{body}</Relationships>'


def _box(x: float, y: float, w: float, h: float) -> str:
    return f'<a:xfrm><a:off x="{int(x * EMU)}" y="{int(y * EMU)}"/><a:ext cx="{int(w * EMU)}" cy="{int(h * EMU)}"/></a:xfrm>'


def _title(text: str) -> str:
    return (f'<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr>'
            f'<p:spPr/><p:txBody><a:bodyPr/><a:p><a:r><a:t>{text}</a:t></a:r></a:p></p:txBody></p:sp>')


def _body(lines: list[str]) -> str:
    paras = "".join(f"<a:p><a:r><a:t>{t}</a:t></a:r></a:p>" for t in lines)
    return (f'<p:sp><p:nvSpPr><p:cNvPr id="3" name="Body"/><p:cNvSpPr/><p:nvPr><p:ph idx="1"/></p:nvPr></p:nvSpPr>'
            f'<p:spPr/><p:txBody><a:bodyPr/>{paras}</p:txBody></p:sp>')


def _table(rows: list[list[str]]) -> str:
    grid = "".join(f'<a:gridCol w="{200 * EMU}"/>' for _ in rows[0])
    trs = "".join(
        f'<a:tr h="{40 * EMU}">' + "".join(f"<a:tc><a:txBody><a:bodyPr/><a:p><a:r><a:t>{c}</a:t></a:r></a:p></a:txBody></a:tc>" for c in r) + "</a:tr>"
        for r in rows
    )
    return (f'<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="4" name="Table"/><p:cNvGraphicFramePr/><p:nvPr/></p:nvGraphicFramePr>'
            f'<p:xfrm><a:off x="{60 * EMU}" y="{150 * EMU}"/><a:ext cx="{400 * EMU}" cy="{80 * EMU}"/></p:xfrm>'
            f'<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblGrid>{grid}</a:tblGrid>{trs}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>')


def make_pptx(path: Path, slides_: list[str], title: str = "", sections: list[tuple[str, int]] | None = None) -> Path:
    """A small deck as PowerPoint writes it: each slide's shapes take their boxes and sizes from the layout and master."""
    layout = (f'<p:sldLayout {P}><p:cSld><p:spTree>'
              f'<p:sp><p:nvSpPr><p:cNvPr id="2" name="t"/><p:cNvSpPr/><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr>{_box(36, 20, 648, 80)}</p:spPr></p:sp>'
              f'<p:sp><p:nvSpPr><p:cNvPr id="3" name="b"/><p:cNvSpPr/><p:nvPr><p:ph idx="1"/></p:nvPr></p:nvSpPr><p:spPr>{_box(36, 110, 648, 270)}</p:spPr></p:sp>'
              f'</p:spTree></p:cSld></p:sldLayout>')
    master = (f'<p:sldMaster {P}><p:cSld><p:spTree/></p:cSld><p:txStyles>'
              f'<p:titleStyle><a:lvl1pPr algn="ctr"><a:defRPr sz="4000"/></a:lvl1pPr></p:titleStyle>'
              f'<p:bodyStyle><a:lvl1pPr><a:defRPr sz="2400"/></a:lvl1pPr></p:bodyStyle>'
              f'</p:txStyles></p:sldMaster>')
    ids = "".join(f'<p:sldId id="{256 + i}" r:id="rId{i + 10}"/>' for i in range(len(slides_)))
    ext = ""
    if sections:
        bounds = [first for _n, first in sections] + [len(slides_) + 1]
        secs = "".join(
            f'<p14:section name="{name}" id="{{0000000{k}-0000-0000-0000-000000000000}}"><p14:sldIdLst>'
            + "".join(f'<p14:sldId id="{256 + s - 1}"/>' for s in range(first, bounds[k + 1]))
            + "</p14:sldIdLst></p14:section>"
            for k, (name, first) in enumerate(sections)
        )
        ext = ('<p:extLst><p:ext uri="{521415D9-36F7-43E2-AB2F-B90AF26B5E84}">'
               f'<p14:sectionLst xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main">{secs}</p14:sectionLst></p:ext></p:extLst>')
    pres = f'<p:presentation {P}><p:sldIdLst>{ids}</p:sldIdLst><p:sldSz cx="{720 * EMU}" cy="{405 * EMU}"/>{ext}</p:presentation>'
    with zipfile.ZipFile(path, "w") as z:
        z.writestr("ppt/presentation.xml", pres)
        z.writestr("ppt/_rels/presentation.xml.rels", _rels(*[(f"rId{i + 10}", "slide", f"slides/slide{i + 1}.xml") for i in range(len(slides_))]))
        z.writestr("ppt/slideLayouts/slideLayout1.xml", layout)
        z.writestr("ppt/slideLayouts/_rels/slideLayout1.xml.rels", _rels(("rId1", "slideMaster", "../slideMasters/slideMaster1.xml")))
        z.writestr("ppt/slideMasters/slideMaster1.xml", master)
        for i, shapes in enumerate(slides_):
            z.writestr(f"ppt/slides/slide{i + 1}.xml", f"<p:sld {P}><p:cSld><p:spTree>{shapes}</p:spTree></p:cSld></p:sld>")
            z.writestr(f"ppt/slides/_rels/slide{i + 1}.xml.rels", _rels(("rId1", "slideLayout", "../slideLayouts/slideLayout1.xml")))
        if title:
            z.writestr("docProps/core.xml", f'<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>{title}</dc:title></cp:coreProperties>')
    return path


DECK = [
    _title("Fourier series"),
    _title("Coefficients") + _body(["a_n is the cosine part", "b_n is the sine part"]),
    _title("Common pairs") + _table([["Signal", "Transform"], ["Rect", "Sinc"]]),
]


@pytest.fixture
def no_converters(monkeypatch):
    """As on a computer with neither PowerPoint nor LibreOffice."""
    monkeypatch.setattr(slides, "_powerpoint", lambda src, dest: False)
    monkeypatch.setattr(slides, "_libreoffice", lambda src, dest: False)


def test_is_slides():
    assert slides.is_slides("Lecture 3.PPTX") and slides.is_slides("deck.odp") and slides.is_slides("old.ppt")
    assert not slides.is_slides("book.pdf") and not slides.is_slides("notes.docx")


def test_read_deck_follows_layout_and_master(tmp_path):
    deck = slides.read_deck(make_pptx(tmp_path / "d.pptx", DECK, title="Signals, week 3"))
    assert (deck.width, deck.height) == (720, 405)
    assert deck.title == "Signals, week 3"
    assert deck.titles == ["Fourier series", "Coefficients", "Common pairs"]
    title, body = deck.slides[1]
    assert title.title and title.rect == (36, 20, 684, 100)  # the layout's box
    assert title.paragraphs == [("Coefficients", 40.0, False)] and title.align == 1  # the master's size and centring
    assert body.paragraphs == [("• a_n is the cosine part", 24.0, False), ("• b_n is the sine part", 24.0, False)]
    table = deck.slides[2][1]
    assert table.kind == "table" and table.rows == [["Signal", "Transform"], ["Rect", "Sinc"]] and table.cols == [200, 200]


def test_deck_title_falls_back_to_the_first_slide(tmp_path):
    assert slides.read_deck(make_pptx(tmp_path / "d.pptx", DECK)).title == "Fourier series"


def test_built_in_pdf_keeps_every_word_and_the_titles_become_contents(tmp_path, no_converters):
    src = make_pptx(tmp_path / "d.pptx", DECK, title="Signals, week 3")
    dest = tmp_path / "d.pdf"
    assert slides.to_pdf(src, dest) == "Socrates"
    slides.contents(src, dest)
    with pymupdf.open(dest) as doc:
        assert len(doc) == 3 and (doc[0].rect.width, doc[0].rect.height) == (720, 405)
        text = [pdf_service.clean(p.get_text()) for p in doc]
        assert "Fourier series" in text[0]
        assert "a_n is the cosine part" in text[1] and "b_n is the sine part" in text[1]
        assert "Transform" in text[2] and "Sinc" in text[2]
        # No sections: the deck is one chapter, its slides the sections under it.
        assert doc.get_toc() == [[1, "Signals, week 3", 1], [2, "Fourier series", 1], [2, "Coefficients", 2], [2, "Common pairs", 3]]
        assert doc.metadata["title"] == "Signals, week 3"
    assert not (tmp_path / "d.toc.pdf").exists()


def test_sections_become_chapters(tmp_path, no_converters):
    src = make_pptx(tmp_path / "d.pptx", DECK, sections=[("Introduction", 1), ("Examples", 3)])
    dest = tmp_path / "d.pdf"
    slides.to_pdf(src, dest)
    slides.contents(src, dest)
    with pymupdf.open(dest) as doc:
        assert doc.get_toc() == [
            [1, "Introduction", 1], [2, "Fourier series", 1], [2, "Coefficients", 2],
            [1, "Examples", 3], [2, "Common pairs", 3],
        ]


def test_a_failing_converter_falls_through_to_the_next(tmp_path, monkeypatch):
    def broken(src, dest):
        dest.write_bytes(b"half a pdf")
        raise RuntimeError("PowerPoint crashed")

    monkeypatch.setattr(slides, "_powerpoint", broken)
    monkeypatch.setattr(slides, "_libreoffice", lambda src, dest: False)
    dest = tmp_path / "d.pdf"
    assert slides.to_pdf(make_pptx(tmp_path / "d.pptx", DECK), dest) == "Socrates"
    with pymupdf.open(dest) as doc:
        assert len(doc) == 3


def test_old_formats_need_a_converter(tmp_path, no_converters):
    src = tmp_path / "old.ppt"
    src.write_bytes(b"\xd0\xcf\x11\xe0 not really")
    with pytest.raises(slides.SlidesError, match=r"\.ppt slides need.*Save them as \.pptx"):
        slides.to_pdf(src, tmp_path / "old.pdf")


def test_a_damaged_pptx_is_a_clear_error(tmp_path, no_converters):
    src = tmp_path / "bad.pptx"
    src.write_bytes(b"not a zip")
    with pytest.raises(slides.SlidesError, match="damaged"):
        slides.to_pdf(src, tmp_path / "bad.pdf")


def test_upload_slides(client, tmp_path, no_converters):
    data = make_pptx(tmp_path / "d.pptx", DECK, title="Signals, week 3").read_bytes()
    res = client.post("/api/books", files={"file": ("Week 3.pptx", io.BytesIO(data), "application/vnd.openxmlformats-officedocument.presentationml.presentation")})
    assert res.status_code == 200, res.text
    book = res.json()
    assert book["original_name"] == "Week 3.pptx" and book["filename"].endswith(".pdf")
    assert book["page_count"] == 3 and book["title"] == "Signals, week 3" and book["has_text"]
    from app.config import BOOKS_DIR

    assert not list(BOOKS_DIR.glob("*.pptx"))  # only the PDF is kept
    assert client.get(f"/api/books/{book['id']}/file").content.startswith(b"%PDF")
    chapters = client.get(f"/api/books/{book['id']}/chapters").json()
    assert (chapters[0]["title"], chapters[0]["start_page"], chapters[0]["end_page"]) == ("Signals, week 3", 1, 3)
    client.delete(f"/api/books/{book['id']}")


def test_upload_rejects_what_it_cannot_read(client, no_converters):
    from app.config import BOOKS_DIR

    before = set(BOOKS_DIR.iterdir())
    res = client.post("/api/books", files={"file": ("old.ppt", io.BytesIO(b"\xd0\xcf\x11\xe0"), "application/vnd.ms-powerpoint")})
    assert res.status_code == 400 and "PowerPoint or LibreOffice" in res.json()["detail"]
    res = client.post("/api/books", files={"file": ("bad.pptx", io.BytesIO(b"not a zip"), "application/octet-stream")})
    assert res.status_code == 400 and "damaged" in res.json()["detail"]
    res = client.post("/api/books", files={"file": ("notes.docx", io.BytesIO(b"x"), "application/octet-stream")})
    assert res.status_code == 400 and res.json()["detail"] == "Please add a PDF or PowerPoint slides."
    assert set(BOOKS_DIR.iterdir()) == before  # nothing left behind


def test_page_text_has_plain_spaces(tmp_path):
    assert pdf_service.clean("a\xa0b") == "a b"
