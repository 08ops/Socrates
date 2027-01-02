"""The tables printed on a book's page, found without AI so the reader can mark them: each one's place, its caption
("Table 2.1: Rates of photosynthesis.") when it has one, and its cells, to go into notes as a table to edit.

Ruled tables are found from their lines; a table ruled only across (a line under its head and one at its foot) or
between its rows is split into columns at the wide gaps its words leave. A page with no lines drawn on it has no tables
this finds: words in columns without any rules are too often just text."""

import re
from functools import lru_cache
from pathlib import Path

import pymupdf

from . import book_figures as bf
from .pdf_service import clean

MIN_ROWS = 2
MIN_COLS = 2
MIN_FILLED = 0.4  # of its cells: fewer with words in them and it's a box drawn round something, not a table
MAX_CELL = 300  # characters: more and it's a paragraph in a frame
RULE_REACH = 0.6  # of the page's height: how far under a table's caption its last rule can be
RULE_GAP = 0.25  # of the page's height: rules further apart than this aren't the same table's
PAD_PT = 3
TITLE_GAP_PT = 30  # how far over an uncaptioned table a short line can be and be its title
TITLE_CHARS = 100
COLUMN_GAP_PT = 8  # a gap this wide down the whole table between words is between columns; a space in a cell isn't


def find(path: Path, page: int) -> list[dict]:
    """The tables on a page, top to bottom: {box: [x0, y0, x1, y1] as fractions of the page as shown, label,
    caption, rows: [[cell, ...], ...]}, the first row its head."""
    try:
        return [{**dict(t), "rows": [list(r) for r in dict(t)["rows"]]} for t in _find(str(path), path.stat().st_mtime, page)]
    except (ValueError, IndexError, RuntimeError):
        return []


def covered(box: list[float], tables: list[dict]) -> bool:
    """Whether a figure's box (fractions of the page) is mostly one of these tables: marked as a table instead. A
    diagram with a small table in it is still a figure."""
    a = pymupdf.Rect(box)
    return any((a & pymupdf.Rect(t["box"])).get_area() >= 0.6 * a.get_area() for t in tables)


@lru_cache(maxsize=256)
def _find(path: str, mtime: float, page: int) -> tuple:
    with pymupdf.open(path) as doc:
        pg = doc[page - 1]
        shown = pg.rect
        rules = _rules(pg)
        if not rules:
            return ()
        found: list[tuple[pymupdf.Rect, list[list[str]]]] = []
        for t in _tables(pg):
            rows = _cells(t)
            if _columns(rows) < MIN_COLS:
                # Ruled between its rows (or only round it): its columns are at the gaps between its words.
                xs = _column_lines(pg, pymupdf.Rect(t.bbox))
                again = _tables(pg, clip=t.bbox, vertical_strategy="explicit", vertical_lines=xs, horizontal_strategy="lines") if xs else []
                rows = max((_cells(x) for x in again), key=len, default=rows)
            box = pymupdf.Rect(t.bbox) * pg.rotation_matrix
            if _is_table(rows) and not any(bf._covers(box, f) for f, _ in found):
                found.append((box, rows))

        lines = bf._lines(pg)
        captions = [c for c in bf._captions(lines) if c.above]
        # A captioned table with only a few rules across it (under its head, at its foot): from the caption down
        # to its last rule, in columns at the gaps between its words and a row a line of them.
        for cap in captions:
            if any(abs(r.y0 - cap.rect.y1) < 0.08 * shown.height and r.x1 > cap.rect.x0 - 40 for r, _ in found):
                continue
            band = _ruled_band(cap, [r for r in rules if not any(f.intersects(r + (-2, -2, 2, 2)) for f, _ in found)], shown)
            if not band:
                continue
            clip = band * ~pg.rotation_matrix
            xs = _column_lines(pg, clip)
            # Ruled between its rows, a row is between two rules; ruled only over, under its head and at its foot
            # (fewer than four), a row is a line of words.
            ruled = sum(1 for r in rules if r.height < 3 and band.y0 - 2 <= r.y0 <= band.y1 + 2 and r.width >= 0.5 * band.width)
            across = {"horizontal_strategy": "lines"} if ruled >= 4 else {"horizontal_strategy": "explicit", "horizontal_lines": _row_lines(pg, clip)}
            found_here = _tables(pg, clip=clip, vertical_strategy="explicit", vertical_lines=xs, **across) if xs else []
            best = max((_cells(x) for x in found_here), key=len, default=[])
            if _is_table(best) and not any(bf._covers(band, f) for f, _ in found):
                found.append((band, best))

        out = []
        used: set[int] = set()
        for r, rows in sorted(found, key=lambda f: (round(f[0].y0), f[0].x0)):
            cap = bf._caption_of(captions, r, shown, used)
            if cap:
                used.add(cap.first)
            title = "" if cap else _title(lines, r)
            box = (r + (-PAD_PT, -PAD_PT, PAD_PT, PAD_PT)) & shown
            frac = [
                round((box.x0 - shown.x0) / shown.width, 5),
                round((box.y0 - shown.y0) / shown.height, 5),
                round((box.x1 - shown.x0) / shown.width, 5),
                round((box.y1 - shown.y0) / shown.height, 5),
            ]
            out.append((("box", frac), ("label", cap.label if cap else ""), ("caption", cap.text if cap else title), ("rows", tuple(tuple(x) for x in rows))))
        return tuple(out)


def _title(lines: list["bf.Line"], table: pymupdf.Rect) -> str:
    """An uncaptioned table's title: a short line just over it ("Differences between a hub and a switch"), not one
    leading into it ("…as follows:") or the end of a paragraph."""
    over = [ln for ln in lines if table.y0 - TITLE_GAP_PT <= ln.rect.y1 <= table.y0 + 2 and ln.rect.x1 > table.x0 and ln.rect.x0 < table.x1]
    if not over:
        return ""
    ln = max(over, key=lambda x: x.rect.y1)
    return ln.text if len(ln.text) <= TITLE_CHARS and not ln.text.endswith((".", ":", ",", ";")) else ""


def _tables(pg: pymupdf.Page, **how) -> list:
    """PyMuPDF's tables on the page (or the part of it clipped), none when it can't make sense of the page. Found from
    the lines and words alone: its layout model takes most of a second a page, too slow to mark pages as they scroll by."""
    try:
        return list(pg.find_tables(use_layout=False, **how).tables)
    except Exception:  # noqa: BLE001 - a page it can't read has no tables to mark
        return []


def _rules(pg: pymupdf.Page) -> list[pymupdf.Rect]:
    """The lines drawn across the page as shown: thin and at least a few words long, or the sides of boxes."""
    out = []
    try:
        drawings = pg.get_cdrawings()
    except Exception:  # noqa: BLE001
        return out
    for d in drawings:
        r = pymupdf.Rect(d.get("rect", (0, 0, 0, 0))) * pg.rotation_matrix
        if r.is_empty and r.width < 20 and r.height < 20:
            continue
        if (r.height < 3 and r.width >= 20) or (r.width < 3 and r.height >= 10) or (r.width >= 20 and r.height >= 10):
            out.append(r)
    return out


def _column_lines(pg: pymupdf.Page, clip: pymupdf.Rect) -> list[float] | None:
    """Where a table's columns meet (and its sides), in the page's own coordinates: the middle of each gap its words
    leave all the way down it. None with fewer than two columns."""
    spans = sorted((w[0], w[2]) for w in pg.get_text("words", clip=clip) if w[4].strip())
    if not spans:
        return None
    merged = [list(spans[0])]
    for x0, x1 in spans[1:]:
        if x0 - merged[-1][1] < COLUMN_GAP_PT:
            merged[-1][1] = max(merged[-1][1], x1)
        else:
            merged.append([x0, x1])
    if len(merged) < MIN_COLS:
        return None
    return [clip.x0, *((a[1] + b[0]) / 2 for a, b in zip(merged, merged[1:])), clip.x1]


def _row_lines(pg: pymupdf.Page, clip: pymupdf.Rect) -> list[float]:
    """Between a table's lines of words (and over and under them), in the page's own coordinates."""
    spans = sorted((w[1], w[3]) for w in pg.get_text("words", clip=clip) if w[4].strip())
    merged: list[list[float]] = []
    for y0, y1 in spans:
        if merged and y0 < merged[-1][1] - 1:
            merged[-1][1] = max(merged[-1][1], y1)
        else:
            merged.append([y0, y1])
    return [clip.y0, *((a[1] + b[0]) / 2 for a, b in zip(merged, merged[1:])), clip.y1]


def _ruled_band(cap: "bf.Caption", rules: list[pymupdf.Rect], shown: pymupdf.Rect) -> pymupdf.Rect | None:
    """From under a caption to the last of the lines across that follow it (two at least), as wide as they are. The
    lines of tables already found aren't given."""
    across = sorted(
        (r for r in rules if r.height < 3 and r.width >= 0.25 * cap.rect.width and cap.rect.y1 - 2 <= r.y0 <= cap.rect.y1 + RULE_REACH * shown.height),
        key=lambda r: r.y0,
    )
    group: list[pymupdf.Rect] = []
    for r in across:
        if group and r.y0 - group[-1].y0 > RULE_GAP * shown.height:
            break
        group.append(r)
    if len(group) < 2:
        return None
    band = pymupdf.Rect(min(r.x0 for r in group), cap.rect.y1, max(r.x1 for r in group), group[-1].y1 + 1)
    return band if band.height > 12 else None


def _cells(t) -> list[list[str]]:
    """A table's words by row and column, each cell on one line, with rows and columns left empty taken out."""
    try:
        raw = t.extract()
    except Exception:  # noqa: BLE001
        return []
    rows = [[re.sub(r"\s+", " ", clean(c or "")).strip() for c in row] for row in raw]
    rows = [r for r in rows if any(r)]
    if not rows:
        return []
    width = max(len(r) for r in rows)
    rows = [r + [""] * (width - len(r)) for r in rows]
    keep = [j for j in range(width) if any(r[j] for r in rows)]
    return [[r[j] for j in keep] for r in rows]


def _columns(rows: list[list[str]]) -> int:
    return len(rows[0]) if rows else 0


def _is_table(rows: list[list[str]]) -> bool:
    """Rows and columns enough, mostly filled in, and short cells: not a box drawn round a paragraph."""
    if len(rows) < MIN_ROWS or _columns(rows) < MIN_COLS:
        return False
    cells = [c for r in rows for c in r]
    filled = [c for c in cells if c]
    return len(filled) >= MIN_FILLED * len(cells) and all(len(c) <= MAX_CELL for c in filled)
