from __future__ import annotations

from datetime import datetime, timezone
from typing import Optional

from sqlmodel import Field, SQLModel


def now() -> datetime:
    return datetime.now(timezone.utc)


class Folder(SQLModel, table=True):
    """A group of related books (a course, a topic), with its own progress and shared notes."""

    id: Optional[int] = Field(default=None, primary_key=True)
    name: str
    course_type: Optional[str] = None  # picked by the student in older versions; labels sets made then
    created_at: datetime = Field(default_factory=now)


class ReadingOrder(SQLModel, table=True):
    """The order to read a folder's books in, worked out by the AI from what each covers, or moved by the student."""

    folder_id: int = Field(primary_key=True, foreign_key="folder.id")
    book_ids: str = "[]"  # JSON list of book ids, the one to read first first
    why: str = "{}"  # JSON {book id: one sentence on why it sits there}
    builds_on: str = "{}"  # JSON {book id: [ids of earlier books it uses]}
    manual: bool = False  # the student has moved books since the AI arranged them
    provider: str = ""
    updated_at: datetime = Field(default_factory=now)


class Book(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    title: str
    folder_id: Optional[int] = None  # the Folder it is in, if any
    course_type: Optional[str] = None  # picked in older versions, for a book on its own (one in a folder used the folder's)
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
    """One note. It belongs to a book (book_id), to a folder as a whole (folder_id, no book), or to neither.

    A folder's notes are its own plus those of the books in it, so moving a book takes its notes along.
    """

    id: Optional[int] = Field(default=None, primary_key=True)
    book_id: Optional[int] = Field(default=None, index=True, foreign_key="book.id")
    folder_id: Optional[int] = Field(default=None, index=True)
    title: str = ""  # "" shows the first line instead
    content: str = ""  # Markdown (notebooks from before Markdown hold a TipTap JSON document until next saved)
    created_at: Optional[datetime] = Field(default_factory=now)
    updated_at: datetime = Field(default_factory=now)


class ChatMessage(SQLModel, table=True):
    id: Optional[int] = Field(default=None, primary_key=True)
    book_id: int = Field(index=True, foreign_key="book.id")
    role: str  # "user" | "model"
    content: str
    mode: Optional[str] = None
    selection: Optional[str] = None
    quote: Optional[str] = None  # the part of an earlier answer the student is replying to
    image: Optional[str] = None  # file name in data/images
    page: Optional[int] = None
    note_id: Optional[int] = None  # asked while reading this note: the note's chat, and `page` is a page of the note
    provider: Optional[str] = None  # which model answered, e.g. "Gemini (gemini-2.5-flash-lite)"
    # For answers drawn from several books: JSON [{"tag": "B1", "book_id": 3, "title": "...", "pages": [12, 14]}]
    sources: Optional[str] = None
    created_at: datetime = Field(default_factory=now)


class Highlight(SQLModel, table=True):
    """A passage the student highlighted, drawn back onto the page every time the book opens.

    kind "area" is a box around a picture instead: `image` is the picture, `text` any words inside the box."""

    id: Optional[int] = Field(default=None, primary_key=True)
    book_id: int = Field(index=True, foreign_key="book.id")
    page: int
    text: str
    color: str = "yellow"
    rects: str = "[]"  # JSON [[x0, y0, x1, y1], ...] as fractions (0..1) of the page's width and height
    note: str = ""
    kind: str = "text"  # "text" | "area"
    image: str = ""  # an area's picture: /api/images/<name>
    created_at: datetime = Field(default_factory=now)


class NoteHighlight(SQLModel, table=True):
    """A highlight in a note read as pages (see routers/note_pages.py). Its boxes are on the note's pages as last
    laid out (`version`); when the note changes, it's found again in the new pages, or goes if its words went."""

    id: Optional[int] = Field(default=None, primary_key=True)
    note_id: int = Field(index=True)
    version: str = ""
    page: int
    text: str
    color: str = "yellow"
    rects: str = "[]"
    note: str = ""
    kind: str = "text"
    image: str = ""
    created_at: datetime = Field(default_factory=now)


class Card(SQLModel, table=True):
    """A flashcard (kind "card"), a glossary term (kind "term": front = term, back = definition), or a
    practice task (kind "practice": front = the task, back = a model answer). `style` is the kind of material
    it was made for (gemini_service.COURSE_TYPES): the chapter's for cards and terms, the task's own for
    practice; "" for sets made before Socrates decided it.

    A question the student saved from the book (origin "book") is a practice task too: front = the question as
    printed, back = the book's answer, or one Socrates wrote when first asked ("" until then). Remaking the
    chapter's set keeps it.

    All are reviewed with spaced repetition. Times are Unix timestamps (seconds).
    """

    id: Optional[int] = Field(default=None, primary_key=True)
    book_id: int = Field(index=True, foreign_key="book.id")
    chapter_id: Optional[int] = Field(default=None, index=True)
    kind: str = "card"
    style: str = ""
    front: str
    back: str
    page: Optional[int] = None
    origin: str = ""  # "book": a question the student saved from the book; "": made by Socrates
    label: str = ""  # a saved question's number in the book, e.g. "Exercise 2.1"
    image: str = ""  # a saved question as printed: /api/images/<name>
    place: str = ""  # where it is: JSON {"parts": [{"page", "rects"}], "picture": its words alone lose something}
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


class Formula(SQLModel, table=True):
    """One formula on a book's formula sheet, as the AI found it on a page."""

    id: Optional[int] = Field(default=None, primary_key=True)
    book_id: int = Field(index=True, foreign_key="book.id")
    page: Optional[int] = None
    name: str = ""
    latex: str  # without $ signs
    symbols: str = ""  # what each symbol stands for (Markdown, may hold $x$)
    created_at: datetime = Field(default_factory=now)


class PlanSession(SQLModel, table=True):
    """A reading session on the weekly timetable: a book, on a weekday, from a time, for so long. Every week."""

    id: Optional[int] = Field(default=None, primary_key=True)
    book_id: int = Field(index=True, foreign_key="book.id")
    weekday: int  # 0 Monday … 6 Sunday
    start: int  # minutes after midnight
    minutes: int = 60
    created_at: datetime = Field(default_factory=now)


class PlanGoal(SQLModel, table=True):
    """How far into a book the student wants to be by a date. Its sessions on the timetable share the pages."""

    book_id: int = Field(primary_key=True, foreign_key="book.id")
    end_page: int
    label: str = ""  # what end_page is, e.g. 'the end of "Eigenvalues"'
    deadline: str  # YYYY-MM-DD
    from_page: int = 1  # where the student was when the goal was set (for its progress bar)
    day: str = ""  # the last day the student read this book…
    day_start_page: int = 1  # …and where they started that day, so a day's targets hold while they read
    created_at: datetime = Field(default_factory=now)


class HighlightRecap(SQLModel, table=True):
    """A book's notes from highlights: which highlights have been written into which notes."""

    book_id: int = Field(primary_key=True, foreign_key="book.id")
    added: str = "{}"  # JSON {note id: {highlight id: what the highlight said then (a key)}}
    note_id: Optional[int] = None  # the note last added to
    parts: str = "{}"  # before 1.8: the summary written for each group of highlights (no longer used)
    note_hash: str = ""  # before 1.8 (no longer used)
    updated_at: datetime = Field(default_factory=now)


class Draft(SQLModel, table=True):
    """What a feature wrote for a note, before it goes in: the student sees it first, can have the AI change it,
    then adds it or throws it away. One of each kind per book."""

    id: Optional[int] = Field(default=None, primary_key=True)
    book_id: int = Field(index=True, foreign_key="book.id")
    kind: str  # "summary", "highlights", "processes" or "answer"
    note_id: Optional[int] = None  # the note it goes into; None: a new note
    title: str = ""  # a new note's title
    parts: str = "[]"  # JSON [{"heading": chapter title or "", "markdown", "pages": [first, last]}]
    marks: str = "{}"  # JSON: what counts as added once it's in: {"highlights": {id: key}, "pages": [...]}
    before: str = ""  # Markdown that goes in before it, not changed by the AI (the passage an answer was about)
    after: str = ""  # and after it (an answer's credit)
    source: str = "{}"  # JSON: what it was made from, e.g. {"chapter_id": 3, "style": "brief"}
    updated_at: datetime = Field(default_factory=now)


class ProcessScan(SQLModel, table=True):
    """A book's processes written into notes: which pages have been gone through for which note."""

    book_id: int = Field(primary_key=True, foreign_key="book.id")
    done: str = "{}"  # JSON {note id: [pages gone through for it]}
    note_id: Optional[int] = None  # the note last added to
    updated_at: datetime = Field(default_factory=now)


class FormulaScan(SQLModel, table=True):
    """How far making a book's formula sheet got, and the note it was written into."""

    book_id: int = Field(primary_key=True, foreign_key="book.id")
    pages_done: str = "[]"  # JSON list of the pages the AI has read
    note_id: Optional[int] = None
    note_hash: str = ""  # of the sheet as last written, to tell whether the student has changed the note since
    updated_at: datetime = Field(default_factory=now)
