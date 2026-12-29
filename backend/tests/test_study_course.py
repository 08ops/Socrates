"""The study page: courses, the kinds of material sets are made for, mixed sessions and practice marking."""
from sqlmodel import Session, select

from app.db import engine
from app.models import Card, Folder
from app.services import gemini_service as gem
from app.services import tutor
from tests.test_study import FAKE

# A computing chapter that works through a conversion method: problems as well as coding tasks.
MIXED = gem.StudySet(
    subject="computing",
    cards=[gem.StudyCard(front=f"Card {n}?", back=f"Answer {n}") for n in range(6)],
    quiz=[gem.StudyQuestion(question=f"Question {n}?", options=["a", "b", "c", "d"], answer=1) for n in range(2)],
    glossary=[],
    practice=[
        gem.StudyPractice(kind="computing", prompt="Write a function that converts 13 to binary.", answer="def to_binary(n): ..."),
        gem.StudyPractice(kind="math", prompt="Convert 19 to binary.", answer="10011"),
        gem.StudyPractice(kind="astrology", prompt="Trace the loop for 6.", answer="110"),
    ],
)


def _setup(client, sample_pdf, monkeypatch, name):
    with sample_pdf.open("rb") as f:
        book = client.post("/api/books", files={"file": ("bio.pdf", f, "application/pdf")}).json()
    folder = client.post("/api/folders", json={"name": name}).json()
    client.patch(f"/api/books/{book['id']}", json={"folder_id": folder["id"]})
    asked = {}
    monkeypatch.setattr(tutor, "study_set", lambda *a, **k: (asked.update(k), (FAKE, "Gemini (fake)", None))[1])
    return book, folder, asked


def test_sets_are_made_for_the_kind_of_material_they_are(client, sample_pdf, monkeypatch):
    book, folder, asked = _setup(client, sample_pdf, monkeypatch, "CSCD 101")
    c = client.get("/api/study/course", params={"folder_id": folder["id"]}).json()
    assert c["kind"] == "folder" and c["subjects"] == [] and c["practice_label"] == "Practice"
    assert "course_type" not in c and "types" not in c  # there's nothing to pick any more
    assert client.put("/api/study/course", json={"folder_id": folder["id"], "course_type": "law"}).status_code == 405

    # A book in a folder studies as the folder's course.
    by_book = client.get("/api/study/course", params={"book_id": book["id"]}).json()
    assert by_book["kind"] == "folder" and by_book["id"] == folder["id"]

    chapter = by_book["materials"][0]["chapters"][0]
    monkeypatch.setattr(tutor, "study_set", lambda *a, **k: (MIXED, "Gemini (fake)", None))
    made = client.post(f"/api/books/{book['id']}/study/generate", json={"chapter_id": chapter["id"]}).json()
    assert made["subject"] == "Computing" and made["practice"] == 3

    c = client.get("/api/study/course", params={"folder_id": folder["id"]}).json()
    row = next(ch for ch in c["materials"][0]["chapters"] if ch["id"] == chapter["id"])
    assert row["subject"] == "Computing" and row["practice_label"] == "Practice"  # two kinds of task
    assert c["subjects"] == ["Computing"] and c["due"] == 6 and c["practice_due"] == 3

    # Computing is learned by doing: practice takes turns with the quiz between cards, each task named for its kind.
    s = client.get("/api/study/session", params={"folder_id": folder["id"]}).json()
    assert [i["type"] for i in s["items"]] == ["card", "card", "card", "practice", "card", "card", "card", "quiz", "practice", "quiz"]
    assert [i["label"] for i in s["items"] if i["type"] == "practice"] == ["Coding task", "Problem"]  # two due a session
    every = client.get("/api/study/session", params={"folder_id": folder["id"], "kind": "practice"}).json()["items"]
    assert [i["label"] for i in every] == ["Coding task", "Problem", "Coding task"]  # an unknown kind is the chapter's


def test_sets_from_before_keep_the_type_picked_then(client, sample_pdf, monkeypatch):
    book, folder, _ = _setup(client, sample_pdf, monkeypatch, "Law 101")
    ch = client.get("/api/study/course", params={"folder_id": folder["id"]}).json()["materials"][0]["chapters"][0]
    client.post(f"/api/books/{book['id']}/study/generate", json={"chapter_id": ch["id"]})
    with Session(engine) as s:  # as an older version left it: the folder's type picked, the cards' kinds not recorded
        f = s.get(Folder, folder["id"])
        f.course_type = "law"
        s.add(f)
        for card in s.exec(select(Card).where(Card.book_id == book["id"])):
            card.style = ""
            s.add(card)
        s.commit()
    c = client.get("/api/study/course", params={"folder_id": folder["id"]}).json()
    assert c["subjects"] == ["Law"] and c["practice_label"] == "Problem scenarios"
    task = client.get("/api/study/session", params={"folder_id": folder["id"], "kind": "practice"}).json()["items"][0]
    assert task["label"] == "Problem scenario"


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
    assert "Light, then sugar." in seen["q"] and "Model answer" in seen["q"] and "(short answer, general)" in seen["q"]
    assert gem.COURSE_TYPES["general"]["mark"] in seen["q"]  # marked the way this kind of task is
