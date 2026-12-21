"""Formula sheets: finding the pages with formulas, writing the sheet note, and the endpoint (with a fake AI)."""
import io
import json

import pymupdf
import pytest
from PIL import Image

from app.models import Chapter, Formula
from app.services import formula_sheet as sheet
from app.services import gemini_service as gem
from app.services import tutor

PROSE = "Photosynthesis turns light energy into chemical energy stored in glucose, mostly in the leaves."


def _png(w: int, h: int) -> bytes:
    buf = io.BytesIO()
    Image.new("RGB", (w, h), "white").save(buf, "PNG")
    return buf.getvalue()


def make_book(path, pages):
    """pages: a list of "prose" | "equals" | "symbol" | "strip" | "photo" | "blank"."""
    doc = pymupdf.open()
    for kind in pages:
        page = doc.new_page()
        if kind != "blank":
            page.insert_text((72, 72), PROSE, fontsize=10)
        if kind == "equals":
            page.insert_text((72, 120), "The ideal gas law: PV = nRT", fontsize=10)
        elif kind == "symbol":
            page.insert_text((72, 120), "abg", fontsize=10, fontname="symb")  # alpha beta gamma in the Symbol font
        elif kind == "strip":
            page.insert_image(pymupdf.Rect(150, 300, 450, 330), stream=_png(600, 60))
        elif kind == "photo":
            page.insert_image(pymupdf.Rect(100, 200, 500, 500), stream=_png(400, 300))
    doc.set_toc([[1, "Gases", 1], [1, "Light", 4]])
    doc.set_metadata({"title": "Science"})
    doc.save(path)
    return path


def test_pages_with_formulas_are_found(tmp_path):
    path = make_book(tmp_path / "s.pdf", ["prose", "equals", "symbol", "strip", "photo", "blank"])
    assert sheet.formula_pages(path) == [2, 3, 4, 6]  # not plain prose, not a photo; a blank page may be scanned


def test_the_same_formula_counts_once():
    assert sheet.key(r"\left( a + b \right)^2") == sheet.key(r"(a+b)^2")
    assert sheet.key(r"E = mc^2") != sheet.key(r"E = mc^3")
    assert sheet.batches(list(range(1, 46)), 20) == [list(range(1, 21)), list(range(21, 41)), list(range(41, 46))]


def test_the_sheet_is_grouped_by_chapter():
    chapters = [Chapter(id=1, book_id=1, title="Gases", level=1, start_page=1, end_page=3), Chapter(id=2, book_id=1, title="Light", level=1, start_page=4, end_page=9)]
    formulas = [
        Formula(id=2, book_id=1, page=5, name="Energy of a photon", latex="E = hf", symbols="$h$ Planck's constant"),
        Formula(id=1, book_id=1, page=2, name="Ideal gas law", latex="PV = nRT"),
        Formula(id=3, book_id=1, page=None, name="", latex="c = f\\lambda"),
    ]
    md = sheet.sheet_markdown(formulas, chapters)
    assert md.index("## Gases") < md.index("Ideal gas law") < md.index("## Light") < md.index("Energy of a photon") < md.index("## Other pages")
    assert "**Ideal gas law** · p. 2\n\n$$\nPV = nRT\n$$" in md
    assert "$h$ Planck's constant" in md and "**Formula**\n\n$$\nc = f\\lambda\n$$" in md
    assert "##" not in sheet.sheet_markdown(formulas, [])  # a book without chapters gets one list


def test_the_ai_reply_is_cleaned_up():
    r = gem.parse_formulas('```json\n{"formulas": [{"name": "Energy", "latex": "$$E=mc^2$$", "page": 3}, {"latex": " "}]}\n```')
    assert [(f.name, f.latex, f.page) for f in r.formulas] == [("Energy", "E=mc^2", 3)]
    with pytest.raises(gem.GeminiError, match="garbled"):
        gem.parse_formulas("not json")


def _events(r) -> list[dict]:
    assert r.status_code == 200, r.text
    return [json.loads(line[6:]) for line in r.text.splitlines() if line.startswith("data: ")]


@pytest.fixture
def book(client, tmp_path, monkeypatch):
    monkeypatch.setattr(sheet, "BATCH_PAGES", 2)
    path = make_book(tmp_path / "sci.pdf", ["equals", "equals", "prose", "equals", "equals", "prose"])
    with open(path, "rb") as f:
        b = client.post("/api/books", files={"file": ("sci.pdf", f, "application/pdf")}).json()
    yield b
    client.delete(f"/api/books/{b['id']}")


def fake_ai(calls, fail_on=None):
    def run(title, texts, pictures):
        pages = [p for p, _t in texts]
        calls.append(pages)
        assert [p for p, _j in pictures] == pages and pictures[0][1][:2] == b"\xff\xd8"  # a JPEG of each page
        if fail_on and pages[0] == fail_on:
            raise gem.GeminiError("Gemini's free limit was reached.", "rate_limit")
        found = [gem.SheetFormula(name=f"Law {p}", latex=f"x_{p} = {p}", page=p) for p in pages]
        found.append(gem.SheetFormula(name="Again", latex="x_1=1", page=pages[0]))  # a repeat of x_1 = 1
        return gem.FormulaList(formulas=found), "Gemini (fake)", None

    return run


def test_a_sheet_is_made_and_written_into_a_note(client, book, monkeypatch):
    calls = []
    monkeypatch.setattr(tutor, "formula_batch", fake_ai(calls))
    ev = _events(client.post(f"/api/books/{book['id']}/formulas", json={}))
    assert ev[0] == {"stage": "looking"}
    assert ev[1]["plan"] == {"pages": 4, "todo": 4, "batches": 2, "found": 0}
    assert calls == [[1, 2], [4, 5]]  # prose pages never go to the AI
    done = ev[-1]
    assert done["done"] and done["count"] == 4 and done["left"] == 0  # the repeat of x_1 = 1 counted once
    note = client.get(f"/api/notebooks/{done['note_id']}").json()
    assert note["title"] == "Formula sheet" and note["book_id"] == book["id"]
    assert note["content"].index("## Gases") < note["content"].index("**Law 1** · p. 1") < note["content"].index("## Light")
    assert client.get(f"/api/books/{book['id']}/formulas").json() == {"count": 4, "note_id": done["note_id"], "pages_read": 4, "running": False}

    # Running it again reads nothing new and keeps the same note.
    calls.clear()
    again = _events(client.post(f"/api/books/{book['id']}/formulas", json={}))
    assert calls == [] and again[-1]["note_id"] == done["note_id"] and again[-1]["count"] == 4


def test_a_run_cut_short_carries_on_next_time(client, book, monkeypatch):
    calls = []
    monkeypatch.setattr(tutor, "formula_batch", fake_ai(calls, fail_on=4))
    ev = _events(client.post(f"/api/books/{book['id']}/formulas", json={}))
    err = ev[-1]
    assert err["kind"] == "rate_limit" and err["count"] == 2 and err["left"] == 2 and err["note_id"]
    assert "Law 2" in client.get(f"/api/notebooks/{err['note_id']}").json()["content"]

    calls.clear()
    monkeypatch.setattr(tutor, "formula_batch", fake_ai(calls))
    ev = _events(client.post(f"/api/books/{book['id']}/formulas", json={}))
    assert calls == [[4, 5]] and ev[-1]["count"] == 4 and ev[-1]["note_id"] == err["note_id"]


def test_a_note_the_student_changed_is_left_alone(client, book, monkeypatch):
    monkeypatch.setattr(tutor, "formula_batch", fake_ai([]))
    first = _events(client.post(f"/api/books/{book['id']}/formulas", json={}))[-1]["note_id"]
    client.put(f"/api/notebooks/{first}", json={"content": "My own notes on the formulas."})
    second = _events(client.post(f"/api/books/{book['id']}/formulas", json={"fresh": True}))[-1]
    assert second["note_id"] != first and second["count"] == 4
    assert client.get(f"/api/notebooks/{first}").json()["content"] == "My own notes on the formulas."

    # A deleted sheet note is made again.
    client.delete(f"/api/notebooks/{second['note_id']}")
    third = _events(client.post(f"/api/books/{book['id']}/formulas", json={}))[-1]
    assert third["note_id"] != first and "Law 5" in client.get(f"/api/notebooks/{third['note_id']}").json()["content"]


def test_removing_the_book_removes_its_formulas(client, tmp_path, monkeypatch):
    from sqlmodel import Session, select

    from app.db import engine

    monkeypatch.setattr(tutor, "formula_batch", fake_ai([]))
    path = make_book(tmp_path / "x.pdf", ["equals"])
    with open(path, "rb") as f:
        b = client.post("/api/books", files={"file": ("x.pdf", f, "application/pdf")}).json()
    _events(client.post(f"/api/books/{b['id']}/formulas", json={}))
    client.delete(f"/api/books/{b['id']}")
    with Session(engine) as s:
        assert not s.exec(select(Formula).where(Formula.book_id == b["id"])).all()


def test_a_new_run_takes_over(client, book, monkeypatch):
    """Closing the dialog and opening it again starts a new run; the old one stops before its next batch."""
    from app.routers import formulas

    calls = []
    monkeypatch.setattr(tutor, "formula_batch", fake_ai(calls))
    old = formulas.run_sheet(book["id"], formulas.book_path(_book(book["id"])), "Science", False)
    assert json.loads(next(old)[6:]) == {"stage": "looking"}
    next(old), next(old)  # the plan, then batch 1 of 2 is about to be read
    assert client.get(f"/api/books/{book['id']}/formulas").json()["running"] is True

    new = _events(client.post(f"/api/books/{book['id']}/formulas", json={}))  # reads both batches itself
    assert new[-1]["done"] and new[-1]["count"] == 4
    rest = [json.loads(e[6:]) for e in old]  # the old run finishes the batch it was on, then stops
    assert [list(e) for e in rest] == [["found", "added", "provider"]]
    assert calls == [[1, 2], [4, 5], [1, 2]]
    assert len(client.get("/api/notebooks", params={"book_id": book["id"]}).json()) == 1  # one sheet, not two
    assert client.get(f"/api/books/{book['id']}/formulas").json()["running"] is False


def test_a_run_dropped_before_it_starts_leaves_no_mark(client, book, monkeypatch):
    from app.routers import formulas

    formulas.run_sheet(book["id"], formulas.book_path(_book(book["id"])), "Science", False)  # never iterated
    assert client.get(f"/api/books/{book['id']}/formulas").json()["running"] is False


def _book(book_id):
    from sqlmodel import Session

    from app.db import engine
    from app.models import Book

    with Session(engine) as s:
        return s.get(Book, book_id)
