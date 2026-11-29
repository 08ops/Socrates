from __future__ import annotations

from datetime import datetime, timezone
from typing import Optional

from sqlmodel import Field, SQLModel


def now() -> datetime:
    return datetime.now(timezone.utc)


class Book(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    title: str
    filename: str  # stored file name inside data/books
    original_name: str
    page_count: int
    has_text: bool = True  # False for scanned books with no text layer
    last_page: int = 1
    created_at: datetime = Field(default_factory=now)
    opened_at: datetime = Field(default_factory=now)


class Chapter(SQLModel, table=True):
    """One entry of the book outline (or a range the user added by hand)."""

    id: Optional[int] = Field(default=None, primary_key=True)
    book_id: int = Field(index=True, foreign_key="book.id")
    title: str
    level: int = 1
    start_page: int  # 1-based, inclusive
    end_page: int  # 1-based, inclusive
    order: int = 0
    manual: bool = False


class Notebook(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    book_id: int = Field(index=True, foreign_key="book.id")
    title: str
    content: str = ""  # TipTap JSON document as a string
    updated_at: datetime = Field(default_factory=now)


class ChatMessage(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    book_id: int = Field(index=True, foreign_key="book.id")
    role: str  # "user" | "model"
    content: str
    mode: Optional[str] = None
    selection: Optional[str] = None
    image: Optional[str] = None  # file name in data/images
    page: Optional[int] = None
    provider: Optional[str] = None  # which model answered, e.g. "Gemini (gemini-2.5-flash-lite)"
    created_at: datetime = Field(default_factory=now)


class Highlight(SQLModel, table=True):
    """A passage the student highlighted, drawn back onto the page every time the book opens."""

    id: Optional[int] = Field(default=None, primary_key=True)
    book_id: int = Field(index=True, foreign_key="book.id")
    page: int
    text: str
    color: str = "yellow"
    rects: str = "[]"  # JSON [[x0, y0, x1, y1], ...] as fractions (0..1) of the page's width and height
    note: str = ""
    created_at: datetime = Field(default_factory=now)


class Card(SQLModel, table=True):
    """A flashcard (kind "card") or a glossary term (kind "term": front = term, back = definition).

    Both are reviewed with spaced repetition. Times are Unix timestamps (seconds).
    """

    id: Optional[int] = Field(default=None, primary_key=True)
    book_id: int = Field(index=True, foreign_key="book.id")
    chapter_id: Optional[int] = Field(default=None, index=True)
    kind: str = "card"
    front: str
    back: str
    page: Optional[int] = None
    ease: float = 2.5
    interval: float = 0.0  # days until the next review
    reps: int = 0  # successful reviews in a row
    lapses: int = 0  # times forgotten
    due: float = 0.0
    last_reviewed: Optional[float] = None
    created_at: datetime = Field(default_factory=now)


class QuizQuestion(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    book_id: int = Field(index=True, foreign_key="book.id")
    chapter_id: Optional[int] = Field(default=None, index=True)
    question: str
    options: str  # JSON list of strings
    answer: int  # index into options
    explanation: str = ""
    page: Optional[int] = None


class QuizAttempt(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    book_id: int = Field(index=True, foreign_key="book.id")
    chapter_id: Optional[int] = None
    score: int
    total: int
    created_at: datetime = Field(default_factory=now)


class ReviewLog(SQLModel, table=True):
    """One flashcard review, for the progress dashboard."""

    id: Optional[int] = Field(default=None, primary_key=True)
    book_id: int = Field(index=True)
    card_id: int
    grade: int  # 0 again, 1 hard, 2 good, 3 easy
    at: float  # Unix timestamp


class ReadingDay(SQLModel, table=True):
    """Time spent reading one book on one (local) day, and the pages read."""

    id: Optional[int] = Field(default=None, primary_key=True)
    book_id: int = Field(index=True)
    day: str = Field(index=True)  # YYYY-MM-DD, this computer's local date
    seconds: int = 0
    pages: str = "[]"  # JSON list of page numbers read that day


class Summary(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    book_id: int = Field(index=True, foreign_key="book.id")
    chapter_id: Optional[int] = Field(default=None, index=True)
    title: str
    start_page: int
    end_page: int
    style: str
    content: str
    provider: Optional[str] = None  # which model wrote it
    created_at: datetime = Field(default_factory=now)
