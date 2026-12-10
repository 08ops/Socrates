"""The study page. A course is a folder of books, or one book on its own.

Each course has a course type (maths, law, languages…) that shapes its study sets, its mastery, and a
study session that mixes due flashcards, quiz questions and practice tasks.
"""
from __future__ import annotations

import json
import random
import time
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
from .study import _card_out, _question_out, course_type_for

router = APIRouter(prefix="/api/study", tags=["study"])

MASTERED_DAYS = 21  # a card whose next review is this far away is known well


def _types() -> list[dict]:
    return [{"id": k, "label": v["label"], "practice": v["practice"]} for k, v in gem.COURSE_TYPES.items()]


@router.get("/types")
def course_types() -> list[dict]:
    return _types()


def _course(session: Session, folder_id: int | None, book_id: int | None) -> tuple[dict, list[Book]]:
    """The course's name and type, and its books (most recently read first)."""
    if folder_id is not None:
        f = get_folder(folder_id, session)
        return {"kind": "folder", "id": f.id, "name": f.name, "course_type": gem.course_type(f.course_type), "chosen": f.course_type is not None}, folder_books(session, f.id)
    if book_id is not None:
        b = get_book(book_id, session)
        if b.folder_id is not None:  # a book in a folder is studied with the rest of its folder
            return _course(session, b.folder_id, None)
        return {"kind": "book", "id": b.id, "name": b.title, "course_type": gem.course_type(b.course_type), "chosen": b.course_type is not None}, [b]
    raise HTTPException(400, "Pick a folder or a book to study.")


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
    practice = [c for c in cards if c.kind == "practice"]
    scores = [round(100 * a.score / a.total) for a in attempts if a.total]
    return {
        **course,
        "books": len(books),
        "due": sum(1 for c in review if c.due <= now),
        "cards": sum(1 for c in review if c.kind == "card"),
        "terms": sum(1 for c in review if c.kind == "term"),
        "questions": len(questions),
        "practice": len(practice),
        "practice_due": sum(1 for c in practice if c.due <= now),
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
    return sorted(out, key=lambda c: (-(c["due"] + c["practice_due"]), -(c["cards"] + c["questions"]), c["name"].lower()))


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
        mine = [c for c in cards if c.book_id == book_id and c.chapter_id == chapter_id]
        tries = [round(100 * a.score / a.total) for a in attempts if a.book_id == book_id and a.chapter_id == chapter_id and a.total]
        return {
            "cards": sum(1 for c in mine if c.kind == "card"),
            "terms": sum(1 for c in mine if c.kind == "term"),
            "practice": sum(1 for c in mine if c.kind == "practice"),
            "questions": sum(1 for q in questions if q.book_id == book_id and q.chapter_id == chapter_id),
            "due": sum(1 for c in mine if c.kind != "practice" and c.due <= now),
            "best": max(tries) if tries else None,
            "last": tries[-1] if tries else None,
        }

    return {
        **_summary(session, info, books, now),
        "types": _types(),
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


class CourseTypeIn(BaseModel):
    folder_id: int | None = None
    book_id: int | None = None
    course_type: str


@router.put("/course")
def set_course_type(body: CourseTypeIn, session: Session = Depends(get_session)) -> dict:
    if body.course_type not in gem.COURSE_TYPES:
        raise HTTPException(400, "Unknown course type.")
    info, _books = _course(session, body.folder_id, body.book_id)
    owner = session.get(Folder if info["kind"] == "folder" else Book, info["id"])
    owner.course_type = body.course_type  # type: ignore[union-attr]
    session.add(owner)
    session.commit()
    return course(info["id"] if info["kind"] == "folder" else None, info["id"] if info["kind"] == "book" else None, session)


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

    kind "mixed": due flashcards with a quiz question after every few, then practice. "cards", "quiz" and
    "practice" give just that (practice and quiz include items that aren't due, so they can be done any time).
    With chapter_id, only that chapter of the book.
    """
    if kind not in ("mixed", "cards", "quiz", "practice"):
        raise HTTPException(400, "Unknown kind of session.")
    now = time.time()
    info, books = _course(session, folder_id, book_id)
    ids = [b.id for b in books]
    if chapter_id is not None:
        ch = session.get(Chapter, chapter_id)
        if not ch or ch.book_id not in ids:
            raise HTTPException(404, "Chapter not found")
    titles = _book_titles(session, ids)
    sizes = config.get_study()  # a mixed session's size, from Settings > Study

    def card_scope(q):
        q = q.where(Card.book_id.in_(ids))  # type: ignore[union-attr]
        return q.where(Card.chapter_id == chapter_id) if chapter_id is not None else q

    def quiz_scope(q):
        q = q.where(QuizQuestion.book_id.in_(ids))  # type: ignore[union-attr]
        return q.where(QuizQuestion.chapter_id == chapter_id) if chapter_id is not None else q

    def card_item(c: Card, type_: str) -> dict:
        return {"type": type_, "card": _card_out(c, now), "book_title": titles.get(c.book_id, "")}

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
    if kind in ("mixed", "practice"):
        q = card_scope(select(Card)).where(Card.kind == "practice")
        if kind == "mixed":
            q = q.where(Card.due <= now)
        rows = session.exec(q.order_by(Card.due).limit(sizes["session_practice"] if kind == "mixed" else 10)).all()
        practice = [card_item(c, "practice") for c in rows]

    items: list[dict] = []
    if kind == "mixed":
        # A quiz question after every three cards keeps a long review from going stale.
        quiz_left = list(quiz)
        for i, c in enumerate(cards, 1):
            items.append(c)
            if i % 3 == 0 and quiz_left:
                items.append(quiz_left.pop(0))
        items += quiz_left + practice
    else:
        items = cards + quiz + practice
    ct = gem.COURSE_TYPES[info["course_type"]]
    return {"course": info, "practice_label": ct["practice"], "items": items}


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
    book = get_book(card.book_id, session)
    ct = gem.COURSE_TYPES[course_type_for(session, book)]
    pages = pdf_service.range_text(book_path(book), card.page, card.page) if card.page else []
    question = (
        f"Mark my answer to this practice task ({ct['practice'].lower()}, {ct['label'].lower()} course). "
        "Say briefly what I got right and what is missing or wrong, comparing with the model answer and the page. "
        "Don't just repeat the model answer. End with a line like: Score: 7/10\n\n"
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
