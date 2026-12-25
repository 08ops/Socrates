"""A summary note made from a book's highlights.

The highlights go to the AI a chapter at a time (a long chapter in parts), each with a little of the text
around it, and come back as study notes: the highlighted points joined up into paragraphs and lists, in the
book's order and in the highlights' own words as far as possible. A reply that leaves out much of the
highlighted wording is asked for once more. Highlighted pictures go in as numbered items (with their caption
and any words in them); the AI marks where each belongs, and the picture itself is put there in the note.

What the AI wrote for each part is kept, keyed by what was highlighted in it, so running it again after
highlighting more only rewrites the parts that changed. The note is rewritten each time unless the student
has changed it, in which case a new one is made. Text only, so Groq and local Qwen can stand in for Gemini.
"""
from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass, field
from pathlib import Path

import pymupdf
from sqlmodel import Session

from ..models import Chapter, Highlight, HighlightRecap, Notebook
from . import gemini_service as gem
from . import tutor
from .formula_sheet import keep_note
from .note_format import clean_reply, drop_added_title, separate_lines
from . import pdf_service
from .pdf_service import clean

TITLE = "Highlights summary"
PART_CHARS = 16_000  # highlights and the text around them per request (about 4k tokens: Groq can take it too)
CONTEXT_CHARS = 220  # of the page's text on each side of a highlight
MIN_COVERAGE = 0.6  # share of the highlights' words a reply must use, or it is asked for again
TEMPERATURE = 0.3
CAPTION_BAND = 0.07  # of the page's height under a picture, where its caption usually is
PICTURE_WIDTH = 360  # pixels, in the note

SYSTEM = """You turn a student's highlights from a book into their study notes: a complete, readable summary of what they highlighted.

You are given the highlights in the book's order. Each one comes with its page, a little of the text just before and after it so you can see what it refers to, and sometimes the student's own note on it.

Some highlights are PICTURES: a figure, diagram, chart or photo the student marked. You can't see them, only their caption and any words in them. Put each one in the notes as a line holding just its marker, like [[PICTURE 3]], where it belongs, and say what it shows only from its caption, its words and the student's note. Never leave a picture out.

Write the notes:
- Build them from the highlights. Keep the highlights' own wording wherever you can: their terms, definitions, figures, names and examples, as they are.
- Join the highlighted points into flowing notes: short paragraphs and bulleted or numbered lists, under ### headings for the topics they cover. Add only the few words needed to link the points and to make each one make sense on its own, taken from the text around the highlights.
- Don't go beyond what was highlighted. Never add points, facts, examples, explanations or opinions that aren't in the highlights or the text around them. Leave out anything the student didn't highlight.
- Keep the book's order. Leave out highlights that repeat one another.
- Work in the student's notes where they belong.
- Make key terms **bold** where they first appear.
- After each paragraph or list item, put the page it comes from, as (p. 12).
- Write formulas in LaTeX between $ signs, like $E = mc^2$.

Reply with the notes in Markdown only: no title, no introduction ("Here are your notes…"), no closing remarks, and no code fences around them."""

REMINDER = (
    "\n\nYour notes must keep the highlights' own wording: use their terms, phrases and figures as they are, "
    "and cover every highlight."
)


@dataclass
class Part:
    """Highlights that go to the AI together: one chapter's, or a piece of a long chapter."""

    heading: str  # the chapter's title; "" when the book has no chapters
    group: int  # which chapter (parts of one chapter share it)
    highlights: list[Highlight] = field(default_factory=list)
    key: str = ""
    piece: int = 1  # of this chapter's parts
    pieces: int = 1

    @property
    def first(self) -> int:
        return self.highlights[0].page

    @property
    def last(self) -> int:
        return self.highlights[-1].page


def _flat(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip()


def is_picture(h: Highlight) -> bool:
    return h.kind == "area"


def _key(highlights: list[Highlight]) -> str:
    data = json.dumps([[h.page, _flat(h.text), _flat(h.note), h.image if is_picture(h) else ""] for h in highlights], ensure_ascii=False)
    return hashlib.sha256(data.encode()).hexdigest()[:32]


def _size(h: Highlight) -> int:
    return len(h.text) + len(h.note) + 2 * CONTEXT_CHARS + 60


def parts(highlights: list[Highlight], chapters: list[Chapter]) -> list[Part]:
    """The highlights in page order, a part per chapter (the top-level ones), split where a chapter is long."""
    marked = sorted((h for h in highlights if h.text.strip() or (is_picture(h) and h.image)), key=lambda h: (h.page, h.id or 0))

    def chapter_of(page: int) -> Chapter | None:
        return next((c for c in chapters if c.start_page <= page <= c.end_page), None)

    out: list[Part] = []
    current: object = object()  # the chapter of the last part (None: pages outside any chapter)
    for h in marked:
        ch = chapter_of(h.page) if chapters else None
        new_chapter = ch is not current
        if new_chapter or sum(map(_size, out[-1].highlights)) + _size(h) > PART_CHARS:
            group = len({p.group for p in out}) if new_chapter else out[-1].group
            heading = (ch.title if ch else "Other pages") if chapters else ""
            out.append(Part(heading, group))
            current = ch
        out[-1].highlights.append(h)
    for p in out:
        p.key = _key(p.highlights)
        same = [q for q in out if q.group == p.group]
        p.piece, p.pieces = same.index(p) + 1, len(same)
    return out


def page_texts(path: Path, pages: set[int]) -> dict[int, str]:
    out: dict[int, str] = {}
    with pymupdf.open(path) as doc:
        for p in sorted(pages):
            if 1 <= p <= doc.page_count:
                out[p] = _flat(clean(doc[p - 1].get_text("text")))
    return out


def captions(path: Path, highlights: list[Highlight]) -> dict[int, str]:
    """The words just under each highlighted picture (where a caption usually is), by highlight id."""
    out: dict[int, str] = {}
    for h in highlights:
        if not is_picture(h) or h.id is None:
            continue
        try:
            x0, _y0, x1, y1 = json.loads(h.rects)[0]
            out[h.id] = pdf_service.clip_text(path, h.page, x0, y1, x1, min(1.0, y1 + CAPTION_BAND))[:300]
        except (ValueError, IndexError, TypeError):
            continue
    return out


_SENTENCE_END = re.compile(r"[.!?][\"'”’)\]]?\s")


def around(page_text: str, text: str) -> tuple[str, str]:
    """A little of the page's text before and after a highlight ("", "" if it can't be found on the page)."""
    flat, t = _flat(page_text), _flat(text)
    low, tl = flat.lower(), t.lower()
    start = low.find(tl)
    end = start + len(t)
    if start < 0 and len(t) > 80:  # the middle may read differently (hyphens, ligatures): find its two ends
        start = low.find(tl[:40])
        tail = low.find(tl[-40:], start) if start >= 0 else -1
        start, end = (start, tail + 40) if tail >= 0 else (-1, -1)
    if start < 0:
        return "", ""
    before = flat[max(0, start - CONTEXT_CHARS) : start]
    after = flat[end : end + CONTEXT_CHARS]
    if start > CONTEXT_CHARS:  # cut mid-text: begin at a sentence if one starts in it
        m = _SENTENCE_END.search(before)
        before = before[m.end() :] if m and before[m.end() :].strip() else "…" + before
    if end + CONTEXT_CHARS < len(flat):
        ends = list(_SENTENCE_END.finditer(after))
        after = after[: ends[-1].end()] if ends else after + "…"
    return before.strip(), after.strip()


def request(book_title: str, part: Part, texts: dict[int, str], under: dict[int, str] | None = None) -> str:
    lines = [f'Book: "{book_title}"']
    if part.heading:
        lines.append(f'Chapter: "{part.heading}"')
    if part.pieces > 1:
        lines.append(f"These are part {part.piece} of {part.pieces} of the chapter's highlights, so start straight in.")
    lines.append("\nThe student's highlights, in the book's order:")
    for n, h in enumerate(part.highlights, 1):
        if is_picture(h):
            lines.append(f"\n[{n}] Page {h.page}: a PICTURE, marker [[PICTURE {n}]]")
            if caption := _flat((under or {}).get(h.id or 0, "")):
                lines.append(f"Under it: {caption}")
            if h.text.strip():
                lines.append(f"Words in it: {_flat(h.text)}")
            if h.note.strip():
                lines.append(f"Student's note: {_flat(h.note)}")
            continue
        before, after = around(texts.get(h.page, ""), h.text)
        lines.append(f"\n[{n}] Page {h.page}")
        if before:
            lines.append(f"Before it: {before}")
        lines.append(f"HIGHLIGHTED: {_flat(h.text)}")
        if after:
            lines.append(f"After it: {after}")
        if h.note.strip():
            lines.append(f"Student's note: {_flat(h.note)}")
    lines.append("\nWrite the notes for these highlights.")
    return "\n".join(lines)


_WORD = re.compile(r"[^\W\d_]{4,}")


def coverage(highlights: list[Highlight], notes: str) -> float:
    """How much of the highlights' wording the notes use: the average, over highlights, of their words found."""
    used = {w.lower() for w in _WORD.findall(notes)}
    shares = []
    for h in highlights:
        if is_picture(h):
            continue
        words = {w.lower() for w in _WORD.findall(h.text)}
        if words:
            shares.append(len(words & used) / len(words))
    return sum(shares) / len(shares) if shares else 1.0


def tidy(reply: str, heading: str, part: Part | None = None) -> str:
    """The reply as notes under the chapter's ## heading: no repeat of that heading, topics at ###, and the
    highlighted pictures where the AI marked them."""
    md = clean_reply(reply)
    if heading:
        md = drop_added_title(md, "", heading)
    md = re.sub(r"^#{1,2}(?=\s)", "###", md, flags=re.MULTILINE)
    if part is not None:
        md = place_pictures(md, part)
    return _space_headings(separate_lines(md)).strip()


_MARKER = re.compile(r"\[\[\s*picture\s*(\d+)\s*\]\]", re.IGNORECASE)


def _picture_md(h: Highlight) -> str:
    return f"![p. {h.page}|{PICTURE_WIDTH}]({h.image})"


def place_pictures(md: str, part: Part) -> str:
    """Each [[PICTURE n]] becomes that picture, on a line of its own; pictures the AI left out go at the end."""
    pictures = {n: h for n, h in enumerate(part.highlights, 1) if is_picture(h)}
    placed: set[int] = set()

    def swap(m: re.Match) -> str:
        n = int(m.group(1))
        if n not in pictures or n in placed:
            return ""
        placed.add(n)
        return f"\n\n{_picture_md(pictures[n])}\n\n"

    md = _MARKER.sub(swap, md)
    missing = [_picture_md(h) for n, h in pictures.items() if n not in placed]
    md = "\n\n".join([md.strip(), *missing]) if missing else md
    return re.sub(r"\n{3,}", "\n\n", md).strip()


def _space_headings(md: str) -> str:
    """A blank line above and below each heading (outside code blocks)."""
    out: list[str] = []
    in_code = after_heading = False
    for line in md.split("\n"):
        if line.lstrip().startswith("```"):
            in_code = not in_code
        heading = not in_code and re.match(r"#{1,6}\s", line) is not None
        if line.strip() and out and out[-1].strip() and (heading or after_heading):
            out.append("")
        out.append(line)
        after_heading = heading
    return "\n".join(out)


def _ask(question: str) -> tuple[str, str | None, str | None]:
    inp = gem.AskInput(mode="highlights", book_title="", question=question, system=SYSTEM, temperature=TEMPERATURE)
    provider = note = None
    pieces: list[str] = []
    for event in tutor.stream_answer(inp):
        if "t" in event:
            pieces.append(event["t"])
        else:
            provider, note = event.get("provider"), event.get("note")
    return "".join(pieces), provider, note


def write_part(book_title: str, part: Part, texts: dict[int, str], under: dict[int, str] | None = None) -> tuple[str, str | None, str | None]:
    """The notes for one part: (Markdown, provider, note). Raises GeminiError if no AI could write them."""
    question = request(book_title, part, texts, under)
    best: tuple[float, str, str | None, str | None] | None = None
    for attempt in range(2):
        reply, provider, note = _ask(question if attempt == 0 else question + REMINDER)
        md = tidy(reply, part.heading, part)
        score = coverage(part.highlights, md) if md else -1.0
        if best is None or score > best[0]:
            best = (score, md, provider, note)
        if score >= MIN_COVERAGE:
            break
    assert best is not None
    if not best[1]:
        raise gem.GeminiError("The AI sent back nothing for these highlights. Please try again.", "unavailable")
    return best[1], best[2], best[3]


# --------------------------------------------------------------------------- what's kept, and the note
def written(recap: HighlightRecap | None) -> dict[str, str]:
    if recap is None:
        return {}
    try:
        data = json.loads(recap.parts)
    except (ValueError, TypeError):
        return {}
    return data if isinstance(data, dict) else {}


def store(recap: HighlightRecap, key: str, markdown: str) -> None:
    recap.parts = json.dumps({**written(recap), key: markdown}, ensure_ascii=False)


def prune(recap: HighlightRecap, current: list[Part]) -> None:
    """Forget what was written for highlights since changed or removed."""
    keep = {p.key for p in current}
    recap.parts = json.dumps({k: v for k, v in written(recap).items() if k in keep}, ensure_ascii=False)


def note_markdown(current: list[Part], done: dict[str, str]) -> str:
    out: list[str] = []
    last: int | None = None
    for p in current:
        md = done.get(p.key)
        if not md:
            continue
        if p.heading and p.group != last:
            out.append(f"## {p.heading}")
        last = p.group
        out.append(md)
    return "\n\n".join(out) + ("\n" if out else "")


def write_note(session: Session, book_id: int, recap: HighlightRecap, current: list[Part]) -> Notebook | None:
    content = note_markdown(current, written(recap))
    if not content:
        return None
    return keep_note(session, book_id, TITLE, content, recap)
