from __future__ import annotations

import uuid
from pathlib import Path

from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse
from starlette.concurrency import run_in_threadpool
from pydantic import BaseModel
from sqlmodel import Session, delete, select

from ..config import BOOKS_DIR, COVERS_DIR, IMAGES_DIR
from ..db import engine, get_session
from ..models import Book, Card, Chapter, ChatMessage, Draft, Folder, Formula, FormulaScan, Highlight, HighlightRecap, Notebook, PlanGoal, PlanSession, ProcessScan, QuizAttempt, QuizQuestion, ReadingDay, ReviewLog, Summary, now
from ..services import book_figures, book_tables, pdf_service, plan, search_service, slides, transport

router = APIRouter(prefix="/api/books", tags=["books"])


def get_book(book_id: int, session: Session) -> Book:
    book = session.get(Book, book_id)
    if not book:
        raise HTTPException(404, "Book not found")
    return book


def book_path(book: Book) -> Path:
    return BOOKS_DIR / book.filename


@router.get("")
def list_books(session: Session = Depends(get_session)) -> list[Book]:
    return list(session.exec(select(Book).order_by(Book.opened_at.desc())))


@router.post("")
async def upload_book(file: UploadFile = File(...), folder_id: int | None = Form(None), session: Session = Depends(get_session)) -> Book:
    """A PDF, or slides (PowerPoint and the like), which are kept as a PDF made from them."""
    name = file.filename or "book.pdf"
    is_slides = slides.is_slides(name)
    if not (name.lower().endswith(".pdf") or is_slides):
        raise HTTPException(400, "Please add a PDF or PowerPoint slides.")
    if folder_id is not None and not session.get(Folder, folder_id):
        raise HTTPException(404, "Folder not found")
    stored = f"{uuid.uuid4().hex}.pdf"
    dest = BOOKS_DIR / stored
    received = dest.with_suffix(Path(name).suffix.lower()) if is_slides else dest
    with received.open("wb") as out:
        while chunk := await file.read(1024 * 1024):
            out.write(chunk)
    if is_slides:
        try:  # PowerPoint can take a few seconds to start: off the event loop
            await run_in_threadpool(_slides_to_pdf, received, dest)
        except Exception as exc:  # noqa: BLE001
            dest.unlink(missing_ok=True)
            msg = str(exc) if isinstance(exc, slides.SlidesError) else "Those slides could not be opened."
            raise HTTPException(400, msg) from exc
        finally:
            received.unlink(missing_ok=True)
    try:
        meta = pdf_service.read_meta(dest, name)
    except Exception as exc:  # noqa: BLE001
        dest.unlink(missing_ok=True)
        msg = str(exc) if isinstance(exc, ValueError) else "Those slides could not be opened." if is_slides else "That file could not be opened as a PDF."
        raise HTTPException(400, msg) from exc

    book = Book(title=meta.title, filename=stored, original_name=name, page_count=meta.page_count, has_text=meta.has_text, folder_id=folder_id)
    session.add(book)
    session.commit()
    session.refresh(book)
    for i, ch in enumerate(meta.chapters):
        session.add(Chapter(book_id=book.id, title=ch.title, level=ch.level, start_page=ch.start_page, end_page=ch.end_page, order=i))
    session.commit()
    session.refresh(book)
    try:
        search_service.index_book(engine, book.id, dest)
    except Exception:  # noqa: BLE001 - search is built again on first use
        pass
    return book


def _slides_to_pdf(src: Path, dest: Path) -> None:
    slides.to_pdf(src, dest)
    slides.contents(src, dest)


@router.get("/{book_id}")
def read_book(book_id: int, session: Session = Depends(get_session)) -> Book:
    book = get_book(book_id, session)
    book.opened_at = now()
    session.add(book)
    session.commit()
    session.refresh(book)
    return book


class BookPatch(BaseModel):
    last_page: int | None = None
    title: str | None = None
    folder_id: int | None = None  # send null to take the book out of its folder


@router.patch("/{book_id}")
def update_book(book_id: int, patch: BookPatch, session: Session = Depends(get_session)) -> Book:
    book = get_book(book_id, session)
    if patch.last_page is not None:
        plan.mark_day(session, book, plan.today().isoformat())  # before it moves
        book.last_page = max(1, min(book.page_count, patch.last_page))
    if patch.title:
        book.title = patch.title.strip()[:200]
    if "folder_id" in patch.model_fields_set:
        if patch.folder_id is not None and not session.get(Folder, patch.folder_id):
            raise HTTPException(404, "Folder not found")
        book.folder_id = patch.folder_id
    session.add(book)
    session.commit()
    session.refresh(book)
    return book


@router.delete("/{book_id}")
def delete_book(book_id: int, session: Session = Depends(get_session)) -> dict:
    book = get_book(book_id, session)
    for model in (Chapter, ChatMessage, Highlight, HighlightRecap, Summary, Card, QuizQuestion, QuizAttempt, ReviewLog, ReadingDay, Formula, FormulaScan, PlanSession, PlanGoal, ProcessScan, Draft):
        session.exec(delete(model).where(model.book_id == book_id))  # type: ignore[attr-defined]
    # Notes outlive the PDF: they stay in Notes, in the book's folder if it had one.
    for nb in session.exec(select(Notebook).where(Notebook.book_id == book_id)).all():
        nb.book_id, nb.folder_id = None, book.folder_id
        nb.title = nb.title or f"Notes on {book.title}"
        session.add(nb)
    session.delete(book)
    session.commit()
    search_service.drop_book(engine, book_id)
    try:
        cover_path(book).unlink(missing_ok=True)
        book_path(book).unlink(missing_ok=True)
    except OSError:
        pass  # file still open somewhere; harmless leftover in data/books
    return {"ok": True}


@router.get("/{book_id}/file")
def book_file(book_id: int, session: Session = Depends(get_session)) -> FileResponse:
    """The original PDF (to open or save it). The reader uses /data instead."""
    book = get_book(book_id, session)
    return FileResponse(book_path(book), media_type="application/pdf")


@router.get("/{book_id}/data")
def book_data(book_id: int, session: Session = Depends(get_session)):
    """The PDF for the reader, disguised so Edge or a download manager can't take it for a download
    (see services/transport.py)."""
    book = get_book(book_id, session)
    return transport.file_response(book_path(book))


COVER_WIDTH = 360  # px; covers show at about 180 px, so this stays sharp on high-DPI screens


def cover_path(book: Book) -> Path:
    return COVERS_DIR / f"{book.id}-{Path(book.filename).stem}.png"


@router.get("/{book_id}/cover")
def book_cover(book_id: int, session: Session = Depends(get_session)) -> FileResponse:
    """A thumbnail of the first page, made once and kept."""
    book = get_book(book_id, session)
    path = cover_path(book)
    if not path.exists():
        try:
            path.write_bytes(pdf_service.render_page_width_png(book_path(book), 1, COVER_WIDTH))
        except Exception as exc:  # noqa: BLE001
            raise HTTPException(404, "No cover for this book.") from exc
    return FileResponse(path, media_type="image/png", headers={"Cache-Control": "max-age=604800"})


@router.get("/{book_id}/pages/{page}/text")
def page_text(book_id: int, page: int, session: Session = Depends(get_session)) -> dict:
    """The text of one page (for reading aloud)."""
    book = get_book(book_id, session)
    if page < 1 or page > book.page_count:
        raise HTTPException(404, "There is no such page.")
    return {"page": page, "text": pdf_service.page_text(book_path(book), page)}


@router.get("/{book_id}/pages/{page}/pictures")
def page_pictures(book_id: int, page: int, session: Session = Depends(get_session)) -> list[list[float]]:
    """Where the pictures are on a page (as fractions of it), so clicking one can select it whole."""
    book = get_book(book_id, session)
    try:
        return pdf_service.pictures(book_path(book), page)
    except ValueError as exc:
        raise HTTPException(404, str(exc)) from exc


@router.get("/{book_id}/pages/{page}/figures")
def page_figures(book_id: int, page: int, session: Session = Depends(get_session)) -> list[dict]:
    """The pictures, diagrams and charts printed on a page, with their captions, for the reader to mark. A table
    drawn as a picture is marked as a table instead (below)."""
    book = get_book(book_id, session)
    if page < 1 or page > book.page_count:
        raise HTTPException(404, "There is no such page.")
    tables = book_tables.find(book_path(book), page)
    return [f for f in book_figures.find(book_path(book), page) if not book_tables.covered(f["box"], tables)]


@router.get("/{book_id}/pages/{page}/tables")
def page_tables(book_id: int, page: int, session: Session = Depends(get_session)) -> list[dict]:
    """The tables printed on a page, with their captions and cells, for the reader to mark: highlighted, asked
    about, or put in notes as a table to edit."""
    book = get_book(book_id, session)
    if page < 1 or page > book.page_count:
        raise HTTPException(404, "There is no such page.")
    return book_tables.find(book_path(book), page)


@router.get("/{book_id}/search")
def search_book(book_id: int, q: str = "", session: Session = Depends(get_session)) -> dict:
    """Find words anywhere in the book. Matches are marked [[like this]] in the snippets."""
    book = get_book(book_id, session)
    pages = search_service.ensure_indexed(engine, book_id, book_path(book))
    return {"results": search_service.search(engine, book_id, q) if q.strip() else [], "searchable_pages": pages}


@router.get("/{book_id}/chapters")
def list_chapters(book_id: int, session: Session = Depends(get_session)) -> list[dict]:
    get_book(book_id, session)
    chapters = session.exec(select(Chapter).where(Chapter.book_id == book_id).order_by(Chapter.manual, Chapter.order, Chapter.id)).all()
    summarized = {s.chapter_id for s in session.exec(select(Summary).where(Summary.book_id == book_id)).all()}
    return [{**c.model_dump(), "has_summary": c.id in summarized} for c in chapters]


class ChapterIn(BaseModel):
    title: str
    start_page: int
    end_page: int


@router.post("/{book_id}/chapters")
def add_chapter(book_id: int, body: ChapterIn, session: Session = Depends(get_session)) -> Chapter:
    book = get_book(book_id, session)
    start, end = sorted((body.start_page, body.end_page))
    start, end = max(1, start), min(book.page_count, end)
    ch = Chapter(book_id=book_id, title=body.title.strip() or f"Pages {start}-{end}", level=1, start_page=start, end_page=end, manual=True, order=10_000)
    session.add(ch)
    session.commit()
    session.refresh(ch)
    return ch


@router.delete("/{book_id}/chapters/{chapter_id}")
def delete_chapter(book_id: int, chapter_id: int, session: Session = Depends(get_session)) -> dict:
    ch = session.get(Chapter, chapter_id)
    if not ch or ch.book_id != book_id or not ch.manual:
        raise HTTPException(404, "Only ranges you added yourself can be removed.")
    session.delete(ch)
    session.commit()
    return {"ok": True}


class SnipIn(BaseModel):
    page: int
    x0: float
    y0: float
    x1: float
    y1: float


@router.post("/{book_id}/snip")
def snip(book_id: int, body: SnipIn, session: Session = Depends(get_session)) -> dict:
    """Render a region of a page at high resolution and store it as an image."""
    book = get_book(book_id, session)
    try:
        png = pdf_service.render_clip_png(book_path(book), body.page, body.x0, body.y0, body.x1, body.y1)
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    name = f"snip-{uuid.uuid4().hex[:12]}.png"
    (IMAGES_DIR / name).write_bytes(png)
    return {"name": name, "url": f"/api/images/{name}", "page": body.page}
