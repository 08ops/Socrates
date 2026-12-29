"""Previews: what a feature wrote for a note, before it goes in (see services/drafts.py).

GET /api/books/{id}/drafts/{kind} gives the book's draft of that kind, or null. POST /api/books/{id}/drafts makes
one from what the page already has (a summary, a chat answer), in place of the one there was. PUT /api/drafts/{id}
saves its parts (after an AI change or an Undo) or the note it goes into; POST .../apply puts it into the note;
DELETE throws it away. POST /api/revise {parts, instruction, book_id} streams Server-Sent Events: {"group",
"of"}, {"provider"}, {"t"}, then {"done": true, "parts"} or {"error", "kind"}; it changes nothing stored.
"""
from __future__ import annotations

import json
from collections.abc import Iterator
from typing import Literal

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlmodel import Session

from ..db import engine, get_session
from ..models import Book, Draft, Notebook, now
from ..services import drafts
from ..services import gemini_service as gem
from ..services.formula_sheet import top_chapters
from . import highlight_summary, processes
from .books import book_path, get_book
from .highlight_summary import _notes
from .notebooks import _title

router = APIRouter(prefix="/api", tags=["drafts"])

MAX_INSTRUCTION = 2000
MAX_CHARS = 400_000


def sse(payload: dict) -> str:
    return f"data: {json.dumps(payload)}\n\n"


def running(d: Draft) -> bool:
    """A run of notes from highlights or of processes is still writing into it."""
    return (d.kind == "highlights" and d.book_id in highlight_summary._running) or (d.kind == "processes" and d.book_id in processes._running)


def view(session: Session, d: Draft) -> dict:
    book = session.get(Book, d.book_id)
    notes = _notes(session, book) if book else []
    return {
        "id": d.id,
        "kind": d.kind,
        "note_id": d.note_id,
        "title": d.title,
        "parts": drafts.parts_of(d),
        "before": d.before,
        "after": d.after,
        "source": drafts.load(d.source, {}),
        "running": running(d),
        "targets": [{"id": n.id, "title": _title(n), "folder": n.book_id is None} for n in notes],
    }


def _draft(session: Session, draft_id: int) -> Draft:
    d = session.get(Draft, draft_id)
    if d is None:
        raise HTTPException(404, "That preview has gone: it was added or thrown away.")
    return d


def _check_target(session: Session, book_id: int, note_id: int | None) -> None:
    book = session.get(Book, book_id)
    if note_id is not None and (book is None or note_id not in {n.id for n in _notes(session, book)}):
        raise HTTPException(400, "That note can't be added to: it isn't this book's or its folder's.")


class PartIn(BaseModel):
    heading: str = ""
    markdown: str = ""
    pages: list[int] = Field(default_factory=list)


def _parts(parts: list[PartIn]) -> list[dict]:
    if len(parts) > 500 or sum(len(p.markdown) for p in parts) > MAX_CHARS:
        raise HTTPException(400, "That's too long to preview.")
    return [{"heading": p.heading.strip(), "markdown": p.markdown, "pages": sorted(p.pages)[:1] + sorted(p.pages)[-1:] if p.pages else []} for p in parts]


@router.get("/books/{book_id}/drafts/{kind}")
def get_draft(book_id: int, kind: str, session: Session = Depends(get_session)) -> dict | None:
    get_book(book_id, session)
    d = drafts.of_kind(session, book_id, kind)
    return view(session, d) if d else None


class DraftNew(BaseModel):
    kind: Literal["summary", "answer"]
    note_id: int | None = None
    title: str = ""
    parts: list[PartIn]
    before: str = ""
    after: str = ""
    source: dict = Field(default_factory=dict)


@router.post("/books/{book_id}/drafts")
def create_draft(book_id: int, body: DraftNew, session: Session = Depends(get_session)) -> dict:
    get_book(book_id, session)
    _check_target(session, book_id, body.note_id)
    parts = _parts(body.parts)
    old = drafts.of_kind(session, book_id, body.kind)
    gone = drafts.images_in(old.parts) if old else set()
    if old:
        session.delete(old)
    d = Draft(
        book_id=book_id,
        kind=body.kind,
        note_id=body.note_id,
        title=body.title.strip()[:200],
        parts=json.dumps(parts),
        before=body.before,
        after=body.after,
        source=json.dumps(body.source),
    )
    session.add(d)
    session.commit()
    session.refresh(d)
    drafts.forget(session, gone)
    return view(session, d)


class DraftEdit(BaseModel):
    parts: list[PartIn] | None = None
    note_id: int | None = None
    new_note: bool = False  # put it in a new note (note_id None alone means "no change")
    title: str | None = None


@router.put("/drafts/{draft_id}")
def edit_draft(draft_id: int, body: DraftEdit, session: Session = Depends(get_session)) -> dict:
    d = _draft(session, draft_id)
    if body.parts is not None:
        if running(d):
            raise HTTPException(409, "It's still being written.")
        d.parts = json.dumps(_parts(body.parts))
    if body.new_note:
        d.note_id = None
    elif body.note_id is not None:
        _check_target(session, d.book_id, body.note_id)
        d.note_id = body.note_id
    if body.title is not None:
        d.title = body.title.strip()[:200]
    d.updated_at = now()
    session.add(d)
    session.commit()
    session.refresh(d)
    return view(session, d)


@router.post("/drafts/{draft_id}/apply")
def apply_draft(draft_id: int, session: Session = Depends(get_session)) -> dict:
    d = _draft(session, draft_id)
    if running(d):
        raise HTTPException(409, "It's still being written: stop it first, or wait.")
    if d.note_id is not None and session.get(Notebook, d.note_id) is None:
        d.note_id = None  # the note was deleted meanwhile: a new one
    note = drafts.apply(session, d, [c.title for c in top_chapters(session, d.book_id)])
    session.commit()
    session.refresh(note)
    return {"note_id": note.id, "title": _title(note)}


@router.delete("/drafts/{draft_id}")
def discard_draft(draft_id: int, session: Session = Depends(get_session)) -> dict:
    d = _draft(session, draft_id)
    if running(d):
        raise HTTPException(409, "It's still being written: stop it first.")
    gone = drafts.images_in(d.parts)
    session.delete(d)
    session.commit()
    drafts.forget(session, gone)
    return {"ok": True}


class ReviseIn(BaseModel):
    parts: list[PartIn]
    instruction: str
    book_id: int | None = None  # whose pages the draft was written from


@router.post("/revise")
def revise(body: ReviseIn) -> StreamingResponse:
    instruction = body.instruction.strip()
    if not instruction:
        raise HTTPException(400, "Say what to change.")
    if len(instruction) > MAX_INSTRUCTION:
        raise HTTPException(400, f"Keep it under {MAX_INSTRUCTION} characters.")
    parts = _parts(body.parts)
    if not any(p["markdown"].strip() for p in parts):
        raise HTTPException(400, "There's nothing to change yet.")
    path = None
    if body.book_id is not None:
        with Session(engine) as s:
            book = s.get(Book, body.book_id)
            path = book_path(book) if book else None

    def run() -> Iterator[str]:
        try:
            for event in drafts.revise(parts, instruction, path):
                yield sse({"done": True, **event} if "parts" in event else event)
        except gem.GeminiError as exc:
            yield sse({"error": str(exc), "kind": exc.kind})
        except drafts.LostParts:
            yield sse({"error": "The change came back with its chapters mixed up, so nothing was changed. Try again.", "kind": "parts"})

    return StreamingResponse(run(), media_type="text/event-stream", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})
