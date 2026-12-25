"""A folder's reading order: what the AI is shown of each book, reading its answer, and keeping the order."""
import json
import re

import pymupdf
import pytest

from app.services import gemini_service as gem
from app.services import reading_order as ro
from app.services import tutor

INTRO = "This chapter introduces {topic}. " * 30  # a page of real text


def make_book(path, title, chapters):
    """A cover page, a contents page, then a page of text for each chapter."""
    doc = pymupdf.open()
    doc.new_page().insert_text((72, 72), title, fontsize=20)
    doc.new_page().insert_text((72, 72), "Contents", fontsize=14)
    toc = []
    for i, ch in enumerate(chapters):
        page = doc.new_page()
        page.insert_textbox(pymupdf.Rect(72, 72, 520, 780), INTRO.format(topic=ch.lower()), fontsize=10)
        toc.append([1, ch, 3 + i])
    doc.set_toc(toc)
    doc.set_metadata({"title": title})
    doc.save(path)
    return path


@pytest.fixture
def folder(client, tmp_path):
    f = client.post("/api/folders", json={"name": f"Maths {tmp_path.name}"}).json()
    books = {}
    for name, title, chapters in [
        ("linalg.pdf", "Linear Algebra", ["Vectors", "Matrices", "Eigenvalues"]),
        ("calc.pdf", "Calculus", ["Limits", "Derivatives", "Integrals"]),
        ("ode.pdf", "Differential Equations", ["First-order equations", "Systems of equations"]),
    ]:
        with open(make_book(tmp_path / name, title, chapters), "rb") as fh:
            b = client.post("/api/books", files={"file": (name, fh, "application/pdf")}, data={"folder_id": str(f["id"])}).json()
        if b.get("folder_id") != f["id"]:
            client.patch(f"/api/books/{b['id']}", json={"folder_id": f["id"]})
        books[title] = b["id"]
    yield f, books
    for i in books.values():
        client.delete(f"/api/books/{i}")
    client.delete(f"/api/folders/{f['id']}")


def fake_ai(monkeypatch, reply_for):
    """Answer with reply_for(question); keep the questions asked."""
    asked = []

    def stream(inp):
        asked.append(inp)
        yield {"provider": "Gemini (stand-in)"}
        yield {"t": reply_for(inp.question)}

    monkeypatch.setattr(tutor, "stream_answer", stream)
    return asked


def tag(question, title):
    return re.search(rf'\[(B\d+)\] "{re.escape(title)}"', question).group(1)


def test_the_ai_sees_each_books_outline_and_opening(client, folder, monkeypatch):
    f, books = folder
    asked = fake_ai(monkeypatch, lambda q: json.dumps({"order": [{"book": "B1"}]}))
    client.post(f"/api/folders/{f['id']}/order")
    q = asked[0].question
    assert asked[0].system == ro.SYSTEM and asked[0].mode == "order"
    for title in books:
        assert f'"{title}"' in q
    assert "- Eigenvalues" in q and "- Limits" in q
    assert "This chapter introduces vectors." in q  # from the first chapter, past the cover and contents
    assert "Contents" not in q


def test_books_are_put_in_the_order_the_ai_gives(client, folder, monkeypatch):
    f, books = folder

    def reply(q):
        c, la, de = tag(q, "Calculus"), tag(q, "Linear Algebra"), tag(q, "Differential Equations")
        return "```json\n" + json.dumps({"order": [
            {"book": c, "why": "Start here: limits and derivatives.", "builds_on": []},
            {"book": la, "why": "Matrices, which " + de + " uses for systems.", "builds_on": []},
            {"book": de, "why": "Needs both.", "builds_on": [c, la, "B9"]},
        ]}) + "\n```"

    fake_ai(monkeypatch, reply)
    out = client.post(f"/api/folders/{f['id']}/order").json()
    assert out["order"] == [books["Calculus"], books["Linear Algebra"], books["Differential Equations"]]
    assert out["why"][str(books["Calculus"])] == "Start here: limits and derivatives."
    assert '"Differential Equations" uses' in out["why"][str(books["Linear Algebra"])]  # tag → title
    assert out["builds_on"][str(books["Differential Equations"])] == [books["Calculus"], books["Linear Algebra"]]
    assert out["stale"] is False and out["manual"] is False and out["provider"] == "Gemini (stand-in)"
    assert client.get(f"/api/folders/{f['id']}/order").json()["order"] == out["order"]


def test_reading_the_reply():
    tags = {"B1": 10, "B2": 20, "B3": 30}
    titles = {10: "A", 20: "B", 30: "C"}
    got = ro.parse('{"order": [{"book": "[B2]"}, {"book": "B2"}, {"book": "B7"}, {"book": "b1", "builds_on": ["B2", "B3"]}]}', tags, titles)
    assert [e.book_id for e in got] == [20, 10, 30]  # repeat and unknown dropped, the missing one at the end
    assert got[1].builds_on == [20]  # B3 isn't earlier
    assert [e.book_id for e in ro.parse("Read B3, then B1, then B2.", tags, titles)] == [30, 10, 20]
    with pytest.raises(gem.GeminiError):
        ro.parse("I can't help with that.", tags, titles)


def test_new_books_go_at_the_end_until_arranged_again(client, folder, monkeypatch, tmp_path):
    f, books = folder
    first = client.get(f"/api/folders/{f['id']}/order").json()
    assert first["order"] is None and first["stale"] is True

    fake_ai(monkeypatch, lambda q: json.dumps({"order": [{"book": tag(q, t)} for t in ("Calculus", "Linear Algebra", "Differential Equations")]}))
    client.post(f"/api/folders/{f['id']}/order")
    with open(make_book(tmp_path / "prob.pdf", "Probability", ["Counting"]), "rb") as fh:
        p = client.post("/api/books", files={"file": ("prob.pdf", fh, "application/pdf")}).json()
    client.patch(f"/api/books/{p['id']}", json={"folder_id": f["id"]})
    books["Probability"] = p["id"]
    now = client.get(f"/api/folders/{f['id']}/order").json()
    assert now["order"][-1] == p["id"] and now["new"] == [p["id"]] and now["stale"] is True

    client.patch(f"/api/books/{books['Linear Algebra']}", json={"folder_id": None})  # taken out: just dropped
    now = client.get(f"/api/folders/{f['id']}/order").json()
    assert books["Linear Algebra"] not in now["order"]
    client.patch(f"/api/books/{books['Linear Algebra']}", json={"folder_id": f["id"]})


def test_the_student_can_move_books(client, folder, monkeypatch):
    f, books = folder
    ids = list(books.values())
    assert client.put(f"/api/folders/{f['id']}/order", json={"book_ids": ids[:2]}).status_code == 400
    out = client.put(f"/api/folders/{f['id']}/order", json={"book_ids": ids[::-1]}).json()
    assert out["order"] == ids[::-1] and out["manual"] is True and out["stale"] is False

    fake_ai(monkeypatch, lambda q: json.dumps({"order": [{"book": "B1"}, {"book": "B2"}, {"book": "B3"}]}))
    assert client.post(f"/api/folders/{f['id']}/order").json()["manual"] is False  # arranging again starts afresh


def test_no_ai_and_one_book(client, folder, monkeypatch):
    f, books = folder

    def down(inp):
        raise gem.GeminiError("No AI is set up yet.", "no_key")
        yield  # pragma: no cover

    monkeypatch.setattr(tutor, "stream_answer", down)
    r = client.post(f"/api/folders/{f['id']}/order")
    assert r.status_code == 503 and "No AI" in r.json()["detail"]

    for title in ("Linear Algebra", "Differential Equations"):
        client.patch(f"/api/books/{books[title]}", json={"folder_id": None})
    one = client.post(f"/api/folders/{f['id']}/order").json()  # nothing to ask about
    assert one["order"] == [books["Calculus"]] and one["stale"] is False


def test_deleting_the_folder_forgets_its_order(client, tmp_path, monkeypatch):
    from sqlmodel import Session

    from app.db import engine
    from app.models import ReadingOrder

    f = client.post("/api/folders", json={"name": f"Gone {tmp_path.name}"}).json()
    client.post(f"/api/folders/{f['id']}/order")
    client.delete(f"/api/folders/{f['id']}")
    with Session(engine) as s:
        assert s.get(ReadingOrder, f["id"]) is None
