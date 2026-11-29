"""Search every book in the library, or every book in one folder (offline, with SQLite FTS5)."""
from __future__ import annotations

from fastapi import APIRouter, Depends
from sqlmodel import Session, select

from ..db import engine, get_session
from ..models import Book
from ..services import search_service
from .books import book_path
from .folders import folder_books, get_folder

router = APIRouter(tags=["search"])

HITS_PER_BOOK = 6  # shown per book; the rest are counted


def searchable(books: list[Book]) -> list[Book]:
    """The books with a text layer, indexing any that haven't been yet."""
    out = []
    for b in books:
        try:
            if search_service.ensure_indexed(engine, b.id, book_path(b)):
                out.append(b)
        except Exception:  # noqa: BLE001 - a missing or broken file just isn't searched
            pass
    return out


def scope_books(session: Session, folder_id: int | None) -> list[Book]:
    if folder_id is not None:
        get_folder(folder_id, session)
        return folder_books(session, folder_id)
    return list(session.exec(select(Book).order_by(Book.opened_at.desc())).all())


@router.get("/api/search")
def search_library(q: str = "", folder_id: int | None = None, session: Session = Depends(get_session)) -> dict:
    """Matches grouped by book (the book with the best match first), and the single best page for a question.

    Snippets mark matches [[like this]].
    """
    books = scope_books(session, folder_id)
    found = searchable(books)
    result = {"books": [], "searched": len(found), "scanned": len(books) - len(found), "best": None}
    if not q.strip() or not found:
        return result

    titles = {b.id: b.title for b in found}
    grouped: dict[int, list[dict]] = {}
    for hit in search_service.search_books(engine, list(titles), q):
        grouped.setdefault(hit["book_id"], []).append(hit)
    result["books"] = [
        {
            "id": bid,
            "title": titles[bid],
            "total": len(hits),
            "hits": sorted(({"page": h["page"], "snippet": h["snippet"]} for h in hits[:HITS_PER_BOOK]), key=lambda h: h["page"]),
        }
        for bid, hits in grouped.items()  # dicts keep insertion order: best-ranked book first
    ]
    best = search_service.best_pages_across(engine, list(titles), q, k=1)
    if best:
        result["best"] = {"book_id": best[0][0], "page": best[0][1]}
    return result
