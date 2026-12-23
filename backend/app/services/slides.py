"""Slides (PowerPoint and the like) become a PDF when added, so everything Socrates does with books works on them.

The PDF is made by the best thing this computer has:
1. PowerPoint, through its automation interface (driven from PowerShell, so no extra packages): exact.
2. LibreOffice, if it is installed: very close.
3. Built in, for .pptx/.ppsx only: the slides drawn from their XML here, with their text, pictures and tables
   where the slide puts them. Charts, SmartArt and theme artwork are left out, but every word is kept.

Whichever made it, the slide titles become the PDF's contents (under the deck's sections, if it has them) and
the deck's title its title.
"""
from __future__ import annotations

import os
import re
import shutil
import subprocess
import tempfile
import zipfile
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath
from xml.etree import ElementTree as ET

import pymupdf

SLIDE_EXTS = (".pptx", ".ppsx", ".pptm", ".ppt", ".pps", ".odp")
OPEN_XML = (".pptx", ".ppsx", ".pptm")  # what the built-in drawing can read
CONVERT_SECONDS = 180

NS = {
    "p": "http://schemas.openxmlformats.org/presentationml/2006/main",
    "a": "http://schemas.openxmlformats.org/drawingml/2006/main",
    "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
    "rel": "http://schemas.openxmlformats.org/package/2006/relationships",
    "p14": "http://schemas.microsoft.com/office/powerpoint/2010/main",
    "dc": "http://purl.org/dc/elements/1.1/",
    "cp": "http://schemas.openxmlformats.org/package/2006/metadata/core-properties",
}
R_ID = f"{{{NS['r']}}}id"
R_EMBED = f"{{{NS['r']}}}embed"
EMU_PER_PT = 12700


class SlidesError(ValueError):
    """A message that is safe to show: why the slides couldn't be added."""


def is_slides(name: str) -> bool:
    return name.lower().endswith(SLIDE_EXTS)


# --------------------------------------------------------------------------- converting
def to_pdf(src: Path, dest: Path) -> str:
    """Write the slides in `src` as a PDF at `dest`. Returns what made it ("PowerPoint", "LibreOffice", "Socrates")."""
    ext = src.suffix.lower()
    tried: list[str] = []
    for name, convert in (("PowerPoint", _powerpoint), ("LibreOffice", _libreoffice)):
        try:
            if convert(src, dest):
                return name
        except Exception:  # noqa: BLE001 - fall through to the next way
            dest.unlink(missing_ok=True)
            tried.append(name)
    if ext in OPEN_XML:
        try:
            draw_pdf(src, dest)
            return "Socrates"
        except zipfile.BadZipFile as exc:
            raise SlidesError("That file isn't a PowerPoint presentation, or it is damaged.") from exc
    which = " and ".join(tried) if tried else "PowerPoint or LibreOffice"
    raise SlidesError(
        f"Opening {ext} slides needs {which} on this computer."
        + (" Save them as .pptx in PowerPoint, Google Slides or Keynote and add that instead." if ext != ".odp" else "")
    )


_PS_SCRIPT = r"""
$ErrorActionPreference = 'Stop'
$app = New-Object -ComObject PowerPoint.Application
$hadOpen = $app.Presentations.Count -gt 0
$deck = $app.Presentations.Open($env:SOCRATES_SLIDES_IN, -1, 0, 0)  # read-only, no title change, no window
try { $deck.SaveAs($env:SOCRATES_SLIDES_OUT, 32) } finally { $deck.Close() }  # 32: PDF
if (-not $hadOpen) { $app.Quit() }  # leave a PowerPoint the student has open alone
"""


def _powerpoint_installed() -> bool:
    if os.name != "nt":
        return False
    try:
        import winreg

        with winreg.OpenKey(winreg.HKEY_CLASSES_ROOT, r"PowerPoint.Application\CurVer"):
            return True
    except OSError:
        return False


def _powerpoint(src: Path, dest: Path) -> bool:
    if not _powerpoint_installed():
        return False
    env = {**os.environ, "SOCRATES_SLIDES_IN": str(src.resolve()), "SOCRATES_SLIDES_OUT": str(dest.resolve())}
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    subprocess.run(
        ["powershell", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", _PS_SCRIPT],
        env=env, capture_output=True, timeout=CONVERT_SECONDS, check=True, creationflags=flags,
    )
    return dest.is_file() and dest.stat().st_size > 0


def _soffice() -> str | None:
    found = shutil.which("soffice")
    if found:
        return found
    for base in (os.environ.get("ProgramFiles"), os.environ.get("ProgramFiles(x86)")):
        if base and (p := Path(base) / "LibreOffice" / "program" / "soffice.exe").is_file():
            return str(p)
    return None


def _libreoffice(src: Path, dest: Path) -> bool:
    exe = _soffice()
    if not exe:
        return False
    with tempfile.TemporaryDirectory() as out:
        flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        subprocess.run([exe, "--headless", "--convert-to", "pdf", "--outdir", out, str(src)], capture_output=True, timeout=CONVERT_SECONDS, check=True, creationflags=flags)
        made = Path(out) / (src.stem + ".pdf")
        if not made.is_file():
            return False
        shutil.move(str(made), dest)
    return True


# --------------------------------------------------------------------------- reading the deck
@dataclass
class Shape:
    kind: str  # "text", "picture", "table"
    rect: tuple[float, float, float, float]  # points
    paragraphs: list[tuple[str, float, bool]] = field(default_factory=list)  # (text, size in pt, bold)
    image: bytes | None = None
    rows: list[list[str]] = field(default_factory=list)
    cols: list[float] = field(default_factory=list)  # widths in points
    heights: list[float] = field(default_factory=list)
    title: bool = False
    align: int = 0  # 0 left, 1 centre, 2 right
    anchor: str = "t"  # where text sits in its box: t, ctr or b


@dataclass
class Deck:
    width: float
    height: float
    title: str
    slides: list[list[Shape]]
    titles: list[str]  # each slide's title ("" when it has none)
    sections: list[tuple[str, int]]  # (name, first slide, 1-based)


class _Package:
    def __init__(self, zf: zipfile.ZipFile):
        self.zf = zf
        self.names = set(zf.namelist())

    def xml(self, part: str) -> ET.Element | None:
        return ET.fromstring(self.zf.read(part)) if part in self.names else None

    def rels(self, part: str) -> dict[str, str]:
        """A part's relationships: id -> the target part's name."""
        p = PurePosixPath(part)
        rel_part = str(p.parent / "_rels" / (p.name + ".rels"))
        root = self.xml(rel_part)
        out: dict[str, str] = {}
        if root is None:
            return out
        for r in root.findall("rel:Relationship", NS):
            if r.get("TargetMode") == "External":
                continue
            target = r.get("Target", "")
            out[r.get("Id", "")] = target.lstrip("/") if target.startswith("/") else _join(p.parent, target)
        return out


def _join(base: PurePosixPath, target: str) -> str:
    parts: list[str] = []
    for piece in (str(base) + "/" + target).split("/"):
        if piece == "..":
            if parts:
                parts.pop()
        elif piece and piece != ".":
            parts.append(piece)
    return "/".join(parts)


def _xfrm(el: ET.Element) -> tuple[float, float, float, float] | None:
    x = next((f for path in ("p:spPr/a:xfrm", "p:xfrm", "p:grpSpPr/a:xfrm") if (f := el.find(path, NS)) is not None), None)
    if x is None:
        return None
    off, ext = x.find("a:off", NS), x.find("a:ext", NS)
    if off is None or ext is None:
        return None
    return (int(off.get("x", 0)), int(off.get("y", 0)), int(ext.get("cx", 0)), int(ext.get("cy", 0)))


def _ph(el: ET.Element) -> tuple[str, str] | None:
    ph = el.find("p:nvSpPr/p:nvPr/p:ph", NS)
    if ph is None:
        ph = el.find("p:nvPicPr/p:nvPr/p:ph", NS)
    return (ph.get("type", "body"), ph.get("idx", "")) if ph is not None else None


@dataclass
class PhStyle:
    """What a layout or master says about a placeholder; None where it says nothing."""
    box: tuple[float, float, float, float] | None = None
    size: float | None = None  # first-level text size, pt
    align: str | None = None
    anchor: str | None = None


ALIGN = {"l": 0, "ctr": 1, "r": 2, "just": 0, "dist": 0}
MASTER_TYPE = {"ctrTitle": "title", "subTitle": "body", "obj": "body"}  # a master has title and body only
TITLE_TYPES = {"title", "ctrTitle"}


def _sz(el: ET.Element | None) -> float | None:
    return int(el.get("sz")) / 100 if el is not None and el.get("sz") else None


def _placeholders(root: ET.Element | None) -> dict[tuple[str, str], PhStyle]:
    """How a layout or master sets out its placeholders, by (type, idx) and by type alone."""
    out: dict = {}
    if root is None:
        return out
    for sp in root.iter(f"{{{NS['p']}}}sp"):
        ph = _ph(sp)
        if not ph:
            continue
        body = sp.find("p:txBody/a:bodyPr", NS)
        lvl1 = sp.find("p:txBody/a:lstStyle/a:lvl1pPr", NS)
        style = PhStyle(
            box=_xfrm(sp),
            size=_sz(lvl1.find("a:defRPr", NS)) if lvl1 is not None else None,
            align=lvl1.get("algn") if lvl1 is not None else None,
            anchor=body.get("anchor") if body is not None else None,
        )
        out.setdefault(ph, style)
        out.setdefault((ph[0], ""), style)
    return out


@dataclass
class MasterText:
    """The master's text styles: title, body by level, and text that isn't in a placeholder."""
    title: float = 44.0
    title_align: str = "l"
    body: list[float] = field(default_factory=lambda: [28.0, 24.0, 20.0, 18.0, 18.0, 18.0, 18.0, 18.0, 18.0])
    other: float = 18.0


def _master_text(root: ET.Element | None) -> MasterText:
    m = MasterText()
    if root is None:
        return m
    t = root.find("p:txStyles/p:titleStyle/a:lvl1pPr", NS)
    if t is not None:
        m.title = _sz(t.find("a:defRPr", NS)) or m.title
        m.title_align = t.get("algn", m.title_align)
    for i in range(9):
        lvl = root.find(f"p:txStyles/p:bodyStyle/a:lvl{i + 1}pPr", NS)
        if lvl is not None and (size := _sz(lvl.find("a:defRPr", NS))):
            m.body[i] = size
    other = root.find("p:txStyles/p:otherStyle/a:lvl1pPr/a:defRPr", NS)
    m.other = _sz(other) or m.other
    return m


@dataclass
class _Styles:
    layout: dict
    master: dict
    text: MasterText

    def find(self, ph: tuple[str, str] | None) -> list[PhStyle]:
        """The layout's style, then the master's, for a placeholder (most specific first)."""
        if not ph:
            return []
        mt = MASTER_TYPE.get(ph[0], ph[0])
        found = [self.layout.get(ph), self.layout.get((ph[0], "")), self.master.get((mt, ph[1])), self.master.get((mt, ""))]
        return [x for x in found if x]


def _paragraphs(tx: ET.Element, ph_type: str | None, styles: _Styles, inherited: float | None) -> list[tuple[str, float, bool]]:
    out = []
    title = ph_type in TITLE_TYPES
    scale = 1.0
    if (fit := tx.find("a:bodyPr/a:normAutofit", NS)) is not None and fit.get("fontScale"):
        scale = int(fit.get("fontScale")) / 100000
    bullets = ph_type in ("body", "obj", "") if ph_type is not None else False
    for p in tx.findall("a:p", NS):
        text, size, bold = "", None, False
        for node in p:
            tag = node.tag.split("}")[1]
            if tag in ("r", "fld"):
                text += "".join(t.text or "" for t in node.findall("a:t", NS))
                rpr = node.find("a:rPr", NS)
                if rpr is not None:
                    if rpr.get("sz") and size is None:
                        size = int(rpr.get("sz")) / 100
                    bold = bold or rpr.get("b") == "1"
            elif tag == "br":
                text += "\n"
        if not text.strip():
            out.append(("", (size or inherited or styles.text.other) * scale, False))
            continue
        ppr = p.find("a:pPr", NS)
        level = int(ppr.get("lvl", 0)) if ppr is not None else 0
        no_bullet = ppr is not None and ppr.find("a:buNone", NS) is not None
        has_bullet = ppr is not None and (ppr.find("a:buChar", NS) is not None or ppr.find("a:buAutoNum", NS) is not None)
        prefix = "    " * level + ("• " if (bullets and not no_bullet) or has_bullet else "")
        if level == 0 and inherited:
            default = inherited  # the layout's size for this placeholder
        elif title:
            default = styles.text.title
        else:
            default = styles.text.body[min(level, 8)] if ph_type is not None else styles.text.other
        out.append((prefix + text, (size or default) * scale, bold))
    while out and not out[-1][0]:
        out.pop()
    return out


def _shapes(pkg: _Package, part: str, tree: ET.Element, styles: _Styles, rels: dict[str, str], transform=lambda b: b) -> tuple[list[Shape], str]:
    shapes: list[Shape] = []
    title = ""
    for el in tree:
        tag = el.tag.split("}")[1]
        if tag == "grpSp":
            box = _xfrm(el)
            ch = el.find("p:grpSpPr/a:xfrm", NS)
            if box and ch is not None and ch.find("a:chOff", NS) is not None:
                co, ce = ch.find("a:chOff", NS), ch.find("a:chExt", NS)
                cx, cy, cw, chh = int(co.get("x", 0)), int(co.get("y", 0)), int(ce.get("cx", 1)) or 1, int(ce.get("cy", 1)) or 1
                gx, gy, gw, gh = box

                def inner(b, cx=cx, cy=cy, cw=cw, chh=chh, gx=gx, gy=gy, gw=gw, gh=gh, outer=transform):
                    return outer((gx + (b[0] - cx) * gw / cw, gy + (b[1] - cy) * gh / chh, b[2] * gw / cw, b[3] * gh / chh))
            else:
                inner = transform
            more, t = _shapes(pkg, part, el, styles, rels, inner)
            shapes += more
            title = title or t
            continue
        ph = _ph(el)
        inherited = styles.find(ph)
        box = _xfrm(el) or next((x.box for x in inherited if x.box), None)
        if box is None:
            continue
        rect = tuple(v / EMU_PER_PT for v in transform(box))
        rect = (rect[0], rect[1], rect[0] + rect[2], rect[1] + rect[3])
        if tag == "sp" and (tx := el.find("p:txBody", NS)) is not None:
            size = next((x.size for x in inherited if x.size), None)
            paras = _paragraphs(tx, ph[0] if ph else None, styles, size)
            if any(t for t, _s, _b in paras):
                is_title = bool(ph and ph[0] in TITLE_TYPES)
                first = tx.find("a:p/a:pPr", NS)
                align = first.get("algn") if first is not None and first.get("algn") else next((x.align for x in inherited if x.align), None)
                if align is None and is_title:
                    align = styles.text.title_align
                body = tx.find("a:bodyPr", NS)
                anchor = (body.get("anchor") if body is not None else None) or next((x.anchor for x in inherited if x.anchor), None) or "t"
                shapes.append(Shape("text", rect, paragraphs=paras, title=is_title, align=ALIGN.get(align or "l", 0), anchor=anchor))
                if is_title and not title:
                    title = " ".join(t.strip("• ") for t, _s, _b in paras if t).strip()
        elif tag == "pic":
            blip = el.find(".//a:blip", NS)
            target = rels.get(blip.get(R_EMBED, "")) if blip is not None else None
            if target and target in pkg.names and target.lower().endswith((".png", ".jpg", ".jpeg", ".gif", ".bmp", ".tif", ".tiff")):
                shapes.append(Shape("picture", rect, image=pkg.zf.read(target)))
        elif tag == "graphicFrame" and (tbl := el.find(".//a:tbl", NS)) is not None:
            cols = [int(g.get("w", 0)) / EMU_PER_PT for g in tbl.findall("a:tblGrid/a:gridCol", NS)]
            rows, heights = [], []
            for tr in tbl.findall("a:tr", NS):
                heights.append(int(tr.get("h", 0)) / EMU_PER_PT)
                rows.append(["\n".join("".join(t.text or "" for t in p.iter(f"{{{NS['a']}}}t")) for p in tc.iter(f"{{{NS['a']}}}p")).strip() for tc in tr.findall("a:tc", NS)])
            if rows:
                shapes.append(Shape("table", rect, rows=rows, cols=cols, heights=heights))
    return shapes, title


def read_deck(path: Path) -> Deck:
    with zipfile.ZipFile(path) as zf:
        pkg = _Package(zf)
        pres = pkg.xml("ppt/presentation.xml")
        if pres is None:
            raise zipfile.BadZipFile("no ppt/presentation.xml")
        size = pres.find("p:sldSz", NS)
        width = int(size.get("cx", 9144000)) / EMU_PER_PT if size is not None else 720.0
        height = int(size.get("cy", 5143500)) / EMU_PER_PT if size is not None else 405.0
        pres_rels = pkg.rels("ppt/presentation.xml")
        ids = [(s.get("id", ""), pres_rels.get(s.get(R_ID, ""), "")) for s in pres.findall("p:sldIdLst/p:sldId", NS)]

        slides, titles = [], []
        for _sid, part in ids:
            root = pkg.xml(part)
            if root is None:
                continue
            rels = pkg.rels(part)
            layout = next((t for t in rels.values() if "slideLayout" in t), None)
            layout_root = pkg.xml(layout) if layout else None
            master = next((t for t in pkg.rels(layout).values() if "slideMaster" in t), None) if layout else None
            master_root = pkg.xml(master) if master else None
            styles = _Styles(_placeholders(layout_root), _placeholders(master_root), _master_text(master_root))
            tree = root.find("p:cSld/p:spTree", NS)
            shapes, title = _shapes(pkg, part, tree, styles, rels) if tree is not None else ([], "")
            slides.append(shapes)
            titles.append(title)

        # Sections (PowerPoint 2010 and later): name and the slide each starts at.
        sections: list[tuple[str, int]] = []
        order = {sid: i + 1 for i, (sid, _p) in enumerate(ids)}
        for sec in pres.iter(f"{{{NS['p14']}}}section"):
            first = next((order[s.get("id", "")] for s in sec.iter(f"{{{NS['p14']}}}sldId") if s.get("id", "") in order), None)
            if first:
                sections.append((sec.get("name", "").strip() or "Section", first))

        core = pkg.xml("docProps/core.xml")
        deck_title = (core.findtext("dc:title", "", NS) if core is not None else "").strip()
    return Deck(width, height, deck_title or next((t for t in titles if t), ""), slides, titles, sections)


# --------------------------------------------------------------------------- drawing
def _font() -> tuple[str, str | None]:
    """A font with Greek, maths and accents if Windows has one; else PDF's own Helvetica (Latin only)."""
    windir = os.environ.get("WINDIR", r"C:\Windows")
    for name in ("calibri.ttf", "arial.ttf"):  # not Segoe UI: its text reads back with ornate brackets
        if (p := Path(windir) / "Fonts" / name).is_file():
            return "slidefont", str(p)
    return "helv", None


LINE_HEIGHT = 1.3
INSET = (7.2, 3.6)  # PowerPoint's text box margins, pt


def _text(page: pymupdf.Page, rect: pymupdf.Rect, paras: list[tuple[str, float, bool]], font: tuple[str, str | None],
          align: int = 0, anchor: str = "t") -> None:
    """The text in its box: the largest size that fits (as PowerPoint's autofit), placed top, middle or bottom."""
    text = "\n".join(t for t, _s, _b in paras)
    size = max((s for t, s, _b in paras if t), default=18.0)
    name, file = font
    box = pymupdf.Rect(rect.x0 + INSET[0], rect.y0 + INSET[1], rect.x1 - INSET[0], rect.y1 - INSET[1])
    if box.width <= 4 or box.height <= 4:
        box = pymupdf.Rect(rect)
    kw = {"fontname": name, "fontfile": file, "color": (0.1, 0.1, 0.1), "align": align, "lineheight": LINE_HEIGHT}
    scratch = pymupdf.open()
    try:
        trial = scratch.new_page(width=page.rect.width, height=page.rect.height + 4000)
        for _ in range(14):
            spare = trial.insert_textbox(box, text, fontsize=size, **kw)
            if spare >= 0:
                break
            size *= 0.9
        else:
            spare = 0
    finally:
        scratch.close()
    shift = spare if anchor == "b" else spare / 2 if anchor == "ctr" else 0
    page.insert_textbox(box + (0, shift, 0, shift) if spare >= 0 else box + (0, 0, 0, 4000), text, fontsize=size, **kw)


def draw_pdf(src: Path, dest: Path) -> None:
    deck = read_deck(src)
    font = _font()
    doc = pymupdf.open()
    for shapes in deck.slides or [[]]:
        page = doc.new_page(width=deck.width, height=deck.height)
        for s in [x for x in shapes if x.kind == "picture"] + [x for x in shapes if x.kind != "picture"]:  # pictures behind text
            rect = pymupdf.Rect(s.rect) & page.rect
            if rect.is_empty:
                continue
            if s.kind == "picture":
                try:
                    page.insert_image(rect, stream=s.image, keep_proportion=False)
                except Exception:  # noqa: BLE001 - a picture PyMuPDF can't read is left out
                    pass
            elif s.kind == "text":
                _text(page, rect, s.paragraphs, font, s.align, s.anchor)
            else:
                _table(page, s, font)
    doc.set_metadata({"title": deck.title})
    doc.save(dest)
    doc.close()


def _table(page: pymupdf.Page, s: Shape, font: tuple[str, str | None]) -> None:
    x0, y0, x1, y1 = s.rect
    ncols = max(len(r) for r in s.rows)
    cols = s.cols if len(s.cols) == ncols and sum(s.cols) > 0 else [(x1 - x0) / ncols] * ncols
    heights = s.heights if len(s.heights) == len(s.rows) and all(s.heights) else [(y1 - y0) / len(s.rows)] * len(s.rows)
    y = y0
    for r, row in enumerate(s.rows):
        x = x0
        for c, cell in enumerate(row):
            w = cols[c] if c < len(cols) else 0
            box = pymupdf.Rect(x, y, x + w, y + heights[r])
            page.draw_rect(box, color=(0.6, 0.6, 0.6), fill=(0.9, 0.92, 0.95) if r == 0 else None, width=0.5)
            if cell:
                _text(page, box, [(cell, 18.0, r == 0)], font)
            x += w
        y += heights[r]


# --------------------------------------------------------------------------- contents
def contents(src: Path, dest: Path) -> None:
    """Give the PDF the deck's title and its slide titles as contents, under its sections when it has them.

    A deck without sections is one chapter (the deck), so /summarize and study sets take the whole lecture."""
    if src.suffix.lower() not in OPEN_XML:
        return
    try:
        deck = read_deck(src)
    except Exception:  # noqa: BLE001 - contents are a nicety
        return
    with pymupdf.open(dest) as doc:
        n = len(doc)
        titles = [re.sub(r"\s+", " ", t).strip()[:120] for t in deck.titles[:n]]
        toc: list[list] = []
        if deck.sections:
            for name, first in deck.sections:
                if first <= n:
                    toc.append([1, name[:120], first])
                    nxt = next((f for _nm, f in deck.sections if f > first), n + 1)
                    toc += [[2, t, i + 1] for i, t in enumerate(titles) if t and first <= i + 1 < nxt]
        else:
            toc.append([1, (deck.title or "Slides")[:120], 1])
            toc += [[2, t, i + 1] for i, t in enumerate(titles) if t]
        if deck.title:
            doc.set_metadata({**(doc.metadata or {}), "title": deck.title})
        doc.set_toc(toc if len(toc) > 1 else [])
        tmp = dest.with_suffix(".toc.pdf")
        doc.save(tmp, garbage=1, deflate=True)
    tmp.replace(dest)
