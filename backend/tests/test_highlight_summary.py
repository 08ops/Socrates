"""Notes from highlights: grouping highlights by chapter, the text around each, the checks on the AI's reply,
finding a chapter's place in the student's note, and the endpoint (with a stand-in AI) that adds notes for the
highlights not yet in a note, without changing what the student wrote."""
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
    md = hs.tidy("```markdown\n## Cells\n\n# The membrane\nIt controls what enters (p. 1).\n### Detail\n```", "Cells")
    assert md == "### The membrane\n\nIt controls what enters.\n\n##### Detail"  # levels kept relative, no page refs
    hl = [_hl(1, 1, "The cell membrane controls what enters and leaves")]
    assert hs.coverage(hl, "The **cell membrane** controls what enters and leaves the cell") == 1.0
    assert hs.coverage(hl, "Cells have a boundary.") < hs.MIN_COVERAGE


def test_a_chapter_is_found_in_the_students_note():
    assert hs.same_title("Chapter 3: Cells", "Cells") and hs.same_title("3.1 **Cells** and tissues", "Cells")
    assert not hs.same_title("Plants", "Cells") and not hs.same_title("Cellsius", "Cells")
    note = "# My biology\n\nIntro.\n\n## Chapter 1: Cells\n\nMine about cells. ![x](/a.png)\n\n### Membranes\n\nMore.\n\n## Plants\n\nPlants make food.\n"
    assert hs.find_section(note, "Cells")[2] == 2
    seen = hs.existing_notes(note, "Cells")
    assert seen.startswith("## Chapter 1: Cells") and "### Membranes" in seen and "Plants make food" not in seen and "[picture]" in seen
    assert hs.existing_notes(note, "Genetics") == note.strip().replace("![x](/a.png)", "[picture]")  # no section: the whole note


def test_notes_go_into_the_chapters_section_or_a_new_one_in_order():
    note = "# My biology\n\n## Cells\n\nMine about cells.\n\n\n## Plants\n\nPlants make food.\n"
    out = hs.add_to_note(note, "Cells", "### Membranes\n\nThey control entry.", ["Cells", "Plants", "Genetics"])
    assert out == "# My biology\n\n## Cells\n\nMine about cells.\n\n### Membranes\n\nThey control entry.\n\n## Plants\n\nPlants make food.\n"

    only_plants = "## Plants\n\nPlants make food.\n"
    out = hs.add_to_note(only_plants, "Cells", "### Membranes\n\nThey control entry.", ["Cells", "Plants"])
    assert out == "## Cells\n\n### Membranes\n\nThey control entry.\n\n## Plants\n\nPlants make food.\n"
    out = hs.add_to_note(only_plants, "Genetics", "### Genes\n\nUnits.", ["Cells", "Plants", "Genetics"])
    assert out.endswith("Plants make food.\n\n## Genetics\n\n### Genes\n\nUnits.\n")

    in_h1 = "# Cells\n\nMine.\n\n# Plants\n\nTheirs.\n"  # chapters at level 1: topics go in at level 2
    assert "Mine.\n\n## Membranes\n\nThey control entry.\n\n# Plants" in hs.add_to_note(in_h1, "Cells", "### Membranes\n\nThey control entry.", ["Cells", "Plants"])
    assert hs.add_to_note("", "Cells", "### A\n\nB.", ["Cells"]) == "## Cells\n\n### A\n\nB.\n"
    assert hs.add_to_note("Loose notes.", "", "### A\n\nB.", []) == "Loose notes.\n\n### A\n\nB.\n"


def add(client, draft_id):
    """Add the preview to its note, as the Add button does; the note's id."""
    r = client.post(f"/api/drafts/{draft_id}/apply")
    assert r.status_code == 200, r.text
    return r.json()["note_id"]


def new_note(client, book_id, content, title="Biology notes"):
    r = client.post("/api/notebooks", json={"book_id": book_id, "title": title, "content": content})
    assert r.status_code == 200, r.text
    return r.json()["id"]


def test_notes_are_added_to_the_students_note(client, book, monkeypatch):
    calls = []
    monkeypatch.setattr(tutor, "stream_answer", fake_ai(calls))
    mine = "# Cells\n\nMy own line about cells.\n\n# Plants\n\nPlants make food.\n"
    nid = new_note(client, book["id"], mine)
    highlight(client, book["id"], 3, "Light energy is converted into chemical energy", note="exam!")
    highlight(client, book["id"], 1, "The cell membrane controls what enters and leaves the cell.")
    highlight(client, book["id"], 2, "Mitochondria release energy from glucose in respiration.")

    state = client.get(f"/api/books/{book['id']}/highlights/summary").json()
    assert state["highlights"] == 3 and state["last_note_id"] is None and state["running"] is False
    assert {"id": nid, "title": "Biology notes", "folder": False, "new": 3}.items() <= next(n for n in state["notes"] if n["id"] == nid).items()

    ev = _events(client.post(f"/api/books/{book['id']}/highlights/summary", json={"note_id": nid}))
    assert ev[0]["plan"] == {"highlights": 3, "new": 3, "parts": 2}
    assert ev[1] == {"part": 1, "of": 2, "heading": "Cells", "from": 1, "to": 2}
    done = ev[-1]
    assert done == {"done": True, "highlights": 3, "added": 3, "draft_id": done["draft_id"]}
    # Written into a preview first: the note is as it was until the preview is added.
    assert client.get(f"/api/notebooks/{nid}").json()["content"] == mine
    draft = client.get(f"/api/books/{book['id']}/drafts/highlights").json()
    assert draft["id"] == done["draft_id"] and draft["note_id"] == nid and [p["heading"] for p in draft["parts"]] == ["Cells", "Plants"]
    assert draft["parts"][0]["pages"] == [1, 2] and "The cell membrane" in draft["parts"][0]["markdown"] and draft["running"] is False
    state = client.get(f"/api/books/{book['id']}/highlights/summary").json()
    assert state["draft"] == {"id": draft["id"], "note_id": nid, "parts": 2}
    assert next(n for n in state["notes"] if n["id"] == nid)["new"] == 0  # waiting in the preview
    assert add(client, draft["id"]) == nid
    assert client.get(f"/api/books/{book['id']}/drafts/highlights").json() is None

    first = calls[0]
    assert first.mode == "highlights" and first.system == hs.SYSTEM and tutor.is_deep(first)
    assert 'Book: "Biology"' in first.question and 'Chapter: "Cells"' in first.question
    assert "My own line about cells." in first.question and "Plants make food." not in first.question  # the chapter's section
    assert "After it: It is made of a phospholipid bilayer." in first.question
    assert "Plants make food." in calls[1].question and "Student's note: exam!" in calls[1].question

    content = client.get(f"/api/notebooks/{nid}").json()["content"]
    assert content.startswith(mine.split("# Plants")[0].rstrip())  # the student's writing is as it was
    order = ["# Cells", "My own line about cells.", "## Key points", "The cell membrane", "Mitochondria", "# Plants", "Plants make food.", "Light energy"]
    assert [content.index(x) for x in order] == sorted(content.index(x) for x in order)
    assert content.count("# Cells") == 1 and "(p. " not in content
    state = client.get(f"/api/books/{book['id']}/highlights/summary").json()
    assert state["last_note_id"] == nid and next(n for n in state["notes"] if n["id"] == nid)["new"] == 0

    # Nothing new for this note: nothing is asked.
    calls.clear()
    again = _events(client.post(f"/api/books/{book['id']}/highlights/summary", json={"note_id": nid}))
    assert calls == [] and again[0]["plan"]["new"] == 0 and again[-1]["draft_id"] is None
    assert client.get(f"/api/notebooks/{nid}").json()["content"] == content

    # One more highlight: only it is written, into its chapter.
    highlight(client, book["id"], 4, "The rate of photosynthesis is limited by light intensity")
    more = _events(client.post(f"/api/books/{book['id']}/highlights/summary", json={"note_id": nid}))
    assert more[0]["plan"] == {"highlights": 4, "new": 1, "parts": 1} and len(calls) == 1
    assert "limited by light intensity" in calls[0].question and "Mitochondria release" not in calls[0].question
    add(client, more[-1]["draft_id"])
    assert client.get(f"/api/notebooks/{nid}").json()["content"].rstrip().endswith("limited by light intensity")


def test_a_new_note_gets_every_highlight(client, book, monkeypatch):
    monkeypatch.setattr(tutor, "stream_answer", fake_ai([]))
    highlight(client, book["id"], 1, "The cell membrane controls what enters and leaves the cell.")
    highlight(client, book["id"], 3, "Light energy is converted into chemical energy")
    done = _events(client.post(f"/api/books/{book['id']}/highlights/summary", json={}))[-1]
    first = add(client, done["draft_id"])
    note = client.get(f"/api/notebooks/{first}").json()
    assert note["title"] == hs.TITLE and note["book_id"] == book["id"]
    assert note["content"].index("## Cells") < note["content"].index("The cell membrane") < note["content"].index("## Plants")
    second = _events(client.post(f"/api/books/{book['id']}/highlights/summary", json={"note_id": None}))[-1]
    assert second["added"] == 2 and add(client, second["draft_id"]) != first  # another new note: all of them again


def test_what_the_student_saves_meanwhile_is_kept(client, book, monkeypatch):
    nid = new_note(client, book["id"], "## Cells\n\nFirst thought.\n")
    inner = fake_ai([])

    def typing_meanwhile(inp):
        client.put(f"/api/notebooks/{nid}", json={"content": "## Cells\n\nFirst thought.\n\nTyped while it wrote.\n"})
        yield from inner(inp)

    monkeypatch.setattr(tutor, "stream_answer", typing_meanwhile)
    highlight(client, book["id"], 1, "The cell membrane controls what enters and leaves the cell.")
    done = _events(client.post(f"/api/books/{book['id']}/highlights/summary", json={"note_id": nid}))[-1]
    client.put(f"/api/notebooks/{nid}", json={"content": "## Cells\n\nFirst thought.\n\nTyped while it wrote.\n\nAnd while reading the preview.\n"})
    add(client, done["draft_id"])
    content = client.get(f"/api/notebooks/{nid}").json()["content"]
    assert "And while reading the preview." in content and content.index("And while reading the preview.") < content.index("The cell membrane")


def test_only_the_books_and_its_folders_notes(client, book, monkeypatch, tmp_path):
    monkeypatch.setattr(tutor, "stream_answer", fake_ai([]))
    highlight(client, book["id"], 1, "The cell membrane controls what enters and leaves the cell.")
    with open(make_book(tmp_path / "other.pdf"), "rb") as f:
        other = client.post("/api/books", files={"file": ("other.pdf", f, "application/pdf")}).json()
    theirs = new_note(client, other["id"], "Other book.")
    old = new_note(client, book["id"], '{"type": "doc", "content": []}')  # from before Markdown
    ids = {n["id"] for n in client.get(f"/api/books/{book['id']}/highlights/summary").json()["notes"]}
    assert theirs not in ids and old not in ids
    ev = _events(client.post(f"/api/books/{book['id']}/highlights/summary", json={"note_id": theirs}))
    assert ev[-1]["kind"] == "note" and client.get(f"/api/notebooks/{theirs}").json()["content"] == "Other book."

    folder = client.post("/api/folders", json={"name": f"Bio {tmp_path.name}"}).json()
    client.patch(f"/api/books/{book['id']}", json={"folder_id": folder["id"]})
    shared = client.post("/api/notebooks", json={"folder_id": folder["id"], "title": "Folder notes", "content": ""}).json()["id"]
    assert shared in {n["id"] for n in client.get(f"/api/books/{book['id']}/highlights/summary").json()["notes"]}
    done = _events(client.post(f"/api/books/{book['id']}/highlights/summary", json={"note_id": shared}))[-1]
    assert done["done"] and add(client, done["draft_id"]) == shared
    client.delete(f"/api/books/{other['id']}")
    client.patch(f"/api/books/{book['id']}", json={"folder_id": None})
    client.delete(f"/api/folders/{folder['id']}")


def test_a_reply_that_strays_from_the_highlights_is_asked_for_again(client, book, monkeypatch):
    calls = []
    monkeypatch.setattr(tutor, "stream_answer", fake_ai(calls, lazy=True))
    highlight(client, book["id"], 1, "The cell membrane controls what enters and leaves the cell.")
    done = _events(client.post(f"/api/books/{book['id']}/highlights/summary", json={}))[-1]
    assert len(calls) == 2 and hs.REMINDER in calls[1].question
    content = client.get(f"/api/notebooks/{add(client, done['draft_id'])}").json()["content"]
    assert "The cell membrane controls" in content and "general thoughts" not in content


def test_a_run_cut_short_carries_on_next_time(client, book, monkeypatch):
    calls = []
    monkeypatch.setattr(tutor, "stream_answer", fake_ai(calls, fail_on="Light"))
    highlight(client, book["id"], 1, "The cell membrane controls what enters and leaves the cell.")
    highlight(client, book["id"], 3, "Light energy is converted into chemical energy")
    err = _events(client.post(f"/api/books/{book['id']}/highlights/summary", json={}))[-1]
    assert err["kind"] == "rate_limit" and err["left"] == 1 and err["draft_id"]
    draft = client.get(f"/api/books/{book['id']}/drafts/highlights").json()
    assert [p["heading"] for p in draft["parts"]] == ["Cells"] and draft["note_id"] is None  # what was written waits

    calls.clear()
    monkeypatch.setattr(tutor, "stream_answer", fake_ai(calls))
    other = new_note(client, book["id"], "")
    assert _events(client.post(f"/api/books/{book['id']}/highlights/summary", json={"note_id": other}))[-1]["kind"] == "draft"
    done = _events(client.post(f"/api/books/{book['id']}/highlights/summary", json={}))[-1]
    assert len(calls) == 1 and 'Chapter: "Plants"' in calls[0].question  # carries on after the preview's part
    assert done["draft_id"] == err["draft_id"]
    content = client.get(f"/api/notebooks/{add(client, done['draft_id'])}").json()["content"]
    assert content.count("The cell membrane") == 1 and "Light energy" in content


def test_no_highlights_means_no_note(client, book, monkeypatch):
    calls = []
    monkeypatch.setattr(tutor, "stream_answer", fake_ai(calls))
    ev = _events(client.post(f"/api/books/{book['id']}/highlights/summary", json={}))
    assert ev == [{"plan": {"highlights": 0, "new": 0, "parts": 0}}, {"done": True, "highlights": 0, "added": 0, "draft_id": None}]
    assert calls == []


def test_removing_the_book_removes_its_summary(client, tmp_path, monkeypatch):
    from sqlmodel import Session

    from app.db import engine
    from app.models import Draft, HighlightRecap

    monkeypatch.setattr(tutor, "stream_answer", fake_ai([]))
    with open(make_book(tmp_path / "x.pdf"), "rb") as f:
        b = client.post("/api/books", files={"file": ("x.pdf", f, "application/pdf")}).json()
    highlight(client, b["id"], 1, "The cell membrane controls what enters and leaves the cell.")
    highlight(client, b["id"], 3, "Light energy is converted into chemical energy")
    add(client, _events(client.post(f"/api/books/{b['id']}/highlights/summary", json={}))[-1]["draft_id"])
    highlight(client, b["id"], 4, "The rate of photosynthesis is limited by light intensity")
    draft_id = _events(client.post(f"/api/books/{b['id']}/highlights/summary", json={}))[-1]["draft_id"]
    client.delete(f"/api/books/{b['id']}")
    with Session(engine) as s:
        assert s.get(HighlightRecap, b["id"]) is None and s.get(Draft, draft_id) is None


def test_a_new_run_takes_over(client, book, monkeypatch):
    from app.routers import highlight_summary as route

    calls = []
    monkeypatch.setattr(tutor, "stream_answer", fake_ai(calls))
    nid = new_note(client, book["id"], "")
    highlight(client, book["id"], 1, "The cell membrane controls what enters and leaves the cell.")
    highlight(client, book["id"], 3, "Light energy is converted into chemical energy")
    old = route.run_summary(book["id"], route.book_path(_book(book["id"])), "Biology", nid)
    next(old), next(old)  # the plan, then part 1 of 2 is about to be written
    assert client.get(f"/api/books/{book['id']}/highlights/summary").json()["running"] is True

    new = _events(client.post(f"/api/books/{book['id']}/highlights/summary", json={"note_id": nid}))
    assert new[-1]["done"]
    assert list(old) == []  # the old run drops what it was writing: the new one has written it
    add(client, new[-1]["draft_id"])
    content = client.get(f"/api/notebooks/{nid}").json()["content"]
    assert content.count("The cell membrane") == 1 and content.count("Light energy") == 1
    assert client.get(f"/api/books/{book['id']}/highlights/summary").json()["running"] is False


def _book(book_id):
    from sqlmodel import Session

    from app.db import engine
    from app.models import Book

    with Session(engine) as s:
        return s.get(Book, book_id)
