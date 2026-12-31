"""On the notes page, Socrates is asked about the note being read instead of a page of the book."""
from app.routers.notebooks import note_markdown
from app.services import gemini_service as gem


def _book(client, sample_pdf):
    with sample_pdf.open("rb") as f:
        return client.post("/api/books", files={"file": ("bio.pdf", f, "application/pdf")}).json()


def _fake(monkeypatch, seen):
    def fake_answer(inp):
        seen.append(inp)
        yield {"provider": "Fake"}
        yield {"t": "Osmosis moves water."}

    monkeypatch.setattr("app.routers.ai.tutor.stream_answer", fake_answer)


def test_a_question_about_a_note_reads_the_note(client, sample_pdf, monkeypatch):
    b = _book(client, sample_pdf)
    note = client.post(
        "/api/notebooks",
        json={"book_id": b["id"], "title": "Cells", "content": "## Osmosis\n\nWater moves across membranes.\n\n![Figure 2: a cell|320](/api/images/x.png)"},
    ).json()
    seen: list[gem.AskInput] = []
    _fake(monkeypatch, seen)
    ask = f"/api/books/{b['id']}/ask"

    r = client.post(ask, json={"mode": "explain", "note_id": note["id"], "page": 3})  # nothing selected: the whole note
    assert r.status_code == 200 and '"done": true' in r.text
    inp = seen[-1]
    assert inp.about_note and inp.page is None and inp.context_pages == [] and inp.context_images == []
    context = gem.context_block(inp)
    assert context.startswith('[My note "Cells", the one I\'m reading]') and "Water moves across membranes." in context
    assert "[picture: Figure 2: a cell]" in context and "/api/images" not in context
    assert "The note I'm reading." in gem.visible_prompt(inp) and "Page" not in gem.visible_prompt(inp)
    assert "one of their own notes" in gem.system_prompt(inp)

    user, reply = client.get(f"/api/books/{b['id']}/chat").json()[-2:]
    assert user["note_id"] == note["id"] and user["page"] is None
    assert reply["note_id"] == note["id"] and reply["page"] is None

    # A passage selected in the note says where it's from, and later turns remember it was about a note.
    client.post(ask, json={"mode": "define", "selection": "membranes", "note_id": note["id"]})
    assert 'Selected passage (from my note):\n"""\nmembranes' in gem.visible_prompt(seen[-1])
    assert any(role == "user" and "The note I'm reading." in text for role, text in seen[-1].history)


def test_searching_books_from_a_note_still_searches(client, sample_pdf, monkeypatch):
    b = _book(client, sample_pdf)
    note = client.post("/api/notebooks", json={"book_id": b["id"], "content": "ATP notes"}).json()
    seen: list[gem.AskInput] = []
    _fake(monkeypatch, seen)
    r = client.post(f"/api/books/{b['id']}/ask", json={"mode": "book", "question": "photosynthesis", "note_id": note["id"]})
    assert r.status_code == 200
    assert seen[-1].context_pages and not gem.context_block(seen[-1]).startswith("[My note")


def test_a_note_that_is_gone(client, sample_pdf):
    b = _book(client, sample_pdf)
    r = client.post(f"/api/books/{b['id']}/ask", json={"mode": "explain", "note_id": 9999})
    assert r.status_code == 404


def test_a_page_question_is_unchanged(client, sample_pdf, monkeypatch):
    b = _book(client, sample_pdf)
    seen: list[gem.AskInput] = []
    _fake(monkeypatch, seen)
    client.post(f"/api/books/{b['id']}/ask", json={"mode": "explain", "page": 2})
    inp = seen[-1]
    assert not inp.about_note and inp.page == 2 and inp.context_pages
    assert "Page 2, the page I'm on." in gem.visible_prompt(inp)
    assert client.get(f"/api/books/{b['id']}/chat").json()[-1]["note_id"] is None


def test_note_markdown_for_socrates():
    assert note_markdown("Text ![](/api/images/a.png) more") == "Text [picture] more"
    assert note_markdown('<img src="/api/images/a.png"> x') == "[picture] x"
    doc = '{"type": "doc", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "Old note"}]}]}'
    assert note_markdown(doc) == "Old note"


def test_books_count_their_notes(client, sample_pdf):
    b = _book(client, sample_pdf)
    for text in ("one", "two"):
        client.post("/api/notebooks", json={"book_id": b["id"], "content": text})
    client.post("/api/notebooks", json={"content": "unfiled"})
    books = {x["id"]: x for x in client.get("/api/progress").json()["books"]}
    assert books[b["id"]]["notes"] == 2
