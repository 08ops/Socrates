"""Notes from a book's highlights, for a note the student picks (or a new one), a chapter at a time.

GET gives the notes it can add to, with how many highlights each is still missing, and the preview waiting, if
any. POST {note_id} streams Server-Sent Events: {"plan": {"highlights", "new", "parts"}}, then for each part
{"part", "of", "heading", "from", "to"} and {"written", "provider", "draft_id"}, and at the end {"done": true, …}
or {"error", "kind", "left", …}. Each part goes into the book's preview (a draft) as soon as it is written: the
student sees it, can have it changed, and adds it to the note, which counts its highlights as in that note (see
routers/drafts.py). A run cut short by Gemini's quota (or by Stop) carries on after what the preview already has.
A new run takes over from one still going: the older one stops before its next part.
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
from ..models import Book, Draft, Highlight, HighlightRecap, Notebook
from ..services import drafts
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
    draft = drafts.of_kind(session, book_id, "highlights")
    return {
        "highlights": len(highlights),
        "notes": [
            {"id": n.id, "title": _title(n), "updated_at": n.updated_at.isoformat(), "folder": n.book_id is None, "new": len(still_to_write(recap, draft, n.id, highlights))}
            for n in notes
        ],
        "last_note_id": recap.note_id if recap and any(n.id == recap.note_id for n in notes) else None,
        "running": book_id in _running,
        "draft": {"id": draft.id, "note_id": draft.note_id, "parts": len(drafts.parts_of(draft))} if draft else None,
    }


def still_to_write(recap: HighlightRecap | None, draft: Draft | None, note_id: int | None, highlights: list[Highlight]) -> list[Highlight]:
    """The highlights not yet in the note, nor in the preview waiting for it."""
    waiting = drafts.pending_highlights(draft, note_id)
    return [h for h in hs.not_in(recap, note_id, highlights) if waiting.get(str(h.id)) != hs.highlight_key(h)]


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
            draft = drafts.of_kind(s, book_id, "highlights")
            if draft is not None and draft.note_id != note_id:
                yield sse({"error": "There's a preview waiting for another note: add it or throw it away first.", "kind": "draft", "draft_id": draft.id})
                return
            highlights = _highlights(s, book_id)
            new = still_to_write(s.get(HighlightRecap, book_id), draft, note_id, highlights)
            chapters = top_chapters(s, book_id)
            todo = hs.parts(new, chapters)
        yield sse({"plan": {"highlights": len(highlights), "new": len(new), "parts": len(todo)}})

        draft_id = draft.id if draft else None
        texts = hs.page_texts(path, {h.page for h in new if not hs.is_picture(h)}) if new else {}
        under = hs.captions(path, new)
        for i, part in enumerate(todo, 1):
            if _running.get(book_id) is not me:
                return  # a newer run has taken over
            yield sse({"part": i, "of": len(todo), "heading": part.heading, "from": part.first, "to": part.last})
            with Session(engine) as s:
                note = s.get(Notebook, note_id) if note_id else None
                draft = drafts.of_kind(s, book_id, "highlights")
                # What the note has, and what the preview already has for this chapter: neither is written again.
                existing = hs.existing_notes(note.content if note else "", part.heading)
                waiting = "\n\n".join(p["markdown"] for p in (drafts.parts_of(draft) if draft else []) if p["heading"] == part.heading)
                existing = "\n\n".join(x for x in (existing, waiting) if x.strip())
            try:
                markdown, provider, warning = hs.write_part(title, part, texts, under, existing)
            except gem.GeminiError as exc:
                yield sse({"error": str(exc), "kind": exc.kind, "highlights": len(highlights), "left": len(todo) - i + 1, "draft_id": draft_id})
                return
            if _running.get(book_id) is not me:
                return  # taken over while writing: the newer run writes these highlights up, so they aren't there twice
            with Session(engine) as s:
                draft = drafts.of_kind(s, book_id, "highlights") or Draft(book_id=book_id, kind="highlights", note_id=note_id, title=hs.TITLE)
                drafts.add_part(draft, part.heading, markdown, [h.page for h in part.highlights])
                drafts.add_marks(draft, highlights={str(h.id): hs.highlight_key(h) for h in part.highlights})
                s.add(draft)
                s.commit()
                draft_id = draft.id
            yield sse({"written": i, "provider": provider, "draft_id": draft_id, **({"note": warning} if warning else {})})

        if _running.get(book_id) is me:
            yield sse({"done": True, "highlights": len(highlights), "added": len(new), "draft_id": draft_id})
    finally:
        if _running.get(book_id) is me:
            del _running[book_id]
