"""A note read like a book: laid out as pages (as its PDF export is), with contents, search and highlights.

The page lays the note out from the editor's document (POST /render) each time it's opened; the same document
gives the same pages, kept in data/renders until the note changes. Highlights are kept against a layout: when the
note changes they're found again in the new pages, and go if their words went.
"""
from __future__ import annotations

import hashlib
import json
import re
import uuid
from pathlib import Path

import pymupdf
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlmodel import Session, select

from ..config import IMAGES_DIR, RENDERS_DIR
from ..db import get_session
from ..models import NoteHighlight
from ..services import exporter, pdf_service, transport
from . import highlights as marks
from .books import SnipIn
from .notebooks import _get, _title

router = APIRouter(prefix="/api/notebooks/{note_id}", tags=["note pages"])

LAYOUT = "1"  # bump when the PDF layout changes, so notes are laid out again
SNIPPET_WORDS = 14
MAX_RESULTS = 50


def _renders(note_id: int) -> list[Path]:
    return sorted(RENDERS_DIR.glob(f"note-{note_id}-*.pdf"), key=lambda p: p.stat().st_mtime)


def current_pages(note_id: int) -> Path | None:
    """The note's pages as last laid out, if it has been."""
    found = _renders(note_id)
    return found[-1] if found else None


def drop_renders(note_id: int) -> None:
    for path in _renders(note_id):
        try:
            path.unlink(missing_ok=True)
        except OSError:
            pass  # open in the reader still; replaced next time


def _pages(note_id: int) -> Path:
    path = current_pages(note_id)
    if path is None:
        raise HTTPException(404, "Open the note again to lay it out.")
    return path


def _page_count(path: Path) -> int:
    with pymupdf.open(path) as doc:
        return doc.page_count


# --------------------------------------------------------------------------- laying it out
class RenderIn(BaseModel):
    doc: dict  # the note as the editor reads it (TipTap JSON): Markdown alone can't carry pictures' sizes


@router.post("/render")
def render(note_id: int, body: RenderIn, session: Session = Depends(get_session)) -> dict:
    """Lay the note out as pages (if it changed since) and say what's in them: page count and contents."""
    nb = _get(session, note_id)
    title = _title(nb)
    version = hashlib.sha1(json.dumps([LAYOUT, title, body.doc], sort_keys=True).encode("utf-8")).hexdigest()[:12]
    path = RENDERS_DIR / f"note-{note_id}-{version}.pdf"
    if not path.is_file():
        tmp = path.with_suffix(f".{uuid.uuid4().hex[:6]}.tmp")
        tmp.write_bytes(exporter.to_pdf(body.doc, title))
        tmp.replace(path)
    path.touch()  # the newest is the one read
    for old in _renders(note_id):
        if old != path:
            try:
                old.unlink(missing_ok=True)
            except OSError:
                pass
    with pymupdf.open(path) as doc:
        count = doc.page_count
        toc = doc.get_toc(simple=True)
        _relocate(session, note_id, version, doc)
    contents = [
        {"id": i, "book_id": nb.book_id or 0, "title": c.title, "level": c.level, "start_page": c.start_page, "end_page": c.end_page, "manual": False}
        for i, c in enumerate(pdf_service.chapters_from_toc(toc, count), 1)
    ]
    return {"id": note_id, "title": title, "book_id": nb.book_id, "version": version, "page_count": count, "contents": contents}


def _norm(word: str) -> str:
    return re.sub(r"\W+", "", word.lower())


def find_words(doc: pymupdf.Document, text: str, near: int) -> tuple[int, list[list[float]]] | None:
    """Where these words are in the pages, looking out from page `near`: the page, and boxes over them."""
    want = [w for w in (_norm(w) for w in text.split()) if w]
    if not want:
        return None
    for p in sorted(range(1, doc.page_count + 1), key=lambda n: (abs(n - near), n)):
        pg = doc[p - 1]
        words = [w for w in pg.get_text("words") if _norm(w[4])]
        seq = [_norm(w[4]) for w in words]
        for start in range(len(seq) - len(want) + 1):
            if seq[start : start + len(want)] == want:
                W, H = pg.rect.width, pg.rect.height
                boxes = [[w[0] / W, w[1] / H, w[2] / W, w[3] / H] for w in words[start : start + len(want)]]
                return p, [[round(v, 5) for v in r] for r in marks.join_rects(boxes)]
    return None


def _relocate(session: Session, note_id: int, version: str, doc: pymupdf.Document) -> None:
    """The note changed: find each highlight again in the new pages, or let it go if its words went."""
    old = session.exec(select(NoteHighlight).where(NoteHighlight.note_id == note_id, NoteHighlight.version != version)).all()
    for h in old:
        found = find_words(doc, h.text, h.page) if h.kind == "text" else None
        if found:
            h.page, h.rects, h.version = found[0], json.dumps(found[1]), version
            session.add(h)
        else:
            session.delete(h)  # a box around a picture can't be found again once the pages move
    if old:
        session.commit()


# --------------------------------------------------------------------------- reading it
@router.get("/pdf")
def note_pdf(note_id: int):
    """The pages, disguised like a book's (see services/transport.py)."""
    return transport.file_response(_pages(note_id))


@router.get("/pages/{page}/text")
def note_page_text(note_id: int, page: int) -> dict:
    path = _pages(note_id)
    if page < 1 or page > _page_count(path):
        raise HTTPException(404, "There is no such page.")
    return {"page": page, "text": pdf_service.page_text(path, page)}


@router.get("/pages/{page}/pictures")
def note_page_pictures(note_id: int, page: int) -> list[list[float]]:
    try:
        return pdf_service.pictures(_pages(note_id), page)
    except ValueError as exc:
        raise HTTPException(404, str(exc)) from exc


@router.post("/snip")
def note_snip(note_id: int, body: SnipIn) -> dict:
    try:
        png = pdf_service.render_clip_png(_pages(note_id), body.page, body.x0, body.y0, body.x1, body.y1)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    name = f"snip-{uuid.uuid4().hex[:12]}.png"
    (IMAGES_DIR / name).write_bytes(png)
    return {"name": name, "url": f"/api/images/{name}", "page": body.page}


def _snippet(text: str, words: list[str]) -> str:
    tokens = text.split()
    first = next((i for i, t in enumerate(tokens) if any(w in t.lower() for w in words)), 0)
    start = max(0, first - SNIPPET_WORDS // 3)
    part = " ".join(tokens[start : start + SNIPPET_WORDS])
    marked = re.sub("|".join(re.escape(w) for w in sorted(words, key=len, reverse=True)), lambda m: f"[[{m.group(0)}]]", part, flags=re.I)
    return ("…" if start else "") + marked + ("…" if start + SNIPPET_WORDS < len(tokens) else "")


@router.get("/search")
def note_search(note_id: int, q: str = "") -> dict:
    """Pages with all these words, marked [[like this]] in the snippets (as a book's search gives them)."""
    path = _pages(note_id)
    words = [w for w in re.findall(r"\w+", q.lower())]
    results = []
    with pymupdf.open(path) as doc:
        count = doc.page_count
        if words:
            for p in range(1, count + 1):
                text = pdf_service.clean(doc[p - 1].get_text("text"))
                if all(w in text.lower() for w in words):
                    results.append({"page": p, "snippet": _snippet(text, words)})
                    if len(results) == MAX_RESULTS:
                        break
    return {"results": results, "searchable_pages": count}


# --------------------------------------------------------------------------- highlights
def _doc(note_id: int, session: Session) -> marks.Doc:
    _get(session, note_id)
    path = _pages(note_id)
    version = path.stem.rsplit("-", 1)[-1]
    return marks.Doc(NoteHighlight, "note_id", note_id, path, _page_count(path), {"version": version})


@router.get("/highlights")
def note_highlights(note_id: int, session: Session = Depends(get_session)) -> list[dict]:
    _get(session, note_id)
    return marks.list_for(session, marks.Doc(NoteHighlight, "note_id", note_id, Path(), 0))


@router.post("/highlights")
def add_note_highlight(note_id: int, body: marks.HighlightIn, session: Session = Depends(get_session)) -> dict:
    return marks.add(session, _doc(note_id, session), body)


@router.patch("/highlights/{hid}")
def update_note_highlight(note_id: int, hid: int, body: marks.HighlightPatch, session: Session = Depends(get_session)) -> dict:
    return marks.patch(session, marks.Doc(NoteHighlight, "note_id", note_id, Path(), 0), hid, body)


@router.delete("/highlights/{hid}")
def delete_note_highlight(note_id: int, hid: int, session: Session = Depends(get_session)) -> dict:
    return marks.remove(session, marks.Doc(NoteHighlight, "note_id", note_id, Path(), 0), hid)
