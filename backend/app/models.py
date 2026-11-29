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
