"""The processes in a book (steps and a worked example each), added to a note the student picks, or a new one.

GET ?page= gives the notes it can add to, with how many pages each still has to be gone through: in the chapter
`page` is in and in the whole book. POST {note_id, scope, page} streams Server-Sent Events: {"plan": {"pages",
"parts"}}, then for each part {"part", "of", "heading", "from", "to"} and {"written", "found", "provider",
"note_id"}, and at the end {"done": true, "found", …} or {"error", "kind", "left", …}. Each part goes into the
note as soon as it is written and its pages count as gone through for that note, so a run cut short by Gemini's
quota (or by Stop) carries on from there next time. A new run takes over from one still going.
"""
from __future__ import annotations

import json
from collections.abc import Iterator
from pathlib import Path
from typing import Literal

from fastapi import APIRouter, Depends
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from sqlmodel import Session

from ..db import engine, get_session
from ..models import Book, Notebook, ProcessScan, now
from ..services import gemini_service as gem
from ..services import highlight_summary as hs
from ..services import processes as pr
from ..services.formula_sheet import top_chapters
from .books import book_path, get_book
from .highlight_summary import _notes
from .notebooks import _title

router = APIRouter(prefix="/api/books", tags=["processes"])

_running: dict[int, object] = {}  # books whose processes are being written right now: the run doing it


def sse(payload: dict) -> str:
    return f"data: {json.dumps(payload)}\n\n"


@router.get("/{book_id}/processes")
def processes_state(book_id: int, page: int = 1, session: Session = Depends(get_session)) -> dict:
    book = get_book(book_id, session)
    chapters = top_chapters(session, book_id)
    in_chapter, chapter = pr.scope_pages(book.page_count, chapters, "chapter", page)
    whole, _ = pr.scope_pages(book.page_count, chapters, "book", page)
    scan = session.get(ProcessScan, book_id)
    notes = _notes(session, book)
    return {
        "pages": book.page_count,
        "chapter": {"title": chapter.title, "from": in_chapter[0], "to": in_chapter[-1]} if chapter and in_chapter else None,
        "notes": [
            {
                "id": n.id,
                "title": _title(n),
                "folder": n.book_id is None,
                "left": {"chapter": len(pr.left(scan, n.id, in_chapter)) if chapter else 0, "book": len(pr.left(scan, n.id, whole))},
            }
            for n in notes
        ],
        "last_note_id": scan.note_id if scan and any(n.id == scan.note_id for n in notes) else None,
        "running": book_id in _running,
    }


class ProcessesIn(BaseModel):
    note_id: int | None = None  # None: a new note
    scope: Literal["chapter", "book"] = "book"
    page: int = 1  # the page the student is on: its chapter is the one meant by "chapter"


@router.post("/{book_id}/processes")
def make_processes(book_id: int, body: ProcessesIn, session: Session = Depends(get_session)) -> StreamingResponse:
    book = get_book(book_id, session)
    return StreamingResponse(
        run_processes(book_id, book_path(book), book.title, body.note_id, body.scope, body.page),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


def run_processes(book_id: int, path: Path, title: str, note_id: int | None, scope: str, page: int) -> Iterator[str]:
    """The events of one run. Marked as running only once started: a request dropped before then leaves no mark."""
    me = object()
    _running[book_id] = me
    try:
        with Session(engine) as s:
            book = s.get(Book, book_id)
            if book is None or (note_id is not None and note_id not in {n.id for n in _notes(s, book)}):
                yield sse({"error": "That note can't be added to: it isn't this book's or its folder's.", "kind": "note"})
                return
            chapters = top_chapters(s, book_id)
            pages, _ = pr.scope_pages(book.page_count, chapters, scope, page)
            todo_pages = pr.left(s.get(ProcessScan, book_id), note_id, pages)
            titles = [c.title for c in chapters]
        todo = pr.parts(todo_pages, chapters, pr.page_sizes(path, todo_pages)) if todo_pages else []
        yield sse({"plan": {"pages": len(todo_pages), "parts": len(todo)}})

        found = 0
        gone_through: list[int] = []  # pages gone through before there was a note to count them for
        for i, part in enumerate(todo, 1):
            if _running.get(book_id) is not me:
                return  # a newer run has taken over
            yield sse({"part": i, "of": len(todo), "heading": part.heading, "from": part.first, "to": part.last})
            with Session(engine) as s:
                note = s.get(Notebook, note_id) if note_id else None
                existing = hs.existing_notes(note.content if note else "", part.heading)
            try:
                markdown, provider, warning = pr.write_part(path, title, part, existing)
            except gem.GeminiError as exc:
                yield sse({"error": str(exc), "kind": exc.kind, "found": found, "left": len(todo) - i + 1, "note_id": note_id})
                return
            if _running.get(book_id) is not me:
                return  # taken over while writing: the newer run goes through these pages, so nothing goes in twice
            n = pr.count(markdown)
            with Session(engine) as s:  # the note as it is now: anything the student saved meanwhile stays
                note = s.get(Notebook, note_id) if note_id else None
                if markdown:
                    if note is None:
                        note = Notebook(book_id=book_id, title=pr.TITLE)
                    note.content = hs.add_to_note(note.content, part.heading, markdown, titles)
                    note.updated_at = now()
                    s.add(note)
                    s.flush()
                if note is None:  # a new note not made yet: nothing found so far
                    gone_through += part.pages
                else:  # pages without a process count as gone through too
                    note_id = note.id
                    scan = s.get(ProcessScan, book_id) or ProcessScan(book_id=book_id)
                    pr.mark_done(scan, note.id, gone_through + part.pages)
                    gone_through = []
                    scan.note_id, scan.updated_at = note.id, now()
                    s.add(scan)
                s.commit()
            found += n
            yield sse({"written": i, "found": n, "provider": provider, "note_id": note_id, **({"note": warning} if warning else {})})

        if _running.get(book_id) is me:
            yield sse({"done": True, "found": found, "pages": len(todo_pages), "note_id": note_id})
    finally:
        if _running.get(book_id) is me:
            del _running[book_id]
