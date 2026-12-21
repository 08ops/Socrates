"""A book's formula sheet: the AI reads the pages with formulas, a batch at a time, and the formulas go into a note.

POST streams Server-Sent Events: {"stage": "looking"} while the pages are checked here, {"plan": …}, then for
each batch {"batch", "of", "from", "to"} and {"found", "added", "provider"}, and at the end {"done": true, …} or
{"error", "kind", …}. Each batch is saved as soon as it is read, so a run cut short by Gemini's quota (or by
Stop) carries on from there next time. A new run takes over from one still going (closed and opened again): the
older one stops before its next batch.
"""
from __future__ import annotations

import json
from collections.abc import Iterator
from pathlib import Path

from fastapi import APIRouter, Depends
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from sqlmodel import Session, delete, select

from ..db import engine, get_session
from ..models import Formula, FormulaScan, now
from ..services import formula_sheet as sheet
from ..services import gemini_service as gem
from ..services import tutor
from .books import book_path, get_book

router = APIRouter(prefix="/api/books", tags=["formulas"])

_running: dict[int, object] = {}  # books whose sheet is being made right now: the run doing it


def sse(payload: dict) -> str:
    return f"data: {json.dumps(payload)}\n\n"


def _state(session: Session, book_id: int) -> dict:
    scan = session.get(FormulaScan, book_id)
    count = len(session.exec(select(Formula.id).where(Formula.book_id == book_id)).all())
    return {"count": count, "note_id": scan.note_id if scan else None, "pages_read": len(sheet.done_pages(scan)) if scan else 0}


@router.get("/{book_id}/formulas")
def formula_state(book_id: int, session: Session = Depends(get_session)) -> dict:
    get_book(book_id, session)
    return {**_state(session, book_id), "running": book_id in _running}


class SheetIn(BaseModel):
    fresh: bool = False  # forget what was found and read the whole book again


@router.post("/{book_id}/formulas")
def make_sheet(book_id: int, body: SheetIn, session: Session = Depends(get_session)) -> StreamingResponse:
    book = get_book(book_id, session)
    return StreamingResponse(
        run_sheet(book_id, book_path(book), book.title, body.fresh),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


def run_sheet(book_id: int, path: Path, title: str, fresh: bool) -> Iterator[str]:
    """The events of one run. Marked as running only once started: a request dropped before then leaves no mark."""
    me = object()
    _running[book_id] = me
    try:
        yield sse({"stage": "looking"})
        pages = sheet.formula_pages(path)
        with Session(engine) as s:
            scan = s.get(FormulaScan, book_id) or FormulaScan(book_id=book_id)
            if fresh:
                s.exec(delete(Formula).where(Formula.book_id == book_id))  # type: ignore[call-overload]
                scan.pages_done = "[]"
            done = sheet.done_pages(scan)
            s.add(scan)
            s.commit()
            todo = [p for p in pages if p not in done]
            groups = sheet.batches(todo)
            yield sse({"plan": {"pages": len(pages), "todo": len(todo), "batches": len(groups), "found": _state(s, book_id)["count"]}})

        left = len(todo)
        for i, group in enumerate(groups, 1):
            if _running.get(book_id) is not me:
                return  # a newer run has taken over
            yield sse({"batch": i, "of": len(groups), "from": group[0], "to": group[-1]})
            texts, pictures = sheet.material(path, group)
            try:
                result, provider, _note = tutor.formula_batch(title, texts, pictures)
            except gem.GeminiError as exc:
                with Session(engine) as s:
                    scan = s.get(FormulaScan, book_id)
                    if scan and _running.get(book_id) is me:
                        sheet.write_note(s, get_book(book_id, s), scan)
                        s.commit()
                    state = _state(s, book_id)
                yield sse({"error": str(exc), "kind": exc.kind, **state, "left": left})
                return
            with Session(engine) as s:
                scan = s.get(FormulaScan, book_id) or FormulaScan(book_id=book_id)
                seen = {sheet.key(f.latex) for f in s.exec(select(Formula).where(Formula.book_id == book_id))}
                added = 0
                for f in result.formulas:
                    k = sheet.key(f.latex)
                    if k in seen:
                        continue
                    seen.add(k)
                    page = f.page if f.page in group else (group[0] if len(group) == 1 else None)
                    s.add(Formula(book_id=book_id, page=page, name=f.name[:200], latex=f.latex[:4000], symbols=f.symbols[:1000]))
                    added += 1
                scan.pages_done = json.dumps(sorted(sheet.done_pages(scan) | set(group)))
                scan.updated_at = now()
                s.add(scan)
                s.flush()
                if _running.get(book_id) is me:  # a newer run writes the note itself
                    sheet.write_note(s, get_book(book_id, s), scan)
                s.commit()
                left -= len(group)
                yield sse({"found": _state(s, book_id)["count"], "added": added, "provider": provider})

        if _running.get(book_id) is not me:
            return
        with Session(engine) as s:
            scan = s.get(FormulaScan, book_id)
            if scan:  # a sheet whose note was deleted gets a new one
                sheet.write_note(s, get_book(book_id, s), scan)
                s.commit()
            yield sse({"done": True, **_state(s, book_id), "left": 0, "pages": len(pages)})
    finally:
        if _running.get(book_id) is me:
            del _running[book_id]
