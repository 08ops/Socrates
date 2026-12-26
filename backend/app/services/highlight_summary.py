"""Study notes from a book's highlights, added to a note the student already has (or a new one).

The highlights not yet in the chosen note go to the AI a chapter at a time (a long chapter in parts), each with
the book's text around it, together with what that note already says about the chapter. The AI writes full
study notes on what was highlighted, explaining it from the book's own text, without repeating the note. What
it writes goes at the end of the note's section for that chapter (found by its heading), or into a new section
for the chapter in the book's order. The student's own writing is never changed.

Which highlights are in which note is kept, so running it again only adds what was highlighted since. A reply
that leaves out much of the highlighted wording is asked for once more. Highlighted pictures go in as numbered
items (with their caption and any words in them); the AI marks where each belongs, and the picture is put there.
Text only, so Groq and local Qwen can stand in for Gemini.
"""
from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass, field
from pathlib import Path

import pymupdf

from ..models import Chapter, Highlight, HighlightRecap
from . import gemini_service as gem
from . import tutor
from .note_format import clean_reply, drop_added_title, separate_lines
from . import pdf_service
from .pdf_service import clean

TITLE = "Notes from highlights"  # a new note's title
PART_CHARS = 18_000  # highlights and the text around them per request
CONTEXT_CHARS = 450  # of the page's text on each side of a highlight: enough to explain it from
NOTE_CHARS = 6_000  # of the student's note shown with each request
MIN_COVERAGE = 0.5  # share of the highlights' words a reply must use, or it is asked for again
TEMPERATURE = 0.4
CAPTION_BAND = 0.07  # of the page's height under a picture, where its caption usually is
PICTURE_WIDTH = 360  # pixels, in the note

SYSTEM = """You write a student's study notes from the passages they highlighted in a book, to add to the notes they already have.

You are given what the student's notes already say (about this chapter, or the whole note) when there is anything, then the new highlights in the book's order. Each highlight comes with its page, the book's text just before and after it, and sometimes the student's own note on it.

Write full study notes on what was highlighted, the kind a good student writes to revise from, not a list of quotes or references:
- Explain each highlighted idea properly: what it is, how it works or why it is so, and how it links to the ideas around it. Explain it from the book's text around the highlight, with the book's examples, steps and definitions, and keep the highlights' key terms, definitions, figures and names as the book gives them.
- Stay on what was highlighted. Use the text around the highlights only to explain them; don't bring in other topics from the book, and add nothing from outside it.
- Don't repeat what the student's notes already say. Build on them: add what is new, and where a highlight adds to a point they already have, write it so it reads on from that point.
- Organise the notes under ### headings for the topics, in the book's order. Use short paragraphs, numbered lists for steps, bulleted lists for parts and features, and a table where things are compared. Make key terms **bold** where they first appear. Write formulas in LaTeX between $ signs, like $E = mc^2$.
- Work the student's notes on highlights in where they belong.
- Don't put page numbers in the notes.

Some highlights are PICTURES: a figure, diagram, chart or photo the student marked. You can't see them, only their caption and any words in them. Put each one in the notes as a line holding just its marker, like [[PICTURE 3]], where it belongs, and explain what it shows from its caption, its words and the student's note. Never leave a picture out.

Reply with only the new notes, in Markdown: no title, no introduction ("Here are your notes…"), no closing remarks, no code fences, and don't copy out the notes the student already has."""

REMINDER = (
    "\n\nYour notes must cover every highlight and keep their key terms, phrases and figures as the book gives them."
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


def request(book_title: str, part: Part, texts: dict[int, str], under: dict[int, str] | None = None, existing: str = "") -> str:
    lines = [f'Book: "{book_title}"']
    if part.heading:
        lines.append(f'Chapter: "{part.heading}"')
    if existing.strip():
        lines.append(f'\nWhat the student\'s notes already say:\n"""\n{existing.strip()}\n"""')
    else:
        lines.append("\nThe student has no notes on this yet.")
    if part.pieces > 1:
        lines.append(f"\nThese are part {part.piece} of {part.pieces} of the chapter's new highlights.")
    lines.append("\nThe new highlights, in the book's order:")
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
    lines.append("\nWrite the notes for these highlights, to add to the student's notes.")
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


_PAGE_REF = re.compile(r"\s*\((?:pp?\.|pages?)\s*\d+(?:\s*[-–]\s*\d+)?\)")


def shift_headings(md: str, top: int) -> str:
    """The headings moved up or down together so the biggest is at level `top`."""
    levels = [len(m.group(1)) for m in re.finditer(r"^(#{1,6})\s", md, re.MULTILINE)]
    if not levels:
        return md
    delta = top - min(levels)
    return re.sub(r"^(#{1,6})(?=\s)", lambda m: "#" * max(1, min(6, len(m.group(1)) + delta)), md, flags=re.MULTILINE)


def tidy(reply: str, heading: str, part: Part | None = None) -> str:
    """The reply as notes for under the chapter's heading: no repeat of that heading, topics at ###, no page
    references, and the highlighted pictures where the AI marked them."""
    md = clean_reply(reply)
    if heading:
        md = drop_added_title(md, "", heading)
    md = _PAGE_REF.sub("", shift_headings(md, 3))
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


def write_part(
    book_title: str, part: Part, texts: dict[int, str], under: dict[int, str] | None = None, existing: str = ""
) -> tuple[str, str | None, str | None]:
    """The notes for one part: (Markdown, provider, note). Raises GeminiError if no AI could write them."""
    question = request(book_title, part, texts, under, existing)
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


# --------------------------------------------------------------------------- which highlights are in which note
def is_marked(h: Highlight) -> bool:
    """Something to write up: highlighted words, or a highlighted picture."""
    return bool(h.text.strip()) or (is_picture(h) and bool(h.image))


def highlight_key(h: Highlight) -> str:
    """What a highlight says: when it changes (a note added to it, say), it's written up again."""
    return _key([h])[:16]


def added(recap: HighlightRecap | None) -> dict[str, dict[str, str]]:
    """{note id: {highlight id: its key when it was added}}"""
    try:
        data = json.loads(recap.added) if recap else {}
    except (ValueError, TypeError):
        return {}
    return data if isinstance(data, dict) else {}


def not_in(recap: HighlightRecap | None, note_id: int | None, highlights: list[Highlight]) -> list[Highlight]:
    """The highlights still to add to this note (all of them for a new note)."""
    done = added(recap).get(str(note_id), {}) if note_id else {}
    return [h for h in highlights if is_marked(h) and done.get(str(h.id)) != highlight_key(h)]


def mark_added(recap: HighlightRecap, note_id: int, highlights: list[Highlight]) -> None:
    data = added(recap)
    data.setdefault(str(note_id), {}).update({str(h.id): highlight_key(h) for h in highlights})
    recap.added = json.dumps(data)


# --------------------------------------------------------------------------- the student's note
_HEADING = re.compile(r"^(#{1,6})\s+(.+?)\s*#*\s*$")
_IMAGE = re.compile(r"!\[[^\]]*\]\([^)]*\)")
_NUMBERING = re.compile(r"^\s*(?:(?:chapter|unit|part|section|lecture|topic|week)\s+[\divxlc]+|\d+(?:\.\d+)*)\s*[.:)\-–—]?\s*", re.IGNORECASE)


def is_markdown(content: str) -> bool:
    """Notes from before Markdown are TipTap JSON documents: they can't be added to here."""
    return not (content or "").lstrip().startswith("{")


def _headings(lines: list[str]) -> list[tuple[int, int, str]]:
    """(line, level, text) of each heading outside code blocks."""
    out: list[tuple[int, int, str]] = []
    code = False
    for i, line in enumerate(lines):
        if line.lstrip().startswith("```"):
            code = not code
        elif not code and (m := _HEADING.match(line)):
            out.append((i, len(m.group(1)), m.group(2)))
    return out


def _norm(title: str) -> str:
    t = re.sub(r"[*_`]", "", title)
    return " ".join(re.findall(r"\w+", _NUMBERING.sub("", t).lower()))


def same_title(heading: str, chapter: str) -> bool:
    """A note heading for this chapter: the same words (numbering aside), or the chapter's within it."""
    a, b = _norm(heading), _norm(chapter)
    if not a or not b:
        return False
    return a == b or (len(b) >= 5 and f" {b} " in f" {a} ") or (len(a) >= 5 and f" {a} " in f" {b} ")


def find_section(md: str, chapter: str) -> tuple[int, int, int] | None:
    """(heading line, end line (exclusive), level) of the note's section for this chapter."""
    lines = md.split("\n")
    heads = _headings(lines)
    for n, (i, level, text) in enumerate(heads):
        if same_title(text, chapter):
            end = next((j for j, lv, _t in heads[n + 1 :] if lv <= level), len(lines))
            return i, end, level
    return None


def existing_notes(md: str, chapter: str) -> str:
    """What the note says about the chapter (its section), or the whole note when no section is headed for it."""
    md = _IMAGE.sub("[picture]", md or "")
    sec = find_section(md, chapter) if chapter else None
    text = ("\n".join(md.split("\n")[sec[0] : sec[1]]) if sec else md).strip()
    return text if len(text) <= NOTE_CHARS else text[:NOTE_CHARS].rstrip() + "\n…"


def _join(before: str, block: str, after: str) -> str:
    parts = [p for p in (before.rstrip("\n"), block.strip("\n"), after.lstrip("\n")) if p.strip()]
    return "\n\n".join(parts).rstrip("\n") + "\n"


def add_to_note(md: str, chapter: str, addition: str, chapters: list[str]) -> str:
    """The note with `addition` put at the end of the chapter's section, or in a new section for the chapter,
    before the section of the first later chapter the note has. What was already there isn't changed."""
    md = md or ""
    if not chapter:
        return _join(md, addition, "")
    lines = md.split("\n")
    sec = find_section(md, chapter)
    if sec:
        start, end, level = sec
        while end > start + 1 and not lines[end - 1].strip():
            end -= 1
        return _join("\n".join(lines[:end]), shift_headings(addition, min(6, level + 1)), "\n".join(lines[end:]))
    order = next((n for n, c in enumerate(chapters) if c == chapter), len(chapters))
    later = None
    for i, level, text in _headings(lines):
        n = next((k for k, c in enumerate(chapters) if same_title(text, c)), None)
        if n is not None and n > order:
            later = (i, level)
            break
    level = later[1] if later else 2
    block = f"{'#' * level} {chapter}\n\n{shift_headings(addition, min(6, level + 1))}"
    if later:
        return _join("\n".join(lines[: later[0]]), block, "\n".join(lines[later[0] :]))
    return _join(md, block, "")
