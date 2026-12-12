"""Chat commands /summarize and /quiz read a chapter (or a page range) rather than one page."""
from sqlmodel import Session

from app.db import engine
from app.models import Book
from app.routers.ai import CHAPTER_PAGES, chapter_range
from app.services import gemini_service as gem


def _book(client, sample_pdf):
    with sample_pdf.open("rb") as f:
        return client.post("/api/books", files={"file": ("bio.pdf", f, "application/pdf")}).json()


def test_chapter_range(client, sample_pdf):
    b = _book(client, sample_pdf)  # Chapter 1: pp. 1-4 (with sections), Chapter 2: pp. 5-8
    with Session(engine) as s:
        book = s.get(Book, b["id"])
        assert chapter_range(s, book, 3, "")[:2] == (1, 4)  # the top-level chapter, not Section 1.2
        assert chapter_range(s, book, 3, "")[2].title == "Chapter 1"
        assert chapter_range(s, book, 6, "")[:2] == (5, 8)
        assert chapter_range(s, book, 3, "6 - 7") == (6, 7, None)
        assert chapter_range(s, book, 3, "pages 7 to 2") == (2, 7, None)
        assert chapter_range(s, book, 3, "p. 5-99") == (5, 8, None)  # clipped to the book
        assert chapter_range(s, book, 3, "what is ATP?")[:2] == (1, 4)  # an answer, not a range


def test_long_chapters_are_capped(client, sample_pdf):
    b = _book(client, sample_pdf)
    with Session(engine) as s:
        book = s.get(Book, b["id"])
        start, end, _ = chapter_range(s, book, 2, f"1-{CHAPTER_PAGES + 50}")
        assert (start, end) == (1, 8)  # the book is only 8 pages
        assert CHAPTER_PAGES >= 10


def test_summarize_needs_no_question(client, sample_pdf):
    b = _book(client, sample_pdf)
    r = client.post(f"/api/books/{b['id']}/ask", json={"mode": "summarize", "page": 2})
    assert r.status_code == 200 and "No Gemini API key" in r.text  # got past validation to the AI step
    r = client.post(f"/api/books/{b['id']}/ask", json={"mode": "explain", "page": 2})  # /explain with nothing selected
    assert r.status_code == 200 and "No Gemini API key" in r.text
    assert client.post(f"/api/books/{b['id']}/ask", json={"mode": "ask", "page": 2}).status_code == 400


def test_explain_with_nothing_selected_names_the_page():
    text = gem.visible_prompt(gem.AskInput(mode="explain", book_title="B", page=7))
    assert "Page 7, the page I'm on." in text


def test_quiz_replies_are_plain_answers():
    first = gem.visible_prompt(gem.AskInput(mode="quiz", book_title="B", question=""))
    assert first.startswith("Task: Quiz me")
    reply = gem.visible_prompt(gem.AskInput(mode="quiz", book_title="B", question="Chlorophyll"))
    assert reply == "Chlorophyll"
    assert "QUIZZING" in gem.system_prompt(gem.AskInput(mode="quiz", book_title="B"))


def test_a_reply_quotes_the_earlier_answer(client, sample_pdf, monkeypatch):
    b = _book(client, sample_pdf)
    seen = []

    def fake_answer(inp):
        seen.append(inp)
        yield {"provider": "Fake"}
        yield {"t": "In the light reactions."}

    monkeypatch.setattr("app.routers.ai.tutor.stream_answer", fake_answer)
    ask = f"/api/books/{b['id']}/ask"
    client.post(ask, json={"mode": "ask", "question": "Where is ATP made?", "page": 2})
    assert client.post(ask, json={"mode": "ask", "quote": "the light reactions", "page": 2}).status_code == 200  # no question needed
    user = client.get(f"/api/books/{b['id']}/chat").json()[-2]
    assert user["role"] == "user" and user["quote"] == "the light reactions" and user["selection"] is None
    prompt = gem.visible_prompt(seen[-1])
    assert prompt.startswith('Replying to this part of your earlier answer:\n"""\nthe light reactions\n"""')
    assert prompt.endswith("Please explain this part.") and "Selected passage" not in prompt

    client.post(ask, json={"mode": "ask", "question": "And then?", "page": 2})
    assert any(role == "user" and "Replying to this part" in text for role, text in seen[-1].history)


def test_a_command_on_a_reply_is_about_the_quote():
    text = gem.visible_prompt(gem.AskInput(mode="simplify", book_title="B", page=7, quote="Entropy is disorder."))
    assert text.startswith("Replying to this part") and "Page 7" not in text
