"""A folder's reading order: the AI reads what each book covers (its outline and how it begins) and puts the books
in the order to learn them, each after the books whose ideas it uses, with a line on why it sits where it does."""
from __future__ import annotations

import json
import re
from dataclasses import dataclass, field

from sqlmodel import Session, select

from ..config import BOOKS_DIR
from ..models import Book, Chapter, ReadingOrder, now
from . import gemini_service as gem
from . import pdf_service, tutor

TEMPERATURE = 0.2
MATERIAL_CHARS = 24_000  # all the books together
BOOK_CHARS = 3_000  # one book at most
OUTLINE_ENTRIES = 60
OPENING_PAGES = 15
MIN_PAGE_CHARS = 300  # shorter pages are covers, blank pages, contents lines

SYSTEM = """You are Socrates, helping a student decide the order to read the books in one of their folders.
You are shown what each book covers: its title, its outline and how it begins. Put the books in the order to learn
them, so each book comes after the books whose ideas it uses: foundations first, then what builds on them. Where
two books don't depend on each other, put the more introductory one first. Judge by the content, not the titles
alone. Reply with JSON only."""

TASK = """Reply with only this JSON, listing every book exactly once, the one to read first first:
{"order": [{"book": "B2", "why": "...", "builds_on": ["B1"]}]}
- book: the book's tag.
- why: one short sentence (at most 20 words) on why it comes at this point: what it gives the books after it,
  or what it needs from the ones before. Plain text, no Markdown. Name other books by their title, never by tag.
- builds_on: the tags of books earlier in your list whose ideas this one uses; empty if none."""


@dataclass
class Entry:
    book_id: int
    why: str = ""
    builds_on: list[int] = field(default_factory=list)


def _flat(text: str) -> str:
    return " ".join(text.split())


def outline(chapters: list[Chapter]) -> str:
    """The top two levels of the outline, indented, at most OUTLINE_ENTRIES lines."""
    if not chapters:
        return ""
    top = min(c.level for c in chapters)
    rows = sorted((c for c in chapters if c.level <= top + 1), key=lambda c: (c.start_page, c.level))
    return "\n".join(f"{'  ' * (c.level - top)}- {_flat(c.title)}" for c in rows[:OUTLINE_ENTRIES])


def opening(book: Book, chapters: list[Chapter], limit: int) -> str:
    """How the book begins: from its first chapter if it has an outline (past the cover and contents pages),
    else its first pages with real text."""
    if not book.has_text or limit <= 0:
        return ""
    top = sorted((c for c in chapters if c.level == min((x.level for x in chapters), default=1)), key=lambda c: c.start_page)
    start = top[0].start_page if top else 1
    out, size = [], 0
    try:
        pages = pdf_service.range_text(BOOKS_DIR / book.filename, start, start + OPENING_PAGES - 1)
    except Exception:  # noqa: BLE001 - a missing or broken file: go by the outline alone
        return ""
    for _p, text in pages:
        text = _flat(text)
        if len(text) < MIN_PAGE_CHARS:
            continue
        out.append(text)
        size += len(text)
        if size >= limit:
            break
    return " ".join(out)[:limit]


def material(session: Session, books: list[Book]) -> tuple[str, dict[str, int]]:
    """What each book covers, tagged [B1], [B2]…; and the tags' book ids."""
    per_book = min(BOOK_CHARS, MATERIAL_CHARS // max(1, len(books)))
    blocks, tags = [], {}
    for n, b in enumerate(books, 1):
        tag = f"B{n}"
        tags[tag] = b.id or 0
        chapters = list(session.exec(select(Chapter).where(Chapter.book_id == b.id, Chapter.manual == False)))  # noqa: E712
        lines = [f'[{tag}] "{_flat(b.title)}" ({b.original_name}, {b.page_count} pages)']
        if o := outline(chapters):
            lines.append("Outline:\n" + o[: per_book // 2])
        if text := opening(b, chapters, per_book - len("\n".join(lines))):
            lines.append("How it begins: " + text)
        blocks.append("\n".join(lines))
    return "\n\n".join(blocks), tags


def request(text: str) -> str:
    return f"The books in the folder:\n\n{text}\n\n{TASK}"


def parse(reply: str, tags: dict[str, int], titles: dict[int, str]) -> list[Entry]:
    """The order from the AI's reply. Books it left out go at the end, in the order given; repeats and unknown
    tags are dropped. Raises GeminiError if no order can be read from it at all."""
    raw = re.sub(r"^```(?:json)?\s*|\s*```$", "", (reply or "").strip())
    items: list = []
    start, end = raw.find("{"), raw.rfind("}")
    if start >= 0 and end > start:
        try:
            data = json.loads(raw[start : end + 1])
            items = data.get("order", []) if isinstance(data, dict) else []
        except json.JSONDecodeError:
            items = []
    if not items:  # not JSON: take the tags in the order they're named
        items = [{"book": t} for t in re.findall(r"\bB\d+\b", raw)]

    def tag_of(value: object) -> str:
        return str(value or "").strip().strip("[]").upper()

    def names(text: str) -> str:  # "B2" left in a reason → the book's title
        return re.sub(r"\[?\b(B\d+)\b\]?", lambda m: f'"{titles[tags[m.group(1)]]}"' if m.group(1) in tags else m.group(0), text)

    out: list[Entry] = []
    seen: set[int] = set()
    for item in items:
        if not isinstance(item, dict):
            continue
        book_id = tags.get(tag_of(item.get("book")))
        if not book_id or book_id in seen:
            continue
        before = item.get("builds_on") or []
        builds = [tags[t] for t in map(tag_of, before if isinstance(before, list) else []) if t in tags and tags[t] in seen]
        out.append(Entry(book_id, names(_flat(str(item.get("why") or "")))[:300], list(dict.fromkeys(builds))))
        seen.add(book_id)
    if not out:
        raise gem.GeminiError("The AI's reading order came back garbled. Please try again.", "unavailable")
    return out + [Entry(i) for i in tags.values() if i not in seen]


def ask(question: str) -> tuple[str, str | None]:
    inp = gem.AskInput(mode="order", book_title="", question=question, system=SYSTEM, temperature=TEMPERATURE)
    provider = None
    pieces: list[str] = []
    for event in tutor.stream_answer(inp):
        if "t" in event:
            pieces.append(event["t"])
        else:
            provider = event.get("provider")
    return "".join(pieces), provider


def arrange(session: Session, folder_id: int, books: list[Book]) -> ReadingOrder:
    """Ask the AI for the order and keep it. Raises GeminiError if no AI could answer."""
    books = sorted(books, key=lambda b: b.created_at)
    provider = None
    if len(books) > 1:
        text, tags = material(session, books)
        reply, provider = ask(request(text))
        entries = parse(reply, tags, {b.id or 0: b.title for b in books})
    else:
        entries = [Entry(b.id or 0) for b in books]
    row = session.get(ReadingOrder, folder_id) or ReadingOrder(folder_id=folder_id)
    row.book_ids = json.dumps([e.book_id for e in entries])
    row.why = json.dumps({str(e.book_id): e.why for e in entries if e.why})
    row.builds_on = json.dumps({str(e.book_id): e.builds_on for e in entries if e.builds_on})
    row.manual, row.provider, row.updated_at = False, provider or "", now()
    session.add(row)
    session.commit()
    session.refresh(row)
    return row


def state(row: ReadingOrder | None, books: list[Book]) -> dict:
    """The order for the folder's books as they are now: books since taken out are dropped, books put in since
    go at the end (and make it `stale`, to be arranged again)."""
    ids = {b.id for b in books}
    if row is None:
        return {"order": None, "why": {}, "builds_on": {}, "new": [], "stale": len(ids) > 1, "manual": False, "provider": None}
    kept = [i for i in json.loads(row.book_ids or "[]") if i in ids]
    new = [b.id for b in sorted(books, key=lambda b: b.created_at) if b.id not in kept]
    why = {k: v for k, v in json.loads(row.why or "{}").items() if int(k) in ids}
    builds = {k: [i for i in v if i in ids] for k, v in json.loads(row.builds_on or "{}").items() if int(k) in ids}
    return {
        "order": kept + new,
        "why": why,
        "builds_on": {k: v for k, v in builds.items() if v},
        "new": new,
        "stale": bool(new) and len(ids) > 1,
        "manual": row.manual,
        "provider": row.provider or None,
    }
