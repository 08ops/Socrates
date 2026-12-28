"""The processes in a book or a set of slides, written into a student's note: steps and a worked example each.

The pages go to the AI a chapter at a time (a long chapter in parts) with what the chosen note already says about
that chapter. A process is anything done or happening in steps: a method to carry out (decimal to binary, solving
an equation, an algorithm) or a sequence of stages (a cycle, a pathway). For each one the AI writes what it is
for, numbered steps and a worked example, with tables for the working and formulas in LaTeX.

The figures on the pages are found here (pictures, and diagrams drawn as lines), cropped and shown to the AI
numbered; where a process needs one, the AI marks the spot and the cropped figure goes into the note there.
Scanned pages and pages with formulas also go as pictures of the whole page. Only Gemini can see pictures:
when no Gemini model can answer, the pages go again as text alone (figures by their words), so Groq and local
Qwen can stand in. What is written goes under the chapter's heading in the note, as notes from highlights do,
and the pages gone through are kept for each note, so running it again carries on where it stopped.
"""
from __future__ import annotations

import json
import re
import uuid
from dataclasses import dataclass, field
from pathlib import Path

import pymupdf

from ..config import IMAGES_DIR
from ..models import Chapter, ProcessScan
from . import gemini_service as gem
from . import highlight_summary as hs
from . import tutor
from .formula_sheet import has_formulas
from .note_format import clean_reply, drop_added_title, separate_lines
from .pdf_service import MIN_PICTURE_PT, MIN_TEXT_CHARS, clean

TITLE = "Processes"  # a new note's title
PART_CHARS = 28_000  # of page text per request
PART_PAGES = 24
PART_FIGURES = 16  # figures shown per request: the biggest when a part has more
PAGE_PICTURES = 10  # whole-page pictures (scanned pages, pages with formulas) per request
PAGE_PICTURE_WIDTH = 1000  # pixels
FIGURE_WIDTH = 900  # pixels a figure is drawn at, for the AI and the note
FIGURE_IN_NOTE = 420  # pixels wide in the note
MIN_FIGURE_SHARE = 0.02  # of the page: smaller is an icon or a logo
MAX_FIGURE_SHARE = 0.85  # of the page: bigger is a background or a scanned page's picture
REPEATED_ON = 3  # a figure in the same place on this many pages is a decoration, or a diagram slides build up
NEIGHBOURS = 6  # pages each side looked at for that
MARGIN = 0.15  # of the page's height, top and bottom: where a template's bands and logos are
SMALL_SHARE = 0.05  # of the page: a figure this small that repeats is a logo
CAPTION_BAND = 0.07  # of the page's height under a figure
TEMPERATURE = 0.3
NONE = "NO PROCESSES"

SYSTEM = f"""You go through a student's course material (lecture slides or a book) and turn every process in it into study notes, to add to the notes they already have.

A process is anything done or happening in steps:
- a method the student must be able to carry out: converting a decimal number to binary, solving a kind of equation, balancing a chemical equation, an algorithm, a calculation, a lab procedure, a proof technique;
- a sequence of stages: how something works or happens, a cycle, a pathway, a life cycle.

For each process write, under a ### heading with its name:
1. One or two sentences on what it does and when it is used.
2. **Steps:** a numbered list. For a method, each step is a clear instruction the student can follow; for stages, what happens at each stage, in order. Keep the material's own terms, rules, conditions and special cases, and give a short reason where a step isn't obvious.
3. **Worked example:** for a method, solve one from start to finish, showing every step with its working, and end with the answer and a check of it where one is possible. Use the material's own example when it has one and work it through fully; otherwise make up a typical one, like an exam would ask. Work it carefully: every figure must be right. For stages that can't be worked through, give a short example of the process happening instead.

Lay working out in a Markdown table where that is clearer (the divisions and remainders when converting to binary, values at each stage, a trace of an algorithm), and use a table where things are compared. Write formulas in LaTeX between $ signs, like $x = \\frac{{-b \\pm \\sqrt{{b^2-4ac}}}}{{2a}}$. Put code, when the material is about programming, in a fenced code block. Make key terms **bold** where they first appear.

FIGURES: pictures from the material come numbered as [FIGURE n]. When a process needs a figure to be understood (a diagram of its stages, a flowchart, a circuit, a graph its steps use, a labelled drawing), put the figure in the notes on a line of its own holding just its marker, like [[FIGURE 2]], where it helps, and say what it shows. Use only figures that belong to a process; leave out logos, decorations and pictures that only illustrate. When a figure is a table, write it as a Markdown table instead.

Only processes the material actually covers: add none from outside it, and leave out what isn't a process (definitions, facts, history) unless a step needs it. Don't repeat a process the student's notes already have; if the notes have it without its steps or a worked example, write only what is missing, under the same name.

If these pages have no process, reply with just: {NONE}

Reply with only the new notes, in Markdown: no title, no introduction ("Here are…"), no closing remarks, no page numbers, and don't wrap the reply in a code fence."""


@dataclass
class Figure:
    page: int
    rect: tuple[float, float, float, float]  # on the page, in points
    words: str = ""  # the words inside it (a diagram's labels)
    caption: str = ""  # the words just under it

    @property
    def area(self) -> float:
        x0, y0, x1, y1 = self.rect
        return (x1 - x0) * (y1 - y0)


@dataclass
class Part:
    """Pages that go to the AI together: one chapter's, or a piece of a long chapter."""

    heading: str  # the chapter's title; "" when the book has no chapters
    pages: list[int] = field(default_factory=list)
    piece: int = 1  # of this chapter's parts
    pieces: int = 1

    @property
    def first(self) -> int:
        return self.pages[0]

    @property
    def last(self) -> int:
        return self.pages[-1]


# --------------------------------------------------------------------------- which pages
def scope_pages(page_count: int, chapters: list[Chapter], scope: str, page: int) -> tuple[list[int], Chapter | None]:
    """The pages to go through: the chapter `page` is in ("chapter"), or the whole book ("book", and when the
    book has no chapters or the page is in none)."""
    if scope == "chapter":
        ch = next((c for c in chapters if c.start_page <= page <= c.end_page), None)
        if ch is not None:
            return list(range(max(1, ch.start_page), min(page_count, ch.end_page) + 1)), ch
    return list(range(1, page_count + 1)), None


def done_pages(scan: ProcessScan | None) -> dict[str, list[int]]:
    """{note id: the pages gone through for it}"""
    try:
        data = json.loads(scan.done) if scan else {}
    except (ValueError, TypeError):
        return {}
    return data if isinstance(data, dict) else {}


def left(scan: ProcessScan | None, note_id: int | None, pages: list[int]) -> list[int]:
    """The pages still to go through for this note (all of them for a new note)."""
    done = set(done_pages(scan).get(str(note_id), [])) if note_id else set()
    return [p for p in pages if p not in done]


def mark_done(scan: ProcessScan, note_id: int, pages: list[int]) -> None:
    data = done_pages(scan)
    data[str(note_id)] = sorted(set(data.get(str(note_id), [])) | set(pages))
    scan.done = json.dumps(data)


def page_sizes(path: Path, pages: list[int]) -> dict[int, int]:
    """Each page's length in characters of text."""
    with pymupdf.open(path) as doc:
        return {p: len(doc[p - 1].get_text("text").strip()) for p in pages if 1 <= p <= doc.page_count}


def parts(pages: list[int], chapters: list[Chapter], sizes: dict[int, int]) -> list[Part]:
    """The pages in order, a part per chapter (the top-level ones), split where a chapter is long."""

    def chapter_of(page: int) -> Chapter | None:
        return next((c for c in chapters if c.start_page <= page <= c.end_page), None)

    out: list[Part] = []
    groups: list[list[Part]] = []
    current: object = object()
    chars = 0
    for p in sorted(pages):
        ch = chapter_of(p) if chapters else None
        size = sizes.get(p, 0)
        if ch is not current:
            heading = (ch.title if ch else "Other pages") if chapters else ""
            out.append(Part(heading))
            groups.append([out[-1]])
            current, chars = ch, 0
        elif len(out[-1].pages) >= PART_PAGES or (out[-1].pages and chars + size > PART_CHARS):
            out.append(Part(out[-1].heading))
            groups[-1].append(out[-1])
            chars = 0
        out[-1].pages.append(p)
        chars += size
    for group in groups:
        for n, part in enumerate(group, 1):
            part.piece, part.pieces = n, len(group)
    return out


# --------------------------------------------------------------------------- what goes to the AI
def _boxes(page: pymupdf.Page) -> list[pymupdf.Rect]:
    """Where a page's pictures and drawn diagrams are, overlapping ones joined into one."""
    shown = page.rect
    area = shown.get_area() or 1
    found = [pymupdf.Rect(info["bbox"]) for info in page.get_image_info()]
    try:
        found += [pymupdf.Rect(r) for r in page.cluster_drawings()]  # diagrams and charts drawn as lines
    except Exception:  # noqa: BLE001 - only an extra
        pass
    boxes = []
    for box in found:
        r = (box * page.rotation_matrix) & shown
        if r.is_empty or r.width < MIN_PICTURE_PT or r.height < MIN_PICTURE_PT or r.get_area() > MAX_FIGURE_SHARE * area:
            continue
        boxes.append(r)
    joined = True
    while joined:  # a picture with arrows drawn over it, a diagram in pieces: one figure
        joined = False
        for i in range(len(boxes)):
            for j in range(i + 1, len(boxes)):
                if (boxes[i] + (-4, -4, 4, 4)).intersects(boxes[j]):
                    boxes[i] = boxes[i] | boxes[j]
                    del boxes[j]
                    joined = True
                    break
            if joined:
                break
    return [b for b in boxes if MIN_FIGURE_SHARE * area <= b.get_area() <= MAX_FIGURE_SHARE * area]


def _words(page: pymupdf.Page, clip: pymupdf.Rect) -> str:
    words = [w for w in page.get_text("words") if clip.contains(pymupdf.Point((w[0] + w[2]) / 2, (w[1] + w[3]) / 2))]
    return hs._flat(clean(" ".join(w[4] for w in words)))


def _spot(rect) -> tuple:
    """Where a figure is, give or take a few points."""
    return tuple(round(v / 6) for v in rect)


def figures(path: Path, pages: list[int]) -> list[Figure]:
    """The figures on these pages, in page order, and only the biggest PART_FIGURES when there are more.

    A figure in the same place on several pages (these and their neighbours) is a slide template's decoration
    when it is small or in the top or bottom margin, and is left out; otherwise it is a diagram that slides build
    up a piece at a time, and only its last (fullest) copy is kept."""
    found: list[Figure] = []
    if not pages:
        return found
    with pymupdf.open(path) as doc:
        wanted = {p for p in pages if 1 <= p <= doc.page_count}
        around = range(max(1, min(pages) - NEIGHBOURS), min(doc.page_count, max(pages) + NEIGHBOURS) + 1)
        repeats: dict[tuple, set[int]] = {}
        for p in around:
            page = doc[p - 1]
            for r in _boxes(page):
                repeats.setdefault(_spot(r), set()).add(p)
                if p in wanted:
                    band = pymupdf.Rect(r.x0, r.y1, r.x1, min(page.rect.y1, r.y1 + CAPTION_BAND * page.rect.height))
                    found.append(Figure(p, (r.x0, r.y0, r.x1, r.y1), _words(page, r)[:300], _words(page, band)[:200]))
        height, area = doc[0].rect.height or 1, doc[0].rect.get_area() or 1

    def decoration(f: Figure) -> bool:
        middle = (f.rect[1] + f.rect[3]) / 2 / height
        return f.area < SMALL_SHARE * area or middle < MARGIN or middle > 1 - MARGIN

    kept: list[Figure] = []
    for f in found:
        on = repeats[_spot(f.rect)]
        if len(on) >= REPEATED_ON and (decoration(f) or f.page != max(p for p in on if p in wanted)):
            continue
        kept.append(f)
    found = kept
    if len(found) > PART_FIGURES:
        keep = set(map(id, sorted(found, key=lambda f: f.area, reverse=True)[:PART_FIGURES]))
        found = [f for f in found if id(f) in keep]
    return found


def figure_png(path: Path, fig: Figure) -> bytes:
    with pymupdf.open(path) as doc:
        page = doc[fig.page - 1]
        clip = (pymupdf.Rect(fig.rect) + (-4, -4, 4, 4)) & page.rect
        zoom = min(3.0, max(1.5, FIGURE_WIDTH / max(clip.width, 1)))
        # The rect is on the page as shown; the clip is in the page's own (unrotated) space.
        clip = clip * page.derotation_matrix
        return page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), clip=clip).tobytes("png")


def material(path: Path, pages: list[int]) -> tuple[list[tuple[int, str]], list[tuple[int, bytes]]]:
    """Each page's text, and pictures of the pages its text loses something on (scanned, or with formulas)."""
    texts: list[tuple[int, str]] = []
    pictures: list[tuple[int, bytes]] = []
    with pymupdf.open(path) as doc:
        for p in pages:
            if not 1 <= p <= doc.page_count:
                continue
            page = doc[p - 1]
            text = clean(page.get_text("text")).strip()
            texts.append((p, text))
            if len(pictures) < PAGE_PICTURES and (len(text) < MIN_TEXT_CHARS or has_formulas(page)):
                zoom = PAGE_PICTURE_WIDTH / max(page.rect.width, 1)
                pictures.append((p, page.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom)).tobytes("jpg", jpg_quality=80)))
    return texts, pictures


def request(book_title: str, part: Part, texts: list[tuple[int, str]], figs: list[Figure], pictured: list[int], existing: str = "", seen: bool = True) -> str:
    """The request for one part. `seen`: the pictures go with it (Gemini); otherwise figures are known by their words."""
    lines = [f'Material: "{book_title}"']
    if part.heading:
        lines.append(f'Chapter: "{part.heading}"')
    if existing.strip():
        lines.append(f'\nWhat the student\'s notes already say:\n"""\n{existing.strip()}\n"""')
    else:
        lines.append("\nThe student has no notes on this yet.")
    where = f"pages {part.first}–{part.last}" if part.first != part.last else f"page {part.first}"
    if part.pieces > 1:
        lines.append(f"\nThese are {where}, part {part.piece} of {part.pieces} of the chapter.")
    lines.append(f"\nThe material, {where}:")
    for p, text in texts:
        if text:
            lines.append(f"\n--- page {p} ---\n{text}")
        else:
            lines.append(f"\n--- page {p} --- (no text{': see its picture' if seen and p in pictured else ''})")
    if seen and pictured:
        lines.append(f"\nPictures of pages {', '.join(map(str, pictured))} are attached too, for their formulas and anything the text loses.")
    if figs:
        lines.append("\nThe figures you can put in the notes" + (" (their pictures are attached):" if seen else " (you can't see them, only their words):"))
        for n, f in enumerate(figs, 1):
            bits = [f"[FIGURE {n}] on page {f.page}"]
            if f.words:
                bits.append(f"words in it: {f.words}")
            if f.caption:
                bits.append(f"under it: {f.caption}")
            lines.append(". ".join(bits))
    lines.append(f"\nWrite the notes for every process on these pages, to add to the student's notes, or reply {NONE}.")
    return "\n".join(lines)


def _ask(question: str, pictures: list[tuple[str, bytes]]) -> tuple[str, str | None, str | None]:
    inp = gem.AskInput(mode="processes", book_title="", question=question, system=SYSTEM, temperature=TEMPERATURE, pictures=pictures)
    provider = note = None
    pieces: list[str] = []
    for event in tutor.stream_answer(inp):
        if "t" in event:
            pieces.append(event["t"])
        else:
            provider, note = event.get("provider"), event.get("note")
    return "".join(pieces), provider, note


# --------------------------------------------------------------------------- the reply
_MARKER = re.compile(r"\[\[?\s*figure\s*(\d+)\s*\]?\]", re.IGNORECASE)


def is_none(reply: str) -> bool:
    return re.sub(r"[\s.*_`]", "", reply).upper() == NONE.replace(" ", "")


def place_figures(md: str, figs: list[Figure], save) -> str:
    """Each [[FIGURE n]] becomes that figure, on a line of its own (`save(fig)` gives its URL); a figure is put in
    once, and markers for figures there aren't are dropped."""
    placed: set[int] = set()

    def swap(m: re.Match) -> str:
        n = int(m.group(1))
        if not 1 <= n <= len(figs) or n in placed:
            return ""
        placed.add(n)
        fig = figs[n - 1]
        return f"\n\n![p. {fig.page}|{FIGURE_IN_NOTE}]({save(fig)})\n\n"

    md = _MARKER.sub(swap, md)
    return re.sub(r"\n{3,}", "\n\n", md).strip()


def tidy(reply: str, heading: str, figs: list[Figure], save) -> str:
    """The reply as notes for under the chapter's heading: processes at ###, no page references, figures in."""
    md = clean_reply(reply)
    if is_none(md):
        return ""
    md = re.sub(rf"\n+\s*{NONE}\s*$", "", md)  # "…the notes. NO PROCESSES" at the end of real notes
    if heading:
        md = drop_added_title(md, "", heading)
    md = hs._PAGE_REF.sub("", hs.shift_headings(md, 3))
    md = place_figures(md, figs, save)
    return hs._space_headings(separate_lines(md)).strip()


def count(md: str) -> int:
    """How many processes: the top headings of what was written."""
    levels = [len(m.group(1)) for m in re.finditer(r"^(#{1,6})\s", md, re.MULTILINE)]
    return levels.count(min(levels)) if levels else (1 if md.strip() else 0)


def save_figure(path: Path, fig: Figure) -> str:
    name = f"process-{uuid.uuid4().hex[:12]}.png"
    (IMAGES_DIR / name).write_bytes(figure_png(path, fig))
    return f"/api/images/{name}"


def write_part(path: Path, book_title: str, part: Part, existing: str = "") -> tuple[str, str | None, str | None]:
    """The notes for one part's processes: (Markdown, "" when there are none; provider; note). Raises
    GeminiError if no AI could answer."""
    texts, page_pics = material(path, part.pages)
    figs = figures(path, part.pages)
    pictured = [p for p, _ in page_pics]
    pictures = [(f"[Picture of page {p}]", img) for p, img in page_pics]
    pictures += [(f"[FIGURE {n}] on page {f.page}:", figure_png(path, f)) for n, f in enumerate(figs, 1)]
    try:
        reply, provider, note = _ask(request(book_title, part, texts, figs, pictured, existing, seen=bool(pictures)), pictures)
    except gem.GeminiError:
        if not pictures:
            raise
        # No Gemini model could take the pictures: the text alone, which Groq or local Qwen can read.
        reply, provider, note = _ask(request(book_title, part, texts, figs, [], existing, seen=False), [])
    return tidy(reply, part.heading, figs, lambda f: save_figure(path, f)), provider, note
