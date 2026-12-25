"""Highlights: passages the student marked (or boxes around pictures), with an optional note."""
from __future__ import annotations

import json
import re
import uuid

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlmodel import Session, select

from ..config import IMAGES_DIR
from ..db import get_session
from ..models import Highlight
from ..services import pdf_service
from .books import book_path, get_book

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
    text: str = ""
    color: str = "yellow"
    rects: list[list[float]]
    note: str = ""
    kind: str = "text"  # or "area": one box around a picture
    image: str = ""  # an area's picture as the snip tool captured it (/api/images/…); made here if missing


_SNIP_URL = re.compile(r"/api/images/(snip-[0-9a-f]{12}\.png)")


def _area_picture(book, page: int, box: list[float], given: str) -> str:
    m = _SNIP_URL.fullmatch(given)
    if m and (IMAGES_DIR / m.group(1)).is_file():
        return given
    try:
        png = pdf_service.render_clip_png(book_path(book), page, *box)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    name = f"highlight-{uuid.uuid4().hex[:12]}.png"
    (IMAGES_DIR / name).write_bytes(png)
    return f"/api/images/{name}"


@router.post("")
def add_highlight(book_id: int, body: HighlightIn, session: Session = Depends(get_session)) -> dict:
    book = get_book(book_id, session)
    if not 1 <= body.page <= book.page_count:
        raise HTTPException(400, "That page isn't in this book.")
    rects = _clean_rects(body.rects)
    text, image, kind = body.text.strip(), "", "text"
    if body.kind == "area":
        kind = "area"
        box = json.loads(rects)[0]
        rects = json.dumps([box])
        image = _area_picture(book, body.page, box, body.image)
        text = pdf_service.clip_text(book_path(book), body.page, *box)  # the picture's labels, if any
    h = Highlight(
        book_id=book_id,
        page=body.page,
        text=text[:5000],
        color=body.color if body.color in COLORS else "yellow",
        rects=rects,
        note=body.note.strip()[:2000],
        kind=kind,
        image=image,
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
