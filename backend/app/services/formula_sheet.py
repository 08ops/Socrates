"""A book's formula sheet: which pages have formulas, and the note the formulas are written into.

Finding the pages happens on this computer, so only pages with formulas go to the AI:
- text in a maths font (TeX's CMMI/CMSY/CMEX, Cambria Math, STIX, Symbol and the like),
- a relation or a maths operator in the text (=, ≤, ≈, ∑, ∫, √ …),
- a short, wide picture (how Word and many PDFs place a formula), or
- no text at all (a scanned page: only the picture can tell).
"""
from __future__ import annotations

import hashlib
import json
import re
from pathlib import Path

import pymupdf
from sqlmodel import Session, select

from ..models import Book, Chapter, Formula, FormulaScan, Notebook, now
from .pdf_service import MIN_TEXT_CHARS, clean

BATCH_PAGES = 20  # pages per request: about 30k tokens with their pictures
PICTURE_WIDTH = 1000  # pixels; small indices and exponents stay readable
SHEET_TITLE = "Formula sheet"

MATH_FONT = re.compile(r"CMMI|CMSY|CMEX|CMBSY|MSAM|MSBM|Math|STIX|XITS|Asana|Symbol|Euclid|MTExtra|MT Extra|rsfs|eufm|esint", re.I)
MATH_CHARS = set("=≤≥≈≠∝≡⇌⇒⇔≅∑∫∮∏√∂∇∞±∓")


def _formula_picture(page: pymupdf.Page) -> bool:
    """A picture shaped like a formula: a strip much wider than it is tall, not a photo or a diagram."""
    height = page.rect.height or 1
    for info in page.get_image_info():
        x0, y0, x1, y1 = info["bbox"]
        w, h = x1 - x0, y1 - y0
        if h > 0 and h <= 0.12 * height and w >= 2 * h:
            return True
    return False


def has_formulas(page: pymupdf.Page) -> bool:
    text = page.get_text("text")
    if len(text.strip()) < MIN_TEXT_CHARS:
        return True  # scanned
    if any(c in MATH_CHARS for c in text):
        return True
    for block in page.get_text("dict")["blocks"]:
        for line in block.get("lines", []):
            for span in line["spans"]:
                if span["text"].strip() and MATH_FONT.search(span["font"]):
                    return True
    return _formula_picture(page)


def formula_pages(path: Path) -> list[int]:
    """The pages (1-based) that look like they have formulas on them."""
    with pymupdf.open(path) as doc:
        return [i + 1 for i, page in enumerate(doc) if has_formulas(page)]


def page_pictures(path: Path, first: int, last: int, limit: int = 30) -> list[tuple[int, bytes]]:
    """JPEG pictures of the pages in first..last whose text alone would lose something: their formulas, or
    everything (scanned). For questions and answers, where an exponent or a fraction misread changes the answer."""
    out: list[tuple[int, bytes]] = []
    with pymupdf.open(path) as doc:
        for p in range(max(1, first), min(len(doc), last) + 1):
            page = doc[p - 1]
            if len(out) < limit and has_formulas(page):
                zoom = PICTURE_WIDTH / max(page.rect.width, 1)
                out.append((p, page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom)).tobytes("jpg", jpg_quality=80)))
    return out


def material(path: Path, pages: list[int]) -> tuple[list[tuple[int, str]], list[tuple[int, bytes]]]:
    """Each page's text and a JPEG picture of it, for the AI."""
    texts: list[tuple[int, str]] = []
    pictures: list[tuple[int, bytes]] = []
    with pymupdf.open(path) as doc:
        for p in pages:
            page = doc[p - 1]
            zoom = PICTURE_WIDTH / max(page.rect.width, 1)
            texts.append((p, clean(page.get_text("text"))))
            pictures.append((p, page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom)).tobytes("jpg", jpg_quality=80)))
    return texts, pictures


def batches(pages: list[int], size: int | None = None) -> list[list[int]]:
    size = size or BATCH_PAGES
    return [pages[i : i + size] for i in range(0, len(pages), size)]


def key(latex: str) -> str:
    """The same formula written with different spacing or \\left( … \\right) counts once."""
    k = re.sub(r"\\left|\\right|\\[,;:! ]|\\displaystyle|\\limits", "", latex)
    return re.sub(r"\s+", "", k)


# --------------------------------------------------------------------------- the note
def top_chapters(session: Session, book_id: int) -> list[Chapter]:
    chapters = list(session.exec(select(Chapter).where(Chapter.book_id == book_id, Chapter.manual == False)))  # noqa: E712
    if not chapters:
        return []
    top = min(c.level for c in chapters)
    return sorted((c for c in chapters if c.level == top), key=lambda c: c.start_page)


def sheet_markdown(formulas: list[Formula], chapters: list[Chapter]) -> str:
    """The formulas in page order, under the chapter each is in."""

    def chapter_of(f: Formula) -> Chapter | None:
        if f.page is None:
            return None
        return next((c for c in chapters if c.start_page <= f.page <= c.end_page), None)

    ordered = sorted(formulas, key=lambda f: (f.page is None, f.page or 0, f.id or 0))
    out: list[str] = []
    heading: object = False  # nothing written yet
    for f in ordered:
        ch = chapter_of(f) if chapters else None
        if chapters and ch is not heading:
            out.append(f"## {ch.title if ch else 'Other pages'}")
            heading = ch
        name = f.name or "Formula"
        out.append(f"**{name}** · p. {f.page}" if f.page else f"**{name}**")
        out.append(f"$$\n{f.latex}\n$$")
        if f.symbols:
            out.append(f.symbols)
    return "\n\n".join(out) + ("\n" if out else "")


def content_hash(text: str) -> str:
    """Ignores whitespace, so a note the editor re-saved without changing counts as unchanged."""
    return hashlib.sha256(re.sub(r"\s+", "", text).encode()).hexdigest()


def keep_note(session: Session, book_id: int, title: str, content: str, record) -> Notebook:
    """Write `content` into the note `record` (with note_id, note_hash, updated_at) made earlier.

    A note the student has changed (or deleted) since is left alone, and a new one made."""
    note = session.get(Notebook, record.note_id) if record.note_id else None
    if note is None or note.book_id != book_id or content_hash(note.content) != record.note_hash:
        note = Notebook(book_id=book_id, title=title)
    if note.content != content:
        note.content = content
        note.updated_at = now()
    session.add(note)
    session.flush()
    record.note_id, record.note_hash, record.updated_at = note.id, content_hash(content), now()
    session.add(record)
    return note


def write_note(session: Session, book: Book, scan: FormulaScan) -> Notebook | None:
    """Put the sheet in its note."""
    formulas = list(session.exec(select(Formula).where(Formula.book_id == book.id)))
    if not formulas:
        return None
    return keep_note(session, book.id, SHEET_TITLE, sheet_markdown(formulas, top_chapters(session, book.id)), scan)


def done_pages(scan: FormulaScan) -> set[int]:
    try:
        return set(json.loads(scan.pages_done))
    except (ValueError, TypeError):
        return set()
