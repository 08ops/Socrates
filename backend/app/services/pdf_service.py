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


def render_clip_png(path: Path, page: int, x0: float, y0: float, x1: float, y1: float, zoom: float = 3.0) -> bytes:
    """Render part of a page. Coordinates are fractions (0..1) of the page as displayed."""
    with pymupdf.open(path) as doc:
        if page < 1 or page > doc.page_count:
            raise ValueError("Page out of range")
        pg = doc[page - 1]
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
        if clip.is_empty or clip.width < 2 or clip.height < 2:
            raise ValueError("Selected area is too small")
        return pg.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom), clip=clip).tobytes("png")


def image_size(path: Path) -> tuple[int, int]:
    pix = pymupdf.Pixmap(str(path))
    return pix.width, pix.height
