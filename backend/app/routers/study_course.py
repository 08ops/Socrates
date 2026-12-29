"""The study page. A course is a folder of books, or one book on its own.

Each chapter's study set is made for the kind of material it is (maths, law, languages…: Socrates decides that
from its pages). A study session mixes due flashcards, quiz questions and practice tasks, spreading the practice
through it when the course is learned mostly by doing. Questions the student saved from the book (routers/questions)
come up with the practice, before Socrates's own.
"""
from __future__ import annotations

import json
import random
import time
from collections import Counter
from collections.abc import Iterator

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from sqlmodel import Session, select

from .. import config
from ..db import get_session
from ..models import Book, Card, Chapter, Folder, QuizAttempt, QuizQuestion
from ..services import gemini_service as gem
from ..services import pdf_service, tutor
from .books import book_path, get_book
from .folders import folder_books, get_folder
from .questions import position, question_input, stream_seeing
from .study import _card_out, _question_out, older_type, style_of

router = APIRouter(prefix="/api/study", tags=["study"])

MASTERED_DAYS = 21  # a card whose next review is this far away is known well


def _course(session: Session, folder_id: int | None, book_id: int | None) -> tuple[dict, list[Book]]:
    """The course's name, and its books (most recently read first)."""
    if folder_id is not None:
        f = get_folder(folder_id, session)
        return {"kind": "folder", "id": f.id, "name": f.name}, folder_books(session, f.id)
    if book_id is not None:
        b = get_book(book_id, session)
        if b.folder_id is not None:  # a book in a folder is studied with the rest of its folder
            return _course(session, b.folder_id, None)
        return {"kind": "book", "id": b.id, "name": b.title}, [b]
    raise HTTPException(400, "Pick a folder or a book to study.")


def _styles(session: Session, books: list[Book], cards: list[Card]) -> list[str]:
    """The kind of material each card was made for."""
    older = {b.id: older_type(session, b) for b in books}
    return [style_of(c, older.get(c.book_id, gem.DEFAULT_COURSE)) for c in cards]


def _subjects(styles: list[str]) -> list[str]:
    """The kinds of material most of a course's cards were made for, most first: at most two, and not "general"."""
    counts = Counter(s for s in styles if s != gem.DEFAULT_COURSE)
    total = sum(counts.values())
    return [gem.COURSE_TYPES[s]["label"] for s, n in counts.most_common(2) if n * 4 >= total]


def _doing(styles: list[str]) -> bool:
    """Whether practice of these kinds is mostly learned by doing."""
    return bool(styles) and sum(gem.COURSE_TYPES[s]["doing"] for s in styles) * 2 >= len(styles)


def _mastery(cards: list[Card]) -> dict:
    """Flashcards and terms by how well they're known: new, learning, or mastered."""
    out = {"new": 0, "learning": 0, "mastered": 0}
    for c in cards:
        out["new" if c.reps == 0 and not c.last_reviewed else "mastered" if c.interval >= MASTERED_DAYS else "learning"] += 1
    return out


def _summary(session: Session, course: dict, books: list[Book], now: float) -> dict:
    ids = [b.id for b in books]
    cards = list(session.exec(select(Card).where(Card.book_id.in_(ids))).all())  # type: ignore[union-attr]
    questions = session.exec(select(QuizQuestion).where(QuizQuestion.book_id.in_(ids))).all()  # type: ignore[union-attr]
    attempts = session.exec(select(QuizAttempt).where(QuizAttempt.book_id.in_(ids))).all()  # type: ignore[union-attr]
    review = [c for c in cards if c.kind != "practice"]
    practice = [c for c in cards if c.kind == "practice" and c.origin != "book"]
    saved = [c for c in cards if c.origin == "book"]
    scores = [round(100 * a.score / a.total) for a in attempts if a.total]
    return {
        **course,
        "subjects": _subjects(_styles(session, books, review)),
        "practice_label": gem.practice_label(_styles(session, books, practice)),
        "books": len(books),
        "due": sum(1 for c in review if c.due <= now),
        "cards": sum(1 for c in review if c.kind == "card"),
        "terms": sum(1 for c in review if c.kind == "term"),
        "questions": len(questions),
        "practice": len(practice),
        "practice_due": sum(1 for c in practice if c.due <= now),
        "saved": len(saved),
        "saved_due": sum(1 for c in saved if c.due <= now),
        "mastery": _mastery(review),
        "quiz_average": round(sum(scores) / len(scores)) if scores else None,
        "quizzes": len(scores),
    }


@router.get("/courses")
def courses(session: Session = Depends(get_session)) -> list[dict]:
    """Every folder, and every book that isn't in one, as something to study."""
    now = time.time()
    out = []
    for f in session.exec(select(Folder)).all():
        course, books = _course(session, f.id, None)
        out.append(_summary(session, course, books, now))
    for b in session.exec(select(Book).where(Book.folder_id == None).order_by(Book.opened_at.desc())).all():  # noqa: E711
        course, books = _course(session, None, b.id)
        out.append(_summary(session, course, books, now))
    # Courses with work waiting come first.
    return sorted(out, key=lambda c: (-(c["due"] + c["practice_due"] + c["saved_due"]), -(c["cards"] + c["questions"] + c["saved"]), c["name"].lower()))


def _chapters(session: Session, book: Book) -> list[Chapter]:
    """The chapters a study set can be made for: page ranges the student added, then the top two outline levels."""
    chapters = session.exec(select(Chapter).where(Chapter.book_id == book.id).order_by(Chapter.manual, Chapter.order, Chapter.id)).all()
    outline = [c for c in chapters if not c.manual]
    top = min((c.level for c in outline), default=1)
    return [c for c in chapters if c.manual] + [c for c in outline if c.level <= top + 1]


@router.get("/course")
def course(folder_id: int | None = None, book_id: int | None = None, session: Session = Depends(get_session)) -> dict:
    """A course's progress and, for each of its books, what has been made for each chapter."""
    now = time.time()
    info, books = _course(session, folder_id, book_id)
    ids = [b.id for b in books]
    cards = session.exec(select(Card).where(Card.book_id.in_(ids))).all()  # type: ignore[union-attr]
    questions = session.exec(select(QuizQuestion).where(QuizQuestion.book_id.in_(ids))).all()  # type: ignore[union-attr]
    attempts = session.exec(select(QuizAttempt).where(QuizAttempt.book_id.in_(ids)).order_by(QuizAttempt.id)).all()  # type: ignore[union-attr]

    def made(book_id: int, chapter_id: int) -> dict:
        mine = [c for c in cards if c.book_id == book_id and c.chapter_id == chapter_id and c.origin != "book"]
        saved = [c for c in cards if c.book_id == book_id and c.chapter_id == chapter_id and c.origin == "book"]
        tries = [round(100 * a.score / a.total) for a in attempts if a.book_id == book_id and a.chapter_id == chapter_id and a.total]
        styles = _styles(session, books, [c for c in mine if c.kind != "practice"])
        return {
            "subject": gem.COURSE_TYPES[max(set(styles), key=styles.count)]["label"] if styles else None,
            "practice_label": gem.practice_label(_styles(session, books, [c for c in mine if c.kind == "practice"])),
            "cards": sum(1 for c in mine if c.kind == "card"),
            "terms": sum(1 for c in mine if c.kind == "term"),
            "practice": sum(1 for c in mine if c.kind == "practice"),
            "saved": len(saved),
            "saved_due": sum(1 for c in saved if c.due <= now),
            "questions": sum(1 for q in questions if q.book_id == book_id and q.chapter_id == chapter_id),
            "due": sum(1 for c in mine if c.kind != "practice" and c.due <= now),
            "best": max(tries) if tries else None,
            "last": tries[-1] if tries else None,
        }

    return {
        **_summary(session, info, books, now),
        "materials": [
            {
                "id": b.id,
                "title": b.title,
                "page_count": b.page_count,
                "has_text": b.has_text,
                "chapters": [
                    {"id": c.id, "title": c.title, "level": c.level, "manual": c.manual, "start_page": c.start_page, "end_page": c.end_page, **made(b.id, c.id)}
                    for c in _chapters(session, b)
                ],
            }
            for b in books
        ],
    }


def _book_titles(session: Session, ids: list[int]) -> dict[int, str]:
    return {b.id: b.title for b in session.exec(select(Book).where(Book.id.in_(ids))).all()}  # type: ignore[union-attr]


@router.get("/session")
def study_session(
    folder_id: int | None = None,
    book_id: int | None = None,
    kind: str = "mixed",
    chapter_id: int | None = None,
    session: Session = Depends(get_session),
) -> dict:
    """Things to study now, in order.

    kind "mixed": due flashcards with a quiz question after every few, then practice (due questions saved from the
    book first); when the course is learned mostly by doing (problems, code, cases…), practice tasks take turns with
    the quiz questions between cards instead. "cards", "quiz", "practice" and "saved" give just that (practice, quiz
    and saved include items that aren't due, so they can be done any time). With chapter_id, only that chapter.
    """
    if kind not in ("mixed", "cards", "quiz", "practice", "saved"):
        raise HTTPException(400, "Unknown kind of session.")
    now = time.time()
    info, books = _course(session, folder_id, book_id)
    ids = [b.id for b in books]
    if chapter_id is not None:
        ch = session.get(Chapter, chapter_id)
        if not ch or ch.book_id not in ids:
            raise HTTPException(404, "Chapter not found")
    titles = _book_titles(session, ids)
    older = {b.id: older_type(session, b) for b in books}
    sizes = config.get_study()  # a mixed session's size, from Settings > Study

    def card_scope(q):
        q = q.where(Card.book_id.in_(ids))  # type: ignore[union-attr]
        return q.where(Card.chapter_id == chapter_id) if chapter_id is not None else q

    def quiz_scope(q):
        q = q.where(QuizQuestion.book_id.in_(ids))  # type: ignore[union-attr]
        return q.where(QuizQuestion.chapter_id == chapter_id) if chapter_id is not None else q

    def card_item(c: Card, type_: str) -> dict:
        item = {"type": type_, "card": _card_out(c, now), "book_title": titles.get(c.book_id, "")}
        if c.origin == "book":
            item["label"] = c.label or "From the book"
        elif type_ == "practice":
            item["label"] = gem.COURSE_TYPES[style_of(c, older.get(c.book_id, gem.DEFAULT_COURSE))]["one"]
        return item

    cards: list[dict] = []
    if kind in ("mixed", "cards"):
        due = session.exec(card_scope(select(Card)).where(Card.kind != "practice", Card.due <= now).order_by(Card.due).limit(sizes["session_cards"] if kind == "mixed" else 100)).all()
        cards = [card_item(c, "card") for c in due]

    quiz: list[dict] = []
    if kind in ("mixed", "quiz"):
        qs = list(session.exec(quiz_scope(select(QuizQuestion))).all())
        # Weakest chapters first: never tried, then the lowest best score.
        best: dict[tuple[int, int | None], int] = {}
        for a in session.exec(select(QuizAttempt).where(QuizAttempt.book_id.in_(ids))).all():  # type: ignore[union-attr]
            if a.total:
                key = (a.book_id, a.chapter_id)
                best[key] = max(best.get(key, 0), round(100 * a.score / a.total))
        random.shuffle(qs)
        qs.sort(key=lambda q: best.get((q.book_id, q.chapter_id), -1))
        limit = sizes["session_quiz"] if kind == "mixed" else (len(qs) if chapter_id is not None else 10)
        quiz = [{"type": "quiz", "question": _question_out(q), "book_title": titles.get(q.book_id, "")} for q in qs[:limit]]

    practice: list[dict] = []
    if kind in ("mixed", "saved"):
        q = card_scope(select(Card)).where(Card.origin == "book")
        if kind == "mixed":
            q = q.where(Card.due <= now)
        limit = sizes["session_saved"] if kind == "mixed" else (100 if chapter_id is not None else 20)
        # Ones done before, most overdue first; then new ones in the order they come in the book.
        rows = sorted(session.exec(q).all(), key=lambda c: (c.last_reviewed is None, c.due if c.last_reviewed else 0, position(c)))
        practice = [card_item(c, "practice") for c in rows[:limit]]
    if kind in ("mixed", "practice"):
        q = card_scope(select(Card)).where(Card.kind == "practice", Card.origin != "book")
        if kind == "mixed":
            q = q.where(Card.due <= now)
        rows = session.exec(q.order_by(Card.due).limit(sizes["session_practice"] if kind == "mixed" else 10)).all()
        practice += [card_item(c, "practice") for c in rows]

    every = list(session.exec(card_scope(select(Card)).where(Card.kind == "practice", Card.origin != "book")).all())
    styles = _styles(session, books, every)
    items: list[dict] = []
    if kind == "mixed":
        # Something else after every three cards keeps a long review from going stale: a quiz question, or, in a
        # course learned by doing, a practice task and a quiz question in turn.
        if _doing(styles):
            between = [x for pair in zip(practice, quiz) for x in pair] + practice[len(quiz) :] + quiz[len(practice) :]
        else:
            between = quiz + practice
        for i, c in enumerate(cards, 1):
            items.append(c)
            if i % 3 == 0 and between:
                items.append(between.pop(0))
        items += between
    else:
        items = cards + quiz + practice
    return {"course": info, "practice_label": gem.practice_label(styles), "items": items}


class CheckIn(BaseModel):
    attempt: str


def _sse(payload: dict) -> str:
    return f"data: {json.dumps(payload)}\n\n"


@router.post("/practice/{card_id}/check")
def check_practice(card_id: int, body: CheckIn, session: Session = Depends(get_session)) -> StreamingResponse:
    """Socrates marks the student's answer to a practice task against the model answer (streamed, not saved)."""
    card = session.get(Card, card_id)
    if not card or card.kind != "practice":
        raise HTTPException(404, "Practice task not found")
    attempt = body.attempt.strip()
    if not attempt:
        raise HTTPException(400, "Write your answer first.")
    if card.origin == "book":
        return _check_saved(session, card, attempt)
    book = get_book(card.book_id, session)
    ct = gem.COURSE_TYPES[style_of(card, older_type(session, book))]
    pages = pdf_service.range_text(book_path(book), card.page, card.page) if card.page else []
    question = (
        f"Mark my answer to this practice task ({ct['one'].lower()}, {ct['label'].lower()}). "
        "Say briefly what I got right and what is missing or wrong, comparing with the model answer and the page. "
        f"Look at {ct['mark']}. Don't just repeat the model answer. End with a line like: Score: 7/10\n\n"
        f"Task:\n{card.front}\n\nModel answer:\n{card.back}\n\nMy answer:\n{attempt[:6000]}"
    )
    inp = gem.AskInput(mode="ask", book_title=book.title, question=question, page=card.page, context_pages=pages)

    def run() -> Iterator[str]:
        try:
            for event in tutor.stream_answer(inp):
                yield _sse(event)
        except gem.GeminiError as exc:
            yield _sse({"error": str(exc)})
            return
        yield _sse({"done": True})

    return StreamingResponse(run(), media_type="text/event-stream", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


def _check_saved(session: Session, card: Card, attempt: str) -> StreamingResponse:
    """Mark an answer to a question saved from the book: against its answer if it has one, else against the answer
    Socrates works out first. Its picture goes too when its words alone lose something."""
    book = get_book(card.book_id, session)
    ct = gem.COURSE_TYPES[style_of(card, older_type(session, book))]
    label = f" ({card.label})" if card.label else ""
    against = (
        f"Compare it with the answer below and the pages.\n\nQuestion:\n{card.front}\n\nAnswer:\n{card.back}"
        if card.back.strip()
        else f"There is no model answer: work out the right answer yourself first, from the question and the pages, then mark against it.\n\nQuestion:\n{card.front}"
    )
    question = (
        f"Mark my answer to this question from the book{label}. Say briefly what I got right and what is missing or wrong, "
        f"looking at {ct['mark']}. Don't just give me the answer. End with a line like: Score: 7/10\n\n"
        f"{against}\n\nMy answer:\n{attempt[:6000]}"
    )
    inp = question_input(session, card, question)

    def run() -> Iterator[str]:
        try:
            for event in stream_seeing(inp, []):
                yield _sse(event)
        except gem.GeminiError as exc:
            yield _sse({"error": str(exc)})
            return
        yield _sse({"done": True})

    return StreamingResponse(run(), media_type="text/event-stream", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})
