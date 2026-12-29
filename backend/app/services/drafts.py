"""Drafts: what a feature wrote for a note, shown to the student before it goes in, and changed by the AI on request.

Revising: the draft goes to the AI with the course material it was written from (the pages' text, and the figures
on them, so one can be added) and what the student asked for; the AI sends the whole draft back, changed. Pictures
already in it go as [[IMAGE n]], so their links can't be mangled, and come back where the AI left them. A draft in
parts (a chapter each) goes with a marker line before each part, which the reply must keep; a long one goes in
groups of parts. Only Gemini can see the figures: when no Gemini model can answer, the request goes again as text.

Applying: each part goes under its chapter's heading in the note (or a new note), as notes from highlights and
processes always have, and what it was made from (highlights, pages) is counted as added to that note.
"""
from __future__ import annotations

import json
import re
from collections.abc import Iterator
from pathlib import Path

import pymupdf
from sqlmodel import Session, select

from ..config import IMAGES_DIR
from ..models import ChatMessage, Draft, HighlightRecap, Notebook, ProcessScan, Summary, now
from . import gemini_service as gem
from . import highlight_summary as hs
from . import processes as pr
from . import tutor
from .note_format import clean_reply, separate_lines
from .pdf_service import clean

GROUP_CHARS = 24_000  # of draft per request: a longer draft goes in groups of parts
MATERIAL_CHARS = 30_000  # of course material per request
FIGURES = 8  # figures from the material shown per request: the biggest when there are more
TEMPERATURE = 0.3
HISTORY = 20  # earlier versions kept for Undo (by the page)

SYSTEM = """You change a student's study notes the way they ask, before the notes go into their notebook.

You get the notes, the course material they were written from, and the student's request. Do what the request asks, and nothing else: keep everything it doesn't touch as it is, word for word. Keep the notes' style: Markdown, the same heading levels, numbered steps, tables, formulas in LaTeX between $ signs. Base anything you add on the material; where the material doesn't cover it, add only what is standard and correct, and keep it short. Every figure in a worked example must be right.

PICTURES: a line holding just [[IMAGE n]] is a picture already in the notes. Keep each where it is, unless the request is about it (to move it or take it out). Pictures from the material may come numbered as [FIGURE n]: to add one, put its marker, like [[FIGURE 2]], on a line of its own where it helps.

PARTS: the notes come in parts, each starting with a line like === PART 1: Cells ===. Reply with every part, in the same order, each under its marker line copied exactly, with its whole text after your changes (as it was, if the request doesn't touch it).

Reply with only the notes: no introduction, no remarks about what you changed, and don't wrap them in a code fence."""


class LostParts(Exception):
    """The reply didn't keep the parts apart, so they can't be put back where they go."""


# --------------------------------------------------------------------------- stored drafts
def load(text: str, default):
    try:
        value = json.loads(text or "")
    except (ValueError, TypeError):
        return default
    return value if isinstance(value, type(default)) else default


def parts_of(d: Draft) -> list[dict]:
    return [
        {"heading": str(p.get("heading") or ""), "markdown": str(p.get("markdown") or ""), "pages": [int(x) for x in (p.get("pages") or [])][:2]}
        for p in load(d.parts, [])
        if isinstance(p, dict)
    ]


def marks_of(d: Draft) -> dict:
    return load(d.marks, {})


def of_kind(session: Session, book_id: int, kind: str) -> Draft | None:
    return session.exec(select(Draft).where(Draft.book_id == book_id, Draft.kind == kind)).first()


def add_part(d: Draft, heading: str, markdown: str, pages: list[int]) -> None:
    parts = parts_of(d)
    parts.append({"heading": heading, "markdown": markdown, "pages": [min(pages), max(pages)] if pages else []})
    d.parts = json.dumps(parts)
    d.updated_at = now()


def add_marks(d: Draft, highlights: dict[str, str] | None = None, pages: list[int] | None = None) -> None:
    marks = marks_of(d)
    if highlights:
        marks.setdefault("highlights", {}).update(highlights)
    if pages:
        marks["pages"] = sorted(set(marks.get("pages", [])) | set(pages))
    d.marks = json.dumps(marks)


def pending_highlights(d: Draft | None, note_id: int | None) -> dict[str, str]:
    """Highlights already written up in a draft for this note: {id: key}."""
    return marks_of(d).get("highlights", {}) if d is not None and d.note_id == note_id else {}


def pending_pages(d: Draft | None, note_id: int | None) -> set[int]:
    """Pages already gone through in a draft for this note."""
    return set(marks_of(d).get("pages", [])) if d is not None and d.note_id == note_id else set()


def apply(session: Session, d: Draft, chapters: list[str]) -> Notebook:
    """Put the draft into its note (made now if it's a new one), count what it was made from as added to that
    note, and drop the draft. The caller commits."""
    note = session.get(Notebook, d.note_id) if d.note_id else None
    if note is None:
        note = Notebook(book_id=d.book_id, title=d.title)
    parts = [p for p in parts_of(d) if p["markdown"].strip()]
    # A new note named after its one chapter doesn't need the chapter's heading again.
    alone = d.note_id is None and len(parts) == 1 and hs.same_title(parts[0]["heading"], d.title or "")
    content = note.content or ""
    for i, part in enumerate(parts):
        block = [part["markdown"].strip()]
        if i == 0 and d.before.strip():
            block.insert(0, d.before.strip())
        if i == len(parts) - 1 and d.after.strip():
            block.append(d.after.strip())
        content = hs.add_to_note(content, "" if alone else part["heading"], "\n\n".join(block), chapters)
    note.content = content
    note.updated_at = now()
    session.add(note)
    session.flush()

    marks = marks_of(d)
    if marks.get("highlights"):
        recap = session.get(HighlightRecap, d.book_id) or HighlightRecap(book_id=d.book_id)
        added = hs.added(recap)
        added.setdefault(str(note.id), {}).update(marks["highlights"])
        recap.added, recap.note_id, recap.updated_at = json.dumps(added), note.id, now()
        session.add(recap)
    if marks.get("pages"):
        scan = session.get(ProcessScan, d.book_id) or ProcessScan(book_id=d.book_id)
        pr.mark_done(scan, note.id, [int(p) for p in marks["pages"]])
        scan.note_id, scan.updated_at = note.id, now()
        session.add(scan)
    session.delete(d)
    return note


# --------------------------------------------------------------------------- pictures made for drafts
_MADE = re.compile(r"/api/images/((?:process|figure)-[0-9a-f]{12}\.png)")


def images_in(text: str) -> set[str]:
    """The figures cut out of the material that a text shows."""
    return set(_MADE.findall(text or ""))


def forget(session: Session, names: set[str]) -> None:
    """Delete these cut-out figures, except any a note, a chat answer, a summary or a draft still shows."""
    if not names:
        return
    used: set[str] = set()
    for column in (Notebook.content, ChatMessage.content, Summary.content, Draft.parts):
        for text in session.exec(select(column)):  # type: ignore[call-overload]
            used |= images_in(text)
    for name in names - used:
        (IMAGES_DIR / name).unlink(missing_ok=True)


# --------------------------------------------------------------------------- revising
_IMAGE = re.compile(r"!\[[^\]\n]*\]\([^)\n]*\)")
_IMAGE_MARK = re.compile(r"\[\[\s*image\s*(\d+)\s*\]\]", re.IGNORECASE)
_PART = re.compile(r"^[ \t]*={3,}[ \t]*part[ \t]+(\d+)\b[^\n]*$", re.IGNORECASE | re.MULTILINE)


def protect(texts: list[str]) -> tuple[list[str], list[str]]:
    """Each picture becomes [[IMAGE n]] on a line of its own (numbered across all the texts); the pictures."""
    images: list[str] = []

    def swap(m: re.Match) -> str:
        images.append(m.group(0).strip())
        return f"\n\n[[IMAGE {len(images)}]]\n\n"

    around = re.compile(r"[ \t]*" + _IMAGE.pattern + r"[ \t]*")
    return [re.sub(r"\n{3,}", "\n\n", around.sub(swap, t)).strip() for t in texts], images


def restore(text: str, images: list[str]) -> str:
    """[[IMAGE n]] back to its picture, on a line of its own; each picture once, unknown numbers dropped."""
    placed: set[int] = set()

    def swap(m: re.Match) -> str:
        n = int(m.group(1))
        if not 1 <= n <= len(images) or n in placed:
            return ""
        placed.add(n)
        return f"\n\n{images[n - 1]}\n\n"

    around = re.compile(r"[ \t]*" + _IMAGE_MARK.pattern + r"[ \t]*", re.IGNORECASE)
    return re.sub(r"\n{3,}", "\n\n", around.sub(swap, text)).strip()


def groups(parts: list[dict]) -> list[list[int]]:
    """The parts in runs of at most GROUP_CHARS (a longer part on its own)."""
    out: list[list[int]] = []
    size = 0
    for i, p in enumerate(parts):
        n = len(p["markdown"])
        if out and size + n <= GROUP_CHARS:
            out[-1].append(i)
            size += n
        else:
            out.append([i])
            size = n
    return out


def split_reply(reply: str, n: int) -> list[str]:
    """The reply's parts, in order. Raises LostParts if they aren't all there under their markers."""
    reply = clean_reply(reply)
    marks = list(_PART.finditer(reply))
    if not marks:
        if n == 1 and reply:
            return [reply]
        raise LostParts
    if [int(m.group(1)) for m in marks] != list(range(1, n + 1)):
        raise LostParts
    ends = [m.start() for m in marks[1:]] + [len(reply)]
    return [reply[m.end() : end].strip() for m, end in zip(marks, ends)]


def material(path: Path, pages: list[int]) -> tuple[list[tuple[int, str]], list[pr.Figure]]:
    """The pages' text, up to MATERIAL_CHARS, and the biggest FIGURES figures on the pages that fit."""
    texts: list[tuple[int, str]] = []
    size = 0
    with pymupdf.open(path) as doc:
        for p in pages:
            if not 1 <= p <= doc.page_count:
                continue
            text = clean(doc[p - 1].get_text("text")).strip()
            if texts and size + len(text) > MATERIAL_CHARS:
                break
            texts.append((p, text[:MATERIAL_CHARS]))
            size += len(text)
    found = pr.figures(path, [p for p, _ in texts])
    keep = set(map(id, sorted(found, key=lambda f: f.area, reverse=True)[:FIGURES]))
    return texts, [f for f in found if id(f) in keep]


def request(texts: list[str], headings: list[str], instruction: str, pages: list[tuple[int, str]], figs: list[pr.Figure], seen: bool) -> str:
    lines: list[str] = []
    if pages:
        first, last = pages[0][0], pages[-1][0]
        lines.append(f"The course material, {'page ' + str(first) if first == last else f'pages {first}–{last}'}:")
        lines += [f"\n--- page {p} ---\n{t}" for p, t in pages if t]
    else:
        lines.append("(No course material: the notes are the student's own.)")
    if figs and seen:
        lines.append("\nThe figures you can add (their pictures are attached):")
        for n, f in enumerate(figs, 1):
            bits = [f"[FIGURE {n}] on page {f.page}"]
            if f.words:
                bits.append(f"words in it: {f.words}")
            if f.caption:
                bits.append(f"under it: {f.caption}")
            lines.append(". ".join(bits))
    lines.append("\nThe notes:")
    for n, (text, heading) in enumerate(zip(texts, headings), 1):
        lines.append(f"\n=== PART {n}{': ' + heading if heading else ''} ===\n{text}")
    lines.append(f"\nThe student's request: {instruction.strip()}")
    return "\n".join(lines)


def _stream(question: str, pictures: list[tuple[str, bytes]], plain: str, reply: list[str]) -> Iterator[dict]:
    """The AI's events for a request; `reply` collects its text. Returns whether the pictures were seen: when no
    Gemini model could take them and nothing was written yet, the request goes again as text alone."""
    inp = gem.AskInput(mode="revise", book_title="", question=question, system=SYSTEM, temperature=TEMPERATURE, pictures=pictures)
    try:
        for event in tutor.stream_answer(inp):
            if "t" in event:
                reply.append(event["t"])
            yield event
        return bool(pictures)
    except gem.GeminiError:
        if reply or not pictures:
            raise
    for event in tutor.stream_answer(gem.AskInput(mode="revise", book_title="", question=plain, system=SYSTEM, temperature=TEMPERATURE)):
        if "t" in event:
            reply.append(event["t"])
        yield event
    return False


def revise(parts: list[dict], instruction: str, path: Path | None) -> Iterator[dict]:
    """Change the draft as the student asked. Yields {"group", "of"} before each group of parts, the AI's
    {"provider"}, {"note"} and {"t"} events, then {"parts": the changed parts}. Raises GeminiError, or LostParts."""
    out = [dict(p) for p in parts]
    runs = groups(parts)
    for g, run in enumerate(runs, 1):
        yield {"group": g, "of": len(runs)}
        chosen = [parts[i] for i in run]
        texts, images = protect([p["markdown"] for p in chosen])
        pages = sorted({q for p in chosen if len(p.get("pages") or []) == 2 for q in range(p["pages"][0], p["pages"][1] + 1)})
        page_texts, figs = material(path, pages) if path and pages else ([], [])
        pictures = [(f"[FIGURE {n}] on page {f.page}:", pr.figure_png(path, f)) for n, f in enumerate(figs, 1)] if path else []
        headings = [p["heading"] for p in chosen]
        reply: list[str] = []
        seen = yield from _stream(
            request(texts, headings, instruction, page_texts, figs, seen=True),
            pictures,
            request(texts, headings, instruction, page_texts, figs, seen=False),
            reply,
        )
        pieces = split_reply("".join(reply), len(chosen))
        shown = figs if seen else []
        for i, piece in zip(run, pieces):
            md = restore(piece, images)
            md = pr.place_figures(md, shown, lambda f: pr.save_figure(path, f))  # stray markers go when none were seen
            out[i]["markdown"] = separate_lines(md).strip()
    yield {"parts": out}
