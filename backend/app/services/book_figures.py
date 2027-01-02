"""The pictures, diagrams and charts printed on a book's page, found without AI so the reader can mark them:
each one's place, and its caption ("Figure 2.1: State diagram.") when it has one."""

import re
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path

import pymupdf

from . import processes
from .pdf_service import clean

# "Figure 2.1", "Fig. 3", "Table 4-2", "Diagram 7a": the start of a caption.
LABEL = re.compile(
    r"^((?:fig(?:ure)?|table|diagram|chart|graph|plate|exhibit|illustration|map|photo)\.?\s*\d+(?:[.\-–]\d+)*[a-z]?)(?=$|[\s.:)—–-])",
    re.IGNORECASE,
)
CAPTION_GAP = 0.08  # of the page's height: how far under (or over) a figure its caption can start
CAPTION_CHARS = 200
PAD_PT = 4  # around a figure, so its picture doesn't cut its edges off
MAX_DRAWN = 0.6  # of the page's height: the most a figure put together from small drawings can take
LABEL_REACH = 14  # points: how far from a diagram's drawings its labels can be


def find(path: Path, page: int) -> list[dict]:
    """The figures on a page, top to bottom: {box: [x0, y0, x1, y1] as fractions of the page as shown, label, caption}."""
    try:
        return [dict(f) for f in _find(str(path), path.stat().st_mtime, page)]
    except (ValueError, IndexError, RuntimeError):
        return []


@lru_cache(maxsize=256)
def _find(path: str, mtime: float, page: int) -> tuple:
    figs = [pymupdf.Rect(f.rect) for f in processes.figures(Path(path), [page])]
    with pymupdf.open(path) as doc:
        pg = doc[page - 1]
        shown = pg.rect
        lines = _lines(pg)
        body = _body(lines, shown)
        captions = _captions(lines)
        found: list[tuple[pymupdf.Rect, Caption | None]] = []
        used: set[int] = set()
        for r in figs:
            cap = _caption_of(captions, r, shown, used)
            if cap:
                used.add(cap.first)
            found.append((_labelled(r, r, lines, body, captions, (shown.y0, shown.y1)), cap))
        # A captioned figure nothing was found beside: a diagram drawn small, in pieces, with its labels as text.
        if captions and len(used) < len(captions):
            shapes = _shapes(pg)
            for cap in captions:
                if cap.first in used:
                    continue
                r = _drawn(cap, lines, body, captions, shapes, shown)
                if r and not any(_covers(r, f) for f, _ in found):
                    used.add(cap.first)
                    found.append((r, cap))
    out = []
    for r, cap in sorted(found, key=lambda f: (round(f[0].y0), f[0].x0)):
        box = (r + (-PAD_PT, -PAD_PT, PAD_PT, PAD_PT)) & shown
        frac = [
            round((box.x0 - shown.x0) / shown.width, 5),
            round((box.y0 - shown.y0) / shown.height, 5),
            round((box.x1 - shown.x0) / shown.width, 5),
            round((box.y1 - shown.y0) / shown.height, 5),
        ]
        out.append((("box", frac), ("label", cap.label if cap else ""), ("caption", cap.text if cap else "")))
    return tuple(out)


@dataclass
class Line:
    rect: pymupdf.Rect
    text: str
    block: int


@dataclass
class Caption:
    first: int  # its first line's index
    label: str  # "Figure 2.1"
    text: str  # all of it
    rect: pymupdf.Rect  # all its lines

    @property
    def above(self) -> bool:
        """Tables have their caption over them; figures under."""
        return self.label.lower().startswith("table")


def _lines(pg: pymupdf.Page) -> list[Line]:
    """Each line of text on the page as shown: where it is, its words and which block it's in."""
    out = []
    # Without the pictures' data: it takes most of a second on a page of photos, and only the words are wanted.
    for b, block in enumerate(pg.get_text("dict", flags=pymupdf.TEXTFLAGS_DICT & ~pymupdf.TEXT_PRESERVE_IMAGES).get("blocks", [])):
        for line in block.get("lines", []):
            text = clean("".join(s.get("text", "") for s in line.get("spans", []))).strip()
            if text:
                out.append(Line(pymupdf.Rect(line["bbox"]) * pg.rotation_matrix, text, b))
    return out


def _captions(lines: list[Line]) -> list[Caption]:
    """The page's captions: a line starting "Figure 2.1" (not "Figure 2.1 shows…", which is prose) and the lines
    of its block that follow close under it."""
    out = []
    for i, ln in enumerate(lines):
        m = LABEL.match(ln.text)
        if not m or re.match(r"\s+[a-z]", ln.text[m.end():]):
            continue
        text, rect = ln.text, pymupdf.Rect(ln.rect)
        for nxt in lines[i + 1:]:
            if nxt.block != ln.block or nxt.rect.y0 - rect.y1 > ln.rect.height or len(text) >= CAPTION_CHARS or LABEL.match(nxt.text):
                break
            text = text[:-1] + nxt.text if text.endswith("-") else f"{text} {nxt.text}"
            rect |= nxt.rect
        out.append(Caption(i, m.group(1), text[:CAPTION_CHARS].strip(), rect))
    return out


def _caption_of(captions: list[Caption], fig: pymupdf.Rect, shown: pymupdf.Rect, used: set[int]) -> Caption | None:
    """The caption nearest under a figure, or else over it. Words inside the figure (a diagram's labels) aren't one."""
    gap = CAPTION_GAP * shown.height
    wide = fig.width * 0.25
    near = [c for c in captions if c.rect.x1 > fig.x0 - wide and c.rect.x0 < fig.x1 + wide and not fig.contains((c.rect.tl + c.rect.br) / 2)]
    under = sorted((c for c in near if fig.y1 - 2 <= c.rect.y0 <= fig.y1 + gap), key=lambda c: c.rect.y0)
    over = sorted((c for c in near if fig.y0 - gap <= c.rect.y1 <= fig.y0 + 2), key=lambda c: -c.rect.y1)
    # Figures side by side share one caption; a caption already taken is still theirs if nothing else is.
    for c in [*under, *over]:
        if c.first not in used:
            return c
    return (under or over or [None])[0]


def _shapes(pg: pymupdf.Page) -> list[pymupdf.Rect]:
    """Every picture and piece of drawing on the page as shown, however small, but not rules across the page."""
    shown = pg.rect
    found = [pymupdf.Rect(info["bbox"]) for info in pg.get_image_info()]
    try:
        found += [pymupdf.Rect(r) for r in pg.cluster_drawings()]
    except Exception:  # noqa: BLE001 - only an extra
        pass
    out = []
    for box in found:
        r = (box * pg.rotation_matrix) & shown
        if r.is_empty or min(r.width, r.height) < 2.5 or r.get_area() > processes.MAX_FIGURE_SHARE * shown.get_area():
            continue
        if r.width > 0.8 * shown.width and r.height < 6:
            continue  # a rule under a running head
        out.append(r)
    return out


def _body(lines: list[Line], shown: pymupdf.Rect) -> set[int]:
    """The blocks of the page's running text: those with a line across the column. A diagram's labels are short."""
    left = min((ln.rect.x0 for ln in lines), default=shown.x0)
    right = max((ln.rect.x1 for ln in lines), default=shown.x1)
    return {ln.block for ln in lines if ln.rect.width >= 0.6 * (right - left)}


def _labelled(box: pymupdf.Rect, drawn: pymupdf.Rect, lines: list[Line], body: set[int], captions: list[Caption], band: tuple[float, float]) -> pymupdf.Rect:
    """A figure with its labels: text beside its drawings that isn't the body's or a caption's."""
    box = pymupdf.Rect(box)
    for ln in lines:
        mid = (ln.rect.y0 + ln.rect.y1) / 2
        if (
            ln.block not in body
            and not any(c.rect.intersects(ln.rect) for c in captions)
            and band[0] <= mid <= band[1]
            and drawn.y0 - LABEL_REACH <= mid <= drawn.y1 + LABEL_REACH
            and ln.rect.x1 > drawn.x0 - 3 * LABEL_REACH
            and ln.rect.x0 < drawn.x1 + 3 * LABEL_REACH
        ):
            box |= ln.rect
    return box


def _drawn(cap: Caption, lines: list[Line], body: set[int], captions: list[Caption], shapes: list[pymupdf.Rect], shown: pymupdf.Rect) -> pymupdf.Rect | None:
    """The figure a caption belongs to, from the drawings between it and the text before (or after) it, and the
    labels beside those drawings. The body's text isn't part of it."""
    reach = MAX_DRAWN * shown.height
    for up in (not cap.above, cap.above):
        if up:
            top = max([ln.rect.y1 for ln in lines if ln.block in body and ln.block != lines[cap.first].block and ln.rect.y1 <= cap.rect.y0], default=shown.y0)
            band = (max(top, cap.rect.y0 - reach), cap.rect.y0)
        else:
            end = min([ln.rect.y0 for ln in lines if ln.block in body and ln.block != lines[cap.first].block and ln.rect.y0 >= cap.rect.y1], default=shown.y1)
            band = (cap.rect.y1, min(end, cap.rect.y1 + reach))
        parts = [s for s in shapes if band[0] - 1 <= s.y0 and s.y1 <= band[1] + 1]
        if not parts:
            continue
        drawn = pymupdf.Rect(parts[0])
        for s in parts[1:]:
            drawn |= s
        box = _labelled(drawn, drawn, lines, body, captions, band)
        if box.width >= processes.MIN_PICTURE_PT and box.height >= 12:
            return box
    return None


def _covers(a: pymupdf.Rect, b: pymupdf.Rect) -> bool:
    """Whether one box mostly covers the other."""
    i = a & b
    return not i.is_empty and i.get_area() >= 0.5 * min(a.get_area(), b.get_area())
