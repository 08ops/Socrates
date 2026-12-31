"""Render every icon and installer picture from the two logo SVGs.

    backend/.venv/Scripts/python.exe desktop/make_icons.py

frontend/public/logo.svg     the full logo, used from 64 px up
frontend/public/favicon.svg  the plain S, without the bookmark and the thin cuts, for 48 px and below:
                             that small, the bookmark made the S read as a dollar sign and the cuts
                             showed as grey smudges

Writes frontend/public/icon-192.png, icon-512.png, apple-touch-icon.png and icon.ico, the installer's pictures
in desktop/assets, the Microsoft Store package's icons in desktop/msix/Assets and the iPhone app's icon.
Run it again after changing either SVG.
"""
from __future__ import annotations

import re
from pathlib import Path

import pymupdf
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
PUBLIC = ROOT / "frontend" / "public"
ASSETS = Path(__file__).resolve().parent / "assets"
MSIX_ASSETS = Path(__file__).resolve().parent / "msix" / "Assets"
STORE_LOGOS = Path(__file__).resolve().parent / "msix" / "store-logos"
IOS_ICON = ROOT / "mobile" / "ios" / "Socrates" / "Assets.xcassets" / "AppIcon.appiconset" / "icon-1024.png"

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


def side_picture(width: int, height: int, share: float = 0.62, middle: float = 0.44) -> Image.Image:
    """Indigo panel with the logo's shape, for the installer's Welcome and Finish pages: `share` of the width
    wide, its middle at `middle` of the height."""
    shape_width = width * share                    # the shape is about 0.45 of its 512 canvas wide
    scale = shape_width / (512 * 0.45)
    x = width / 2 - 256 * scale
    y = height * middle - 256 * scale
    svg = (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {width} {height}">'
           f'<rect width="{width}" height="{height}" fill="{BACKGROUND}"/>'
           f'<g transform="translate({x:.2f} {y:.2f}) scale({scale:.4f})">{symbol_only(FULL)}</g></svg>')
    return render(svg, width, height).convert("RGB")


def store_square(size: int) -> Image.Image:
    """Indigo to the edges with the logo's shape where the icon has it, for the Store's square logos."""
    svg = (f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {size} {size}">'
           f'<rect width="{size}" height="{size}" fill="{BACKGROUND}"/>'
           f'<g transform="scale({size / 512:.4f})">{symbol_only(FULL)}</g></svg>')
    return render(svg, size).convert("RGB")


def iphone_icons() -> None:
    """Square to the edges (iOS rounds the corners itself), with no transparency: the iPhone app's icon, and the
    one an iPhone shows for Socrates kept on its home screen from Safari."""
    IOS_ICON.parent.mkdir(parents=True, exist_ok=True)
    store_square(1024).save(IOS_ICON, optimize=True)
    store_square(180).save(PUBLIC / "apple-touch-icon.png", optimize=True)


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

    # The Store package (build_msix.py indexes these with makepri, so Windows picks the size it needs):
    # scale-N for 100-400% display scaling; targetsize-N, plain and unplated, for the taskbar and Start.
    MSIX_ASSETS.mkdir(parents=True, exist_ok=True)
    for old in MSIX_ASSETS.glob("*.png"):
        old.unlink()
    for name, base in (("Square44x44Logo", 44), ("Square150x150Logo", 150), ("StoreLogo", 50)):
        for scale in (100, 125, 150, 200, 400):
            icon(round(base * scale / 100)).save(MSIX_ASSETS / f"{name}.scale-{scale}.png", optimize=True)
    for size in (16, 20, 24, 30, 32, 36, 40, 48, 60, 64, 72, 80, 96, 256):
        for suffix in ("", "_altform-unplated", "_altform-lightunplated"):
            icon(size).save(MSIX_ASSETS / f"Square44x44Logo.targetsize-{size}{suffix}.png", optimize=True)

    # Partner Center's Store logos (the app > Store listings > Store logos), uploaded by hand, not packaged.
    STORE_LOGOS.mkdir(parents=True, exist_ok=True)
    side_picture(1440, 2160, share=0.46, middle=0.47).save(STORE_LOGOS / "poster-art-2x3-1440x2160.png", optimize=True)
    store_square(2160).save(STORE_LOGOS / "box-art-1x1-2160x2160.png", optimize=True)
    store_square(300).save(STORE_LOGOS / "app-tile-icon-1x1-300x300.png", optimize=True)
    iphone_icons()

    check = Image.open(PUBLIC / "icon.ico")
    print("icon.ico sizes:", sorted(check.info["sizes"]))
    print("written: icon-192.png, icon-512.png, apple-touch-icon.png, icon.ico, desktop/assets/wizard-*.png, desktop/msix/Assets/*.png,"
          " mobile/ios/.../icon-1024.png")


if __name__ == "__main__":
    main()
