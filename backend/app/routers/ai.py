"""Ask Socrates (streaming chat) and chapter summaries, both over Server-Sent Events."""
from __future__ import annotations

import json
from collections.abc import Iterator
from dataclasses import replace
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel
from sqlmodel import Session, delete, select

from ..config import IMAGES_DIR
from ..db import engine, get_session
from ..models import Book, Chapter, ChatMessage, Folder, Notebook, Summary
from ..services import gemini_service as gem
from ..services import drafts, formula_sheet, pdf_service, processes, search_service, tutor
from .books import book_path, get_book
from .note_pages import current_pages
from .notebooks import note_markdown
from .search import scope_books, searchable

router = APIRouter(prefix="/api/books", tags=["ai"])

HISTORY_LIMIT = 12
MODES = set(gem.MODE_INSTRUCTIONS)
BOOK_PAGES = 6  # pages sent with a whole-book question
CHAPTER_MODES = {"summarize", "quiz", "answers"}  # read a chapter or a page range, not just the page around you
CHAPTER_PAGES = 30  # at most this many pages of it
PAGE_MODES = {"explain", "simplify", "socratic", "process"}  # with nothing selected, these work on the current page
SEARCH_MODES = {"book", *gem.LIBRARY_MODES}  # these search the books for what to read
PROCESS_AROUND = 2  # /process reads this many pages each side of the page
PROCESS_FIGURES = 4  # and shows at most this many figures from the page and the pages next to it
SUMMARY_FIGURES = 12  # a summary is shown at most this many of its pages' figures (the biggest)
LIBRARY_PAGES = 8  # pages sent with a folder or whole-library question
PAGES_PER_BOOK = 4  # so one long book can't crowd out the others


def sse(payload: dict) -> str:
    return f"data: {json.dumps(payload)}\n\n"


def sse_response(gen: Iterator[str]) -> StreamingResponse:
    return StreamingResponse(gen, media_type="text/event-stream", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


def chapter_for_page(session: Session, book_id: int, page: int) -> Chapter | None:
    chapters = session.exec(
        select(Chapter).where(Chapter.book_id == book_id, Chapter.manual == False, Chapter.start_page <= page, Chapter.end_page >= page)  # noqa: E712
    ).all()
    return max(chapters, key=lambda c: (c.level, c.start_page), default=None)


def chapter_range(session: Session, book: Book, page: int, question: str) -> tuple[int, int, Chapter | None]:
    """The pages /summarize and /quiz read: "10-20" if asked for, else the chapter around the page.

    The top-level chapter is used (a summary of one small subsection is rarely what's wanted), capped at
    CHAPTER_PAGES pages from where the student is. A book without chapters gets the pages around the page.
    """
    m = gem.PAGE_RANGE.fullmatch(question or "")
    if m:
        a, b = sorted((int(m.group(1)), int(m.group(2))))
        a = max(1, min(book.page_count, a))
        return a, min(book.page_count, b, a + CHAPTER_PAGES - 1), None
    chapters = session.exec(
        select(Chapter).where(Chapter.book_id == book.id, Chapter.manual == False, Chapter.start_page <= page, Chapter.end_page >= page)  # noqa: E712
    ).all()
    top = min(chapters, key=lambda c: (c.level, -c.start_page), default=None)
    if not top:
        return max(1, page - 2), min(book.page_count, page + 2), None
    start = max(top.start_page, min(page - CHAPTER_PAGES // 2, top.end_page - CHAPTER_PAGES + 1))
    return start, min(top.end_page, start + CHAPTER_PAGES - 1), top


def process_material(path: Path, page_count: int, page: int) -> tuple[list[tuple[int, str]], list[tuple[int, bytes]], list[processes.Figure]]:
    """What /process reads: the text of the page and the pages around it, pictures of the page and its neighbours
    where their text loses something (scanned, formulas), and the figures on those three pages, the page's own first."""
    context_pages = pdf_service.range_text(path, page - PROCESS_AROUND, page + PROCESS_AROUND)
    near = [p for p in (page - 1, page, page + 1) if 1 <= p <= page_count]
    pictures = formula_sheet.page_pictures(path, near[0], near[-1], limit=len(near))
    found = processes.figures(path, near)
    keep = set(map(id, sorted(found, key=lambda f: (f.page != page, -f.area))[:PROCESS_FIGURES]))
    return context_pages, pictures, [f for f in found if id(f) in keep]


def summary_figures(path: Path, pages: list[int]) -> list[processes.Figure]:
    """The figures a summary of these pages is shown: the biggest SUMMARY_FIGURES, in page order."""
    found = processes.figures(path, pages)
    keep = set(map(id, sorted(found, key=lambda f: f.area, reverse=True)[:SUMMARY_FIGURES]))
    return [f for f in found if id(f) in keep]


def _read_image(name: str | None) -> bytes | None:
    if not name:
        return None
    path = IMAGES_DIR / name
    if "/" in name or "\\" in name or not path.is_file():
        return None
    return path.read_bytes()


# --------------------------------------------------------------------------- chat
def _conversation(book_id: int, note_id: int | None):
    """A book's conversation, or a note's (each note read as pages has its own, whichever book it's opened from)."""
    return ChatMessage.note_id == note_id if note_id is not None else (ChatMessage.book_id == book_id) & (ChatMessage.note_id == None)  # noqa: E711


@router.get("/{book_id}/chat")
def chat_history(book_id: int, note_id: int | None = None, session: Session = Depends(get_session)) -> list[ChatMessage]:
    return list(session.exec(select(ChatMessage).where(_conversation(book_id, note_id)).order_by(ChatMessage.id)))


@router.delete("/{book_id}/chat")
def clear_chat(book_id: int, note_id: int | None = None, session: Session = Depends(get_session)) -> dict:
    session.exec(delete(ChatMessage).where(_conversation(book_id, note_id)))  # type: ignore[arg-type]
    session.commit()
    return {"ok": True}


class AskIn(BaseModel):
    mode: str = "ask"
    question: str = ""
    selection: str = ""
    quote: str = ""  # replying to this part of an earlier answer
    page: int | None = None
    image: str | None = None  # name of a snip in data/images
    note_id: int | None = None  # asked while reading this note: `page` is a page of the note


def _history(session: Session, book_id: int, note_id: int | None = None) -> list[tuple[str, str]]:
    msgs = session.exec(
        select(ChatMessage).where(_conversation(book_id, note_id)).order_by(ChatMessage.id.desc()).limit(HISTORY_LIMIT)  # type: ignore[union-attr]
    ).all()
    out = []
    for m in reversed(msgs):
        if m.role == "user":
            text = gem.visible_prompt(
                gem.AskInput(
                    mode=m.mode or "ask",
                    book_title="",
                    question=m.content,
                    selection=m.selection or "",
                    quote=m.quote or "",
                    page=m.page,
                    snip_png=b"1" if m.image else None,
                    about_note=m.note_id is not None and m.mode not in SEARCH_MODES,
                )
            )
        else:
            text = m.content
        out.append((m.role, text))
    # Gemini expects the conversation to start with a user turn.
    while out and out[0][0] != "user":
        out.pop(0)
    return out


@router.post("/{book_id}/ask")
def ask(book_id: int, body: AskIn, session: Session = Depends(get_session)) -> StreamingResponse:
    book = get_book(book_id, session)
    mode = body.mode if body.mode in MODES else "ask"
    if not (body.question.strip() or body.selection.strip() or body.quote.strip() or body.image or mode in CHAPTER_MODES | PAGE_MODES):
        raise HTTPException(400, "Ask a question, select some text, or snip part of a page first.")

    note = session.get(Notebook, body.note_id) if body.note_id is not None else None
    if body.note_id is not None and not note:
        raise HTTPException(404, "That note isn't here any more.")
    # Reading a note: it's the material, unless the question searches the books.
    about = note if note and mode not in SEARCH_MODES else None
    note_page, note_page_text = None, ""
    if about and body.page and (pages := current_pages(about.id)):
        note_page, note_page_text = body.page, pdf_service.page_text(pages, body.page)
    page = max(1, min(book.page_count, body.page or book.last_page))
    path = book_path(book)
    chapter = chapter_for_page(session, book_id, page)
    context_images: list[tuple[int, bytes]] = []
    sources: list[dict] = []
    library: dict = {}
    told = None
    figs: list[processes.Figure] = []
    if mode in gem.LIBRARY_MODES:
        sources, library = _search_books(session, book, mode, f"{body.question} {body.selection}".strip(), body.question)
        context_pages, chapter = [], None
    elif about:  # the note is what's being read
        context_pages, chapter = [], None
    elif mode in CHAPTER_MODES and not (body.selection.strip() or body.image):
        start, end, chapter = chapter_range(session, book, page, body.question)
        context_pages = pdf_service.range_text(path, start, end)
        if mode == "answers":  # questions are read from the page itself where its text loses formulas
            context_images = formula_sheet.page_pictures(path, start, end, limit=CHAPTER_PAGES)
        if (m := gem.PAGE_RANGE.fullmatch(body.question or "")) and min(book.page_count, max(int(m[1]), int(m[2]))) > end:
            told = f"Only pages {start}–{end} were read: at most {CHAPTER_PAGES} at a time."
    elif mode == "process":
        context_pages, context_images, figs = process_material(path, book.page_count, page)
    elif mode == "book":
        # Search the whole book and send only the best-matching pages.
        if not body.question.strip():
            raise HTTPException(400, "Type a question to search the whole book.")
        if not search_service.ensure_indexed(engine, book_id, path):
            raise HTTPException(400, "This book is scanned (no text layer), so it can't be searched. Ask about a page instead.")
        found = search_service.best_pages(engine, book_id, f"{body.question} {body.selection}", k=BOOK_PAGES)
        if not found:
            raise HTTPException(400, "None of those words appear in the book. Try other words, or ask about the current page.")
        context_pages = [(p, pdf_service.page_text(path, p)) for p in found]
        chapter = None
    else:
        context_pages = pdf_service.range_text(path, page - 1, page + 1)
        current_text = next((t for p, t in context_pages if p == page), "")
        if len(current_text.strip()) < pdf_service.MIN_TEXT_CHARS:
            # Scanned page: let Gemini look at the page itself.
            context_images.append((page, pdf_service.render_page_png(path, page, zoom=1.5)))

    if note:
        page = note_page  # a page of the note, not of the book
    inp = gem.AskInput(
        mode=mode,
        book_title=book.title,
        question=body.question,
        selection=body.selection.strip()[:8000],
        quote=body.quote.strip()[:8000],
        page=page,
        about_note=about is not None,
        note_title=about.title.strip() if about else "",
        note_text=note_markdown(about.content) if about else "",
        note_page_text=note_page_text,
        chapter_title=chapter.title if chapter else None,
        context_pages=context_pages,
        context_images=context_images,
        snip_png=_read_image(body.image),
        history=_history(session, book_id, note.id if note else None),
        pictures=[(f"[FIGURE {n}] on page {f.page}:", processes.figure_png(path, f)) for n, f in enumerate(figs, 1)],
        **library,
    )
    # /process: its figures and pictures of formulas help but aren't needed, and only Gemini can see them. When no
    # Gemini model can answer, it's asked again without them, so Groq or local Qwen can. A scanned page's is needed.
    plain = None
    if mode == "process":
        texts = dict(context_pages)
        needed = [(p, img) for p, img in context_images if len(texts.get(p, "").strip()) < pdf_service.MIN_TEXT_CHARS]
        if inp.pictures or len(needed) < len(context_images):
            plain = replace(inp, pictures=[], context_images=needed)
    sources_json = json.dumps(sources) if sources else None

    user_msg = ChatMessage(
        book_id=book_id,
        role="user",
        content=body.question.strip(),
        mode=mode,
        selection=inp.selection or None,
        quote=inp.quote or None,
        image=body.image if inp.snip_png else None,
        page=page,
        note_id=note.id if note else None,
    )
    session.add(user_msg)
    session.commit()
    session.refresh(user_msg)
    user_id = user_msg.id
    note_id = user_msg.note_id

    def run() -> Iterator[str]:
        yield sse({"user": user_msg.model_dump(mode="json")})
        if told:
            yield sse({"note": told})
        if sources:
            yield sse({"sources": sources})
        answer = []
        provider = None

        def events() -> Iterator[dict]:
            nonlocal figs
            try:
                yield from tutor.stream_answer(inp)
            except gem.GeminiError:
                if answer or plain is None:
                    raise
                figs = []  # not seen, so not put in
                yield from tutor.stream_answer(plain)

        try:
            for event in events():
                if "t" in event:
                    answer.append(event["t"])
                else:
                    provider = event.get("provider")
                yield sse(event)
        except gem.GeminiError as exc:
            with Session(engine) as s:
                m = s.get(ChatMessage, user_id)
                if m:
                    s.delete(m)
                    s.commit()
            yield sse({"error": str(exc), "kind": exc.kind})
            return
        content = "".join(answer)
        if mode == "process":  # each [[FIGURE n]] becomes the figure, cut out of the page (none when they weren't seen)
            content = processes.place_figures(content, figs, lambda f: processes.save_figure(path, f))
        with Session(engine) as s:
            reply = ChatMessage(
                book_id=book_id, role="model", content=content, mode=mode, page=page, note_id=note_id, provider=provider, sources=sources_json
            )
            s.add(reply)
            s.commit()
            s.refresh(reply)
            yield sse({"done": True, "message": reply.model_dump(mode="json")})

    return sse_response(run())


def _search_books(session: Session, book: Book, mode: str, query: str, question: str) -> tuple[list[dict], dict]:
    """Find the best pages for a question across the book's folder ("folder") or every book ("library").

    Returns the sources (each book's tag, id, title and pages) and the AskInput fields for them.
    """
    if not question.strip():
        raise HTTPException(400, "Type a question to search your books.")
    if mode == "folder":
        if book.folder_id is None:
            raise HTTPException(400, "This book isn't in a folder. Put it in one from the library, or search all your books.")
        folder = session.get(Folder, book.folder_id)
        where, scope_name = "the books in this folder", f'the folder "{folder.name}"' if folder else "this folder"
        books = scope_books(session, book.folder_id)
    else:
        where, scope_name = "your books", "the student's whole library"
        books = scope_books(session, None)
    books = searchable(books)
    if not books:
        raise HTTPException(400, f"None of {where} have searchable text (they may be scanned).")
    found = search_service.best_pages_across(engine, [b.id for b in books], query, k=LIBRARY_PAGES, per_book=PAGES_PER_BOOK)
    if not found:
        raise HTTPException(400, f"None of those words appear in {where}. Try other words.")

    by_id = {b.id: b for b in books}
    tags: dict[int, str] = {}
    for bid, _page in found:  # tag books in order of their best match
        tags.setdefault(bid, f"B{len(tags) + 1}")
    sources = [{"tag": tag, "book_id": bid, "title": by_id[bid].title, "pages": sorted(p for b, p in found if b == bid)} for bid, tag in tags.items()]
    pages = [(tags[bid], p, pdf_service.page_text(book_path(by_id[bid]), p)) for bid, p in sorted(found, key=lambda x: (tags[x[0]], x[1]))]
    library = {"library_books": [(s["tag"], s["title"]) for s in sources], "library_pages": pages, "scope_name": scope_name}
    return sources, library


# --------------------------------------------------------------------------- summaries
class SummarizeIn(BaseModel):
    chapter_id: int | None = None
    start_page: int | None = None
    end_page: int | None = None
    title: str | None = None
    style: str = "brief"
    force: bool = False


@router.get("/{book_id}/summaries")
def list_summaries(book_id: int, session: Session = Depends(get_session)) -> list[Summary]:
    return list(session.exec(select(Summary).where(Summary.book_id == book_id).order_by(Summary.start_page)))


@router.post("/{book_id}/summarize")
def summarize(book_id: int, body: SummarizeIn, session: Session = Depends(get_session)) -> StreamingResponse:
    book: Book = get_book(book_id, session)
    style = body.style if body.style in gem.SUMMARY_STYLES else "brief"
    if body.chapter_id is not None:
        ch = session.get(Chapter, body.chapter_id)
        if not ch or ch.book_id != book_id:
            raise HTTPException(404, "Chapter not found")
        start, end, title = ch.start_page, ch.end_page, ch.title
    elif body.start_page and body.end_page:
        start, end = sorted((body.start_page, body.end_page))
        start, end = max(1, start), min(book.page_count, end)
        title = (body.title or "").strip() or f"Pages {start}-{end}"
    else:
        raise HTTPException(400, "Pick a chapter or a page range.")

    q = select(Summary).where(Summary.book_id == book_id, Summary.style == style)
    q = q.where(Summary.chapter_id == body.chapter_id) if body.chapter_id is not None else q.where(Summary.chapter_id == None, Summary.start_page == start, Summary.end_page == end)  # noqa: E711
    cached = session.exec(q).first()
    meta = {"title": title, "start_page": start, "end_page": end, "style": style}

    if cached and not body.force:
        def replay() -> Iterator[str]:
            yield sse({"meta": meta, "cached": True})
            if cached.provider:
                yield sse({"provider": cached.provider})
            yield sse({"t": cached.content})
            yield sse({"done": True, "summary": cached.model_dump(mode="json")})

        return sse_response(replay())

    path = book_path(book)
    pages = pdf_service.range_text(path, start, end)
    avg = sum(len(t.strip()) for _p, t in pages) / max(len(pages), 1)
    page_images = None
    if avg < pdf_service.MIN_TEXT_CHARS:
        if len(pages) > gem.MAX_SCANNED_PAGES:
            raise HTTPException(400, f"These pages look scanned (no text layer). Pick a range of at most {gem.MAX_SCANNED_PAGES} pages to summarize from images.")
        page_images = [(p, pdf_service.render_page_png(path, p, zoom=1.2)) for p, _t in pages]

    cached_id = cached.id if cached else None
    chapter_id = body.chapter_id

    def run() -> Iterator[str]:
        yield sse({"meta": meta, "cached": False})
        parts = []
        provider = None
        figs = [] if page_images else summary_figures(path, [p for p, _t in pages])
        pictures = [(f"[FIGURE {n}] on page {f.page}:", processes.figure_png(path, f)) for n, f in enumerate(figs, 1)]
        try:
            for event in tutor.stream_summary(book.title, title, style, pages, page_images, pictures):
                if "t" in event:
                    parts.append(event["t"])
                else:
                    provider = event.get("provider")
                yield sse(event)
        except gem.GeminiError as exc:
            yield sse({"error": str(exc), "kind": exc.kind})
            return
        # Each [[FIGURE n]] becomes the figure, cut out of the page.
        content = processes.place_figures("".join(parts), figs, lambda f: processes.save_figure(path, f))
        with Session(engine) as s:
            gone: set[str] = set()
            if cached_id:
                old = s.get(Summary, cached_id)
                if old:
                    gone = drafts.images_in(old.content)
                    s.delete(old)
            summary = Summary(book_id=book_id, chapter_id=chapter_id, title=title, start_page=start, end_page=end, style=style, content=content, provider=provider)
            s.add(summary)
            s.commit()
            s.refresh(summary)
            drafts.forget(s, gone)
            yield sse({"done": True, "summary": summary.model_dump(mode="json")})

    return sse_response(run())
