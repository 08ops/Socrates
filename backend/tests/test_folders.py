import json

import pymupdf
from sqlalchemy import create_engine

from app import db
from app.services import gemini_service as gem
from app.services import search_service as ss


def make_book(path, title, pages):
    doc = pymupdf.open()
    for body in pages:
        doc.new_page().insert_text((72, 72), body, fontsize=10)
    doc.set_metadata({"title": title})
    doc.save(path)
    return path


def upload(client, path, folder_id=None):
    with path.open("rb") as f:
        data = {"folder_id": str(folder_id)} if folder_id else None
        r = client.post("/api/books", files={"file": (path.name, f, "application/pdf")}, data=data)
    assert r.status_code == 200, r.text
    return r.json()


def test_folders_group_books_with_progress_and_shared_notes(client, tmp_path):
    folder = client.post("/api/folders", json={"name": "  Year 2   Physics "}).json()
    fid = folder["id"]
    assert folder["name"] == "Year 2 Physics" and folder["books"] == 0
    assert "already have" in client.post("/api/folders", json={"name": "year 2 physics"}).json()["detail"]
    assert client.post("/api/folders", json={"name": "   "}).status_code == 400

    a = upload(client, make_book(tmp_path / "a.pdf", "Mechanics", ["Forces", "Momentum", "Energy", "Work"]), folder_id=fid)
    b = upload(client, make_book(tmp_path / "b.pdf", "Waves", ["Sound", "Light"]))
    assert a["folder_id"] == fid and b["folder_id"] is None
    assert client.post("/api/books", files={"file": ("x.pdf", b"%PDF", "application/pdf")}, data={"folder_id": "99999"}).status_code == 404

    # Move the second book in; an unknown folder is refused; leaving folder_id out changes nothing.
    assert client.patch(f"/api/books/{b['id']}", json={"folder_id": fid}).json()["folder_id"] == fid
    assert client.patch(f"/api/books/{b['id']}", json={"folder_id": 99999}).status_code == 404
    assert client.patch(f"/api/books/{b['id']}", json={"last_page": 2}).json()["folder_id"] == fid

    client.post(f"/api/books/{a['id']}/activity", json={"seconds": 60, "pages": [1, 2, 3]})
    f = client.get(f"/api/folders/{fid}").json()
    assert f["books"] == 2 and f["pages"] == 6 and f["pages_read"] == 3 and f["percent"] == 50 and f["minutes"] == 1
    assert set(f["book_ids"]) == {a["id"], b["id"]}
    assert any(x["id"] == fid for x in client.get("/api/folders").json())

    p = client.get("/api/progress", params={"folder_id": fid}).json()
    assert {x["id"] for x in p["books"]} == {a["id"], b["id"]} and p["totals"]["pages_read"] == 3

    # A note for the whole folder, apart from each book's own notes.
    nb = client.post("/api/notebooks", json={"folder_id": fid, "title": "Year 2 Physics notes"}).json()
    assert nb["folder_id"] == fid and nb["book_id"] is None and nb["in_folder_id"] == fid
    doc = {"type": "doc", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "F = ma"}]}]}
    assert client.put(f"/api/notebooks/{nb['id']}", json={"content": doc}).json()["ok"]
    book_note = client.post("/api/notebooks", json={"book_id": a["id"], "content": "a's note"}).json()
    assert {n["id"] for n in client.get("/api/notebooks", params={"folder_id": fid}).json()} == {nb["id"], book_note["id"]}

    # Deleting a book leaves the folder's notes alone.
    client.delete(f"/api/books/{a['id']}")
    assert json.loads(client.get(f"/api/notebooks/{nb['id']}").json()["content"]) == doc

    assert client.patch(f"/api/folders/{fid}", json={"name": "Physics"}).json()["name"] == "Physics"
    assert client.patch(f"/api/books/{b['id']}", json={"folder_id": None}).json()["folder_id"] is None
    client.patch(f"/api/books/{b['id']}", json={"folder_id": fid})

    # Deleting the folder keeps its books and its notes (no longer in a folder).
    assert client.delete(f"/api/folders/{fid}").json()["ok"]
    assert client.get(f"/api/books/{b['id']}").json()["folder_id"] is None
    assert client.get(f"/api/folders/{fid}").status_code == 404
    kept = client.get(f"/api/notebooks/{nb['id']}").json()
    assert kept["folder_id"] is None and kept["in_folder_id"] is None
    client.delete(f"/api/books/{b['id']}")
    for note in client.get("/api/notebooks").json():
        client.delete(f"/api/notebooks/{note['id']}")


def test_best_pages_across_books_share_the_space(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'db.sqlite'}")
    ss.init(engine)
    ss.index_book(engine, 1, make_book(tmp_path / "1.pdf", "Long", [f"entropy page {i}" for i in range(10)]))
    ss.index_book(engine, 2, make_book(tmp_path / "2.pdf", "Short", ["entropy and heat", "nothing here"]))
    found = ss.best_pages_across(engine, [1, 2], "What is entropy?", k=5, per_book=3)
    assert len(found) == 4 and sum(1 for b, _p in found if b == 1) == 3 and (2, 1) in found
    assert ss.best_pages_across(engine, [2], "entropy", k=5) == [(2, 1)]  # only the books asked for
    assert {h["book_id"] for h in ss.search_books(engine, [1, 2], "entrop")} == {1, 2}
    assert ss.search_books(engine, [], "entropy") == []


def test_search_and_ask_across_books(client, tmp_path, monkeypatch):
    folder = client.post("/api/folders", json={"name": "Thermo"}).json()
    a = upload(client, make_book(tmp_path / "a.pdf", "Heat", ["Entropy measures disorder.", "Engines turn heat into work."]), folder["id"])
    b = upload(client, make_book(tmp_path / "b.pdf", "Stats", ["Boltzmann linked entropy to microstates.", "Dice."]), folder["id"])
    c = upload(client, make_book(tmp_path / "c.pdf", "Poems", ["Entropy, a poem.", "Roses."]))

    r = client.get("/api/search", params={"q": "entropy"}).json()
    ids = [x["id"] for x in r["books"]]
    assert {a["id"], b["id"], c["id"]} <= set(ids) and r["best"]["book_id"] in ids
    assert all("[[" in h["snippet"] for x in r["books"] for h in x["hits"])
    r = client.get("/api/search", params={"q": "entropy", "folder_id": folder["id"]}).json()
    assert {x["id"] for x in r["books"]} == {a["id"], b["id"]} and r["searched"] == 2
    assert client.get("/api/search", params={"q": "", "folder_id": folder["id"]}).json()["books"] == []
    assert client.get("/api/search", params={"q": "entropy", "folder_id": 99999}).status_code == 404

    ask = f"/api/books/{a['id']}/ask"
    assert "isn't in a folder" in client.post(f"/api/books/{c['id']}/ask", json={"mode": "folder", "question": "entropy?"}).json()["detail"]
    assert "None of those words" in client.post(ask, json={"mode": "folder", "question": "zebra quantum"}).json()["detail"]
    assert client.post(ask, json={"mode": "library", "question": " "}).status_code == 400

    seen = {}

    def fake_answer(inp):
        seen["inp"] = inp
        yield {"provider": "Fake"}
        yield {"t": "Disorder [B1 p. 1]."}

    monkeypatch.setattr("app.routers.ai.tutor.stream_answer", fake_answer)
    events = [json.loads(line[6:]) for line in client.post(ask, json={"mode": "folder", "question": "What is entropy?"}).text.splitlines() if line.startswith("data: ")]
    sources = next(e["sources"] for e in events if "sources" in e)
    assert {s["book_id"] for s in sources} == {a["id"], b["id"]}  # the folder only, not the poem
    assert [s["tag"] for s in sources] == ["B1", "B2"] and all(s["pages"] == [1] for s in sources)
    inp = seen["inp"]
    assert inp.mode == "folder" and 'the folder "Thermo"' in inp.scope_name and {t for t, _p, _x in inp.library_pages} == {"B1", "B2"}
    assert "[B1]" in gem.context_block(inp) and "[B1 p. 12]" in gem.visible_prompt(inp)
    reply = events[-1]["message"]
    assert reply["mode"] == "folder" and json.loads(reply["sources"]) == sources
    assert client.get(f"/api/books/{a['id']}/chat").json()[-1]["sources"] == reply["sources"]

    events = [json.loads(line[6:]) for line in client.post(ask, json={"mode": "library", "question": "entropy"}).text.splitlines() if line.startswith("data: ")]
    assert c["id"] in {s["book_id"] for e in events if "sources" in e for s in e["sources"]}

    client.delete(f"/api/folders/{folder['id']}")
    for book in (a, b, c):
        client.delete(f"/api/books/{book['id']}")


def test_older_notebook_table_is_rebuilt_for_folder_notes(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'old.sqlite'}")
    with engine.begin() as conn:
        conn.exec_driver_sql(
            "CREATE TABLE notebook (id INTEGER NOT NULL PRIMARY KEY, book_id INTEGER NOT NULL, title VARCHAR NOT NULL, content VARCHAR NOT NULL, updated_at DATETIME NOT NULL)"
        )
        conn.exec_driver_sql("CREATE INDEX ix_notebook_book_id ON notebook (book_id)")
        conn.exec_driver_sql("INSERT INTO notebook VALUES (7, 3, 'Notes', '{}', '2026-01-01 00:00:00')")
    with engine.begin() as conn:
        db.allow_folder_notebooks(conn)
        db.allow_folder_notebooks(conn)  # running it again does nothing
        cols = {row[1]: row for row in conn.exec_driver_sql("PRAGMA table_info(notebook)")}
        assert cols["book_id"][3] == 0 and "folder_id" in cols
        assert conn.exec_driver_sql("SELECT id, book_id, title FROM notebook").all() == [(7, 3, "Notes")]
        conn.exec_driver_sql("INSERT INTO notebook (folder_id, title, content, updated_at) VALUES (1, 'Shared', '{}', '2026-01-01')")
