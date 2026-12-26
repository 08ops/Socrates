"""Notes from a book's highlights, added to a note the student picks (or a new one), a chapter at a time.

GET gives the notes it can add to, with how many highlights each is still missing. POST {note_id} streams
Server-Sent Events: {"plan": {"highlights", "new", "parts"}}, then for each part {"part", "of", "heading",
"from", "to"} and {"written", "provider", "note_id"}, and at the end {"done": true, …} or {"error", "kind",
"left", …}. Each part goes into the note as soon as it is written, and its highlights are counted as in that
note, so a run cut short by Gemini's quota (or by Stop) carries on from there next time. A new run takes over
from one still going: the older one stops before its next part.
"""
from __future__ import annotations

import json
from collections.abc import Iterator
from pathlib import Path

from fastapi import APIRouter, Depends
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from sqlmodel import Session, select

from ..db import engine, get_session
from ..models import Book, Highlight, HighlightRecap, Notebook, now
from ..services import gemini_service as gem
from ..services import highlight_summary as hs
from ..services.formula_sheet import top_chapters
from .books import book_path, get_book
from .notebooks import _title

router = APIRouter(prefix="/api/books", tags=["highlights"])

_running: dict[int, object] = {}  # books whose notes are being written right now: the run doing it


def sse(payload: dict) -> str:
    return f"data: {json.dumps(payload)}\n\n"


def _highlights(session: Session, book_id: int) -> list[Highlight]:
    return [h for h in session.exec(select(Highlight).where(Highlight.book_id == book_id)) if hs.is_marked(h)]


def _notes(session: Session, book: Book) -> list[Notebook]:
    """The notes it can add to: the book's and its folder's (Markdown ones), most recently changed first."""
    query = select(Notebook).where(Notebook.book_id == book.id)
    if book.folder_id is not None:
        query = select(Notebook).where((Notebook.book_id == book.id) | ((Notebook.book_id == None) & (Notebook.folder_id == book.folder_id)))  # noqa: E711
    notes = [n for n in session.exec(query) if hs.is_markdown(n.content)]
    return sorted(notes, key=lambda n: n.updated_at, reverse=True)


@router.get("/{book_id}/highlights/summary")
def summary_state(book_id: int, session: Session = Depends(get_session)) -> dict:
    book = get_book(book_id, session)
    highlights = _highlights(session, book_id)
    recap = session.get(HighlightRecap, book_id)
    notes = _notes(session, book)
    return {
        "highlights": len(highlights),
        "notes": [
            {"id": n.id, "title": _title(n), "updated_at": n.updated_at.isoformat(), "folder": n.book_id is None, "new": len(hs.not_in(recap, n.id, highlights))}
            for n in notes
        ],
        "last_note_id": recap.note_id if recap and any(n.id == recap.note_id for n in notes) else None,
        "running": book_id in _running,
    }


class SummaryIn(BaseModel):
    note_id: int | None = None  # None: a new note


@router.post("/{book_id}/highlights/summary")
def make_summary(book_id: int, body: SummaryIn, session: Session = Depends(get_session)) -> StreamingResponse:
    book = get_book(book_id, session)
    return StreamingResponse(
        run_summary(book_id, book_path(book), book.title, body.note_id),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


def run_summary(book_id: int, path: Path, title: str, note_id: int | None) -> Iterator[str]:
    """The events of one run. Marked as running only once started: a request dropped before then leaves no mark."""
    me = object()
    _running[book_id] = me
    try:
        with Session(engine) as s:
            book = s.get(Book, book_id)
            if note_id is not None and (book is None or note_id not in {n.id for n in _notes(s, book)}):
                yield sse({"error": "That note can't be added to: it isn't this book's or its folder's.", "kind": "note"})
                return
            highlights = _highlights(s, book_id)
            new = hs.not_in(s.get(HighlightRecap, book_id), note_id, highlights)
            chapters = top_chapters(s, book_id)
            todo = hs.parts(new, chapters)
            titles = [c.title for c in chapters]
        yield sse({"plan": {"highlights": len(highlights), "new": len(new), "parts": len(todo)}})

        texts = hs.page_texts(path, {h.page for h in new if not hs.is_picture(h)}) if new else {}
        under = hs.captions(path, new)
        for i, part in enumerate(todo, 1):
            if _running.get(book_id) is not me:
                return  # a newer run has taken over
            yield sse({"part": i, "of": len(todo), "heading": part.heading, "from": part.first, "to": part.last})
            with Session(engine) as s:
                note = s.get(Notebook, note_id) if note_id else None
                existing = hs.existing_notes(note.content if note else "", part.heading)
            try:
                markdown, provider, warning = hs.write_part(title, part, texts, under, existing)
            except gem.GeminiError as exc:
                yield sse({"error": str(exc), "kind": exc.kind, "highlights": len(highlights), "left": len(todo) - i + 1, "note_id": note_id})
                return
            if _running.get(book_id) is not me:
                return  # taken over while writing: the newer run adds these highlights, so they aren't added twice
            with Session(engine) as s:  # the note as it is now: anything the student saved meanwhile stays
                note = s.get(Notebook, note_id) if note_id else None
                if note is None:
                    note = Notebook(book_id=book_id, title=hs.TITLE)
                note.content = hs.add_to_note(note.content, part.heading, markdown, titles)
                note.updated_at = now()
                s.add(note)
                s.flush()
                note_id = note.id
                recap = s.get(HighlightRecap, book_id) or HighlightRecap(book_id=book_id)
                hs.mark_added(recap, note.id, part.highlights)
                recap.note_id, recap.updated_at = note.id, now()
                s.add(recap)
                s.commit()
            yield sse({"written": i, "provider": provider, "note_id": note_id, **({"note": warning} if warning else {})})

        if _running.get(book_id) is me:
            yield sse({"done": True, "highlights": len(highlights), "added": len(new), "note_id": note_id})
    finally:
        if _running.get(book_id) is me:
            del _running[book_id]
