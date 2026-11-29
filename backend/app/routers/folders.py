"""Folders: groups of related books with their combined progress and one set of shared notes."""
from __future__ import annotations

import json

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlmodel import Session, delete, select

from ..db import get_session
from ..models import Book, Folder, Notebook
from .notebooks import EMPTY_DOC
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
    """The books stay in the library; only the folder and its shared notes go."""
    folder = get_folder(folder_id, session)
    for book in folder_books(session, folder_id):
        book.folder_id = None
        session.add(book)
    session.exec(delete(Notebook).where(Notebook.folder_id == folder_id))  # type: ignore[arg-type]
    session.delete(folder)
    session.commit()
    return {"ok": True}


@router.get("/{folder_id}/notebook")
def folder_notebook(folder_id: int, session: Session = Depends(get_session)) -> Notebook:
    """The notes shared by every book in the folder (made on first use)."""
    folder = get_folder(folder_id, session)
    nb = session.exec(select(Notebook).where(Notebook.folder_id == folder_id).order_by(Notebook.id)).first()
    if not nb:
        nb = Notebook(folder_id=folder_id, title=f"{folder.name} notes", content=json.dumps(EMPTY_DOC))
        session.add(nb)
        session.commit()
        session.refresh(nb)
    return nb
