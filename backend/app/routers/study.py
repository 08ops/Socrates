"""Study sets: flashcards (with spaced repetition), multiple-choice quizzes, a glossary and practice per chapter,
made for the kind of material the chapter is (Socrates decides that from its pages).

Only making a set uses the AI (one request per chapter). Reviewing and quizzing are free.
"""
from __future__ import annotations

import json
import time

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlmodel import Session, delete, select

from ..models import Book, Card, Chapter, Folder, Highlight, QuizAttempt, QuizQuestion, ReviewLog
from ..db import get_session
from ..services import gemini_service as gem
from ..services import pdf_service, slides, srs, tutor
from .books import book_path, get_book

router = APIRouter(tags=["study"])


def _card_out(c: Card, now: float) -> dict:
    return {**c.model_dump(), "previews": srs.previews(c.ease, c.interval, c.reps, c.lapses, now)}


def _question_out(q: QuizQuestion) -> dict:
    return {**q.model_dump(exclude={"options"}), "options": json.loads(q.options)}


def older_type(session: Session, book: Book) -> str:
    """The course type picked for the book (or its folder) in older versions: what its older sets were made as."""
    folder = session.get(Folder, book.folder_id) if book.folder_id else None
    return gem.course_type(folder.course_type if folder else book.course_type)


def style_of(card: Card, older: str) -> str:
    """The kind of material a card was made for; `older` for sets made before that was recorded."""
    return card.style if card.style in gem.COURSE_TYPES else older


def _marked(session: Session, book_id: int, start: int, end: int) -> list[tuple[int, str]]:
    """What the student highlighted on these pages, in page order."""
    rows = session.exec(
        select(Highlight).where(Highlight.book_id == book_id, Highlight.page >= start, Highlight.page <= end).order_by(Highlight.page, Highlight.id)
    ).all()
    return [(h.page, h.text) for h in rows if h.text.strip()]


def _chapter(session: Session, book_id: int, chapter_id: int) -> Chapter:
    ch = session.get(Chapter, chapter_id)
    if not ch or ch.book_id != book_id:
        raise HTTPException(404, "Chapter not found")
    return ch


@router.get("/api/books/{book_id}/study")
def overview(book_id: int, session: Session = Depends(get_session)) -> dict:
    """What has been made for each chapter, and how many cards are due."""
    get_book(book_id, session)
    now = time.time()
    cards = session.exec(select(Card).where(Card.book_id == book_id)).all()
    questions = session.exec(select(QuizQuestion).where(QuizQuestion.book_id == book_id)).all()
    attempts = session.exec(select(QuizAttempt).where(QuizAttempt.book_id == book_id).order_by(QuizAttempt.id)).all()
    per: dict[int | None, dict] = {}

    def row(cid: int | None) -> dict:
        return per.setdefault(
            cid, {"chapter_id": cid, "cards": 0, "terms": 0, "questions": 0, "practice": 0, "saved": 0, "due": 0, "practice_due": 0, "best": None, "last": None}
        )

    for c in cards:
        r = row(c.chapter_id)
        if c.origin == "book":
            r["saved"] += 1
            continue
        if c.kind == "practice":
            r["practice"] += 1
            r["practice_due"] += c.due <= now
            continue
        r["terms" if c.kind == "term" else "cards"] += 1
        r["due"] += c.due <= now
    for q in questions:
        row(q.chapter_id)["questions"] += 1
    for a in attempts:
        r = row(a.chapter_id)
        pct = round(100 * a.score / a.total) if a.total else 0
        r["last"] = pct
        r["best"] = max(r["best"] or 0, pct)
    return {
        "chapters": list(per.values()),
        "due": sum(1 for c in cards if c.due <= now and c.kind != "practice"),
        "cards": sum(1 for c in cards if c.kind != "practice"),
        "questions": len(questions),
        "practice": sum(1 for c in cards if c.kind == "practice" and c.origin != "book"),
        "saved": sum(1 for c in cards if c.origin == "book"),
    }


class GenerateIn(BaseModel):
    chapter_id: int


@router.post("/api/books/{book_id}/study/generate")
def generate(book_id: int, body: GenerateIn, session: Session = Depends(get_session)) -> dict:
    """Make (or remake) a chapter's study set with one AI request."""
    book = get_book(book_id, session)
    ch = _chapter(session, book_id, body.chapter_id)
    path = book_path(book)
    pages = pdf_service.range_text(path, ch.start_page, ch.end_page)
    avg = sum(len(t.strip()) for _p, t in pages) / max(len(pages), 1)
    page_images = None
    if avg < pdf_service.MIN_TEXT_CHARS:
        if len(pages) > gem.MAX_SCANNED_PAGES:
            raise HTTPException(400, f"These pages look scanned. Pick a range of at most {gem.MAX_SCANNED_PAGES} pages.")
        page_images = [(p, pdf_service.render_page_png(path, p, zoom=1.2)) for p, _t in pages]
    is_slides = slides.is_slides(book.original_name or "") or pdf_service.mostly_landscape(path, ch.start_page, ch.end_page)
    marked = _marked(session, book_id, ch.start_page, ch.end_page)
    try:
        result, provider, note = tutor.study_set(book.title, ch.title, pages, page_images, slides=is_slides, marked=marked)
    except gem.GeminiError as exc:
        raise HTTPException(400, str(exc)) from exc

    def page_in_range(p: int | None) -> int | None:
        return p if p and ch.start_page <= p <= ch.end_page else None

    # Replace this chapter's old set (review history goes with it). Questions the student saved from the book stay.
    session.exec(delete(Card).where(Card.book_id == book_id, Card.chapter_id == ch.id, Card.origin != "book"))  # type: ignore[arg-type]
    session.exec(delete(QuizQuestion).where(QuizQuestion.book_id == book_id, QuizQuestion.chapter_id == ch.id))  # type: ignore[arg-type]
    now = time.time()
    style = gem.course_type(result.subject)
    for c in result.cards:
        session.add(Card(book_id=book_id, chapter_id=ch.id, kind="card", style=style, front=c.front.strip(), back=c.back.strip(), page=page_in_range(c.page), due=now))
    for t in result.glossary:
        session.add(Card(book_id=book_id, chapter_id=ch.id, kind="term", style=style, front=t.term.strip(), back=t.definition.strip(), page=page_in_range(t.page), due=now))
    for p in result.practice:
        session.add(Card(book_id=book_id, chapter_id=ch.id, kind="practice", style=p.kind if p.kind in gem.COURSE_TYPES else style, front=p.prompt.strip(), back=p.answer.strip(), page=page_in_range(p.page), due=now))
    for q in result.quiz:
        session.add(
            QuizQuestion(
                book_id=book_id,
                chapter_id=ch.id,
                question=q.question.strip(),
                options=json.dumps([o.strip() for o in q.options]),
                answer=q.answer,
                explanation=q.explanation.strip(),
                page=page_in_range(q.page),
            )
        )
    session.commit()
    return {
        "cards": len(result.cards),
        "questions": len(result.quiz),
        "terms": len(result.glossary),
        "practice": len(result.practice),
        "subject": gem.COURSE_TYPES[style]["label"],
        "provider": provider,
        "note": note,
    }


@router.delete("/api/books/{book_id}/study/{chapter_id}")
def delete_set(book_id: int, chapter_id: int, session: Session = Depends(get_session)) -> dict:
    """Throw away a chapter's study set (not the questions saved from the book)."""
    get_book(book_id, session)
    session.exec(delete(Card).where(Card.book_id == book_id, Card.chapter_id == chapter_id, Card.origin != "book"))  # type: ignore[arg-type]
    session.exec(delete(QuizQuestion).where(QuizQuestion.book_id == book_id, QuizQuestion.chapter_id == chapter_id))  # type: ignore[arg-type]
    session.commit()
    return {"ok": True}


@router.get("/api/books/{book_id}/cards/due")
def due_cards(book_id: int, terms: bool = True, limit: int = 50, session: Session = Depends(get_session)) -> list[dict]:
    """Cards to review now, most overdue first."""
    get_book(book_id, session)
    now = time.time()
    q = select(Card).where(Card.book_id == book_id, Card.due <= now, Card.kind != "practice")
    if not terms:
        q = q.where(Card.kind == "card")
    return [_card_out(c, now) for c in session.exec(q.order_by(Card.due).limit(max(1, min(limit, 200))))]


class ReviewIn(BaseModel):
    grade: int  # 0 again, 1 hard, 2 good, 3 easy


@router.post("/api/cards/{card_id}/review")
def review(card_id: int, body: ReviewIn, session: Session = Depends(get_session)) -> dict:
    c = session.get(Card, card_id)
    if not c:
        raise HTTPException(404, "Card not found")
    now = time.time()
    s = srs.next_schedule(c.ease, c.interval, c.reps, c.lapses, body.grade, now)
    c.ease, c.interval, c.reps, c.lapses, c.due, c.last_reviewed = s.ease, s.interval, s.reps, s.lapses, s.due, now
    session.add(c)
    session.add(ReviewLog(book_id=c.book_id, card_id=c.id, grade=max(0, min(3, body.grade)), at=now))
    session.commit()
    session.refresh(c)
    return _card_out(c, now)


@router.get("/api/books/{book_id}/glossary")
def glossary(book_id: int, session: Session = Depends(get_session)) -> list[dict]:
    get_book(book_id, session)
    terms = session.exec(select(Card).where(Card.book_id == book_id, Card.kind == "term")).all()
    return sorted(({"id": t.id, "term": t.front, "definition": t.back, "page": t.page, "chapter_id": t.chapter_id} for t in terms), key=lambda t: t["term"].lower())


@router.get("/api/books/{book_id}/quiz")
def quiz(book_id: int, chapter_id: int | None = None, session: Session = Depends(get_session)) -> list[dict]:
    get_book(book_id, session)
    q = select(QuizQuestion).where(QuizQuestion.book_id == book_id)
    if chapter_id is not None:
        q = q.where(QuizQuestion.chapter_id == chapter_id)
    return [_question_out(x) for x in session.exec(q.order_by(QuizQuestion.id))]


class AttemptIn(BaseModel):
    chapter_id: int | None = None
    score: int
    total: int


@router.post("/api/books/{book_id}/quiz/attempts")
def save_attempt(book_id: int, body: AttemptIn, session: Session = Depends(get_session)) -> dict:
    get_book(book_id, session)
    if body.total < 1 or not 0 <= body.score <= body.total:
        raise HTTPException(400, "That score doesn't add up.")
    a = QuizAttempt(book_id=book_id, chapter_id=body.chapter_id, score=body.score, total=body.total)
    session.add(a)
    session.commit()
    session.refresh(a)
    return a.model_dump(mode="json")
