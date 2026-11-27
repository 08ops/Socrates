from __future__ import annotations

import json
import re
import uuid

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile
from fastapi.responses import Response
from pydantic import BaseModel
from sqlmodel import Session, select

from ..config import IMAGES_DIR
from ..db import get_session
from ..models import Notebook, now
from ..services import exporter
from .books import get_book

router = APIRouter(prefix="/api", tags=["notebooks"])

EMPTY_DOC = {"type": "doc", "content": [{"type": "paragraph"}]}
IMAGE_TYPES = {"image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp"}


@router.get("/books/{book_id}/notebook")
def get_or_create_notebook(book_id: int, session: Session = Depends(get_session)) -> Notebook:
    book = get_book(book_id, session)
    nb = session.exec(select(Notebook).where(Notebook.book_id == book_id).order_by(Notebook.id)).first()
    if not nb:
        nb = Notebook(book_id=book_id, title=f"Notes on {book.title}", content=json.dumps(EMPTY_DOC))
        session.add(nb)
        session.commit()
        session.refresh(nb)
    return nb


class NotebookIn(BaseModel):
    title: str | None = None
    content: dict | None = None


@router.put("/notebooks/{notebook_id}")
def save_notebook(notebook_id: int, body: NotebookIn, session: Session = Depends(get_session)) -> dict:
    nb = session.get(Notebook, notebook_id)
    if not nb:
        raise HTTPException(404, "Notebook not found")
    if body.title is not None:
        nb.title = body.title.strip()[:200] or nb.title
    if body.content is not None:
        nb.content = json.dumps(body.content)
    nb.updated_at = now()
    session.add(nb)
    session.commit()
    return {"ok": True, "updated_at": nb.updated_at.isoformat()}


@router.get("/notebooks/{notebook_id}/export")
def export_notebook(notebook_id: int, format: str = Query("pdf", pattern="^(pdf|docx)$"), session: Session = Depends(get_session)) -> Response:
    nb = session.get(Notebook, notebook_id)
    if not nb:
        raise HTTPException(404, "Notebook not found")
    doc = json.loads(nb.content or "{}") or EMPTY_DOC
    safe = re.sub(r"[^A-Za-z0-9 _-]+", "", nb.title).strip().replace(" ", "_")[:80] or "notes"
    if format == "docx":
        data = exporter.to_docx(doc, nb.title)
        media = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    else:
        data = exporter.to_pdf(doc, nb.title)
        media = "application/pdf"
    return Response(data, media_type=media, headers={"Content-Disposition": f'attachment; filename="{safe}.{format}"'})


@router.post("/images")
async def upload_image(file: UploadFile = File(...)) -> dict:
    """Images pasted or dropped into the notebook."""
    ext = IMAGE_TYPES.get(file.content_type or "")
    if not ext:
        raise HTTPException(400, "Only PNG, JPEG, GIF or WebP images are supported.")
    data = await file.read()
    if len(data) > 15 * 1024 * 1024:
        raise HTTPException(400, "Image is larger than 15 MB.")
    name = f"img-{uuid.uuid4().hex[:12]}.{ext}"
    (IMAGES_DIR / name).write_bytes(data)
    return {"name": name, "url": f"/api/images/{name}"}
