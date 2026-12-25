"""A book's highlights as a summary note: the AI writes up the highlights a chapter at a time.

POST streams Server-Sent Events: {"plan": {"highlights", "parts", "todo"}}, then for each part still to write
{"part", "of", "heading", "from", "to"} and {"written", "provider", "note_id"}, and at the end {"done": true, …}
or {"error", "kind", "left", …}. Each part is saved as soon as it is written, so a run cut short by Gemini's
quota (or by Stop) carries on from there next time, and parts whose highlights haven't changed are never
written again. A new run takes over from one still going: the older one stops before its next part.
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
from ..models import Highlight, HighlightRecap
from ..services import gemini_service as gem
from ..services import highlight_summary as hs
from ..services.formula_sheet import top_chapters
from .books import book_path, get_book

router = APIRouter(prefix="/api/books", tags=["highlights"])

_running: dict[int, object] = {}  # books whose summary is being written right now: the run doing it


def sse(payload: dict) -> str:
    return f"data: {json.dumps(payload)}\n\n"


def _parts(session: Session, book_id: int) -> list[hs.Part]:
    highlights = list(session.exec(select(Highlight).where(Highlight.book_id == book_id)))
    return hs.parts(highlights, top_chapters(session, book_id))


@router.get("/{book_id}/highlights/summary")
def summary_state(book_id: int, session: Session = Depends(get_session)) -> dict:
    get_book(book_id, session)
    current = _parts(session, book_id)
    recap = session.get(HighlightRecap, book_id)
    done = hs.written(recap)
    return {
        "highlights": sum(len(p.highlights) for p in current),
        "parts": len(current),
        "written": sum(p.key in done for p in current),
        "note_id": recap.note_id if recap else None,
        "running": book_id in _running,
    }


class SummaryIn(BaseModel):
    fresh: bool = False  # write every part again, even those whose highlights haven't changed


@router.post("/{book_id}/highlights/summary")
def make_summary(book_id: int, body: SummaryIn, session: Session = Depends(get_session)) -> StreamingResponse:
    book = get_book(book_id, session)
    return StreamingResponse(
        run_summary(book_id, book_path(book), book.title, body.fresh),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


def _write(s: Session, book_id: int, current: list[hs.Part], me: object) -> int | None:
    """Rewrite the note from what's written so far (unless a newer run has taken over: it writes it)."""
    recap = s.get(HighlightRecap, book_id)
    if recap is None:
        return None
    if _running.get(book_id) is me:
        note = hs.write_note(s, book_id, recap, current)
        s.commit()
        return note.id if note else recap.note_id
    return recap.note_id


def run_summary(book_id: int, path: Path, title: str, fresh: bool) -> Iterator[str]:
    """The events of one run. Marked as running only once started: a request dropped before then leaves no mark."""
    me = object()
    _running[book_id] = me
    try:
        with Session(engine) as s:
            recap = s.get(HighlightRecap, book_id) or HighlightRecap(book_id=book_id)
            if fresh:
                recap.parts = "{}"
            s.add(recap)
            s.commit()
            current = _parts(s, book_id)
            done = hs.written(recap)
        todo = [p for p in current if p.key not in done]
        count = sum(len(p.highlights) for p in current)
        yield sse({"plan": {"highlights": count, "parts": len(current), "todo": len(todo)}})

        texts = hs.page_texts(path, {h.page for p in todo for h in p.highlights if not hs.is_picture(h)}) if todo else {}
        under = hs.captions(path, [h for p in todo for h in p.highlights])
        for i, part in enumerate(todo, 1):
            if _running.get(book_id) is not me:
                return  # a newer run has taken over
            yield sse({"part": i, "of": len(todo), "heading": part.heading, "from": part.first, "to": part.last})
            try:
                markdown, provider, note = hs.write_part(title, part, texts, under)
            except gem.GeminiError as exc:
                with Session(engine) as s:
                    note_id = _write(s, book_id, current, me)
                yield sse({"error": str(exc), "kind": exc.kind, "highlights": count, "left": len(todo) - i + 1, "note_id": note_id})
                return
            with Session(engine) as s:
                recap = s.get(HighlightRecap, book_id) or HighlightRecap(book_id=book_id)
                hs.store(recap, part.key, markdown)
                s.add(recap)
                s.commit()
                note_id = _write(s, book_id, current, me)
            yield sse({"written": i, "provider": provider, "note_id": note_id, **({"note": note} if note else {})})

        if _running.get(book_id) is not me:
            return
        with Session(engine) as s:
            recap = s.get(HighlightRecap, book_id)
            if recap:
                hs.prune(recap, current)
                s.add(recap)
                s.commit()
            note_id = _write(s, book_id, current, me)  # a summary whose note was deleted gets a new one
        yield sse({"done": True, "highlights": count, "parts": len(current), "note_id": note_id})
    finally:
        if _running.get(book_id) is me:
            del _running[book_id]
