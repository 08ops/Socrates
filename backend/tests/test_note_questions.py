"""Reading a note like a book: Socrates is asked about the note's pages, in the note's own conversation."""
from sqlalchemy import create_engine

from app.db import file_folder_notes_under_books
from app.routers.notebooks import note_markdown, quoted_books
from app.services import gemini_service as gem


def _book(client, sample_pdf, name="bio.pdf"):
    with sample_pdf.open("rb") as f:
        return client.post("/api/books", files={"file": (name, f, "application/pdf")}).json()


def _fake(monkeypatch, seen):
    def fake_answer(inp):
        seen.append(inp)
        yield {"provider": "Fake"}
        yield {"t": "Osmosis moves water."}

    monkeypatch.setattr("app.routers.ai.tutor.stream_answer", fake_answer)


def _text(t):
    return [{"type": "text", "text": t}]


CELLS = {
    "type": "doc",
    "content": [
        {"type": "heading", "attrs": {"level": 2}, "content": _text("Osmosis")},
        {"type": "paragraph", "content": _text("Water moves across membranes.")},
    ],
}


def _note(client, book_id, render=True):
    note = client.post(
        "/api/notebooks",
        json={"book_id": book_id, "title": "Cells", "content": "## Osmosis\n\nWater moves across membranes.\n\n![Figure 2: a cell|320](/api/images/x.png)"},
    ).json()
    if render:
        assert client.post(f"/api/notebooks/{note['id']}/render", json={"doc": CELLS}).status_code == 200
    return note


def test_a_question_about_a_note_reads_its_page(client, sample_pdf, monkeypatch):
    b = _book(client, sample_pdf)
    note = _note(client, b["id"])
    seen: list[gem.AskInput] = []
    _fake(monkeypatch, seen)
    ask = f"/api/books/{b['id']}/ask"

    r = client.post(ask, json={"mode": "explain", "note_id": note["id"], "page": 1})  # nothing selected: the page of the note
    assert r.status_code == 200 and '"done": true' in r.text
    inp = seen[-1]
    assert inp.about_note and inp.page == 1 and inp.context_pages == [] and inp.context_images == []
    context = gem.context_block(inp)
    assert context.startswith('[My note "Cells", the one I\'m reading]') and "[picture: Figure 2: a cell]" in context and "/api/images" not in context
    assert "[Page 1 of the note, the page I'm on]" in context and "Water moves across membranes." in context.split("[Page 1 of the note")[1]
    assert "Page 1 of my note, the page I'm on." in gem.visible_prompt(inp)
    assert "one of their own notes" in gem.system_prompt(inp) and "page of the note" in gem.system_prompt(inp)

    # The note has its own conversation; the book's doesn't show it.
    user, reply = client.get(f"/api/books/{b['id']}/chat", params={"note_id": note["id"]}).json()
    assert user["note_id"] == reply["note_id"] == note["id"] and user["page"] == reply["page"] == 1
    assert client.get(f"/api/books/{b['id']}/chat").json() == []

    # A passage selected in the note says where it's from, and later turns remember the note's page.
    client.post(ask, json={"mode": "define", "selection": "membranes", "note_id": note["id"], "page": 1})
    assert 'Selected passage (from page 1 of my note):\n"""\nmembranes' in gem.visible_prompt(seen[-1])
    assert any(role == "user" and "Page 1 of my note" in text for role, text in seen[-1].history)


def test_a_note_not_laid_out_yet_is_read_whole(client, sample_pdf, monkeypatch):
    b = _book(client, sample_pdf)
    note = _note(client, b["id"], render=False)
    seen: list[gem.AskInput] = []
    _fake(monkeypatch, seen)
    client.post(f"/api/books/{b['id']}/ask", json={"mode": "explain", "note_id": note["id"], "page": 2})
    assert seen[-1].page is None and "The note I'm reading." in gem.visible_prompt(seen[-1])
    assert "[Page" not in gem.context_block(seen[-1])


def test_searching_books_from_a_note_still_searches(client, sample_pdf, monkeypatch):
    b = _book(client, sample_pdf)
    note = _note(client, b["id"])
    seen: list[gem.AskInput] = []
    _fake(monkeypatch, seen)
    r = client.post(f"/api/books/{b['id']}/ask", json={"mode": "book", "question": "photosynthesis", "note_id": note["id"], "page": 1})
    assert r.status_code == 200
    inp = seen[-1]
    assert inp.context_pages and not inp.about_note and inp.page is None and "[Pages found by searching the whole book" in gem.context_block(inp)
    assert client.get(f"/api/books/{b['id']}/chat", params={"note_id": note["id"]}).json()[0]["mode"] == "book"  # in the note's conversation


def test_clearing_a_notes_conversation_keeps_the_books(client, sample_pdf, monkeypatch):
    b = _book(client, sample_pdf)
    note = _note(client, b["id"])
    _fake(monkeypatch, [])
    ask = f"/api/books/{b['id']}/ask"
    client.post(ask, json={"mode": "explain", "page": 2})
    client.post(ask, json={"mode": "explain", "note_id": note["id"], "page": 1})
    client.delete(f"/api/books/{b['id']}/chat", params={"note_id": note["id"]})
    assert client.get(f"/api/books/{b['id']}/chat", params={"note_id": note["id"]}).json() == []
    assert len(client.get(f"/api/books/{b['id']}/chat").json()) == 2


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


# --------------------------------------------------------------------------- notes kept by book
def test_which_books_a_note_quotes():
    books = [(1, "Physics"), (2, "Applied Physics"), (3, "C_lang"), (4, "Chemistry")]
    assert quoted_books("> Force\n\n*Applied Physics, p. 12*", books) == [2]
    assert quoted_books("Answer (Physics, pp. 3, 4) and ![Chemistry, p. 5|320](/api/images/a.png)", books) == [1, 4]
    assert quoted_books("*C\\_lang, p. 2*", books) == [3]
    assert quoted_books("Fig. 2 · Physics, p. 7", books) == [1]
    assert quoted_books("Physics, the study of motion, p. 3 onwards", books) == []


def test_books_count_their_notes_and_the_folders_that_quote_them(client, sample_pdf):
    folder = client.post("/api/folders", json={"name": "Science"}).json()
    b = _book(client, sample_pdf)
    other = _book(client, sample_pdf, "other.pdf")
    client.patch(f"/api/books/{other['id']}", json={"title": "Chemistry"})
    for book in (b, other):
        client.patch(f"/api/books/{book['id']}", json={"folder_id": folder["id"]})
    for text in ("one", "two"):
        client.post("/api/notebooks", json={"book_id": b["id"], "content": text})
    client.post("/api/notebooks", json={"content": "unfiled"})
    both = client.post("/api/notebooks", json={"folder_id": folder["id"], "content": "*Biology Basics, p. 2* and *Chemistry, p. 4*"}).json()
    client.post("/api/notebooks", json={"folder_id": folder["id"], "content": "nothing quoted"})

    books = {x["id"]: x for x in client.get("/api/progress").json()["books"]}
    assert books[b["id"]]["notes"] == 3 and books[other["id"]]["notes"] == 1

    listed = client.get("/api/notebooks", params={"book_id": b["id"], "quoting": True}).json()
    assert len(listed) == 3 and [n["id"] for n in listed if n["book_id"] is None] == [both["id"]]
    assert len(client.get("/api/notebooks", params={"book_id": b["id"]}).json()) == 2  # just its own


def test_folder_notes_go_under_the_one_book_they_quote(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'db.sqlite'}")
    with engine.begin() as conn:
        for sql in (
            "CREATE TABLE book (id INTEGER PRIMARY KEY, title TEXT, folder_id INTEGER)",
            "CREATE TABLE notebook (id INTEGER PRIMARY KEY, book_id INTEGER, folder_id INTEGER, content TEXT)",
            "INSERT INTO book VALUES (1, 'Physics', 7), (2, 'Chemistry', 7), (3, 'History', 8)",
            "INSERT INTO notebook VALUES (1, NULL, 7, '*Physics, p. 3*'), (2, NULL, 7, '(Physics, p. 1) (Chemistry, p. 2)'),"
            " (3, NULL, 7, 'plain'), (4, NULL, 7, '*History, p. 9*'), (5, 2, NULL, '*Physics, p. 3*')",
        ):
            conn.exec_driver_sql(sql)
        file_folder_notes_under_books(conn)
        rows = {i: (b, f) for i, b, f in conn.exec_driver_sql("SELECT id, book_id, folder_id FROM notebook")}
    assert rows == {1: (1, None), 2: (None, 7), 3: (None, 7), 4: (None, 7), 5: (2, None)}
