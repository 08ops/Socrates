"""Notes are saved as Markdown and exported from the editor's document (with image sizes)."""
import io

from docx import Document
from PIL import Image

from app.services import exporter, transport


def _book(client, sample_pdf):
    with sample_pdf.open("rb") as f:
        return client.post("/api/books", files={"file": ("bio.pdf", f, "application/pdf")}).json()


def test_markdown_notes_round_trip(client, sample_pdf):
    book = _book(client, sample_pdf)
    nb = client.post("/api/notebooks", json={"book_id": book["id"]}).json()
    assert nb["content"] == "" and nb["title"] == ""  # a new note is empty Markdown, titled by its first line

    md = "# Cells\n\n- **Mitochondria** make ATP\n\n![Biology Basics, p. 2|320](/api/images/x.png)\n"
    assert client.put(f"/api/notebooks/{nb['id']}", json={"content": md}).json()["ok"]
    assert client.get(f"/api/notebooks/{nb['id']}").json()["content"] == md

    # The plain GET export still works for Markdown notes (one paragraph per line).
    r = client.get(f"/api/notebooks/{nb['id']}/export?format=pdf")
    assert r.status_code == 200 and r.content[:4] == b"%PDF"


def test_export_uses_the_editor_document_and_image_width(client, sample_pdf):
    book = _book(client, sample_pdf)
    nb = client.post("/api/notebooks", json={"book_id": book["id"]}).json()
    snip = client.post(f"/api/books/{book['id']}/snip", json={"page": 2, "x0": 0.1, "y0": 0.2, "x1": 0.6, "y1": 0.5}).json()
    doc = {
        "type": "doc",
        "content": [
            {"type": "heading", "attrs": {"level": 1}, "content": [{"type": "text", "text": "Cells"}]},
            {"type": "image", "attrs": {"src": snip["url"], "alt": "p. 2", "width": 192}},
        ],
    }
    for fmt, magic in (("pdf", b"%PDF"), ("docx", b"PK")):
        r = client.post(f"/api/notebooks/{nb['id']}/export", json={"format": fmt, "doc": doc})
        # Disguised on the way (see services/transport.py); the page decodes it.
        assert r.status_code == 200 and r.content[:len(magic)] != magic and transport.scramble(r.content)[:len(magic)] == magic
        assert "content-disposition" not in r.headers

    # A 192 px wide image in the notes is 2 inches wide in Word.
    r = client.post(f"/api/notebooks/{nb['id']}/export", json={"format": "docx", "doc": doc})
    shape = Document(io.BytesIO(transport.scramble(r.content))).inline_shapes[0]
    assert abs(shape.width.inches - 2.0) < 0.01
    assert client.post(f"/api/notebooks/{nb['id']}/export", json={"format": "html", "doc": doc}).status_code == 422


def test_image_size_from_width():
    buf = io.BytesIO()
    Image.new("RGB", (1440, 720)).save(buf, "PNG")
    assert exporter._image_size_in(buf, 288) == (3.0, 1.5)
    assert exporter._image_size_in(buf, None)[0] == 6.0  # no width: snip default, capped at the page
    assert exporter._px("320px") == 320 and exporter._px(None) is None and exporter._px("wide") is None


def _clear_notes(client):
    for n in client.get("/api/notebooks").json():
        client.delete(f"/api/notebooks/{n['id']}")


def test_many_notes_per_book_listed_newest_first(client, sample_pdf):
    _clear_notes(client)
    book = _book(client, sample_pdf)
    first = client.post("/api/notebooks", json={"book_id": book["id"], "title": "Week 1", "content": "# Cells\n\nOsmosis moves **water**."}).json()
    second = client.post("/api/notebooks", json={"book_id": book["id"], "content": "Session two\n\n![p. 2|320](/api/images/x.png)"}).json()
    loose = client.post("/api/notebooks", json={"content": "Exam dates"}).json()

    notes = client.get("/api/notebooks", params={"book_id": book["id"]}).json()
    assert [n["id"] for n in notes] == [second["id"], first["id"]]
    assert notes[1]["text"] == "Cells\nOsmosis moves water." and notes[1]["book_title"] == "Biology Basics"
    assert notes[0]["images"] == 1 and notes[0]["title"] == ""
    assert [n["id"] for n in client.get("/api/notebooks", params={"unfiled": True}).json()] == [loose["id"]]
    assert len(client.get("/api/notebooks").json()) == 3

    # Editing moves a note to the top; moving it doesn't.
    client.put(f"/api/notebooks/{first['id']}", json={"content": "# Cells\n\nOsmosis moves water, again."})
    assert client.get("/api/notebooks", params={"book_id": book["id"]}).json()[0]["id"] == first["id"]
    when = client.get(f"/api/notebooks/{loose['id']}").json()["updated_at"]
    moved = client.put(f"/api/notebooks/{loose['id']}", json={"book_id": book["id"], "folder_id": None}).json()
    assert moved["book_id"] == book["id"] and moved["updated_at"] == when
    assert when.endswith("+00:00")  # times carry their zone, so the page shows local time

    # A title can be cleared (the list then shows the first line).
    assert client.put(f"/api/notebooks/{first['id']}", json={"title": "  "}).json()["title"] == ""


def test_notes_follow_their_folder_and_search(client, sample_pdf):
    _clear_notes(client)
    folder = client.post("/api/folders", json={"name": "Biology"}).json()
    book = _book(client, sample_pdf)
    client.patch(f"/api/books/{book['id']}", json={"folder_id": folder["id"]})
    book_note = client.post("/api/notebooks", json={"book_id": book["id"], "content": "Mitochondria make ATP"}).json()
    shared = client.post("/api/notebooks", json={"folder_id": folder["id"], "title": "Exam plan", "content": "Revise chapter 2"}).json()
    other = client.post("/api/notebooks", json={"content": "Groceries"}).json()

    in_folder = client.get("/api/notebooks", params={"folder_id": folder["id"]}).json()
    assert {n["id"] for n in in_folder} == {book_note["id"], shared["id"]}
    assert all(n["folder_name"] == "Biology" for n in in_folder)

    # Search looks in titles and text, case-insensitively, and shows the words around the match.
    found = client.get("/api/notebooks", params={"q": "atp"}).json()
    assert [n["id"] for n in found] == [book_note["id"]] and "ATP" in found[0]["text"]
    assert [n["id"] for n in client.get("/api/notebooks", params={"q": "exam"}).json()] == [shared["id"]]

    # File a loose note in the folder; a note can't be filed somewhere that doesn't exist.
    assert client.put(f"/api/notebooks/{other['id']}", json={"book_id": None, "folder_id": folder["id"]}).json()["in_folder_id"] == folder["id"]
    assert client.put(f"/api/notebooks/{other['id']}", json={"book_id": None, "folder_id": 99999}).status_code == 404
    assert client.post("/api/notebooks", json={"book_id": 99999}).status_code == 404

    # Removing the book keeps its notes, in its folder, named after the book.
    client.delete(f"/api/books/{book['id']}")
    kept = client.get(f"/api/notebooks/{book_note['id']}").json()
    assert kept["book_id"] is None and kept["folder_id"] == folder["id"] and kept["title"] == "Notes on Biology Basics"

    assert client.delete(f"/api/notebooks/{shared['id']}").json()["ok"]
    assert client.get(f"/api/notebooks/{shared['id']}").status_code == 404
    client.delete(f"/api/folders/{folder['id']}")


def test_plain_text_of_markdown_and_older_notes():
    from app.routers.notebooks import plain_text

    md = "# Title\n\n> a *quote* with [a link](http://x)\n\n- [ ] task\n1. **one**\n\n---\n\n![p. 2|320](/api/images/a.png)\nsnake_case stays"
    assert plain_text(md) == ("Title\na quote with a link\ntask\none\nsnake_case stays", 1)
    doc = {"type": "doc", "content": [{"type": "heading", "content": [{"type": "text", "text": "Old"}]}, {"type": "image", "attrs": {"src": "x"}}]}
    import json

    assert plain_text(json.dumps(doc)) == ("Old", 1)
    assert plain_text("") == ("", 0)


def test_empty_starter_notes_are_tidied_away(tmp_path):
    from sqlmodel import create_engine

    from app import db

    engine = create_engine(f"sqlite:///{tmp_path / 'old.sqlite'}")
    with engine.begin() as conn:
        conn.exec_driver_sql("CREATE TABLE book (id INTEGER PRIMARY KEY, title VARCHAR)")
        conn.exec_driver_sql("CREATE TABLE folder (id INTEGER PRIMARY KEY, name VARCHAR)")
        conn.exec_driver_sql("CREATE TABLE notebook (id INTEGER PRIMARY KEY, book_id INTEGER, folder_id INTEGER, title VARCHAR, content VARCHAR)")
        conn.exec_driver_sql("INSERT INTO book VALUES (1, 'Bio')")
        conn.exec_driver_sql("INSERT INTO folder VALUES (1, 'Physics')")
        rows = [
            (1, 1, None, "Notes on Bio", ""),  # made by opening the Notes tab, never written in: goes
            (2, None, 1, "Physics notes", '{"type":"doc","content":[{"type":"paragraph"}]}'),  # same, older format: goes
            (3, 1, None, "Notes on Bio", "Something"),  # written in: stays
            (4, 1, None, "My own title", ""),  # named by the student: stays
        ]
        conn.exec_driver_sql("INSERT INTO notebook VALUES (?, ?, ?, ?, ?)", rows[0])
        for r in rows[1:]:
            conn.exec_driver_sql("INSERT INTO notebook VALUES (?, ?, ?, ?, ?)", r)
        db.drop_empty_starter_notes(conn)
        assert [r[0] for r in conn.exec_driver_sql("SELECT id FROM notebook ORDER BY id")] == [3, 4]
