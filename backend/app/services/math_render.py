"""Formulas from notes (LaTeX) as pictures for exported PDF and Word files.

ziamath lays the formula out as SVG with its own maths font (STIX Two Math), and PyMuPDF turns that into a PNG,
so nothing needs a TeX installation. LaTeX it can't read returns None and the export shows the LaTeX as written.
"""
from __future__ import annotations

import logging
from dataclasses import dataclass
from functools import lru_cache

log = logging.getLogger(__name__)

SCALE = 4.0  # pixels per point (about 288 dpi), sharp in print and when zoomed in
MAX_LATEX = 2000


@dataclass(frozen=True)
class MathPicture:
    png: bytes
    width: float  # points
    height: float  # points
    descent: float  # points below the baseline of the text around it


@lru_cache(maxsize=512)
def render(latex: str, size: float = 10.5, display: bool = False) -> MathPicture | None:
    """The formula at `size` points: in-line (text style) or set apart (display style)."""
    latex = latex.strip()
    if not latex or len(latex) > MAX_LATEX:
        return None
    try:
        import pymupdf
        import ziamath

        ziamath.config.svg2 = False  # xlink:href, which PyMuPDF's SVG reader follows
        formula = ziamath.Latex(latex, size=size, inline=not display, margin=0)
        width, height = formula.getsize()
        if width <= 0 or height <= 0:
            return None
        with pymupdf.open(stream=formula.svg().encode("utf-8"), filetype="svg") as doc:
            png = doc[0].get_pixmap(matrix=pymupdf.Matrix(SCALE, SCALE), alpha=True).tobytes("png")
        return MathPicture(png=png, width=float(width), height=float(height), descent=max(0.0, -float(formula.getyofst())))
    except Exception as exc:  # noqa: BLE001 - unreadable LaTeX is shown as written instead
        log.info("Formula not drawn (%s): %.80s", type(exc).__name__, latex)
        return None
