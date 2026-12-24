"""Highlights summary: grouping highlights by chapter, the text around each, the checks on the AI's reply, and
the endpoint (with a stand-in AI) that writes them into a note and only rewrites what changed."""
import json
import re

import pymupdf
import pytest

from app.models import Chapter, Highlight
from app.services import gemini_service as gem
from app.services import highlight_summary as hs
from app.services import tutor

PAGES = [
    "Cells are the basic unit of life. The cell membrane controls what enters and leaves the cell. It is made of a phospholipid bilayer.",
    "Mitochondria release energy from glucose in respiration. This is why they are called the powerhouse of the cell. Muscle cells have many.",
    "Photosynthesis takes place in chloroplasts. Light energy is converted into chemical energy stored in glucose. Oxygen is released.",
    "The rate of photosynthesis is limited by light intensity, carbon dioxide and temperature. Whichever is in shortest supply limits it.",
]


def make_book(path):
    doc = pymupdf.open()
    for text in PAGES:
        doc.new_page().insert_textbox(pymupdf.Rect(72, 72, 520, 400), text, fontsize=11)
    doc.set_toc([[1, "Cells", 1], [1, "Plants", 3]])
    doc.set_metadata({"title": "Biology"})
    doc.save(path)
    return path


def _events(r) -> list[dict]:
    assert r.status_code == 200, r.text
    return [json.loads(line[6:]) for line in r.text.splitlines() if line.startswith("data: ")]


def fake_ai(calls, fail_on=None, lazy=False):
    """Answers with the highlights as bullet points (or, lazily, with something else entirely)."""

    def stream(inp):
        calls.append(inp)
        found = re.findall(r"^\[\d+\] Page (\d+)\n(?:Before it: .*\n)?HIGHLIGHTED: (.+)$", inp.question, re.M)
        if fail_on and any(text.startswith(fail_on) for _p, text in found):
            raise gem.GeminiError("Gemini's free limit was reached.", "rate_limit")
        yield {"provider": "Gemini (stand-in)"}
        if lazy and "REMINDER" not in inp.question and hs.REMINDER not in inp.question:
            yield {"t": "### Notes\n\nSome general thoughts about biology."}
            return
        chapter = re.search(r'^Chapter: "(.+)"$', inp.question, re.M)
        if chapter:
            yield {"t": f"## {chapter.group(1)}\n\n"}  # models like to repeat the heading they were given
        yield {"t": "### Key points\n\n" + "\n".join(f"- {text} (p. {page})" for page, text in found)}

    return stream


@pytest.fixture
def book(client, tmp_path):
    with open(make_book(tmp_path / "bio.pdf"), "rb") as f:
        b = client.post("/api/books", files={"file": ("bio.pdf", f, "application/pdf")}).json()
    yield b
    client.delete(f"/api/books/{b['id']}")


def highlight(client, book_id, page, text, note=""):
    r = client.post(f"/api/books/{book_id}/highlights", json={"page": page, "text": text, "rects": [[0.1, 0.1, 0.5, 0.15]], "note": note})
    assert r.status_code == 200, r.text
    return r.json()


def _hl(id, page, text, note=""):
    return Highlight(id=id, book_id=1, page=page, text=text, note=note)


CHAPTERS = [Chapter(id=1, book_id=1, title="Cells", level=1, start_page=1, end_page=2), Chapter(id=2, book_id=1, title="Plants", level=1, start_page=3, end_page=4)]


def test_highlights_are_grouped_by_chapter_in_page_order(monkeypatch):
    hl = [_hl(3, 3, "Photosynthesis takes place in chloroplasts"), _hl(1, 1, "The cell membrane"), _hl(2, 2, "Mitochondria"), _hl(4, 4, "  ")]
    got = hs.parts(hl, CHAPTERS)
    assert [(p.heading, [h.id for h in p.highlights]) for p in got] == [("Cells", [1, 2]), ("Plants", [3])]  # empty text left out
    assert got[0].key == hs.parts(list(reversed(hl)), CHAPTERS)[0].key  # the key is what was highlighted

    # No chapters: no headings.
    assert [p.heading for p in hs.parts(hl, [])] == [""]

    # A long chapter is split into parts under one heading.
    many = [_hl(i, 1, f"Point number {i} about membranes") for i in range(1, 6)]
    monkeypatch.setattr(hs, "PART_CHARS", 2 * hs._size(many[0]) + 1)
    long = hs.parts(many, CHAPTERS)
    assert [len(p.highlights) for p in long] == [2, 2, 1] and {p.group for p in long} == {0}
    assert [(p.piece, p.pieces) for p in long] == [(1, 3), (2, 3), (3, 3)]


def test_the_text_around_a_highlight_is_found():
    page = PAGES[1] + " " + "Filler sentence here. " * 20
    before, after = hs.around(page, "the powerhouse\nof the cell")
    assert before.endswith("This is why they are called")
    assert after.startswith(". Muscle cells have many.") and after.endswith(".")
    assert hs.around(page, "not on this page at all") == ("", "")


def test_the_reply_is_tidied_and_checked():
    md = hs.tidy("```markdown\n## Cells\n\n# The membrane\nIt controls what enters.\n### Detail\n```", "Cells")
    assert md == "### The membrane\n\nIt controls what enters.\n\n### Detail"
    hl = [_hl(1, 1, "The cell membrane controls what enters and leaves")]
    assert hs.coverage(hl, "The **cell membrane** controls what enters and leaves the cell (p. 1)") == 1.0
    assert hs.coverage(hl, "Cells have a boundary.") < hs.MIN_COVERAGE


def test_a_summary_is_written_into_a_note(client, book, monkeypatch):
    calls = []
    monkeypatch.setattr(tutor, "stream_answer", fake_ai(calls))
    highlight(client, book["id"], 3, "Light energy is converted into chemical energy", note="exam!")
    highlight(client, book["id"], 1, "The cell membrane controls what enters and leaves the cell.")
    highlight(client, book["id"], 2, "Mitochondria release energy from glucose in respiration.")

    ev = _events(client.post(f"/api/books/{book['id']}/highlights/summary", json={}))
    assert ev[0]["plan"] == {"highlights": 3, "parts": 2, "todo": 2}
    assert ev[1] == {"part": 1, "of": 2, "heading": "Cells", "from": 1, "to": 2}
    done = ev[-1]
    assert done["done"] and done["highlights"] == 3 and done["note_id"]

    first = calls[0]
    assert first.mode == "highlights" and first.system == hs.SYSTEM and tutor.is_deep(first)
    assert 'Book: "Biology"' in first.question and 'Chapter: "Cells"' in first.question
    assert "After it: It is made of a phospholipid bilayer." in first.question  # the text around the highlight
    assert "Student's note: exam!" in calls[1].question

    note = client.get(f"/api/notebooks/{done['note_id']}").json()
    assert note["title"] == "Highlights summary" and note["book_id"] == book["id"]
    content = note["content"]
    assert content.count("## Cells") == 1  # the repeated heading was dropped
    assert content.index("## Cells") < content.index("The cell membrane") < content.index("Mitochondria") < content.index("## Plants") < content.index("Light energy")
    state = client.get(f"/api/books/{book['id']}/highlights/summary").json()
    assert state == {"highlights": 3, "parts": 2, "written": 2, "note_id": done["note_id"], "running": False}

    # Nothing new: nothing is asked, and the note stays the same.
    calls.clear()
    again = _events(client.post(f"/api/books/{book['id']}/highlights/summary", json={}))
    assert calls == [] and again[0]["plan"]["todo"] == 0 and again[-1]["note_id"] == done["note_id"]

    # One more highlight in Plants: only that chapter is written again.
    highlight(client, book["id"], 4, "The rate of photosynthesis is limited by light intensity")
    more = _events(client.post(f"/api/books/{book['id']}/highlights/summary", json={}))
    assert more[0]["plan"] == {"highlights": 4, "parts": 2, "todo": 1} and len(calls) == 1 and 'Chapter: "Plants"' in calls[0].question
    content = client.get(f"/api/notebooks/{done['note_id']}").json()["content"]
    assert "The cell membrane" in content and "limited by light intensity" in content

    # Make it again: every part.
    calls.clear()
    _events(client.post(f"/api/books/{book['id']}/highlights/summary", json={"fresh": True}))
    assert len(calls) == 2


def test_a_reply_that_strays_from_the_highlights_is_asked_for_again(client, book, monkeypatch):
    calls = []
    monkeypatch.setattr(tutor, "stream_answer", fake_ai(calls, lazy=True))
    highlight(client, book["id"], 1, "The cell membrane controls what enters and leaves the cell.")
    done = _events(client.post(f"/api/books/{book['id']}/highlights/summary", json={}))[-1]
    assert len(calls) == 2 and hs.REMINDER in calls[1].question
    content = client.get(f"/api/notebooks/{done['note_id']}").json()["content"]
    assert "The cell membrane controls" in content and "general thoughts" not in content


def test_a_run_cut_short_carries_on_next_time(client, book, monkeypatch):
    calls = []
    monkeypatch.setattr(tutor, "stream_answer", fake_ai(calls, fail_on="Light"))
    highlight(client, book["id"], 1, "The cell membrane controls what enters and leaves the cell.")
    highlight(client, book["id"], 3, "Light energy is converted into chemical energy")
    err = _events(client.post(f"/api/books/{book['id']}/highlights/summary", json={}))[-1]
    assert err["kind"] == "rate_limit" and err["left"] == 1 and err["note_id"]
    content = client.get(f"/api/notebooks/{err['note_id']}").json()["content"]
    assert "The cell membrane" in content and "## Plants" not in content

    calls.clear()
    monkeypatch.setattr(tutor, "stream_answer", fake_ai(calls))
    done = _events(client.post(f"/api/books/{book['id']}/highlights/summary", json={}))[-1]
    assert len(calls) == 1 and 'Chapter: "Plants"' in calls[0].question
    assert done["note_id"] == err["note_id"] and "Light energy" in client.get(f"/api/notebooks/{done['note_id']}").json()["content"]


def test_a_note_the_student_changed_is_left_alone(client, book, monkeypatch):
    monkeypatch.setattr(tutor, "stream_answer", fake_ai([]))
    highlight(client, book["id"], 1, "The cell membrane controls what enters and leaves the cell.")
    first = _events(client.post(f"/api/books/{book['id']}/highlights/summary", json={}))[-1]["note_id"]
    client.put(f"/api/notebooks/{first}", json={"content": "My own version."})
    highlight(client, book["id"], 2, "Mitochondria release energy from glucose in respiration.")
    second = _events(client.post(f"/api/books/{book['id']}/highlights/summary", json={}))[-1]["note_id"]
    assert second != first and client.get(f"/api/notebooks/{first}").json()["content"] == "My own version."
    assert "Mitochondria" in client.get(f"/api/notebooks/{second}").json()["content"]


def test_no_highlights_means_no_note(client, book, monkeypatch):
    calls = []
    monkeypatch.setattr(tutor, "stream_answer", fake_ai(calls))
    ev = _events(client.post(f"/api/books/{book['id']}/highlights/summary", json={}))
    assert ev == [{"plan": {"highlights": 0, "parts": 0, "todo": 0}}, {"done": True, "highlights": 0, "parts": 0, "note_id": None}]
    assert calls == []


def test_removing_the_book_removes_its_summary(client, tmp_path, monkeypatch):
    from sqlmodel import Session

    from app.db import engine
    from app.models import HighlightRecap

    monkeypatch.setattr(tutor, "stream_answer", fake_ai([]))
    with open(make_book(tmp_path / "x.pdf"), "rb") as f:
        b = client.post("/api/books", files={"file": ("x.pdf", f, "application/pdf")}).json()
    highlight(client, b["id"], 1, "The cell membrane controls what enters and leaves the cell.")
    _events(client.post(f"/api/books/{b['id']}/highlights/summary", json={}))
    client.delete(f"/api/books/{b['id']}")
    with Session(engine) as s:
        assert s.get(HighlightRecap, b["id"]) is None


def test_a_new_run_takes_over(client, book, monkeypatch):
    from app.routers import highlight_summary as route

    calls = []
    monkeypatch.setattr(tutor, "stream_answer", fake_ai(calls))
    highlight(client, book["id"], 1, "The cell membrane controls what enters and leaves the cell.")
    highlight(client, book["id"], 3, "Light energy is converted into chemical energy")
    old = route.run_summary(book["id"], route.book_path(_book(book["id"])), "Biology", False)
    next(old), next(old)  # the plan, then part 1 of 2 is about to be written
    assert client.get(f"/api/books/{book['id']}/highlights/summary").json()["running"] is True

    new = _events(client.post(f"/api/books/{book['id']}/highlights/summary", json={}))
    assert new[-1]["done"]
    rest = [json.loads(e[6:]) for e in old]  # the old run finishes the part it was on, then stops
    assert [sorted(e) for e in rest] == [["note_id", "provider", "written"]]
    assert len(client.get("/api/notebooks", params={"book_id": book["id"]}).json()) == 1
    assert client.get(f"/api/books/{book['id']}/highlights/summary").json()["running"] is False


def _book(book_id):
    from sqlmodel import Session

    from app.db import engine
    from app.models import Book

    with Session(engine) as s:
        return s.get(Book, book_id)
