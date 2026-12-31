"""Reading time, pages read, flashcard reviews and quiz scores, for the progress dashboard.

Everything is counted on this computer; days are this computer's local dates.
"""
from __future__ import annotations

import json
import time
from collections import Counter
from datetime import date, datetime, timedelta

from fastapi import APIRouter, Depends
from pydantic import BaseModel
from sqlmodel import Session, select

from ..db import get_session
from ..models import Book, Card, Notebook, QuizAttempt, ReadingDay, ReviewLog
from ..services import plan
from .books import get_book

router = APIRouter(tags=["progress"])

MAX_HEARTBEAT = 60  # seconds one report can add (the reader reports every 30 s)
STREAK_SECONDS = 60  # a day counts toward the streak after a minute of reading (or any review)
CHART_DAYS = 14
YEAR_DAYS = 371  # 53 weeks: the calendar of the last year, a column a week


def today() -> date:
    return datetime.now().date()


class ActivityIn(BaseModel):
    seconds: int = 0
    pages: list[int] = []


@router.post("/api/books/{book_id}/activity")
def add_activity(book_id: int, body: ActivityIn, session: Session = Depends(get_session)) -> dict:
    book = get_book(book_id, session)
    day = today().isoformat()
    row = session.exec(select(ReadingDay).where(ReadingDay.book_id == book_id, ReadingDay.day == day)).first()
    if not row:
        row = ReadingDay(book_id=book_id, day=day)
    row.seconds += max(0, min(MAX_HEARTBEAT, body.seconds))
    pages = set(json.loads(row.pages or "[]")) | {p for p in body.pages if 1 <= p <= book.page_count}
    row.pages = json.dumps(sorted(pages))
    session.add(row)
    plan.mark_day(session, book, day)
    session.commit()
    return {"ok": True}


def _local_day(ts: float) -> str:
    return datetime.fromtimestamp(ts).date().isoformat()


def book_stats(session: Session, books: list[Book], week: set[str] | None = None) -> dict[int, dict]:
    """Per-book reading progress, flashcards and quiz results, keyed by book id."""
    now = time.time()
    ids = [b.id for b in books]
    if week is None:
        t = today()
        week = {(t - timedelta(days=i)).isoformat() for i in range(7)}
    reading = session.exec(select(ReadingDay).where(ReadingDay.book_id.in_(ids))).all()  # type: ignore[union-attr]
    cards = session.exec(select(Card).where(Card.book_id.in_(ids))).all()  # type: ignore[union-attr]
    attempts = session.exec(select(QuizAttempt).where(QuizAttempt.book_id.in_(ids))).all()  # type: ignore[union-attr]
    notes = Counter(session.exec(select(Notebook.book_id).where(Notebook.book_id.in_(ids))).all())  # type: ignore[union-attr]
    out = {}
    for b in books:
        rows = [r for r in reading if r.book_id == b.id]
        seen = set().union(*(json.loads(r.pages or "[]") for r in rows)) if rows else set()
        book_cards = [c for c in cards if c.book_id == b.id and c.kind != "practice"]  # practice has its own place
        scores = [round(100 * a.score / a.total) for a in attempts if a.book_id == b.id and a.total]
        out[b.id] = {
            "id": b.id,
            "pages_read": len(seen),
            "percent": round(100 * len(seen) / b.page_count) if b.page_count else 0,
            "minutes": round(sum(r.seconds for r in rows) / 60),
            "minutes_week": round(sum(r.seconds for r in rows if r.day in week) / 60),
            "cards": len(book_cards),
            "due": sum(1 for c in book_cards if c.due <= now),
            "quiz_average": round(sum(scores) / len(scores)) if scores else None,
            "quizzes": len(scores),
            "notes": notes[b.id],
        }
    return out


def totals(books: list[Book], stats: dict[int, dict]) -> dict:
    """Progress over a group of books (a folder, or the whole library)."""
    pages = sum(b.page_count for b in books)
    read = sum(stats[b.id]["pages_read"] for b in books)
    quizzes = sum(stats[b.id]["quizzes"] for b in books)
    weighted = sum((stats[b.id]["quiz_average"] or 0) * stats[b.id]["quizzes"] for b in books)
    return {
        "books": len(books),
        "pages": pages,
        "pages_read": read,
        "percent": round(100 * read / pages) if pages else 0,
        "minutes": sum(stats[b.id]["minutes"] for b in books),
        "minutes_week": sum(stats[b.id]["minutes_week"] for b in books),
        "cards": sum(stats[b.id]["cards"] for b in books),
        "due": sum(stats[b.id]["due"] for b in books),
        "quiz_average": round(weighted / quizzes) if quizzes else None,
        "quizzes": quizzes,
    }


@router.get("/api/progress")
def progress(folder_id: int | None = None, session: Session = Depends(get_session)) -> dict:
    """The dashboard for the whole library, or for one folder's books with ?folder_id=."""
    t = today()
    days = [(t - timedelta(days=i)).isoformat() for i in range(CHART_DAYS - 1, -1, -1)]
    week = set(days[-7:])

    query = select(Book).order_by(Book.opened_at.desc())
    if folder_id is not None:
        query = query.where(Book.folder_id == folder_id)
    books = list(session.exec(query).all())
    ids = [b.id for b in books]

    reading = session.exec(select(ReadingDay).where(ReadingDay.book_id.in_(ids))).all()  # type: ignore[union-attr]
    since = datetime.combine(t - timedelta(days=YEAR_DAYS), datetime.min.time()).timestamp()
    reviews = session.exec(select(ReviewLog).where(ReviewLog.at >= since, ReviewLog.book_id.in_(ids))).all()  # type: ignore[union-attr]

    seconds_by_day: dict[str, int] = {}
    pages_by_day: dict[str, int] = {}
    for r in reading:
        seconds_by_day[r.day] = seconds_by_day.get(r.day, 0) + r.seconds
        pages_by_day[r.day] = pages_by_day.get(r.day, 0) + len(json.loads(r.pages or "[]"))
    reviews_by_day: dict[str, int] = {}
    for rv in reviews:
        d = _local_day(rv.at)
        reviews_by_day[d] = reviews_by_day.get(d, 0) + 1

    def active(d: str) -> bool:
        return seconds_by_day.get(d, 0) >= STREAK_SECONDS or reviews_by_day.get(d, 0) > 0

    # The streak counts back from today; today not done yet doesn't break it.
    streak, d = 0, t if active(t.isoformat()) else t - timedelta(days=1)
    while active(d.isoformat()):
        streak += 1
        d -= timedelta(days=1)

    def day(x: str) -> dict:
        return {"day": x, "minutes": round(seconds_by_day.get(x, 0) / 60, 1), "reviews": reviews_by_day.get(x, 0), "pages": pages_by_day.get(x, 0)}

    stats = book_stats(session, books, week)
    total = totals(books, stats)
    return {
        "streak": streak,
        "today": {"minutes": round(seconds_by_day.get(days[-1], 0) / 60), "reviews": reviews_by_day.get(days[-1], 0)},
        "week": {
            "minutes": round(sum(seconds_by_day.get(x, 0) for x in week) / 60),
            "reviews": sum(reviews_by_day.get(x, 0) for x in week),
            "pages": sum(pages_by_day.get(x, 0) for x in week),
        },
        "days": [day(x) for x in days],
        "year": [day((t - timedelta(days=i)).isoformat()) for i in range(YEAR_DAYS - 1, -1, -1)],
        "due": total["due"],
        "totals": total,
        "books": [stats[b.id] for b in books],
    }
