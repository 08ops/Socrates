"""Processes into notes: finding a page's figures (and leaving out a slide template's decorations), splitting the
pages into parts by chapter, tidying the AI's reply (figures put in where it marked them), and the endpoint with
a stand-in AI: steps and worked examples added under the chapter's heading in the student's note, pages counted
as gone through for that note, text alone when no Gemini model can take the pictures, and carrying on."""
import json
import re

import pymupdf
import pytest

from app.config import IMAGES_DIR
from app.models import Chapter
from app.services import gemini_service as gem
from app.services import processes as pr
from app.services import tutor

PAGES = [
    "To convert a decimal number to binary, divide it by 2 again and again and write down each remainder. Read the remainders from the last to the first.",
    "Binary numbers use only the digits 0 and 1. Each place is worth twice the place to its right.",
    "An AND gate gives 1 only when both of its inputs are 1. An OR gate gives 1 when either input is 1.",
    "A truth table lists every combination of inputs with the output for each.",
]


def make_book(path):
    doc = pymupdf.open()
    for n, text in enumerate(PAGES, 1):
        page = doc.new_page()
        page.insert_textbox(pymupdf.Rect(72, 72, 520, 200), text, fontsize=11)
        page.draw_rect(pymupdf.Rect(40, 700, 220, 770), color=(0.2, 0.2, 0.6), fill=(0.2, 0.2, 0.6))  # the template's band
        if n == 1:  # a diagram of the divisions, drawn as lines, with its labels and a caption under it
            page.draw_rect(pymupdf.Rect(100, 260, 400, 460), color=(0, 0, 0), fill=(0.9, 0.95, 1))
            for y in (310, 360, 410):
                page.draw_line(pymupdf.Point(100, y), pymupdf.Point(400, y), color=(0, 0, 0))
            page.insert_text((120, 290), "13 / 2 = 6 r 1", fontsize=10)
            page.insert_text((110, 480), "Figure 1: repeated division", fontsize=9)
    doc.set_toc([[1, "Number systems", 1], [1, "Logic", 3]])
    doc.set_metadata({"title": "Computing"})
    doc.save(path)
    return path


CHAPTERS = [Chapter(id=1, book_id=1, title="Number systems", level=1, start_page=1, end_page=2), Chapter(id=2, book_id=1, title="Logic", level=1, start_page=3, end_page=4)]

STEPS = """## Number systems

### Decimal to binary

Turns a whole number into base 2 (p. 1).

**Steps:**

1. Divide the number by 2 and write down the remainder.
2. Repeat with the quotient until it is 0.
3. Read the remainders from the last to the first.

[[FIGURE 1]]

**Worked example:** convert 13.

| Division | Quotient | Remainder |
|---|---|---|
| 13 / 2 | 6 | 1 |
| 6 / 2 | 3 | 0 |
| 3 / 2 | 1 | 1 |
| 1 / 2 | 0 | 1 |

So $13 = 1101_2$. Check: $8 + 4 + 1 = 13$."""


def fake_ai(calls, fail_on=None, no_pictures=False):
    """Writes the decimal-to-binary process for pages that have it, and finds none elsewhere."""

    def stream(inp):
        calls.append(inp)
        if fail_on and f'Chapter: "{fail_on}"' in inp.question:
            raise gem.GeminiError("Gemini's free limit was reached.", "rate_limit")
        if no_pictures and inp.pictures:
            raise gem.GeminiError("No Gemini model could answer.", "rate_limit")
        yield {"provider": "Gemini (stand-in)"}
        yield {"t": STEPS if "decimal number to binary" in inp.question else "NO PROCESSES."}

    return stream


def _events(r) -> list[dict]:
    assert r.status_code == 200, r.text
    return [json.loads(line[6:]) for line in r.text.splitlines() if line.startswith("data: ")]


@pytest.fixture
def book(client, tmp_path):
    with open(make_book(tmp_path / "computing.pdf"), "rb") as f:
        b = client.post("/api/books", files={"file": ("computing.pdf", f, "application/pdf")}).json()
    yield b
    client.delete(f"/api/books/{b['id']}")


def new_note(client, book_id, content, title="Computing notes"):
    r = client.post("/api/notebooks", json={"book_id": book_id, "title": title, "content": content})
    assert r.status_code == 200, r.text
    return r.json()["id"]


def test_figures_are_found_and_decorations_left_out(tmp_path):
    path = make_book(tmp_path / "c.pdf")
    figs = pr.figures(path, [1, 2, 3, 4])
    assert [f.page for f in figs] == [1]  # the band on every page is the template's, not a figure
    fig = figs[0]
    assert "13 / 2" in fig.words and fig.caption.startswith("Figure 1")
    png = pr.figure_png(path, fig)
    assert png[:8] == b"\x89PNG\r\n\x1a\n" and pymupdf.Pixmap(png).width >= 600
    assert [f.page for f in pr.figures(path, [1])] == [1]  # one page alone: its neighbours show the band repeats


def test_a_diagram_repeated_on_slides_that_build_it_up_is_kept_once(tmp_path):
    doc = pymupdf.open()
    for n in range(4):
        page = doc.new_page()
        page.insert_text((72, 72), f"Slide {n + 1}", fontsize=20)
        page.draw_rect(pymupdf.Rect(100, 250, 450, 500), color=(0, 0, 0), fill=(0.9, 0.95, 1))
        for k in range(n + 1):  # each slide adds a stage
            page.insert_text((120, 280 + 40 * k), f"stage {k + 1}", fontsize=10)
    doc.save(tmp_path / "slides.pdf")
    figs = pr.figures(tmp_path / "slides.pdf", [1, 2, 3, 4])
    assert [f.page for f in figs] == [4] and "stage 1" in figs[0].words and "stage 4" in figs[0].words  # the fullest


def test_pages_are_split_by_chapter_and_size(monkeypatch):
    sizes = {p: 100 for p in range(1, 5)}
    out = pr.parts([1, 2, 3, 4], CHAPTERS, sizes)
    assert [(p.heading, p.pages, p.piece, p.pieces) for p in out] == [("Number systems", [1, 2], 1, 1), ("Logic", [3, 4], 1, 1)]
    assert [(p.heading, p.pages) for p in pr.parts([1, 2], [], sizes)] == [("", [1, 2])]  # no chapters (slides)
    monkeypatch.setattr(pr, "PART_PAGES", 1)
    assert [(p.heading, p.pages, p.piece, p.pieces) for p in pr.parts([1, 2, 4], CHAPTERS, sizes)] == [
        ("Number systems", [1], 1, 2), ("Number systems", [2], 2, 2), ("Logic", [4], 1, 1)]
    assert pr.scope_pages(4, CHAPTERS, "chapter", 3) == ([3, 4], CHAPTERS[1])
    assert pr.scope_pages(4, CHAPTERS, "book", 3) == ([1, 2, 3, 4], None)
    assert pr.scope_pages(4, [], "chapter", 3) == ([1, 2, 3, 4], None)


def test_the_reply_is_tidied():
    figs = [pr.Figure(1, (100, 260, 400, 460))]
    md = pr.tidy(STEPS + "\n\n[[FIGURE 7]]\n\n[FIGURE 1]", "Number systems", figs, lambda f: f"/api/images/fig-{f.page}.png")
    assert not md.startswith("## Number systems") and md.startswith("### Decimal to binary")
    assert "(p. 1)" not in md and "FIGURE" not in md
    assert md.count("![p. 1|420](/api/images/fig-1.png)") == 1  # put in once, where it was first marked
    assert "| 13 / 2 | 6 | 1 |\n| 6 / 2 | 3 | 0 |" in md and "$13 = 1101_2$" in md
    assert pr.count(md) == 1
    assert pr.tidy("NO PROCESSES.", "Logic", [], str) == "" and pr.tidy("**NO PROCESSES**", "", [], str) == ""
    assert pr.count("### A\n\ntext\n\n### B\n\n#### B's steps") == 2


def add(client, draft_id):
    """Add the preview to its note, as the Add button does; the note's id."""
    r = client.post(f"/api/drafts/{draft_id}/apply")
    assert r.status_code == 200, r.text
    return r.json()["note_id"]


def test_processes_are_added_to_the_students_note(client, book, monkeypatch):
    calls = []
    monkeypatch.setattr(tutor, "stream_answer", fake_ai(calls))
    mine = "# Number systems\n\nMy own line.\n\n# Logic\n\nGates.\n"
    nid = new_note(client, book["id"], mine)

    state = client.get(f"/api/books/{book['id']}/processes", params={"page": 1}).json()
    assert state["pages"] == 4 and state["chapter"] == {"title": "Number systems", "from": 1, "to": 2}
    assert state["last_note_id"] is None and state["running"] is False
    assert next(n for n in state["notes"] if n["id"] == nid)["left"] == {"chapter": 2, "book": 4}

    ev = _events(client.post(f"/api/books/{book['id']}/processes", json={"note_id": nid, "scope": "chapter", "page": 1}))
    assert ev[0]["plan"] == {"pages": 2, "parts": 1}
    assert ev[1] == {"part": 1, "of": 1, "heading": "Number systems", "from": 1, "to": 2}
    done = ev[-1]
    assert done == {"done": True, "found": 1, "pages": 2, "draft_id": done["draft_id"]}
    assert client.get(f"/api/notebooks/{nid}").json()["content"] == mine  # a preview first
    draft = client.get(f"/api/books/{book['id']}/drafts/processes").json()
    assert [p["heading"] for p in draft["parts"]] == ["Number systems"] and draft["parts"][0]["pages"] == [1, 2] and draft["note_id"] == nid
    assert next(n for n in client.get(f"/api/books/{book['id']}/processes", params={"page": 1}).json()["notes"] if n["id"] == nid)["left"] == {"chapter": 0, "book": 2}
    assert add(client, draft["id"]) == nid

    first = calls[0]
    assert first.mode == "processes" and first.system == pr.SYSTEM and tutor.is_deep(first)
    assert 'Chapter: "Number systems"' in first.question and "My own line." in first.question and "Gates." not in first.question
    assert "--- page 1 ---" in first.question and "--- page 3 ---" not in first.question
    assert "[FIGURE 1] on page 1. words in it: 13 / 2" in first.question and "under it: Figure 1" in first.question
    assert [label for label, _img in first.pictures if "FIGURE" in label] == ["[FIGURE 1] on page 1:"]

    content = client.get(f"/api/notebooks/{nid}").json()["content"]
    assert content.startswith("# Number systems\n\nMy own line.")
    order = ["# Number systems", "My own line.", "## Decimal to binary", "**Steps:**", "| 13 / 2 |", "# Logic", "Gates."]
    assert [content.index(x) for x in order] == sorted(content.index(x) for x in order)
    image = re.search(r"!\[p\. 1\|420\]\(/api/images/(process-[0-9a-f]{12}\.png)\)", content)
    assert image and (IMAGES_DIR / image.group(1)).read_bytes()[:4] == b"\x89PNG"
    assert "(p. 1)" not in content and "FIGURE" not in content

    state = client.get(f"/api/books/{book['id']}/processes", params={"page": 1}).json()
    assert state["last_note_id"] == nid and next(n for n in state["notes"] if n["id"] == nid)["left"] == {"chapter": 0, "book": 2}

    # The whole book now: only the pages not gone through are asked about, and with no process there, nothing changes.
    calls.clear()
    ev = _events(client.post(f"/api/books/{book['id']}/processes", json={"note_id": nid, "scope": "book", "page": 1}))
    assert ev[0]["plan"] == {"pages": 2, "parts": 1} and len(calls) == 1 and 'Chapter: "Logic"' in calls[0].question
    assert ev[-1]["found"] == 0 and ev[-1]["draft_id"] is None and client.get(f"/api/notebooks/{nid}").json()["content"] == content
    assert next(n for n in client.get(f"/api/books/{book['id']}/processes").json()["notes"] if n["id"] == nid)["left"]["book"] == 0
    calls.clear()
    assert _events(client.post(f"/api/books/{book['id']}/processes", json={"note_id": nid}))[0]["plan"]["pages"] == 0 and calls == []


def test_text_alone_when_no_gemini_model_can_take_the_pictures(client, book, monkeypatch):
    calls = []
    monkeypatch.setattr(tutor, "stream_answer", fake_ai(calls, no_pictures=True))
    done = _events(client.post(f"/api/books/{book['id']}/processes", json={"scope": "chapter", "page": 1}))[-1]
    assert done["found"] == 1 and len(calls) == 2
    assert calls[0].pictures and not calls[1].pictures
    assert "you can't see them, only their words" in calls[1].question and "13 / 2" in calls[1].question
    assert "/api/images/process-" in client.get(f"/api/notebooks/{add(client, done['draft_id'])}").json()["content"]  # still put in


def test_a_new_note_is_made_only_when_something_is_found(client, book, monkeypatch):
    calls = []
    monkeypatch.setattr(tutor, "stream_answer", fake_ai(calls))
    before = len(client.get("/api/notebooks").json())
    ev = _events(client.post(f"/api/books/{book['id']}/processes", json={"scope": "chapter", "page": 3}))
    assert ev[-1] == {"done": True, "found": 0, "pages": 2, "draft_id": None} and len(client.get("/api/notebooks").json()) == before

    # Logic first (nothing), then Number systems (found): the new note counts both as gone through.
    monkeypatch.setattr(pr, "parts", lambda pages, chapters, sizes: [pr.Part("Logic", [3, 4]), pr.Part("Number systems", [1, 2])])
    done = _events(client.post(f"/api/books/{book['id']}/processes", json={"scope": "book"}))[-1]
    assert done["found"] == 1 and done["draft_id"] and len(client.get("/api/notebooks").json()) == before
    nid = add(client, done["draft_id"])
    note = client.get(f"/api/notebooks/{nid}").json()
    assert note["title"] == pr.TITLE and note["content"].startswith("## Number systems\n\n### Decimal to binary")
    left = next(n for n in client.get(f"/api/books/{book['id']}/processes").json()["notes"] if n["id"] == nid)["left"]
    assert left["book"] == 0


def test_a_run_cut_short_carries_on_next_time(client, book, monkeypatch):
    calls = []
    monkeypatch.setattr(tutor, "stream_answer", fake_ai(calls, fail_on="Logic"))
    err = _events(client.post(f"/api/books/{book['id']}/processes", json={"scope": "book"}))[-1]
    assert err["kind"] == "rate_limit" and err["left"] == 1 and err["found"] == 1 and err["draft_id"]

    calls.clear()
    monkeypatch.setattr(tutor, "stream_answer", fake_ai(calls))
    done = _events(client.post(f"/api/books/{book['id']}/processes", json={"scope": "book"}))[-1]
    assert len(calls) == 1 and 'Chapter: "Logic"' in calls[0].question and done["draft_id"] == err["draft_id"]
    assert client.get(f"/api/notebooks/{add(client, done['draft_id'])}").json()["content"].count("Decimal to binary") == 1


def test_a_note_from_another_book_is_refused(client, book, monkeypatch, tmp_path):
    monkeypatch.setattr(tutor, "stream_answer", fake_ai([]))
    with open(make_book(tmp_path / "other.pdf"), "rb") as f:
        other = client.post("/api/books", files={"file": ("other.pdf", f, "application/pdf")}).json()
    try:
        theirs = new_note(client, other["id"], "Theirs.")
        ev = _events(client.post(f"/api/books/{book['id']}/processes", json={"note_id": theirs}))
        assert ev == [{"error": "That note can't be added to: it isn't this book's or its folder's.", "kind": "note"}]
        assert client.get(f"/api/notebooks/{theirs}").json()["content"] == "Theirs."
    finally:
        client.delete(f"/api/books/{other['id']}")


def test_removing_the_book_removes_its_record(client, tmp_path, monkeypatch):
    from sqlmodel import Session

    from app.db import engine
    from app.models import Draft, ProcessScan

    monkeypatch.setattr(tutor, "stream_answer", fake_ai([]))
    with open(make_book(tmp_path / "x.pdf"), "rb") as f:
        b = client.post("/api/books", files={"file": ("x.pdf", f, "application/pdf")}).json()
    add(client, _events(client.post(f"/api/books/{b['id']}/processes", json={"scope": "chapter", "page": 1}))[-1]["draft_id"])
    draft_id = _events(client.post(f"/api/books/{b['id']}/processes", json={"scope": "chapter", "page": 1}))[-1]["draft_id"]
    with Session(engine) as s:
        assert s.get(ProcessScan, b["id"]) is not None
    client.delete(f"/api/books/{b['id']}")
    with Session(engine) as s:
        assert s.get(ProcessScan, b["id"]) is None and (draft_id is None or s.get(Draft, draft_id) is None)
