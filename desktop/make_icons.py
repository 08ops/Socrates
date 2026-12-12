"""Render every icon and installer picture from the two logo SVGs.

    backend/.venv/Scripts/python.exe desktop/make_icons.py

frontend/public/logo.svg     the full logo, used from 64 px up
frontend/public/favicon.svg  the plain S, without the bookmark and the thin cuts, for 48 px and below:
                             that small, the bookmark made the S read as a dollar sign and the cuts
                             showed as grey smudges

Writes frontend/public/icon-192.png, icon-512.png and icon.ico, and the installer's pictures in
desktop/assets. Run it again after changing either SVG.
"""
from __future__ import annotations

import re
from pathlib import Path

import pymupdf
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
PUBLIC = ROOT / "frontend" / "public"
ASSETS = Path(__file__).resolve().parent / "assets"

FULL = (PUBLIC / "logo.svg").read_text(encoding="utf-8")
SMALL = (PUBLIC / "favicon.svg").read_text(encoding="utf-8")
SMALL_UP_TO = 48
BACKGROUND = re.search(r'<rect[^>]*fill="([^"]+)"', FULL).group(1)


def render(svg: str, width: int, height: int | None = None) -> Image.Image:
    doc = pymupdf.open(stream=svg.encode(), filetype="svg")
    page = doc[0]
    height = height or width
    pix = page.get_pixmap(matrix=pymupdf.Matrix(width / page.rect.width, height / page.rect.height), alpha=True)
    return Image.frombytes("RGBA", (pix.width, pix.height), pix.samples)


def icon(size: int) -> Image.Image:
    return render(SMALL if size <= SMALL_UP_TO else FULL, size)


def symbol_only(svg: str) -> str:
    """The logo's shape without its rounded square, for the installer's side picture."""
    return re.search(r"<path[^>]*/>", svg).group(0)


def side_picture(width: int, height: int) -> Image.Image:
    """Indigo panel with the logo's shape, for the installer's Welcome and Finish pages."""
    shape_width = width * 0.62                     # the shape is about 0.45 of its 512 canvas wide
    scale = shape_width / (512 * 0.45)
    x = width / 2 - 256 * scale
    y = height * 0.44 - 256 * scale
    svg = (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}">'
           f'<rect width="{width}" height="{height}" fill="{BACKGROUND}"/>'
           f'<g transform="translate({x:.2f} {y:.2f}) scale({scale:.4f})">{symbol_only(FULL)}</g></svg>')
    return render(svg, width, height).convert("RGB")


def main() -> None:
    for size in (192, 512):
        icon(size).save(PUBLIC / f"icon-{size}.png", optimize=True)

    sizes = [16, 20, 24, 32, 40, 48, 64, 128, 256]
    images = [icon(s) for s in sizes]
    images[-1].save(PUBLIC / "icon.ico", sizes=[(s, s) for s in sizes], append_images=images[:-1])

    ASSETS.mkdir(exist_ok=True)
    # Sizes from Inno Setup's help, for 100% to 250% display scaling.
    for size in (58, 77, 97, 116, 124, 143, 159):
        icon(size).save(ASSETS / f"wizard-small-{size}.png", optimize=True)
    for w, h in ((202, 386), (269, 515), (336, 643), (403, 772), (430, 824), (498, 953), (534, 1022)):
        side_picture(w, h).save(ASSETS / f"wizard-{w}.png", optimize=True)

    check = Image.open(PUBLIC / "icon.ico")
    print("icon.ico sizes:", sorted(check.info["sizes"]))
    print("written: icon-192.png, icon-512.png, icon.ico, desktop/assets/wizard-*.png")


if __name__ == "__main__":
    main()
