"""Highlights: passages the student marked, with an optional note."""
from __future__ import annotations

import json

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlmodel import Session, select

from ..db import get_session
from ..models import Highlight
from .books import get_book

router = APIRouter(prefix="/api/books/{book_id}/highlights", tags=["highlights"])

COLORS = ("yellow", "green", "blue", "pink")
MAX_RECTS = 300


def _out(h: Highlight) -> dict:
    return {**h.model_dump(exclude={"rects"}), "rects": json.loads(h.rects or "[]")}


def _clean_rects(rects: list[list[float]]) -> str:
    out = []
    for r in rects[:MAX_RECTS]:
        if len(r) != 4:
            continue
        x0, y0, x1, y1 = (min(1.0, max(0.0, float(v))) for v in r)
        if x1 > x0 and y1 > y0:
            out.append([round(x0, 5), round(y0, 5), round(x1, 5), round(y1, 5)])
    if not out:
        raise HTTPException(400, "Select some text on the page to highlight it.")
    return json.dumps(out)


def _get(session: Session, book_id: int, hid: int) -> Highlight:
    h = session.get(Highlight, hid)
    if not h or h.book_id != book_id:
        raise HTTPException(404, "Highlight not found")
    return h


@router.get("")
def list_highlights(book_id: int, session: Session = Depends(get_session)) -> list[dict]:
    get_book(book_id, session)
    rows = session.exec(select(Highlight).where(Highlight.book_id == book_id).order_by(Highlight.page, Highlight.id))
    return [_out(h) for h in rows]


class HighlightIn(BaseModel):
    page: int
    text: str
    color: str = "yellow"
    rects: list[list[float]]
    note: str = ""


@router.post("")
def add_highlight(book_id: int, body: HighlightIn, session: Session = Depends(get_session)) -> dict:
    book = get_book(book_id, session)
    if not 1 <= body.page <= book.page_count:
        raise HTTPException(400, "That page isn't in this book.")
    h = Highlight(
        book_id=book_id,
        page=body.page,
        text=body.text.strip()[:5000],
        color=body.color if body.color in COLORS else "yellow",
        rects=_clean_rects(body.rects),
        note=body.note.strip()[:2000],
    )
    session.add(h)
    session.commit()
    session.refresh(h)
    return _out(h)


class HighlightPatch(BaseModel):
    color: str | None = None
    note: str | None = Field(default=None, max_length=2000)


@router.patch("/{hid}")
def update_highlight(book_id: int, hid: int, body: HighlightPatch, session: Session = Depends(get_session)) -> dict:
    h = _get(session, book_id, hid)
    if body.color in COLORS:
        h.color = body.color
    if body.note is not None:
        h.note = body.note.strip()
    session.add(h)
    session.commit()
    session.refresh(h)
    return _out(h)


@router.delete("/{hid}")
def delete_highlight(book_id: int, hid: int, session: Session = Depends(get_session)) -> dict:
    session.delete(_get(session, book_id, hid))
    session.commit()
    return {"ok": True}
