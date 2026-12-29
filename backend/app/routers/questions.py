"""Questions from the book: the ones printed on a page (found on this computer, see services/book_questions), and
the ones the student saved to study.

A saved question is a practice task (Card, origin "book") in the chapter its page is in, with a picture of it as
printed. It comes up in study sessions; Socrates marks answers to it and writes its answer when first asked.
"""
from __future__ import annotations

import json
import time
import uuid
from collections import Counter
from collections.abc import Iterator
from dataclasses import replace

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from sqlmodel import Session, select

from ..config import IMAGES_DIR
from ..db import engine, get_session
from ..models import Book, Card, Chapter
from ..services import book_questions as bq
from ..services import gemini_service as gem
from ..services import pdf_service, tutor
from .books import book_path, get_book

router = APIRouter(tags=["questions"])

MAX_TEXT = 6000
SAME = 0.5  # boxes that cover this much of each other are the same question


def _place(card: Card) -> dict:
    try:
        place = json.loads(card.place or "{}")
    except ValueError:
        place = {}
    return place if isinstance(place, dict) else {}


def position(card: Card) -> tuple[int, int, float]:
    """Where a saved question comes in its book: its page, then how far down it."""
    parts = _place(card).get("parts") or []
    rects = parts[0].get("rects") if parts else None
    return card.book_id, card.page or 0, min((r[1] for r in rects), default=0.0) if rects else 0.0


def saved_out(card: Card) -> dict:
    place = _place(card)
    parts = place.get("parts") or []
    return {
        "id": card.id,
        "book_id": card.book_id,
        "chapter_id": card.chapter_id,
        "page": card.page,
        "label": card.label,
        "text": card.front,
        "image": card.image,
        "parts": parts,
        "box": bq.box_of(parts[0]["rects"]) if parts and parts[0].get("rects") else None,
        "due": card.due,
        "reps": card.reps,
    }


def _saved(session: Session, book_id: int, page: int | None = None) -> list[Card]:
    q = select(Card).where(Card.book_id == book_id, Card.origin == "book")
    if page is not None:
        q = q.where(Card.page == page)
    return sorted(session.exec(q).all(), key=position)


def _match(cards: list[Card], parts: list[dict]) -> Card | None:
    """The saved question that is this one (on the same page, covering the same lines)."""
    if not parts or not parts[0].get("rects"):
        return None
    box = bq.box_of(parts[0]["rects"])
    for c in cards:
        mine = _place(c).get("parts") or []
        if mine and mine[0].get("page") == parts[0]["page"] and mine[0].get("rects") and bq.overlap(bq.box_of(mine[0]["rects"]), box) >= SAME:
            return c
    return None


@router.get("/api/books/{book_id}/pages/{page}/questions")
def page_questions(book_id: int, page: int, session: Session = Depends(get_session)) -> list[dict]:
    """The questions that start on a page, each with `saved`: the id of the saved question it is, or None."""
    book = get_book(book_id, session)
    if page < 1 or page > book.page_count:
        raise HTTPException(404, "There is no such page.")
    found = bq.find(book_path(book), page)
    saved = _saved(session, book_id, page)
    for q in found:
        q["box"] = bq.box_of(q["parts"][0]["rects"])
        hit = _match(saved, q["parts"])
        q["saved"] = hit.id if hit else None
    return found


@router.get("/api/books/{book_id}/questions")
def saved_questions(book_id: int, session: Session = Depends(get_session)) -> list[dict]:
    """The questions saved from this book, in page order."""
    get_book(book_id, session)
    return [saved_out(c) for c in _saved(session, book_id)]


class PartIn(BaseModel):
    page: int
    rects: list[list[float]] = Field(min_length=1, max_length=200)


class QuestionIn(BaseModel):
    text: str = Field(min_length=1, max_length=MAX_TEXT)
    label: str = Field("", max_length=80)
    lead: str = Field("", max_length=1000)  # the instructions for a list of questions ("Solve each equation.")
    answer: str = Field("", max_length=MAX_TEXT)  # the book's own, when it gives one
    parts: list[PartIn] = Field(min_length=1, max_length=2)
    picture: bool | None = None  # its words alone lose something; None: work it out


def _chapter_for(session: Session, book: Book, page: int) -> Chapter | None:
    """The chapter a study set would be made for that holds the page: the most specific one."""
    from .study_course import _chapters  # the study page's chapters

    around = [c for c in _chapters(session, book) if c.start_page <= page <= c.end_page]
    return max(around, key=lambda c: (not c.manual, c.level, c.start_page), default=None)


def _style_for(session: Session, book_id: int, chapter: Chapter | None) -> str:
    """The kind of material the chapter's set was made for, if it has one."""
    if not chapter:
        return ""
    styles = [c.style for c in session.exec(select(Card).where(Card.book_id == book_id, Card.chapter_id == chapter.id, Card.kind != "practice")).all()]
    styles = [s for s in styles if s in gem.COURSE_TYPES]
    return Counter(styles).most_common(1)[0][0] if styles else ""


def _save(session: Session, book: Book, body: QuestionIn) -> Card:
    parts = [p.model_dump() for p in body.parts]
    for p in parts:
        if not 1 <= p["page"] <= book.page_count:
            raise HTTPException(400, "There is no such page.")
        p["rects"] = [[round(max(0.0, min(1.0, v)), 5) for v in r[:4]] for r in p["rects"] if len(r) >= 4]
        if not p["rects"]:
            raise HTTPException(400, "Where is the question?")
    same = _match(_saved(session, book.id, parts[0]["page"]), parts)
    if same:
        return same
    path = book_path(book)
    name = f"question-{uuid.uuid4().hex[:12]}.png"
    try:
        (IMAGES_DIR / name).write_bytes(bq.picture(path, parts))
        image = f"/api/images/{name}"
    except (ValueError, RuntimeError):
        image = ""
    picture = body.picture if body.picture is not None else bq.loses_words(path, parts)
    text = body.text.strip()
    if body.lead.strip():
        text = f"{body.lead.strip()}\n\n{text}"
    page = parts[0]["page"]
    chapter = _chapter_for(session, book, page)
    card = Card(
        book_id=book.id,
        chapter_id=chapter.id if chapter else None,
        kind="practice",
        style=_style_for(session, book.id, chapter),
        front=text,
        back=body.answer.strip(),
        page=page,
        origin="book",
        label=body.label.strip(),
        image=image,
        place=json.dumps({"parts": parts, "picture": bool(picture)}),
        due=time.time(),
    )
    session.add(card)
    session.commit()
    session.refresh(card)
    return card


@router.post("/api/books/{book_id}/questions")
def save_question(book_id: int, body: QuestionIn, session: Session = Depends(get_session)) -> dict:
    """Save a question to study (one found on the page, or words the student selected). Saving one that is saved
    already gives that one back."""
    return saved_out(_save(session, get_book(book_id, session), body))


@router.post("/api/books/{book_id}/pages/{page}/questions/save-all")
def save_all(book_id: int, page: int, session: Session = Depends(get_session)) -> list[dict]:
    """Save every question that starts on a page. Returns the page's questions as page_questions does."""
    book = get_book(book_id, session)
    if page < 1 or page > book.page_count:
        raise HTTPException(404, "There is no such page.")
    for q in bq.find(book_path(book), page):
        _save(session, book, QuestionIn(text=q["text"] or q["label"], label=q["label"], lead=q["lead"], answer=q["answer"], parts=q["parts"], picture=q["picture"]))
    return page_questions(book_id, page, session)


@router.delete("/api/books/{book_id}/questions/{card_id}")
def unsave(book_id: int, card_id: int, session: Session = Depends(get_session)) -> dict:
    card = session.get(Card, card_id)
    if not card or card.book_id != book_id or card.origin != "book":
        raise HTTPException(404, "Question not found")
    if card.image.startswith("/api/images/"):
        (IMAGES_DIR / card.image.rsplit("/", 1)[-1]).unlink(missing_ok=True)
    session.delete(card)
    session.commit()
    return {"ok": True}


class PictureIn(BaseModel):
    parts: list[PartIn] = Field(min_length=1, max_length=2)


@router.post("/api/books/{book_id}/questions/picture")
def question_picture(book_id: int, body: PictureIn, session: Session = Depends(get_session)) -> dict:
    """A picture of a question as printed (for notes, or to show Socrates)."""
    book = get_book(book_id, session)
    try:
        png = bq.picture(book_path(book), [p.model_dump() for p in body.parts])
    except (ValueError, RuntimeError) as exc:
        raise HTTPException(400, "That question can't be shown.") from exc
    name = f"snip-{uuid.uuid4().hex[:12]}.png"
    (IMAGES_DIR / name).write_bytes(png)
    return {"name": name, "url": f"/api/images/{name}", "page": body.parts[0].page}


# --------------------------------------------------------------------------- in a study session
def _sse(payload: dict) -> str:
    return f"data: {json.dumps(payload)}\n\n"


def question_input(session: Session, card: Card, question: str) -> gem.AskInput:
    """A request about a saved question: its page and the one before (the instructions may be there), and its
    picture when its words alone lose something (formulas, a figure)."""
    book = get_book(card.book_id, session)
    path = book_path(book)
    page = card.page or 1
    pages = pdf_service.range_text(path, max(1, page - 1), page)
    pictures: list[tuple[str, bytes]] = []
    if _place(card).get("picture") and card.image.startswith("/api/images/"):
        f = IMAGES_DIR / card.image.rsplit("/", 1)[-1]
        if f.exists():
            pictures = [("The question as printed in the book:", f.read_bytes())]
    return gem.AskInput(mode="ask", book_title=book.title, question=question, page=page, context_pages=pages, pictures=pictures)


def stream_seeing(inp: gem.AskInput, reply: list[str]) -> Iterator[dict]:
    """The AI's events; with its picture when one is attached, or as text alone when no model could take it."""
    try:
        for event in tutor.stream_answer(inp):
            if "t" in event:
                reply.append(event["t"])
            yield event
        return
    except gem.GeminiError:
        if reply or not inp.pictures:
            raise
    for event in tutor.stream_answer(replace(inp, pictures=[])):
        if "t" in event:
            reply.append(event["t"])
        yield event


def _book_card(session: Session, card_id: int) -> Card:
    card = session.get(Card, card_id)
    if not card or card.origin != "book":
        raise HTTPException(404, "Question not found")
    return card


@router.post("/api/study/questions/{card_id}/answer")
def answer(card_id: int, session: Session = Depends(get_session)) -> StreamingResponse:
    """A saved question's answer: the one it has, or one Socrates writes now (streamed, then kept)."""
    card = _book_card(session, card_id)
    if card.back.strip():
        text = card.back

        def done() -> Iterator[str]:
            yield _sse({"t": text})
            yield _sse({"done": True})

        return StreamingResponse(done(), media_type="text/event-stream")
    label = f" ({card.label})" if card.label else ""
    inp = question_input(
        session,
        card,
        f"Answer this question from the book{label} as a model answer: work it out step by step, as briefly as a good "
        f"answer can be, and end with the final answer clearly. Use the pages for anything the question refers to.\n\nQuestion:\n{card.front}",
    )
    card_ref = card.id

    def run() -> Iterator[str]:
        reply: list[str] = []
        try:
            for event in stream_seeing(inp, reply):
                yield _sse(event)
        except gem.GeminiError as exc:
            yield _sse({"error": str(exc)})
            return
        text = "".join(reply).strip()
        if text:
            with Session(engine) as s:
                c = s.get(Card, card_ref)
                if c and not c.back.strip():
                    c.back = text
                    s.add(c)
                    s.commit()
        yield _sse({"done": True})

    return StreamingResponse(run(), media_type="text/event-stream", headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})
