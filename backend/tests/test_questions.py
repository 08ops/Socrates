"""Questions from the book: found on the page, saved to study, answered and marked in sessions."""
from pathlib import Path

import pymupdf
from sqlmodel import Session, select

from app.config import IMAGES_DIR
from app.db import engine
from app.models import Card
from app.services import book_questions as bq
from app.services import gemini_service as gem
from app.services import tutor
from tests.test_study import FAKE


def exercise_book(path: Path) -> Path:
    """Three pages laid out like a textbook: running heads, a worked example, then exercises that run over a page."""
    doc = pymupdf.open()

    def page(n: int, lines: list[tuple]) -> None:
        pg = doc.new_page()
        pg.insert_text((72, 50), f"{n}", fontsize=9)
        pg.insert_text((300, 50), "1.2. RATES OF CHANGE", fontsize=9)
        for x, y, text, *style in lines:
            pg.insert_text((x, y), text, fontname=style[0] if style else "helv", fontsize=style[1] if len(style) > 1 else 11)

    page(1, [
        (72, 100, "1.2 Rates of change", "hebo", 16),
        (72, 130, "A rate of change tells us how fast one quantity changes as another does. But why"),
        (72, 144, "should we care? Because almost everything we measure changes over time."),
        (72, 180, "What is a derivative?"),
        (72, 216, "To find a derivative by hand:"),
        (90, 236, "1. Identify the function."),
        (90, 252, "2. Write down the power rule."),
        (72, 290, "Example 1.3", "hebo"),
        (150, 290, "Find the derivative of y = x^2 + 3x."),
        (72, 306, "Solution. By the power rule the derivative is 2x + 3, since the derivative"),
        (72, 320, "of x^2 is 2x and the derivative of 3x is 3."),
        (72, 360, "Example 1.4", "hebo"),
        (150, 360, "The graph of a constant function is a horizontal line."),
    ])
    page(2, [
        (72, 100, "Exercises", "hebo", 14),
        (72, 130, "Solve each equation."),
        (72, 150, "1", "hebo"), (86, 150, "x^2 - 5x + 6 = 0"),
        (72, 170, "2", "hebo"), (86, 170, "2x + 7 = 15"),
        (72, 196, "3", "hebo"), (86, 196, "A car travels 120 km in 2 hours."),
        (100, 214, "(a) What is its average speed?"),
        (100, 230, "(b) How long would 300 km take at that speed?"),
        (72, 256, "4", "hebo"), (86, 256, "A train leaves at noon and travels at 80 km/h. Explain why the distance it has"),
        (86, 270, "covered after t hours is 80t, and sketch the graph of distance against time"),
        (86, 740, "for the first three hours, assuming that"),
    ])
    page(3, [
        (86, 100, "the train's speed stays the same the whole time."),
        (72, 124, "5", "hebo"), (86, 124, "Show that the average speed over a trip is not the average of the speeds."),
        (72, 400, "Questions?", "helv", 20),
    ])
    doc.set_toc([[1, "Rates of change", 1]])
    doc.save(path)
    return path


def test_the_questions_on_a_page_are_found(tmp_path):
    path = exercise_book(tmp_path / "rates.pdf")

    # Prose: a question standing on its own counts, one in the middle of a paragraph doesn't, nor do the steps of a
    # method. A worked example counts when it asks something, with its solution as the answer.
    one = bq.find(path, 1)
    assert [(q["label"], q["text"]) for q in one] == [("", "What is a derivative?"), ("Example 1.3", "Find the derivative of y = x^2 + 3x.")]
    assert one[1]["answer"].startswith("By the power rule the derivative is 2x + 3") and one[1]["answer"].endswith("derivative of 3x is 3.")
    assert one[1]["parts"][0]["page"] == 1 and len(one[1]["parts"][0]["rects"]) == 4  # its label, its words, its solution

    # Exercises: named after the heading, with the instructions for those that need them and their parts.
    two = bq.find(path, 2)
    assert [q["label"] for q in two] == ["Exercise 1", "Exercise 2", "Exercise 3", "Exercise 4"]
    assert two[0]["text"] == "x^2 - 5x + 6 = 0" and two[0]["lead"] == "Solve each equation." and two[0]["picture"]  # a formula
    assert two[2]["lead"] == "" and two[2]["text"] == "A car travels 120 km in 2 hours.\n(a) What is its average speed?\n(b) How long would 300 km take at that speed?"
    # The last one runs over to the next page, and takes its end along.
    assert [p["page"] for p in two[3]["parts"]] == [2, 3]
    assert two[3]["text"].endswith("assuming that the train's speed stays the same the whole time.")

    # The next page carries on the list (no heading of its own); its first line isn't a question, nor is a slide's "Questions?".
    assert [(q["label"], q["text"]) for q in bq.find(path, 3)] == [("Exercise 5", "Show that the average speed over a trip is not the average of the speeds.")]
    assert bq.find(path, 4) == [] and bq.find(path, 0) == []


def test_the_question_as_printed_is_pictured_across_pages(tmp_path):
    path = exercise_book(tmp_path / "rates.pdf")
    q = bq.find(path, 2)[3]
    png = bq.picture(path, q["parts"])
    pix = pymupdf.Pixmap(png)
    one = pymupdf.Pixmap(bq.picture(path, q["parts"][:1]))
    assert pix.width > 0 and pix.height > one.height  # the part on the next page goes under it
    assert not bq.loses_words(path, [{"page": 2, "rects": q["parts"][0]["rects"][:1]}])
    assert bq.loses_words(path, [{"page": 2, "rects": bq.find(path, 2)[0]["parts"][0]["rects"]}])  # "x^2 - 5x + 6 = 0"


def _book(client, tmp_path) -> dict:
    path = exercise_book(tmp_path / "rates.pdf")
    with path.open("rb") as f:
        return client.post("/api/books", files={"file": ("rates.pdf", f, "application/pdf")}).json()


def test_saving_questions_puts_them_in_study(client, tmp_path, monkeypatch):
    book = _book(client, tmp_path)
    bid = book["id"]
    found = client.get(f"/api/books/{bid}/pages/2/questions").json()
    assert [q["saved"] for q in found] == [None] * 4 and found[0]["box"][0] < found[0]["parts"][0]["rects"][0][0]

    q = found[2]
    saved = client.post(f"/api/books/{bid}/questions", json={k: q[k] for k in ("text", "label", "lead", "answer", "parts", "picture")}).json()
    assert saved["label"] == "Exercise 3" and saved["page"] == 2 and saved["text"].startswith("A car travels")
    assert (IMAGES_DIR / saved["image"].rsplit("/", 1)[-1]).exists()
    # Saving it again is the same question; the page shows it saved.
    again = client.post(f"/api/books/{bid}/questions", json={k: q[k] for k in ("text", "label", "parts")}).json()
    assert again["id"] == saved["id"]
    assert [x["saved"] for x in client.get(f"/api/books/{bid}/pages/2/questions").json()] == [None, None, saved["id"], None]

    # Words the student selected can be saved as a question too; the instructions go in front of a bare one.
    sel = client.post(f"/api/books/{bid}/questions", json={"text": "What is a derivative?", "parts": [{"page": 1, "rects": found[0]["parts"][0]["rects"]}]})
    assert sel.status_code == 200 and sel.json()["label"] == ""
    bare = client.post(f"/api/books/{bid}/questions", json={k: found[0][k] for k in ("text", "label", "lead", "parts")}).json()
    assert bare["text"] == "Solve each equation.\n\nx^2 - 5x + 6 = 0"
    assert [x["id"] for x in client.get(f"/api/books/{bid}/questions").json()] == [sel.json()["id"], bare["id"], saved["id"]]  # down the pages

    # They come up in study: counted on their own, first among the practice, named as in the book.
    c = client.get("/api/study/course", params={"book_id": bid}).json()
    assert c["saved"] == 3 and c["saved_due"] == 3 and c["practice"] == 0
    chapter = c["materials"][0]["chapters"][0]
    assert chapter["saved"] == 3 and chapter["practice"] == 0
    s = client.get("/api/study/session", params={"book_id": bid}).json()
    assert [(i["type"], i["label"]) for i in s["items"]] == [("practice", "From the book"), ("practice", "Exercise 1"), ("practice", "Exercise 3")]  # in book order
    assert s["items"][2]["card"]["image"] == saved["image"] and s["items"][2]["card"]["origin"] == "book"
    only = client.get("/api/study/session", params={"book_id": bid, "kind": "saved"}).json()["items"]
    assert len(only) == 3 and client.get("/api/study/session", params={"book_id": bid, "kind": "practice"}).json()["items"] == []
    client.put("/api/settings", json={"session_saved": 1})
    try:
        assert len(client.get("/api/study/session", params={"book_id": bid}).json()["items"]) == 1
    finally:
        client.put("/api/settings", json={"session_saved": 3})

    # Remaking the chapter's study set keeps them.
    monkeypatch.setattr(tutor, "study_set", lambda *a, **k: (FAKE, "Gemini (fake)", None))
    client.post(f"/api/books/{bid}/study/generate", json={"chapter_id": chapter["id"]})
    after = client.get("/api/study/course", params={"book_id": bid}).json()
    assert after["saved"] == 3 and after["practice"] == len(FAKE.practice)
    client.delete(f"/api/books/{bid}/study/{chapter['id']}")
    assert client.get("/api/study/course", params={"book_id": bid}).json()["saved"] == 3

    # Taking one out of study.
    assert client.delete(f"/api/books/{bid}/questions/{saved['id']}").json() == {"ok": True}
    assert not (IMAGES_DIR / saved["image"].rsplit("/", 1)[-1]).exists()
    assert client.delete(f"/api/books/{bid}/questions/{saved['id']}").status_code == 404
    assert len(client.get(f"/api/books/{bid}/questions").json()) == 2


def test_every_question_on_a_page_can_be_saved_at_once(client, tmp_path):
    bid = _book(client, tmp_path)["id"]
    page = client.post(f"/api/books/{bid}/pages/2/questions/save-all").json()
    assert all(q["saved"] for q in page) and len(page) == 4
    saved = client.get(f"/api/books/{bid}/questions").json()
    assert [q["label"] for q in saved] == ["Exercise 1", "Exercise 2", "Exercise 3", "Exercise 4"]
    assert [p["page"] for p in saved[3]["parts"]] == [2, 3]  # the one that runs over, whole
    assert len(client.post(f"/api/books/{bid}/pages/2/questions/save-all").json()) == 4  # nothing twice
    assert len(client.get(f"/api/books/{bid}/questions").json()) == 4
    pic = client.post(f"/api/books/{bid}/questions/picture", json={"parts": saved[3]["parts"]}).json()
    assert pic["url"].startswith("/api/images/snip-") and pic["page"] == 2


def _events(resp) -> list[dict]:
    import json

    return [json.loads(line[6:]) for line in resp.text.splitlines() if line.startswith("data: ")]


def test_a_saved_question_is_answered_once_and_marked_with_its_picture(client, tmp_path, monkeypatch):
    bid = _book(client, tmp_path)["id"]
    found = client.get(f"/api/books/{bid}/pages/2/questions").json()
    formula = client.post(f"/api/books/{bid}/questions", json={k: found[0][k] for k in ("text", "label", "lead", "parts", "picture")}).json()
    worded = client.post(f"/api/books/{bid}/questions", json={k: found[2][k] for k in ("text", "label", "parts", "picture")}).json()
    asked: list[gem.AskInput] = []

    def fake(inp):
        asked.append(inp)
        yield {"provider": "Gemini (fake)"}
        yield {"t": "x = 2 or x = 3."}

    monkeypatch.setattr(tutor, "stream_answer", fake)
    first = _events(client.post(f"/api/study/questions/{formula['id']}/answer"))
    assert "".join(e.get("t", "") for e in first) == "x = 2 or x = 3." and first[-1] == {"done": True}
    inp = asked[-1]
    assert "Solve each equation.\n\nx^2 - 5x + 6 = 0" in inp.question and "(Exercise 1)" in inp.question
    assert [p for p, _t in inp.context_pages] == [1, 2] and inp.pictures and inp.pictures[0][0].startswith("The question as printed")
    with Session(engine) as s:
        assert s.get(Card, formula["id"]).back == "x = 2 or x = 3."
    # The second time it's the one written then: no AI.
    again = _events(client.post(f"/api/study/questions/{formula['id']}/answer"))
    assert "".join(e.get("t", "") for e in again) == "x = 2 or x = 3." and len(asked) == 1

    # Marking: against that answer, picture and all; a question in words alone goes as words.
    _events(client.post(f"/api/study/practice/{formula['id']}/check", json={"attempt": "x = 2, 3"}))
    assert "from the book (Exercise 1)" in asked[-1].question and "Answer:\nx = 2 or x = 3." in asked[-1].question
    assert "My answer:\nx = 2, 3" in asked[-1].question and asked[-1].pictures
    _events(client.post(f"/api/study/practice/{worded['id']}/check", json={"attempt": "60 km/h"}))
    assert "There is no model answer" in asked[-1].question and not asked[-1].pictures

    # When no model can see the picture, it goes again as text alone.
    calls: list[gem.AskInput] = []

    def picky(inp):
        calls.append(inp)
        if inp.pictures:
            raise gem.GeminiError("No model could take the picture.")
        yield {"t": "Marked."}

    monkeypatch.setattr(tutor, "stream_answer", picky)
    out = _events(client.post(f"/api/study/practice/{formula['id']}/check", json={"attempt": "x = 2"}))
    assert [bool(c.pictures) for c in calls] == [True, False] and "".join(e.get("t", "") for e in out) == "Marked."

    with Session(engine) as s:
        assert {c.origin for c in s.exec(select(Card).where(Card.book_id == bid)).all()} == {"book"}
