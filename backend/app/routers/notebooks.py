"""Notes. Each note belongs to a book, to a folder as a whole, or to neither (see models.Notebook)."""
from __future__ import annotations

import json
import re
import uuid
from collections import Counter, defaultdict
from datetime import datetime, timezone

from fastapi import APIRouter, Depends, File, HTTPException, Query, UploadFile
from fastapi.responses import Response, StreamingResponse
from pydantic import BaseModel, Field
from sqlmodel import Session, delete, select

from ..config import IMAGES_DIR
from ..db import get_session
from ..models import Book, ChatMessage, Folder, Notebook, NoteHighlight, now
from ..services import exporter, note_edit, note_format, transport
from ..services.gemini_service import GeminiError

router = APIRouter(prefix="/api", tags=["notebooks"])

EMPTY_DOC = {"type": "doc", "content": [{"type": "paragraph"}]}
IMAGE_TYPES = {"image/png": "png", "image/jpeg": "jpg", "image/gif": "gif", "image/webp": "webp"}
PREVIEW = 240  # characters of text shown in note lists
MAX_TITLE = 200

# --------------------------------------------------------------------------- the text of a note, for lists and search
_IMAGE = re.compile(r"!\[[^\]]*\]\([^)]*\)")
_LINK = re.compile(r"\[([^\]]*)\]\([^)]*\)")
_LINE_START = re.compile(r"^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+)+")
_MARKS = re.compile(r"(\*\*|__|~~|`+|(?<!\w)[*_](?=\S)|(?<=\S)[*_](?!\w))")
_TAG = re.compile(r"<[^>]+>")
_RULE = re.compile(r"^\s*(?:[-*_]\s*){3,}$")


def plain_text(content: str) -> tuple[str, int]:
    """A note's words without Markdown (one line per paragraph), and how many images it has."""
    content = content or ""
    if content.lstrip().startswith("{"):  # notes from before Markdown: a TipTap JSON document
        try:
            doc = json.loads(content)
        except ValueError:
            doc = None
        if isinstance(doc, dict) and doc.get("type") == "doc":
            lines: list[str] = []
            images = 0

            def walk(node: dict, line: list[str]) -> None:
                nonlocal images
                if node.get("type") == "image":
                    images += 1
                if node.get("type") == "text":
                    line.append(node.get("text", ""))
                for child in node.get("content") or []:
                    if child.get("type") in ("paragraph", "heading", "codeBlock"):
                        inner: list[str] = []
                        walk(child, inner)
                        if "".join(inner).strip():
                            lines.append("".join(inner).strip())
                    else:
                        walk(child, line)

            walk(doc, [])
            return "\n".join(lines), images
    images = len(_IMAGE.findall(content))
    out = []
    for line in _IMAGE.sub("", content).splitlines():
        if _RULE.match(line):
            continue
        line = _LINE_START.sub("", line)
        line = _MARKS.sub("", _TAG.sub("", _LINK.sub(r"\1", line)))
        line = re.sub(r"\s+", " ", line).strip()
        if line:
            out.append(line)
    return "\n".join(out), images


def note_markdown(content: str) -> str:
    """A note as Markdown for Socrates to read: pictures become their captions (notes from before Markdown, plain text)."""
    content = content or ""
    if content.lstrip().startswith("{"):
        text, _images = plain_text(content)
        return text

    def picture(m: re.Match) -> str:
        alt = m.group(1).split("|")[0].strip()
        return f"[picture: {alt}]" if alt else "[picture]"

    return re.sub(r"<img\b[^>]*>", "[picture]", re.sub(r"!\[([^\]]*)\]\([^)]*\)", picture, content))


# --------------------------------------------------------------------------- notes kept by book
# A title credited the way the reader credits a passage or a picture: "*Title, p. 12*", "(Title, pp. 3, 4)",
# "![Title, p. 5|320](…)", "Caption · Title, p. 7".
_CREDIT_BEFORE = r"(?:^|(?<=[*_\[(>\"|])|(?<=· ))"


def quoted_books(content: str, books: list[tuple[int, str]]) -> list[int]:
    """Which of these books (id, title) a note quotes."""
    text = re.sub(r"\\(.)", r"\1", content or "")  # Markdown's escapes ("C\_lang")
    return [book_id for book_id, title in books if title and re.search(_CREDIT_BEFORE + re.escape(title) + r", pp?\. ?\d", text, re.M)]


def _folder_books(session: Session) -> dict[int, list[tuple[int, str]]]:
    out: dict[int, list[tuple[int, str]]] = defaultdict(list)
    for b in session.exec(select(Book).where(Book.folder_id != None)).all():  # noqa: E711
        out[b.folder_id].append((b.id, b.title))
    return out


def notes_per_book(session: Session) -> Counter:
    """How many notes each book has: its own, and its folder's notes that quote it."""
    counts: Counter = Counter()
    folders = _folder_books(session)
    for nb in session.exec(select(Notebook).where((Notebook.book_id != None) | (Notebook.folder_id != None))).all():  # noqa: E711
        if nb.book_id is not None:
            counts[nb.book_id] += 1
        else:
            counts.update(quoted_books(nb.content, folders.get(nb.folder_id, [])))
    return counts


def _snippet(text: str, q: str) -> str:
    """The start of the text, or the part around the first match of `q`."""
    i = text.lower().find(q.lower()) if q else -1
    if i < 0:
        return text[:PREVIEW]
    start = max(0, i - 60)
    return ("…" if start else "") + text[start : start + PREVIEW]


def _iso(dt: datetime | None) -> str | None:
    if dt is None:
        return None
    return (dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)).isoformat()  # stored as UTC


class _Places:
    """Book and folder names, looked up once per request."""

    def __init__(self, session: Session):
        self.books = {b.id: b for b in session.exec(select(Book)).all()}
        self.folders = {f.id: f for f in session.exec(select(Folder)).all()}

    def folder_of(self, nb: Notebook) -> int | None:
        """The folder a note shows up in: its own, or its book's."""
        if nb.folder_id is not None:
            return nb.folder_id
        book = self.books.get(nb.book_id)
        return book.folder_id if book else None


def _summary(nb: Notebook, places: _Places, q: str = "", text: str | None = None, images: int | None = None) -> dict:
    if text is None or images is None:
        text, images = plain_text(nb.content)
    book = places.books.get(nb.book_id)
    in_folder = places.folder_of(nb)
    folder = places.folders.get(in_folder)
    return {
        "id": nb.id,
        "title": nb.title,
        "text": _snippet(text, q),
        "images": images,
        "book_id": nb.book_id,
        "book_title": book.title if book else None,
        "folder_id": nb.folder_id,  # set for a folder's own notes
        "in_folder_id": in_folder,
        "folder_name": folder.name if folder else None,
        "created_at": _iso(nb.created_at or nb.updated_at),
        "updated_at": _iso(nb.updated_at),
    }


def _full(nb: Notebook, session: Session) -> dict:
    return {**_summary(nb, _Places(session)), "content": nb.content}


def _get(session: Session, notebook_id: int) -> Notebook:
    nb = session.get(Notebook, notebook_id)
    if not nb:
        raise HTTPException(404, "That note isn't here any more.")
    return nb


def _check_place(session: Session, book_id: int | None, folder_id: int | None) -> None:
    if book_id is not None and not session.get(Book, book_id):
        raise HTTPException(404, "Book not found")
    if folder_id is not None and not session.get(Folder, folder_id):
        raise HTTPException(404, "Folder not found")


# --------------------------------------------------------------------------- routes
@router.get("/notebooks")
def list_notes(
    book_id: int | None = None,
    folder_id: int | None = None,
    unfiled: bool = False,
    quoting: bool = False,
    q: str = Query("", max_length=200),
    session: Session = Depends(get_session),
) -> list[dict]:
    """Notes, most recently edited first. A folder's notes include those of its books. `q` searches titles and text.

    With `quoting`, a book's notes include its folder's notes that quote it (book_id null in those)."""
    places = _Places(session)
    q = q.strip()
    book = places.books.get(book_id) if quoting and book_id is not None else None
    out = []
    for nb in session.exec(select(Notebook).order_by(Notebook.updated_at.desc())).all():  # type: ignore[attr-defined]
        if book_id is not None and nb.book_id != book_id:
            shared = book and book.folder_id is not None and nb.book_id is None and nb.folder_id == book.folder_id
            if not (shared and quoted_books(nb.content, [(book.id, book.title)])):
                continue
        if folder_id is not None and places.folder_of(nb) != folder_id:
            continue
        if unfiled and (nb.book_id is not None or nb.folder_id is not None):
            continue
        text, images = plain_text(nb.content)
        if q and q.lower() not in f"{nb.title}\n{text}".lower():
            continue
        out.append(_summary(nb, places, q, text, images))
    return out


class NoteNew(BaseModel):
    book_id: int | None = None
    folder_id: int | None = None  # ignored when book_id is given (a book's notes show in its folder anyway)
    title: str = Field("", max_length=1000)
    content: str = ""


@router.post("/notebooks")
def create_note(body: NoteNew, session: Session = Depends(get_session)) -> dict:
    folder_id = None if body.book_id is not None else body.folder_id
    _check_place(session, body.book_id, folder_id)
    nb = Notebook(book_id=body.book_id, folder_id=folder_id, title=body.title.strip()[:MAX_TITLE], content=body.content)
    session.add(nb)
    session.commit()
    session.refresh(nb)
    return _full(nb, session)


@router.get("/notebooks/{notebook_id}")
def get_note(notebook_id: int, session: Session = Depends(get_session)) -> dict:
    return _full(_get(session, notebook_id), session)


class NotebookIn(BaseModel):
    title: str | None = Field(None, max_length=1000)
    content: str | dict | None = None  # Markdown (a dict is an older client's TipTap JSON)
    # Moving: send both. A book (folder_id is then ignored), a folder as a whole, or neither (null, null).
    book_id: int | None = None
    folder_id: int | None = None


@router.put("/notebooks/{notebook_id}")
def save_notebook(notebook_id: int, body: NotebookIn, session: Session = Depends(get_session)) -> dict:
    nb = _get(session, notebook_id)
    sent = body.model_fields_set
    if "book_id" in sent or "folder_id" in sent:  # moving doesn't count as an edit
        folder_id = None if body.book_id is not None else body.folder_id
        _check_place(session, body.book_id, folder_id)
        nb.book_id, nb.folder_id = body.book_id, folder_id
    if body.title is not None or body.content is not None:
        if body.title is not None:
            nb.title = body.title.strip()[:MAX_TITLE]
        if body.content is not None:
            nb.content = body.content if isinstance(body.content, str) else json.dumps(body.content)
        nb.updated_at = now()
    session.add(nb)
    session.commit()
    session.refresh(nb)
    return {"ok": True, **_summary(nb, _Places(session))}


class FormatIn(BaseModel):
    markdown: str = Field(..., max_length=note_format.MAX_CHARS * 2)
    title: str = Field("", max_length=1000)


@router.post("/notebooks/format")
def format_note(body: FormatIn) -> dict:
    """Format with AI: the same words, laid out better. Nothing is saved; the editor puts the result in."""
    try:
        return note_format.format_note(body.markdown, body.title.strip())
    except GeminiError as exc:
        raise HTTPException(400, str(exc)) from exc


class EditIn(BaseModel):
    markdown: str = Field(..., max_length=note_edit.MAX_CHARS)
    instruction: str = Field(..., max_length=2000)
    title: str = Field("", max_length=1000)
    headings: list[str] = Field(default_factory=list, max_length=200)
    focus: str = Field("", max_length=note_edit.MAX_CHARS)  # the passage selected, when it's less than the part


@router.post("/notebooks/edit")
def edit_note(body: EditIn) -> StreamingResponse:
    """Edit with AI: one part of a note rewritten as the student asks, streamed. Nothing is saved; the editor
    puts the text in as it comes."""
    if not body.instruction.strip():
        raise HTTPException(400, "Say what to change.")
    if not body.markdown.strip():
        raise HTTPException(400, "There's nothing to change yet.")

    def run():
        try:
            for event in note_edit.stream_edit(body.markdown, body.instruction, note_edit.outline(body.title, body.headings), body.focus):
                yield f"data: {json.dumps(event)}\n\n"
        except GeminiError as exc:
            yield f"data: {json.dumps({'error': str(exc), 'kind': exc.kind})}\n\n"

    return StreamingResponse(run(), media_type="text/event-stream", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


@router.delete("/notebooks/{notebook_id}")
def delete_note(notebook_id: int, session: Session = Depends(get_session)) -> dict:
    from .note_pages import drop_renders

    session.delete(_get(session, notebook_id))
    # What went with reading it: its highlights, its conversation with Socrates, its pages.
    session.exec(delete(NoteHighlight).where(NoteHighlight.note_id == notebook_id))  # type: ignore[arg-type]
    session.exec(delete(ChatMessage).where(ChatMessage.note_id == notebook_id))  # type: ignore[arg-type]
    session.commit()
    drop_renders(notebook_id)
    return {"ok": True}


def _stored_doc(content: str) -> dict:
    """The saved notes as a document: older notebooks hold TipTap JSON, newer ones Markdown (one paragraph per line)."""
    try:
        doc = json.loads(content or "{}")
        if isinstance(doc, dict) and doc.get("type") == "doc":
            return doc
    except ValueError:
        pass
    lines = [ln for ln in (content or "").splitlines() if ln.strip()]
    return {"type": "doc", "content": [{"type": "paragraph", "content": [{"type": "text", "text": ln}]} for ln in lines]} if lines else EMPTY_DOC


def _title(nb: Notebook) -> str:
    """The title for an export: the note's own, or its first line."""
    return nb.title or (plain_text(nb.content)[0].split("\n", 1)[0][:MAX_TITLE]) or "Notes"


class ExportIn(BaseModel):
    format: str = Field("pdf", pattern="^(pdf|docx)$")
    doc: dict  # the editor's document, exactly as shown (Markdown alone can't carry image sizes)


@router.post("/notebooks/{notebook_id}/export")
def export_notebook_doc(notebook_id: int, body: ExportIn, session: Session = Depends(get_session)) -> Response:
    nb = _get(session, notebook_id)
    # Disguised (see services/transport.py) so Edge or a download manager can't swallow it; the page saves it.
    return transport.bytes_response(_render(body.doc, _title(nb), body.format))


@router.get("/notebooks/{notebook_id}/export")
def export_notebook(notebook_id: int, format: str = Query("pdf", pattern="^(pdf|docx)$"), session: Session = Depends(get_session)) -> Response:
    nb = _get(session, notebook_id)
    title = _title(nb)
    safe = re.sub(r"[^A-Za-z0-9 _-]+", "", title).strip().replace(" ", "_")[:80] or "notes"
    media = "application/pdf" if format == "pdf" else "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    data = _render(_stored_doc(nb.content), title, format)
    return Response(data, media_type=media, headers={"Content-Disposition": f'attachment; filename="{safe}.{format}"'})


def _render(doc: dict, title: str, format: str) -> bytes:
    return exporter.to_docx(doc, title) if format == "docx" else exporter.to_pdf(doc, title)


@router.post("/images")
async def upload_image(file: UploadFile = File(...)) -> dict:
    """Images pasted or dropped into a note."""
    ext = IMAGE_TYPES.get(file.content_type or "")
    if not ext:
        raise HTTPException(400, "Only PNG, JPEG, GIF or WebP images are supported.")
    data = await file.read()
    if len(data) > 15 * 1024 * 1024:
        raise HTTPException(400, "Image is larger than 15 MB.")
    name = f"img-{uuid.uuid4().hex[:12]}.{ext}"
    (IMAGES_DIR / name).write_bytes(data)
    return {"name": name, "url": f"/api/images/{name}"}
