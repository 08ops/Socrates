"""Study sets: spaced repetition, reading the AI's JSON, and the endpoints (with a fake AI)."""
import json

import pytest

from app.services import gemini_service as gem
from app.services import srs, tutor

DAY = srs.DAY


def test_spaced_repetition_schedule():
    now = 1_000_000.0
    s = srs.next_schedule(2.5, 0, 0, 0, 2, now)  # first "Good": tomorrow
    assert s.interval == 1 and s.reps == 1 and s.due == now + DAY
    s = srs.next_schedule(s.ease, s.interval, s.reps, s.lapses, 2, now)  # then 3 days
    assert s.interval == 3
    s = srs.next_schedule(s.ease, s.interval, s.reps, s.lapses, 2, now)  # then interval x ease
    assert s.interval == pytest.approx(7.5)
    forgot = srs.next_schedule(s.ease, s.interval, s.reps, s.lapses, 0, now)  # "Again": ten minutes, start over
    assert forgot.due == now + 600 and forgot.reps == 0 and forgot.lapses == 1 and forgot.ease == pytest.approx(2.3)
    easy = srs.next_schedule(2.5, 0, 0, 0, 3, now)
    assert easy.interval == 3 and easy.ease == pytest.approx(2.65)
    assert srs.next_schedule(1.3, 0, 0, 0, 1, now).ease == 1.3  # ease never drops below 1.3
    assert srs.previews(2.5, 0, 0, 0, now) == ["10m", "1d", "1d", "3d"]
    assert srs.label(45 * DAY) == "2mo"


def test_study_json_is_cleaned_up():
    raw = json.dumps(
        {
            "cards": [{"front": "What is ATP?", "back": "Energy currency"}, {"front": "what is ATP", "back": "dupe"}, {"front": "x", "back": " "}],
            "quiz": [
                {"question": "Q1?", "options": ["a", "b", "c", "d"], "answer": 2},
                {"question": "Bad index?", "options": ["a", "b"], "answer": 5},
                {"question": "One option?", "options": ["a"], "answer": 0},
            ],
            "glossary": [{"term": "ATP", "definition": "adenosine triphosphate", "page": 3}],
        }
    )
    s = gem.parse_study_set(f"```json\n{raw}\n```")
    assert [c.front for c in s.cards] == ["What is ATP?"]
    assert [q.question for q in s.quiz] == ["Q1?"]
    assert s.glossary[0].term == "ATP"  # a term may share words with a card
    with pytest.raises(gem.GeminiError, match="garbled"):
        gem.parse_study_set("not json")
    with pytest.raises(gem.GeminiError, match="didn't make"):
        gem.parse_study_set('{"cards": [], "quiz": [], "glossary": []}')


def test_long_chapters_are_trimmed_evenly():
    pages = [(1, "a" * 100_000), (2, "b" * 100_000)]
    fitted = gem._fit_pages(pages, limit=50_000)
    assert [len(t) for _p, t in fitted] == [25_000, 25_000]
    assert gem.study_counts(3) == (6, 5, 15, 3) and gem.study_counts(40) == (20, 12, 15, 8)


FAKE = gem.StudySet(
    cards=[gem.StudyCard(front="What makes ATP?", back="Light reactions", page=2), gem.StudyCard(front="Where?", back="Chloroplast", page=99)],
    quiz=[gem.StudyQuestion(question="Which fixes carbon?", options=["Calvin cycle", "Krebs", "Glycolysis", "None"], answer=0, explanation="It fixes CO2.")],
    glossary=[gem.StudyTerm(term="Stroma", definition="Fluid in the chloroplast"), gem.StudyTerm(term="ATP", definition="Energy carrier")],
    practice=[gem.StudyPractice(prompt="Explain how light becomes sugar.", answer="Light reactions, then the Calvin cycle.", page=3)],
)


def test_study_endpoints(client, sample_pdf, monkeypatch):
    with sample_pdf.open("rb") as f:
        book = client.post("/api/books", files={"file": ("bio.pdf", f, "application/pdf")}).json()
    bid = book["id"]
    ch = client.get(f"/api/books/{bid}/chapters").json()[0]

    # Without a key, making a set explains what's missing.
    r = client.post(f"/api/books/{bid}/study/generate", json={"chapter_id": ch["id"]})
    assert r.status_code == 400 and "No Gemini API key" in r.json()["detail"]

    asked = {}
    monkeypatch.setattr(tutor, "study_set", lambda *a, **k: (asked.update(k), (FAKE, "Gemini (fake)", None))[1])
    made = client.post(f"/api/books/{bid}/study/generate", json={"chapter_id": ch["id"]}).json()
    assert made == {"cards": 2, "questions": 1, "terms": 2, "practice": 1, "provider": "Gemini (fake)", "note": None}
    assert asked["course"] == "general"  # no course type picked yet

    over = client.get(f"/api/books/{bid}/study").json()
    # Practice is counted on its own, not as flashcards to review.
    assert over["due"] == 4 and over["cards"] == 4 and over["practice"] == 1 and over["chapters"][0]["terms"] == 2

    due = client.get(f"/api/books/{bid}/cards/due").json()
    assert len(due) == 4 and due[0]["previews"] == ["10m", "1d", "1d", "3d"]
    assert {c["page"] for c in due if c["kind"] == "card"} == {2, None}  # page 99 isn't in the chapter
    assert len(client.get(f"/api/books/{bid}/cards/due", params={"terms": "false"}).json()) == 2

    reviewed = client.post(f"/api/cards/{due[0]['id']}/review", json={"grade": 2}).json()
    assert reviewed["reps"] == 1 and reviewed["interval"] == 1
    assert len(client.get(f"/api/books/{bid}/cards/due").json()) == 3

    assert [t["term"] for t in client.get(f"/api/books/{bid}/glossary").json()] == ["ATP", "Stroma"]
    quiz = client.get(f"/api/books/{bid}/quiz", params={"chapter_id": ch["id"]}).json()
    assert quiz[0]["options"][0] == "Calvin cycle" and quiz[0]["answer"] == 0

    assert client.post(f"/api/books/{bid}/quiz/attempts", json={"chapter_id": ch["id"], "score": 1, "total": 1}).status_code == 200
    assert client.post(f"/api/books/{bid}/quiz/attempts", json={"score": 3, "total": 1}).status_code == 400
    assert client.get(f"/api/books/{bid}/study").json()["chapters"][0]["best"] == 100

    # Making the set again replaces it.
    client.post(f"/api/books/{bid}/study/generate", json={"chapter_id": ch["id"]})
    assert client.get(f"/api/books/{bid}/study").json()["cards"] == 4

    client.delete(f"/api/books/{bid}/study/{ch['id']}")
    assert client.get(f"/api/books/{bid}/study").json()["cards"] == 0
    client.delete(f"/api/books/{bid}")
