"""The study page: courses, course types, mixed sessions and practice marking."""
from app.services import tutor
from tests.test_study import FAKE


def _setup(client, sample_pdf, monkeypatch, name):
    with sample_pdf.open("rb") as f:
        book = client.post("/api/books", files={"file": ("bio.pdf", f, "application/pdf")}).json()
    folder = client.post("/api/folders", json={"name": name}).json()
    client.patch(f"/api/books/{book['id']}", json={"folder_id": folder["id"]})
    asked = {}
    monkeypatch.setattr(tutor, "study_set", lambda *a, **k: (asked.update(k), (FAKE, "Gemini (fake)", None))[1])
    return book, folder, asked


def test_course_type_shapes_new_study_sets(client, sample_pdf, monkeypatch):
    book, folder, asked = _setup(client, sample_pdf, monkeypatch, "Law 101")
    c = client.get("/api/study/course", params={"folder_id": folder["id"]}).json()
    assert c["kind"] == "folder" and c["course_type"] == "general" and not c["chosen"]
    assert {t["id"] for t in c["types"]} >= {"math", "law", "computing", "languages", "general"}

    c = client.put("/api/study/course", json={"folder_id": folder["id"], "course_type": "law"}).json()
    assert c["course_type"] == "law" and c["chosen"]
    assert client.put("/api/study/course", json={"folder_id": folder["id"], "course_type": "astrology"}).status_code == 400

    # A book in a folder studies as the folder's course.
    by_book = client.get("/api/study/course", params={"book_id": book["id"]}).json()
    assert by_book["kind"] == "folder" and by_book["id"] == folder["id"]

    chapter = by_book["materials"][0]["chapters"][0]
    client.post(f"/api/books/{book['id']}/study/generate", json={"chapter_id": chapter["id"]})
    assert asked["course"] == "law"

    c = client.get("/api/study/course", params={"folder_id": folder["id"]}).json()
    made = next(ch for ch in c["materials"][0]["chapters"] if ch["id"] == chapter["id"])
    assert (made["cards"], made["terms"], made["questions"], made["practice"]) == (2, 2, 1, 1)
    assert c["due"] == 4 and c["practice_due"] == 1 and c["mastery"] == {"new": 4, "learning": 0, "mastered": 0}


def test_mixed_session_and_courses(client, sample_pdf, monkeypatch):
    book, folder, _ = _setup(client, sample_pdf, monkeypatch, "Biology 101")
    ch = client.get("/api/study/course", params={"folder_id": folder["id"]}).json()["materials"][0]["chapters"][0]
    client.post(f"/api/books/{book['id']}/study/generate", json={"chapter_id": ch["id"]})

    s = client.get("/api/study/session", params={"folder_id": folder["id"]}).json()
    kinds = [i["type"] for i in s["items"]]
    # Four due cards with a quiz question after the third, then the practice task.
    assert kinds == ["card", "card", "card", "quiz", "card", "practice"]
    assert s["items"][0]["book_title"] == "Biology Basics" and s["practice_label"] == "Short answers"

    only = client.get("/api/study/session", params={"folder_id": folder["id"], "kind": "practice"}).json()["items"]
    assert [i["type"] for i in only] == ["practice"] and only[0]["card"]["kind"] == "practice"
    assert client.get("/api/study/session", params={"folder_id": folder["id"], "kind": "nap"}).status_code == 400

    # Reviewed cards leave the session; practice can still be done when not due.
    for item in s["items"]:
        if item["type"] in ("card", "practice"):
            client.post(f"/api/cards/{item['card']['id']}/review", json={"grade": 3})
    again = client.get("/api/study/session", params={"folder_id": folder["id"]}).json()["items"]
    assert [i["type"] for i in again] == ["quiz"]
    assert len(client.get("/api/study/session", params={"folder_id": folder["id"], "kind": "practice"}).json()["items"]) == 1

    listed = client.get("/api/study/courses").json()
    assert "Biology 101" in [c["name"] for c in listed if c["kind"] == "folder"]
    assert not [c for c in listed if c["kind"] == "book" and c["id"] == book["id"]]  # it's in the folder


def test_practice_check(client, sample_pdf, monkeypatch):
    book, folder, _ = _setup(client, sample_pdf, monkeypatch, "Biology 102")
    ch = client.get("/api/study/course", params={"folder_id": folder["id"]}).json()["materials"][0]["chapters"][0]
    client.post(f"/api/books/{book['id']}/study/generate", json={"chapter_id": ch["id"]})
    task = client.get("/api/study/session", params={"folder_id": folder["id"], "kind": "practice"}).json()["items"][0]["card"]

    assert client.post(f"/api/study/practice/{task['id']}/check", json={"attempt": "  "}).status_code == 400
    r = client.post(f"/api/study/practice/{task['id']}/check", json={"attempt": "Light, then sugar."})
    assert r.status_code == 200 and "No Gemini API key" in r.text  # reached the AI step

    seen = {}
    monkeypatch.setattr(tutor, "stream_answer", lambda inp: (seen.update(q=inp.question), iter([{"provider": "x"}, {"t": "Good. Score: 8/10"}]))[1])
    r = client.post(f"/api/study/practice/{task['id']}/check", json={"attempt": "Light, then sugar."})
    assert "Score: 8/10" in r.text and '"done": true' in r.text
    assert "Light, then sugar." in seen["q"] and "Model answer" in seen["q"] and "short answers" in seen["q"]
