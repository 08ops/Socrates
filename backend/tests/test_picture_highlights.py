"""Highlighting a picture: finding the pictures on a page, saving a box around one, and putting highlighted
pictures into the highlights summary."""
import io
import json
import re

import pymupdf
import pytest
from PIL import Image
from sqlalchemy import create_engine

from app.config import IMAGES_DIR
from app.db import add_missing_columns
from app.models import Highlight
from app.services import highlight_summary as hs
from app.services import pdf_service, tutor


def _png(w: int, h: int) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (w, h), (40, 90, 160)).save(buf, "PNG")
    return buf.getvalue()


def make_book(path):
    """Page 1: a photo with a caption under it, a drawn bar chart, and a tiny icon. Page 2: a scanned page."""
    doc = pymupdf.open()
    page = doc.new_page()  # 595 x 842
    page.insert_text((72, 60), "Cells come in many shapes. The figure below shows a nerve cell.", fontsize=11)
    page.insert_image(pymupdf.Rect(100, 100, 400, 300), stream=_png(300, 200))
    page.insert_text((100, 320), "Figure 1: A nerve cell, with its axon.", fontsize=10)
    for i, h in enumerate((60, 120, 90)):  # a bar chart drawn with lines and boxes
        page.draw_rect(pymupdf.Rect(120 + 50 * i, 600 - h, 150 + 50 * i, 600), color=(0, 0, 0), fill=(0.6, 0.6, 0.9))
    page.draw_line((110, 600), (300, 600))
    page.insert_text((140, 620), "Growth per day", fontsize=9)
    page.insert_image(pymupdf.Rect(500, 780, 510, 790), stream=_png(10, 10))  # an icon, too small to count
    scan = doc.new_page()
    scan.insert_image(scan.rect, stream=_png(600, 840))
    doc.set_toc([[1, "Cells", 1]])
    doc.save(path)
    return path


@pytest.fixture
def book(client, tmp_path):
    with open(make_book(tmp_path / "cells.pdf"), "rb") as f:
        b = client.post("/api/books", files={"file": ("cells.pdf", f, "application/pdf")}).json()
    yield b
    client.delete(f"/api/books/{b['id']}")


def _frac(x0, y0, x1, y1, w=595, h=842):
    return [x0 / w, y0 / h, x1 / w, y1 / h]


def _contains(box, x, y):
    return box[0] <= x <= box[2] and box[1] <= y <= box[3]


def test_the_pictures_on_a_page_are_found(tmp_path):
    path = make_book(tmp_path / "c.pdf")
    boxes = pdf_service.pictures(path, 1)
    photo = _frac(100, 100, 400, 300)
    assert any(all(abs(a - b) < 0.01 for a, b in zip(box, photo)) for box in boxes)
    assert any(_contains(box, 0.25, 0.68) and not _contains(box, 0.25, 0.2) for box in boxes)  # the drawn chart
    assert not any(_contains(box, 505 / 595, 785 / 842) for box in boxes)  # the icon
    assert pdf_service.pictures(path, 2) == []  # a scanned page is one picture of the whole page: not offered
    assert pdf_service.clip_text(path, 1, *_frac(90, 305, 420, 330)) == "Figure 1: A nerve cell, with its axon."


def test_a_picture_is_highlighted(client, book):
    assert client.get(f"/api/books/{book['id']}/pages/1/pictures").status_code == 200
    box = _frac(110, 560, 300, 625)  # the chart with its label
    snip = client.post(f"/api/books/{book['id']}/snip", json={"page": 1, "x0": box[0], "y0": box[1], "x1": box[2], "y1": box[3]}).json()
    r = client.post(f"/api/books/{book['id']}/highlights", json={"page": 1, "kind": "area", "image": snip["url"], "rects": [box, box], "color": "blue"})
    assert r.status_code == 200, r.text
    h = r.json()
    assert h["kind"] == "area" and h["image"] == snip["url"] and h["color"] == "blue"
    assert len(h["rects"]) == 1  # one box
    assert h["text"] == "Growth per day"  # the words inside it

    # Without a picture (or with one that isn't a snip), the picture is made here.
    for given in ("", "/api/images/../../socrates.db"):
        made = client.post(f"/api/books/{book['id']}/highlights", json={"page": 1, "kind": "area", "image": given, "rects": [_frac(100, 100, 400, 300)]}).json()
        assert re.fullmatch(r"/api/images/highlight-[0-9a-f]{12}\.png", made["image"])
        assert (IMAGES_DIR / made["image"].rsplit("/", 1)[1]).read_bytes().startswith(b"\x89PNG")
        assert made["text"] == ""

    listed = client.get(f"/api/books/{book['id']}/highlights").json()
    assert [x["kind"] for x in listed] == ["area", "area", "area"]


def test_text_highlights_are_unchanged(client, book):
    h = client.post(f"/api/books/{book['id']}/highlights", json={"page": 1, "text": "Cells come in many shapes.", "rects": [[0.1, 0.06, 0.5, 0.08]]}).json()
    assert h["kind"] == "text" and h["image"] == "" and h["text"] == "Cells come in many shapes."


def test_highlighted_pictures_go_into_the_summary(client, book, monkeypatch):
    calls = []

    def ai(inp):
        calls.append(inp.question)
        yield {"provider": "stand-in"}
        yield {"t": "### Nerve cells\n\nCells come in many shapes (p. 1).\n\n[[PICTURE 2]]\n\nA nerve cell has an axon (p. 1). [[PICTURE 9]]"}

    monkeypatch.setattr(tutor, "stream_answer", ai)
    client.post(f"/api/books/{book['id']}/highlights", json={"page": 1, "text": "Cells come in many shapes.", "rects": [[0.1, 0.06, 0.5, 0.08]]})
    photo = client.post(f"/api/books/{book['id']}/highlights", json={"page": 1, "kind": "area", "rects": [_frac(100, 100, 400, 300)], "note": "know the parts"}).json()
    chart = client.post(f"/api/books/{book['id']}/highlights", json={"page": 1, "kind": "area", "rects": [_frac(110, 540, 300, 602)]}).json()

    done = [json.loads(line[6:]) for line in client.post(f"/api/books/{book['id']}/highlights/summary", json={}).text.splitlines() if line.startswith("data: ")][-1]
    asked = calls[0]
    assert "[2] Page 1: a PICTURE, marker [[PICTURE 2]]" in asked
    assert "Under it: Figure 1: A nerve cell, with its axon." in asked and "Student's note: know the parts" in asked
    assert "[3] Page 1: a PICTURE, marker [[PICTURE 3]]" in asked
    note_id = client.post(f"/api/drafts/{done['draft_id']}/apply").json()["note_id"]  # added from the preview
    content = client.get(f"/api/notebooks/{note_id}").json()["content"]
    photo_md, chart_md = f"![p. 1|{hs.PICTURE_WIDTH}]({photo['image']})", f"![p. 1|{hs.PICTURE_WIDTH}]({chart['image']})"
    assert f"many shapes.\n\n{photo_md}\n\nA nerve cell" in content  # where the AI put it, on a line of its own
    assert content.rstrip().endswith(chart_md)  # left out by the AI: added at the end
    assert "[[PICTURE" not in content  # a marker for no picture is dropped


def test_an_older_library_gets_the_new_columns(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'old.db'}")
    with engine.begin() as conn:
        for table in ("book", "folder", "chatmessage", "notebook", "summary"):
            conn.exec_driver_sql(f"CREATE TABLE {table} (id INTEGER PRIMARY KEY)")
        conn.exec_driver_sql("CREATE TABLE highlight (id INTEGER PRIMARY KEY, book_id INTEGER, page INTEGER, text VARCHAR, color VARCHAR, rects VARCHAR, note VARCHAR)")
        conn.exec_driver_sql("INSERT INTO highlight VALUES (1, 1, 3, 'old', 'yellow', '[]', '')")
        add_missing_columns(conn)
        row = conn.exec_driver_sql("SELECT kind, image FROM highlight WHERE id = 1").one()
    assert tuple(row) == ("text", "")


def test_a_picture_highlight_counts_as_a_picture():
    assert hs.is_picture(Highlight(book_id=1, page=1, text="", kind="area", image="/api/images/x.png"))
    assert not hs.is_picture(Highlight(book_id=1, page=1, text="words"))
