"""Folders: groups of related books with their combined progress and one set of shared notes."""
from __future__ import annotations

import json

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlmodel import Session, select

from ..db import get_session
from ..models import Book, Folder, Notebook, ReadingOrder
from ..services import gemini_service as gem
from ..services import reading_order
from .progress import book_stats, totals

router = APIRouter(prefix="/api/folders", tags=["folders"])

MAX_NAME = 80


def get_folder(folder_id: int, session: Session) -> Folder:
    folder = session.get(Folder, folder_id)
    if not folder:
        raise HTTPException(404, "Folder not found")
    return folder


def folder_books(session: Session, folder_id: int) -> list[Book]:
    return list(session.exec(select(Book).where(Book.folder_id == folder_id).order_by(Book.opened_at.desc())).all())


def _clean_name(session: Session, name: str, keep: int | None = None) -> str:
    name = " ".join(name.split())[:MAX_NAME]
    if not name:
        raise HTTPException(400, "Give the folder a name.")
    for f in session.exec(select(Folder)).all():
        if f.id != keep and f.name.casefold() == name.casefold():
            raise HTTPException(400, f"You already have a folder called “{f.name}”.")
    return name


def _out(folder: Folder, books: list[Book], stats: dict[int, dict]) -> dict:
    return {**folder.model_dump(mode="json"), "book_ids": [b.id for b in books], **totals(books, stats)}


@router.get("")
def list_folders(session: Session = Depends(get_session)) -> list[dict]:
    """Every folder with its progress, most recently read first."""
    folders = session.exec(select(Folder)).all()
    books = list(session.exec(select(Book).where(Book.folder_id != None).order_by(Book.opened_at.desc())).all())  # noqa: E711
    stats = book_stats(session, books)
    out = []
    for f in folders:
        mine = [b for b in books if b.folder_id == f.id]
        last = max((b.opened_at for b in mine), default=f.created_at)
        out.append((last, _out(f, mine, stats)))
    return [o for _last, o in sorted(out, key=lambda x: x[0], reverse=True)]


class FolderIn(BaseModel):
    name: str


@router.post("")
def create_folder(body: FolderIn, session: Session = Depends(get_session)) -> dict:
    folder = Folder(name=_clean_name(session, body.name))
    session.add(folder)
    session.commit()
    session.refresh(folder)
    return _out(folder, [], {})


@router.get("/{folder_id}")
def read_folder(folder_id: int, session: Session = Depends(get_session)) -> dict:
    folder = get_folder(folder_id, session)
    books = folder_books(session, folder_id)
    return _out(folder, books, book_stats(session, books))


@router.patch("/{folder_id}")
def rename_folder(folder_id: int, body: FolderIn, session: Session = Depends(get_session)) -> dict:
    folder = get_folder(folder_id, session)
    folder.name = _clean_name(session, body.name, keep=folder_id)
    session.add(folder)
    session.commit()
    return read_folder(folder_id, session)


@router.delete("/{folder_id}")
def delete_folder(folder_id: int, session: Session = Depends(get_session)) -> dict:
    """The books stay in the library, and the folder's own notes stay in Notes (no longer in a folder)."""
    folder = get_folder(folder_id, session)
    for book in folder_books(session, folder_id):
        book.folder_id = None
        session.add(book)
    for nb in session.exec(select(Notebook).where(Notebook.folder_id == folder_id)).all():
        nb.folder_id = None
        nb.title = nb.title or f"{folder.name} notes"
        session.add(nb)
    if order := session.get(ReadingOrder, folder_id):
        session.delete(order)
    session.delete(folder)
    session.commit()
    return {"ok": True}


@router.get("/{folder_id}/order")
def get_order(folder_id: int, session: Session = Depends(get_session)) -> dict:
    """The order to read the folder's books in (null until it has been arranged)."""
    get_folder(folder_id, session)
    return reading_order.state(session.get(ReadingOrder, folder_id), folder_books(session, folder_id))


@router.post("/{folder_id}/order")
def arrange(folder_id: int, session: Session = Depends(get_session)) -> dict:
    """Have the AI put the folder's books in the order to learn them."""
    get_folder(folder_id, session)
    books = folder_books(session, folder_id)
    try:
        row = reading_order.arrange(session, folder_id, books)
    except gem.GeminiError as exc:
        raise HTTPException(503, str(exc)) from exc
    return reading_order.state(row, books)


class OrderIn(BaseModel):
    book_ids: list[int]


@router.put("/{folder_id}/order")
def set_order(folder_id: int, body: OrderIn, session: Session = Depends(get_session)) -> dict:
    """The student's own order (after moving a book)."""
    get_folder(folder_id, session)
    books = folder_books(session, folder_id)
    if sorted(body.book_ids) != sorted(b.id for b in books):
        raise HTTPException(400, "That isn't this folder's books.")
    row = session.get(ReadingOrder, folder_id) or ReadingOrder(folder_id=folder_id)
    row.book_ids, row.manual = json.dumps(body.book_ids), True
    session.add(row)
    session.commit()
    session.refresh(row)
    return reading_order.state(row, books)
