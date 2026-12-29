"""Previews (drafts): what a feature wrote for a note is shown before it goes in. Adding one puts it in its note (or
a new one) under its chapter's heading, with an answer's passage and credit around it; throwing one away removes
the figures it cut out that nothing else shows. The AI changes a preview on request, seeing the course material
and its figures: pictures already there go as [[IMAGE n]] and come back intact, a figure it adds is cut out of the
page, the parts come back apart, and when no Gemini model can take the figures it goes again as text. Summaries
are shown the chapter's figures and put in those they mark."""
import json
import re

import pytest

from app.config import IMAGES_DIR
from app.services import drafts as dr
from app.services import gemini_service as gem

from .test_processes import make_book


def _events(r) -> list[dict]:
    assert r.status_code == 200, r.text
    return [json.loads(line[6:]) for line in r.text.splitlines() if line.startswith("data: ")]


@pytest.fixture
def book(client, tmp_path):
    with open(make_book(tmp_path / "deck.pdf"), "rb") as f:
        b = client.post("/api/books", files={"file": ("deck.pdf", f, "application/pdf")}).json()
    yield b
    client.delete(f"/api/books/{b['id']}")


def note(client, book_id, content, title="My notes"):
    return client.post("/api/notebooks", json={"book_id": book_id, "title": title, "content": content}).json()["id"]


def draft(client, book_id, **body):
    r = client.post(f"/api/books/{book_id}/drafts", json=body)
    assert r.status_code == 200, r.text
    return r.json()


def test_an_answer_goes_at_the_end_of_its_note_with_its_passage_and_credit(client, book):
    nid = note(client, book["id"], "## Number systems\n\nMine.\n")
    d = draft(
        client, book["id"], kind="answer", note_id=nid, title="Decimal to binary",
        parts=[{"heading": "", "markdown": "### Decimal to binary\n\n1. Divide by 2.", "pages": [1, 2]}],
        before="> divide it by 2 again and again", after="*Socrates (Process), Computing, p. 1*",
    )
    assert d["kind"] == "answer" and d["note_id"] == nid and nid in {t["id"] for t in d["targets"]} and d["running"] is False
    assert client.get(f"/api/notebooks/{nid}").json()["content"] == "## Number systems\n\nMine.\n"  # nothing yet

    r = client.post(f"/api/drafts/{d['id']}/apply").json()
    assert r == {"note_id": nid, "title": "My notes"}
    content = client.get(f"/api/notebooks/{nid}").json()["content"]
    assert content == "## Number systems\n\nMine.\n\n> divide it by 2 again and again\n\n### Decimal to binary\n\n1. Divide by 2.\n\n*Socrates (Process), Computing, p. 1*\n"
    assert client.get(f"/api/books/{book['id']}/drafts/answer").json() is None
    assert client.post(f"/api/drafts/{d['id']}/apply").status_code == 404


def test_a_summary_makes_a_new_note_or_goes_under_its_chapter(client, book):
    part = {"heading": "Number systems", "markdown": "Binary uses 0 and 1.\n\n### Key points\n\n- Base 2.", "pages": [1, 2]}
    d = draft(client, book["id"], kind="summary", title="Number systems", parts=[part], source={"start_page": 1, "end_page": 2, "style": "brief"})
    assert d["note_id"] is None and d["source"] == {"start_page": 1, "end_page": 2, "style": "brief"}
    made = client.post(f"/api/drafts/{d['id']}/apply").json()
    new = client.get(f"/api/notebooks/{made['note_id']}").json()
    assert new["title"] == "Number systems" and new["book_id"] == book["id"]
    assert new["content"] == "Binary uses 0 and 1.\n\n### Key points\n\n- Base 2.\n"  # its title already says the chapter

    nid = note(client, book["id"], "## Number systems\n\nMine.\n\n## Logic\n\nGates.\n")
    d = draft(client, book["id"], kind="summary", title="Number systems", parts=[part])
    d = client.put(f"/api/drafts/{d['id']}", json={"note_id": nid}).json()
    assert d["note_id"] == nid
    client.post(f"/api/drafts/{d['id']}/apply")
    content = client.get(f"/api/notebooks/{nid}").json()["content"]
    assert content.index("Mine.") < content.index("Binary uses 0 and 1.") < content.index("## Logic")
    assert "\n### Key points" in content  # under the chapter's heading

    d = draft(client, book["id"], kind="summary", title="Logic", parts=[part], note_id=nid)
    assert client.put(f"/api/drafts/{d['id']}", json={"new_note": True}).json()["note_id"] is None


def test_a_new_draft_of_a_kind_takes_the_old_ones_place(client, book):
    first = draft(client, book["id"], kind="answer", parts=[{"markdown": "One."}])
    second = draft(client, book["id"], kind="answer", parts=[{"markdown": "Two."}])
    assert client.get(f"/api/books/{book['id']}/drafts/answer").json()["id"] == second["id"]
    assert client.post(f"/api/drafts/{first['id']}/apply").status_code == 404


def test_only_the_books_and_its_folders_notes(client, book, tmp_path):
    with open(make_book(tmp_path / "other.pdf"), "rb") as f:
        other = client.post("/api/books", files={"file": ("other.pdf", f, "application/pdf")}).json()
    try:
        theirs = note(client, other["id"], "Theirs.")
        r = client.post(f"/api/books/{book['id']}/drafts", json={"kind": "answer", "note_id": theirs, "parts": [{"markdown": "x"}]})
        assert r.status_code == 400
        d = draft(client, book["id"], kind="answer", parts=[{"markdown": "x"}])
        assert client.put(f"/api/drafts/{d['id']}", json={"note_id": theirs}).status_code == 400
    finally:
        client.delete(f"/api/books/{other['id']}")


def test_throwing_a_draft_away_removes_only_figures_nothing_else_shows(client, book):
    kept, dropped = "figure-aaaaaaaaaaaa.png", "figure-bbbbbbbbbbbb.png"
    for name in (kept, dropped):
        (IMAGES_DIR / name).write_bytes(b"\x89PNG")
    note(client, book["id"], f"![p. 1|420](/api/images/{kept})")
    d = draft(client, book["id"], kind="answer", parts=[{"markdown": f"![p. 1|420](/api/images/{kept})\n\n![p. 2|420](/api/images/{dropped})"}])
    assert client.delete(f"/api/drafts/{d['id']}").json() == {"ok": True}
    assert (IMAGES_DIR / kept).exists() and not (IMAGES_DIR / dropped).exists()


# --------------------------------------------------------------------------- the AI changing a preview
def test_pictures_go_as_markers_and_come_back():
    texts, images = dr.protect(["Intro.\n![p. 1|420](/api/images/process-111111111111.png)\nMore.", "![x](/a.png) end"])
    assert texts == ["Intro.\n\n[[IMAGE 1]]\n\nMore.", "[[IMAGE 2]]\n\nend"] and len(images) == 2
    assert dr.restore("[[IMAGE 2]]\n\nIntro. [[image 1]] [[IMAGE 9]] [[IMAGE 1]]", images) == "![x](/a.png)\n\nIntro.\n\n![p. 1|420](/api/images/process-111111111111.png)"


def test_the_reply_is_split_back_into_its_parts():
    assert dr.split_reply("=== PART 1: Cells ===\nA.\n\n=== PART 2 ===\nB.", 2) == ["A.", "B."]
    assert dr.split_reply("```markdown\nJust one.\n```", 1) == ["Just one."]
    with pytest.raises(dr.LostParts):
        dr.split_reply("=== PART 1 ===\nA and B together.", 2)
    with pytest.raises(dr.LostParts):
        dr.split_reply("No markers.", 2)


def test_long_drafts_go_in_groups(monkeypatch):
    monkeypatch.setattr(dr, "GROUP_CHARS", 10)
    parts = [{"markdown": "x" * 6}, {"markdown": "y" * 3}, {"markdown": "z" * 30}, {"markdown": "w"}]
    assert dr.groups(parts) == [[0, 1], [2], [3]]


def fake_reviser(calls, reply, fail_with_pictures=False):
    def stream(inp):
        calls.append(inp)
        if fail_with_pictures and inp.pictures:
            raise gem.GeminiError("Gemini's free limit was reached.", "rate_limit")
        yield {"provider": "Gemini (stand-in)"}
        yield {"t": reply(inp) if callable(reply) else reply}

    return stream


PARTS = [
    {"heading": "Number systems", "markdown": "### Decimal to binary\n\n1. Divide by 2.\n\n![p. 1|420](/api/images/process-222222222222.png)\n\n**Worked example:** 6.", "pages": [1, 2]},
    {"heading": "Logic", "markdown": "### Truth tables\n\nList every input.", "pages": [3, 4]},
]


def test_the_ai_changes_a_preview_seeing_the_material(client, book, monkeypatch):
    calls = []
    reply = (
        "=== PART 1: Number systems ===\n### Decimal to binary\n\n[[IMAGE 1]]\n\n1. Divide by 2.\n2. Write the remainder.\n\n"
        "[[FIGURE 1]]\n\n**Worked example:** 6.\n\n=== PART 2: Logic ===\n### Truth tables\n\nList every input."
    )
    monkeypatch.setattr(dr.tutor, "stream_answer", fake_reviser(calls, reply))
    ev = _events(client.post("/api/revise", json={"parts": PARTS, "instruction": "add the remainder step and the diagram", "book_id": book["id"]}))
    assert ev[0] == {"group": 1, "of": 1} and ev[1] == {"provider": "Gemini (stand-in)"}
    inp = calls[0]
    assert inp.mode == "revise" and inp.system == dr.SYSTEM and inp.temperature == dr.TEMPERATURE
    q = inp.question
    assert "--- page 1 ---" in q and "--- page 4 ---" in q and "divide it by 2 again and again" in q  # the material
    assert "=== PART 1: Number systems ===" in q and "=== PART 2: Logic ===" in q
    assert "[[IMAGE 1]]" in q and "/api/images/" not in q  # the picture's link never goes to the AI
    assert "[FIGURE 1] on page 1. words in it: 13 / 2" in q and [label for label, _ in inp.pictures] == ["[FIGURE 1] on page 1:"]
    assert q.rstrip().endswith("The student's request: add the remainder step and the diagram")

    done = ev[-1]
    assert done["done"] is True and [p["heading"] for p in done["parts"]] == ["Number systems", "Logic"]
    first = done["parts"][0]["markdown"]
    assert first.index("process-222222222222.png") < first.index("1. Divide by 2.") < first.index("2. Write the remainder.")
    added = re.search(r"!\[p\. 1\|420\]\(/api/images/(process-[0-9a-f]{12}\.png)\)", first.split("2. Write the remainder.")[1])
    assert added and (IMAGES_DIR / added.group(1)).read_bytes()[:4] == b"\x89PNG"
    assert done["parts"][1]["markdown"] == "### Truth tables\n\nList every input." and done["parts"][0]["pages"] == [1, 2]


def test_without_gemini_it_goes_again_as_text(client, book, monkeypatch):
    calls = []
    reply = "=== PART 1 ===\nShorter. [[FIGURE 1]]\n\n=== PART 2 ===\nShort."
    monkeypatch.setattr(dr.tutor, "stream_answer", fake_reviser(calls, reply, fail_with_pictures=True))
    done = _events(client.post("/api/revise", json={"parts": PARTS, "instruction": "shorter", "book_id": book["id"]}))[-1]
    assert len(calls) == 2 and calls[0].pictures and not calls[1].pictures
    assert "their pictures are attached" not in calls[1].question
    assert done["parts"][0]["markdown"] == "Shorter."  # a figure it didn't see isn't put in


def test_a_reply_that_mixes_up_the_parts_changes_nothing(client, book, monkeypatch):
    monkeypatch.setattr(dr.tutor, "stream_answer", fake_reviser([], "Both parts run together."))
    ev = _events(client.post("/api/revise", json={"parts": PARTS, "instruction": "shorter", "book_id": book["id"]}))
    assert ev[-1]["kind"] == "parts" and not any(e.get("done") for e in ev)


def test_a_draft_with_no_book_and_long_drafts_in_groups(client, monkeypatch):
    calls = []
    monkeypatch.setattr(dr, "GROUP_CHARS", 60)
    monkeypatch.setattr(dr.tutor, "stream_answer", fake_reviser(calls, lambda inp: "\n".join(
        f"=== PART {n} ===\nchanged {n}" for n in range(1, inp.question.count("=== PART") + 1))))
    parts = [{"markdown": "a" * 50}, {"markdown": "b" * 50}, {"markdown": "c" * 5}]
    ev = _events(client.post("/api/revise", json={"parts": parts, "instruction": "change it"}))
    assert [e for e in ev if "group" in e] == [{"group": 1, "of": 2}, {"group": 2, "of": 2}]
    assert [p["markdown"] for p in ev[-1]["parts"]] == ["changed 1", "changed 1", "changed 2"]
    assert "No course material" in calls[0].question and calls[0].pictures == []


def test_a_change_needs_saying_what(client):
    assert client.post("/api/revise", json={"parts": PARTS, "instruction": "  "}).status_code == 400
    assert client.post("/api/revise", json={"parts": [{"markdown": " "}], "instruction": "x"}).status_code == 400


# --------------------------------------------------------------------------- summaries with figures
def test_a_summary_puts_in_the_figures_it_marks(client, book, monkeypatch):
    seen = {}

    def fake_summary(book_title, title, style, pages, page_images=None, figures=None):
        seen.update(figures=figures, pages=[p for p, _ in pages])
        yield {"provider": "Gemini (stand-in)"}
        yield {"t": "Binary uses 0 and 1.\n\n[[FIGURE 1]]\n\nThe divisions give the bits. [[FIGURE 7]]"}

    monkeypatch.setattr("app.routers.ai.tutor.stream_summary", fake_summary)
    ev = _events(client.post(f"/api/books/{book['id']}/summarize", json={"start_page": 1, "end_page": 2, "title": "Number systems", "style": "detailed"}))
    assert seen["pages"] == [1, 2] and [label for label, _ in seen["figures"]] == ["[FIGURE 1] on page 1:"]
    content = ev[-1]["summary"]["content"]
    assert re.search(r"Binary uses 0 and 1\.\n\n!\[p\. 1\|420\]\(/api/images/process-[0-9a-f]{12}\.png\)\n\nThe divisions give the bits\.$", content)
    again = _events(client.post(f"/api/books/{book['id']}/summarize", json={"start_page": 1, "end_page": 2, "title": "Number systems", "style": "detailed"}))
    assert again[0]["cached"] is True and again[-1]["summary"]["content"] == content


def test_the_summary_request_asks_for_figures_only_when_there_are_some():
    contents, _cfg = gem._summary_request("Computing", "Number systems", "brief", [], [("[FIGURE 1] on page 1:", b"\x89PNG")])
    texts = [p.text for p in contents[0].parts if p.text]
    assert "[FIGURE 1] on page 1:" in texts and "at most one or two" in texts[-1] and "[[FIGURE 2]]" in texts[-1]
    contents, _cfg = gem._summary_request("Computing", "Number systems", "brief", [])
    assert "FIGURE" not in contents[0].parts[-1].text
