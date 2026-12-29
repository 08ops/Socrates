"""Everything that reads PDFs: metadata, outline -> chapter ranges, text, page images."""
from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path

import pymupdf

# Text shorter than this on a page means "probably a scanned image".
MIN_TEXT_CHARS = 25


def clean(text: str) -> str:
    """Page text as words: no-break spaces (which some fonts give for every space) become plain ones."""
    return text.replace("\xa0", " ")


@dataclass
class ChapterRange:
    title: str
    level: int
    start_page: int  # 1-based inclusive
    end_page: int  # 1-based inclusive


@dataclass
class BookMeta:
    title: str
    page_count: int
    has_text: bool
    chapters: list[ChapterRange]


def _clean_title(raw: str | None, fallback: str) -> str:
    title = (raw or "").strip()
    title = re.sub(r"^Microsoft (Word|PowerPoint) - ", "", title)
    title = re.sub(r"\.(docx?|pptx?|pdf)$", "", title, flags=re.I)
    if len(title) < 3 or title.lower() in {"untitled", "title"}:
        title = fallback
    return title[:200]


def chapters_from_toc(toc: list[list], page_count: int) -> list[ChapterRange]:
    """Turn PyMuPDF's [[level, title, page], ...] into page ranges.

    Each entry runs until the page before the next entry at the same or a higher
    (smaller number) level; the last ones run to the end of the book.
    """
    entries = []
    for item in toc:
        level, title, page = int(item[0]), str(item[1]).strip(), int(item[2])
        if not title or page < 1 or page > page_count:
            continue
        entries.append((level, title, page))

    ranges: list[ChapterRange] = []
    for i, (level, title, start) in enumerate(entries):
        end = page_count
        for next_level, _t, next_start in entries[i + 1 :]:
            if next_level <= level:
                end = next_start - 1
                break
        ranges.append(ChapterRange(title=title, level=level, start_page=start, end_page=max(end, start)))
    return ranges


def read_meta(path: Path, original_name: str) -> BookMeta:
    # Open from memory so a broken file never stays locked on disk (Windows).
    with pymupdf.open(stream=path.read_bytes(), filetype="pdf") as doc:
        if doc.needs_pass:
            raise ValueError("This PDF is password protected.")
        page_count = doc.page_count
        if page_count == 0:
            raise ValueError("This PDF has no pages.")
        fallback = Path(original_name).stem.replace("_", " ").strip() or "Untitled book"
        title = _clean_title(doc.metadata.get("title") if doc.metadata else None, fallback)

        # Sample up to 12 pages spread through the book to decide if it has a text layer.
        step = max(1, page_count // 12)
        sample = range(0, page_count, step)
        text_pages = sum(1 for i in sample if len(doc[i].get_text("text").strip()) >= MIN_TEXT_CHARS)
        has_text = text_pages >= max(1, len(sample) // 4)

        chapters = chapters_from_toc(doc.get_toc(simple=True), page_count)
    return BookMeta(title=title, page_count=page_count, has_text=has_text, chapters=chapters)


def page_text(path: Path, page: int) -> str:
    with pymupdf.open(path) as doc:
        if page < 1 or page > doc.page_count:
            return ""
        return clean(doc[page - 1].get_text("text"))


def range_text(path: Path, start: int, end: int) -> list[tuple[int, str]]:
    """Return [(page_number, text), ...] for pages start..end inclusive."""
    out: list[tuple[int, str]] = []
    with pymupdf.open(path) as doc:
        start = max(1, start)
        end = min(doc.page_count, end)
        for p in range(start, end + 1):
            out.append((p, clean(doc[p - 1].get_text("text"))))
    return out


def mostly_landscape(path: Path, start: int, end: int) -> bool:
    """Whether most of these pages are wider than tall, as slides are."""
    with pymupdf.open(path) as doc:
        rects = [doc[p - 1].rect for p in range(max(1, start), min(end, doc.page_count) + 1)]
    return bool(rects) and sum(r.width > r.height * 1.1 for r in rects) * 2 > len(rects)


def render_page_png(path: Path, page: int, zoom: float = 1.5) -> bytes:
    with pymupdf.open(path) as doc:
        pg = doc[page - 1]
        return pg.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom)).tobytes("png")


def render_page_width_png(path: Path, page: int, width: int) -> bytes:
    """A page scaled to the given width in pixels (for thumbnails)."""
    with pymupdf.open(path) as doc:
        pg = doc[page - 1]
        z = width / max(pg.rect.width, 1)
        return pg.get_pixmap(matrix=pymupdf.Matrix(z, z)).tobytes("png")


def _clip(pg: pymupdf.Page, x0: float, y0: float, x1: float, y1: float) -> pymupdf.Rect:
    """A box given as fractions (0..1) of the page as displayed, in the page's own (unrotated) coordinates."""
    shown = pg.rect  # displayed (rotated) page rectangle
    fx0, fx1 = sorted((max(0.0, min(1.0, x0)), max(0.0, min(1.0, x1))))
    fy0, fy1 = sorted((max(0.0, min(1.0, y0)), max(0.0, min(1.0, y1))))
    rect = pymupdf.Rect(
        shown.x0 + fx0 * shown.width,
        shown.y0 + fy0 * shown.height,
        shown.x0 + fx1 * shown.width,
        shown.y0 + fy1 * shown.height,
    )
    clip = rect * pg.derotation_matrix
    clip.normalize()
    return clip


def _page(doc: pymupdf.Document, page: int) -> pymupdf.Page:
    if page < 1 or page > doc.page_count:
        raise ValueError("Page out of range")
    return doc[page - 1]


def render_clip_png(path: Path, page: int, x0: float, y0: float, x1: float, y1: float, zoom: float = 3.0) -> bytes:
    """Render part of a page. Coordinates are fractions (0..1) of the page as displayed."""
    with pymupdf.open(path) as doc:
        pg = _page(doc, page)
        clip = _clip(pg, x0, y0, x1, y1)
        if clip.is_empty or clip.width < 2 or clip.height < 2:
            raise ValueError("Selected area is too small")
        return pg.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), clip=clip).tobytes("png")


def clip_text(path: Path, page: int, x0: float, y0: float, x1: float, y1: float) -> str:
    """The words inside part of a page (a picture's labels, say), in reading order."""
    with pymupdf.open(path) as doc:
        pg = _page(doc, page)
        clip = _clip(pg, x0, y0, x1, y1)
        words = [w for w in pg.get_text("words") if clip.contains(pymupdf.Point((w[0] + w[2]) / 2, (w[1] + w[3]) / 2))]
    return clean(" ".join(w[4] for w in words))


def rects_text(path: Path, page: int, rects: list[list[float]]) -> str:
    """The words under a highlight's boxes (fractions of the page as displayed), in reading order, with words
    broken over a line end ("photo-" "synthesis") joined again."""
    with pymupdf.open(path) as doc:
        pg = _page(doc, page)
        clips = [_clip(pg, *r) for r in rects]
        words = [w for w in pg.get_text("words") if any(c.contains(pymupdf.Point((w[0] + w[2]) / 2, (w[1] + w[3]) / 2)) for c in clips)]
    words.sort(key=lambda w: (w[5], w[6], w[7]))
    out = ""
    for i, w in enumerate(words):
        text = clean(w[4])
        prev = words[i - 1] if i else None
        if prev and out.endswith("-") and (prev[5], prev[6]) != (w[5], w[6]) and text[:1].islower() and out[-2:-1].isalpha():
            out = out[:-1] + text  # a word broken over the line end
        else:
            out = f"{out} {text}" if out else text
    return out


MIN_PICTURE_PT = 24  # smaller marks (bullets, rules, icons) aren't pictures


def pictures(path: Path, page: int) -> list[list[float]]:
    """Where the pictures and drawn figures are on a page, as fractions of the page as displayed.

    Not a scanned page's picture of the whole page, nor anything tiny."""
    with pymupdf.open(path) as doc:
        pg = _page(doc, page)
        shown = pg.rect
        boxes = [pymupdf.Rect(info["bbox"]) for info in pg.get_image_info()]
        try:
            boxes += [pymupdf.Rect(r) for r in pg.cluster_drawings()]  # charts and diagrams drawn as lines
        except Exception:  # noqa: BLE001 - only an extra
            pass
        out: list[list[float]] = []
        for box in boxes:
            r = (box * pg.rotation_matrix) & shown
            if r.is_empty or r.width < MIN_PICTURE_PT or r.height < MIN_PICTURE_PT or r.get_area() > 0.85 * shown.get_area():
                continue
            frac = [round((r.x0 - shown.x0) / shown.width, 5), round((r.y0 - shown.y0) / shown.height, 5),
                    round((r.x1 - shown.x0) / shown.width, 5), round((r.y1 - shown.y0) / shown.height, 5)]
            if frac not in out:
                out.append(frac)
    return out


def image_size(path: Path) -> tuple[int, int]:
    pix = pymupdf.Pixmap(str(path))
    return pix.width, pix.height
