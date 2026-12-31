"""Highlights: passages the student marked (or boxes around pictures), with an optional note.

The same on a book's pages and on a note read as pages (routers/note_pages.py): see `Doc`."""
from __future__ import annotations

import json
import re
import uuid
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlmodel import Session, select

from ..config import IMAGES_DIR
from ..db import get_session
from ..models import Highlight, NoteHighlight
from ..services import pdf_service
from .books import book_path, get_book

router = APIRouter(prefix="/api/books/{book_id}/highlights", tags=["highlights"])

COLORS = ("yellow", "green", "blue", "pink")
MAX_RECTS = 300
TOUCH = 0.006  # of the page's width: boxes this close on a line meet


@dataclass
class Doc:
    """What highlights are drawn on: a book, or a note laid out as pages."""

    model: type[Highlight] | type[NoteHighlight]
    owner: str  # the column naming it: "book_id" or "note_id"
    owner_id: int
    path: Path
    page_count: int
    extra: dict[str, Any] = field(default_factory=dict)  # set on new highlights (a note's: the layout's version)

    def rows(self):
        return select(self.model).where(getattr(self.model, self.owner) == self.owner_id)


def book_doc(book_id: int, session: Session) -> Doc:
    book = get_book(book_id, session)
    return Doc(Highlight, "book_id", book_id, book_path(book), book.page_count)


def _out(h: Highlight | NoteHighlight) -> dict:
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


def _get(session: Session, doc: Doc, hid: int):
    h = session.get(doc.model, hid)
    if not h or getattr(h, doc.owner) != doc.owner_id:
        raise HTTPException(404, "Highlight not found")
    return h


def list_for(session: Session, doc: Doc) -> list[dict]:
    return [_out(h) for h in session.exec(doc.rows().order_by(doc.model.page, doc.model.id))]


@router.get("")
def list_highlights(book_id: int, session: Session = Depends(get_session)) -> list[dict]:
    return list_for(session, book_doc(book_id, session))


class HighlightIn(BaseModel):
    page: int
    text: str = ""
    color: str = "yellow"
    rects: list[list[float]]
    note: str = ""
    kind: str = "text"  # or "area": one box around a picture
    image: str = ""  # an area's picture as the snip tool captured it (/api/images/…); made here if missing


_SNIP_URL = re.compile(r"/api/images/(snip-[0-9a-f]{12}\.png)")


def _area_picture(path: Path, page: int, box: list[float], given: str) -> str:
    m = _SNIP_URL.fullmatch(given)
    if m and (IMAGES_DIR / m.group(1)).is_file():
        return given
    try:
        png = pdf_service.render_clip_png(path, page, *box)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    name = f"highlight-{uuid.uuid4().hex[:12]}.png"
    (IMAGES_DIR / name).write_bytes(png)
    return f"/api/images/{name}"


def _same_line(a: list[float], b: list[float]) -> bool:
    """Two boxes on one line of text: their middles within half a line of each other."""
    height = min(a[3] - a[1], b[3] - b[1])
    return abs((a[1] + a[3]) / 2 - (b[1] + b[3]) / 2) < 0.5 * height


def _touch(a: list[float], b: list[float]) -> bool:
    """Boxes on one line that overlap or meet (a highlight carried on from where another ends)."""
    return _same_line(a, b) and a[0] <= b[2] + TOUCH and b[0] <= a[2] + TOUCH


def overlaps(a: list[list[float]], b: list[list[float]]) -> bool:
    return any(_touch(x, y) for x in a for y in b)


def join_rects(rects: list[list[float]]) -> list[list[float]]:
    """Boxes that touch on a line become one box; lines in reading order."""
    out: list[list[float]] = []
    for r in sorted(rects, key=lambda r: ((r[1] + r[3]) / 2, r[0])):
        for o in out:
            if _touch(o, r):
                o[:] = [min(o[0], r[0]), min(o[1], r[1]), max(o[2], r[2]), max(o[3], r[3])]
                break
        else:
            out.append(list(r))
    return sorted(out, key=lambda r: ((r[1] + r[3]) / 2, r[0]))


def _merge(session: Session, doc: Doc, page: int, rects: list[list[float]], text: str, color: str, note: str) -> tuple[Any, list[int]] | None:
    """A text highlight over (or carrying on from) highlights already on the page becomes one highlight with
    them: their boxes joined, the words under them, the new colour, their notes kept. None if it touches none."""
    old = [h for h in session.exec(doc.rows().where(doc.model.page == page, doc.model.kind == "text"))
           if overlaps(rects, json.loads(h.rects or "[]"))]
    if not old:
        return None
    old.sort(key=lambda h: h.id or 0)
    keep, gone = old[0], old[1:]
    joined = join_rects([r for h in old for r in json.loads(h.rects or "[]")] + rects)
    try:
        words = pdf_service.rects_text(doc.path, page, joined)
    except ValueError:
        words = ""
    notes = list(dict.fromkeys(n for n in [*(h.note.strip() for h in old), note] if n))
    keep.rects = json.dumps([[round(v, 5) for v in r] for r in joined])
    keep.text = (words or max([text, *(h.text for h in old)], key=len))[:5000]
    keep.color = color
    keep.note = " · ".join(notes)[:2000]
    session.add(keep)
    for h in gone:
        session.delete(h)
    session.commit()
    session.refresh(keep)
    return keep, [h.id for h in gone if h.id is not None]


def add(session: Session, doc: Doc, body: HighlightIn) -> dict:
    """A new highlight. One over highlights already there joins them instead: the reply is that highlight,
    with `merged` listing the ids of the ones it took in (removed)."""
    if not 1 <= body.page <= doc.page_count:
        raise HTTPException(400, "That page isn't in this book." if doc.owner == "book_id" else "That page isn't in this note.")
    rects = _clean_rects(body.rects)
    color = body.color if body.color in COLORS else "yellow"
    if body.kind != "area":
        merged = _merge(session, doc, body.page, json.loads(rects), body.text.strip(), color, body.note.strip())
        if merged:
            return {**_out(merged[0]), "merged": merged[1]}
    text, image, kind = body.text.strip(), "", "text"
    if body.kind == "area":
        kind = "area"
        box = json.loads(rects)[0]
        rects = json.dumps([box])
        image = _area_picture(doc.path, body.page, box, body.image)
        text = pdf_service.clip_text(doc.path, body.page, *box)  # the picture's labels, if any
    h = doc.model(
        **{doc.owner: doc.owner_id},
        **doc.extra,
        page=body.page,
        text=text[:5000],
        color=color,
        rects=rects,
        note=body.note.strip()[:2000],
        kind=kind,
        image=image,
    )
    session.add(h)
    session.commit()
    session.refresh(h)
    return {**_out(h), "merged": []}


@router.post("")
def add_highlight(book_id: int, body: HighlightIn, session: Session = Depends(get_session)) -> dict:
    return add(session, book_doc(book_id, session), body)


class HighlightPatch(BaseModel):
    color: str | None = None
    note: str | None = Field(default=None, max_length=2000)


def patch(session: Session, doc: Doc, hid: int, body: HighlightPatch) -> dict:
    h = _get(session, doc, hid)
    if body.color in COLORS:
        h.color = body.color
    if body.note is not None:
        h.note = body.note.strip()
    session.add(h)
    session.commit()
    session.refresh(h)
    return _out(h)


def remove(session: Session, doc: Doc, hid: int) -> dict:
    session.delete(_get(session, doc, hid))
    session.commit()
    return {"ok": True}


@router.patch("/{hid}")
def update_highlight(book_id: int, hid: int, body: HighlightPatch, session: Session = Depends(get_session)) -> dict:
    return patch(session, _owned_by_book(book_id), hid, body)


@router.delete("/{hid}")
def delete_highlight(book_id: int, hid: int, session: Session = Depends(get_session)) -> dict:
    return remove(session, _owned_by_book(book_id), hid)


def _owned_by_book(book_id: int) -> Doc:
    """Enough of a book to change or remove its highlights (the PDF isn't needed for that)."""
    return Doc(Highlight, "book_id", book_id, Path(), 0)
