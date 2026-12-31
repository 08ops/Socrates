"""Export a TipTap (ProseMirror) JSON notebook to DOCX or PDF.

Supported nodes: paragraph, heading, bulletList, orderedList, listItem, taskList/taskItem,
blockquote, codeBlock, horizontalRule, hardBreak, image, table (tableRow, tableHeader, tableCell), text (marks: bold, italic,
underline, strike, code, link, highlight). Unknown nodes fall back to their children.
"""
from __future__ import annotations

import base64
import io
import re
from pathlib import Path
from typing import Any
from urllib.parse import unquote
from xml.sax.saxutils import escape

from docx import Document as DocxDocument
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.text import WD_COLOR_INDEX
from docx.oxml import OxmlElement, parse_xml
from docx.oxml.ns import nsdecls, qn
from docx.shared import Inches, Pt, RGBColor
from PIL import Image as PILImage
from reportlab.lib import colors
from reportlab.lib.enums import TA_CENTER
from reportlab.lib.pagesizes import A4
from reportlab.lib.styles import ParagraphStyle, getSampleStyleSheet
from reportlab.lib.units import inch
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfbase.ttfonts import TTFont
from reportlab.platypus import (
    HRFlowable,
    Image as RLImage,
    ListFlowable,
    ListItem,
    Paragraph,
    SimpleDocTemplate,
    Spacer,
    Table,
    TableStyle,
    XPreformatted,
)
from reportlab.platypus.flowables import ImageAndFlowables

from ..config import IMAGES_DIR
from . import math_render

Node = dict[str, Any]
MAX_IMG_WIDTH_IN = 6.0
FLOAT_MAX_SHARE = 0.6  # a picture with text beside it takes at most this much of the line
DEFAULT_HIGHLIGHT = "#ffe066"
# Word can only highlight in its own colours; these are the nearest to the notes' four.
DOCX_HIGHLIGHTS = {"#a6e3a1": WD_COLOR_INDEX.BRIGHT_GREEN, "#9cc9ff": WD_COLOR_INDEX.TURQUOISE, "#ffb3c7": WD_COLOR_INDEX.PINK}
_HEX = re.compile(r"#[0-9a-fA-F]{3}(?:[0-9a-fA-F]{3})?")


# --------------------------------------------------------------------------- helpers
def _children(node: Node) -> list[Node]:
    return node.get("content") or []


def plain_text(node: Node) -> str:
    if node.get("type") == "text":
        return node.get("text", "")
    if node.get("type") == "hardBreak":
        return "\n"
    if node.get("type") in MATH:
        return _latex(node)
    return "".join(plain_text(c) for c in _children(node))


def _load_image(src: str) -> io.BytesIO | None:
    """Resolve an image src from the notebook to bytes (local snips or data: URLs)."""
    if not src:
        return None
    if src.startswith("data:image"):
        try:
            return io.BytesIO(base64.b64decode(src.split(",", 1)[1]))
        except (IndexError, ValueError):
            return None
    m = re.search(r"/api/images/([A-Za-z0-9_.-]+)", src)
    if m:
        path = IMAGES_DIR / unquote(m.group(1))
        if path.is_file() and path.resolve().parent == IMAGES_DIR.resolve():
            return io.BytesIO(path.read_bytes())
    return None


def _image_size_in(data: io.BytesIO, shown_px: float | None = None) -> tuple[float, float]:
    """Width and height in inches: as resized in the notes (CSS px, 96 per inch), else a size that suits snips."""
    with PILImage.open(data) as im:
        w, h = im.size
    data.seek(0)
    # Snips are rendered at 3x (216 px per inch of page); show them at ~2/3 of that.
    natural = shown_px / 96 if shown_px and shown_px > 0 else w / 144
    width_in = max(0.5, min(MAX_IMG_WIDTH_IN, natural))
    return width_in, width_in * h / max(w, 1)


def _px(value) -> float | None:
    """An image width from the editor (a number, or a string like "320" or "320px")."""
    try:
        return float(str(value).removesuffix("px")) if value not in (None, "") else None
    except ValueError:
        return None


def _highlight_color(mark: Node) -> str:
    color = str((mark.get("attrs") or {}).get("color") or "")
    return color.lower() if _HEX.fullmatch(color) else DEFAULT_HIGHLIGHT


def _side(node: Node) -> str | None:
    """'left' or 'right' for a picture that has text beside it; None for one on a line of its own."""
    align = (node.get("attrs") or {}).get("align")
    return align if node.get("type") == "image" and align in ("left", "right") else None


MATH = ("inlineMath", "blockMath")
BODY_PT = 10.5  # the PDF's body text; Word's is 11


def _latex(node: Node) -> str:
    return str((node.get("attrs") or {}).get("latex") or "").strip()


def _is_blank(node: Node) -> bool:
    return node.get("type") == "paragraph" and not plain_text(node).replace("\u00a0", " ").strip() and not any(
        c.get("type") != "text" and c.get("type") != "hardBreak" for c in _children(node)
    )


def tidy(nodes: list[Node]) -> list[Node]:
    """Drop empty lines at the start and end and keep at most one in a row, so a page isn't left blank."""
    out: list[Node] = []
    for n in nodes:
        if _is_blank(n) and (not out or _is_blank(out[-1])):
            continue
        out.append(n)
    while out and _is_blank(out[-1]):
        out.pop()
    return out


def _beside(nodes: list[Node], start: int) -> int:
    """Where the text that sits beside a picture at nodes[start - 1] ends: the next picture, divider or main heading."""
    end = start
    while end < len(nodes):
        n = nodes[end]
        if n.get("type") in ("image", "horizontalRule") or (n.get("type") == "heading" and int((n.get("attrs") or {}).get("level", 1)) <= 2):
            break
        end += 1
    return end


# --------------------------------------------------------------------------- DOCX
def _docx_runs(par, nodes: list[Node]) -> None:
    for n in nodes:
        t = n.get("type")
        if t == "hardBreak":
            par.add_run().add_break()
            continue
        if t == "inlineMath":
            _docx_math(par, _latex(n), display=False)
            continue
        if t != "text":
            _docx_runs(par, _children(n))
            continue
        run = par.add_run(n.get("text", ""))
        for mark in n.get("marks") or []:
            mt = mark.get("type")
            if mt == "bold":
                run.bold = True
            elif mt == "italic":
                run.italic = True
            elif mt == "underline":
                run.underline = True
            elif mt == "strike":
                run.font.strike = True
            elif mt == "code":
                run.font.name = "Consolas"
                run.font.size = Pt(10)
            elif mt == "link":
                run.underline = True
                run.font.color.rgb = RGBColor(0x1A, 0x56, 0xDB)
            elif mt == "highlight":
                run.font.highlight_color = DOCX_HIGHLIGHTS.get(_highlight_color(mark), WD_COLOR_INDEX.YELLOW)


def _docx_math(par, latex: str, display: bool) -> None:
    """A formula as a picture in the line, lowered so it sits on the text's baseline; as written if it can't be drawn."""
    pic = math_render.render(latex, 11.0, display)
    if pic is None:
        run = par.add_run(f"$${latex}$$" if display else f"${latex}$")
        run.font.name = "Consolas"
        run.font.size = Pt(10)
        return
    scale = min(1.0, MAX_IMG_WIDTH_IN * 72 / pic.width)
    run = par.add_run()
    run.add_picture(io.BytesIO(pic.png), width=Pt(pic.width * scale), height=Pt(pic.height * scale))
    if pic.descent * scale >= 0.25 and not display:
        position = OxmlElement("w:position")
        position.set(qn("w:val"), str(-round(pic.descent * scale * 2)))  # half-points
        run._r.get_or_add_rPr().append(position)


def _docx_hr(doc) -> None:
    p = doc.add_paragraph()
    p_pr = p._p.get_or_add_pPr()
    bdr = OxmlElement("w:pBdr")
    bottom = OxmlElement("w:bottom")
    for k, v in (("w:val", "single"), ("w:sz", "6"), ("w:space", "1"), ("w:color", "AAAAAA")):
        bottom.set(qn(k), v)
    bdr.append(bottom)
    p_pr.append(bdr)


def _docx_block(doc, node: Node, depth: int = 0, style: str | None = None) -> None:
    t = node.get("type")
    if t == "paragraph":
        p = doc.add_paragraph(style=style)
        if depth and not style:
            p.paragraph_format.left_indent = Inches(0.3 * depth)
        _docx_runs(p, _children(node))
    elif t == "heading":
        level = min(max(int((node.get("attrs") or {}).get("level", 1)), 1), 6)
        p = doc.add_heading("", level=level)
        _docx_runs(p, _children(node))
    elif t in ("bulletList", "taskList"):
        style_name = "List Bullet" if depth == 0 else f"List Bullet {min(depth + 1, 3)}"
        for item in _children(node):
            _docx_list_item(doc, item, depth, style_name, prefix=None, task=(t == "taskList"))
    elif t == "orderedList":
        start = int((node.get("attrs") or {}).get("start", 1) or 1)
        for i, item in enumerate(_children(node)):
            _docx_list_item(doc, item, depth, None, prefix=f"{start + i}.")
    elif t == "blockquote":
        for c in _children(node):
            _docx_block(doc, c, depth, style="Quote" if c.get("type") == "paragraph" else None)
    elif t == "codeBlock":
        p = doc.add_paragraph()
        p.paragraph_format.left_indent = Inches(0.25 + 0.3 * depth)
        run = p.add_run(plain_text(node))
        run.font.name = "Consolas"
        run.font.size = Pt(9.5)
    elif t == "horizontalRule":
        _docx_hr(doc)
    elif t == "table":
        _docx_table(doc, node)
    elif t == "blockMath":
        p = doc.add_paragraph()
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        _docx_math(p, _latex(node), display=True)
    elif t == "image":
        attrs = node.get("attrs") or {}
        data = _load_image(attrs.get("src", ""))
        if data is None:
            doc.add_paragraph(f"[image: {attrs.get('alt') or 'not available'}]")
            return
        w, _h = _image_size_in(data, _px(attrs.get("width")))
        side = _side(node)
        if side:
            p = doc.add_paragraph()
            p.paragraph_format.space_after = Pt(0)
            shape = p.add_run().add_picture(data, width=Inches(min(w, MAX_IMG_WIDTH_IN * FLOAT_MAX_SHARE)))
            _docx_float(shape._inline, side, attrs.get("title") or attrs.get("alt") or "")
            return
        doc.add_picture(data, width=Inches(w))
        doc.paragraphs[-1].alignment = WD_ALIGN_PARAGRAPH.CENTER
        caption = attrs.get("title") or attrs.get("alt")
        if caption:
            cp = doc.add_paragraph()
            cp.alignment = WD_ALIGN_PARAGRAPH.CENTER
            r = cp.add_run(caption)
            r.italic = True
            r.font.size = Pt(9)
    else:
        for c in _children(node):
            _docx_block(doc, c, depth)


def _table_rows(node: Node) -> list[list[Node]]:
    """A table's rows as lists of cells, every row as wide as the widest."""
    rows = [[c for c in _children(r) if c.get("type") in ("tableCell", "tableHeader")] for r in _children(node) if r.get("type") == "tableRow"]
    return [r for r in rows if r]


def _cell_header(cell: Node) -> bool:
    return cell.get("type") == "tableHeader"


def _docx_table(doc, node: Node) -> None:
    rows = _table_rows(node)
    if not rows:
        return
    width = max(len(r) for r in rows)
    table = doc.add_table(rows=len(rows), cols=width)
    table.style = "Table Grid"
    for r, row in enumerate(rows):
        for c, cell in enumerate(row):
            target = table.cell(r, c)
            blocks = [b for b in _children(cell)] or [{"type": "paragraph"}]
            first = True
            for b in blocks:
                if b.get("type") == "paragraph":
                    p = target.paragraphs[0] if first else target.add_paragraph()
                    _docx_runs(p, _children(b))
                    if _cell_header(cell):
                        for run in p.runs:
                            run.bold = True
                else:
                    p = target.paragraphs[0] if first else target.add_paragraph()
                    p.add_run(plain_text(b))
                first = False
    doc.add_paragraph()


def _docx_float(inline, side: str, description: str) -> None:
    """Make an inline picture float at the left or right, with the text that follows wrapping round it."""
    extent = inline.find(qn("wp:extent"))
    doc_pr = inline.find(qn("wp:docPr"))
    graphic = inline.find(qn("a:graphic"))
    gap = "114300"  # 0.125 inch between the picture and the text
    anchor = parse_xml(
        f'<wp:anchor {nsdecls("wp")} distT="0" distB="{gap}" distL="{gap if side == "right" else 0}" '
        f'distR="{gap if side == "left" else 0}" simplePos="0" relativeHeight="251658240" behindDoc="0" '
        'locked="0" layoutInCell="1" allowOverlap="1">'
        '<wp:simplePos x="0" y="0"/>'
        f'<wp:positionH relativeFrom="column"><wp:align>{side}</wp:align></wp:positionH>'
        '<wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV>'
        f'<wp:extent cx="{extent.get("cx")}" cy="{extent.get("cy")}"/>'
        '<wp:effectExtent l="0" t="0" r="0" b="0"/>'
        '<wp:wrapSquare wrapText="bothSides"/>'
        "</wp:anchor>"
    )
    if description:
        doc_pr.set("descr", description)
    anchor.append(doc_pr)
    anchor.append(parse_xml(f"<wp:cNvGraphicFramePr {nsdecls('wp')}/>"))
    anchor.append(graphic)
    inline.getparent().replace(inline, anchor)


def _docx_list_item(doc, item: Node, depth: int, style: str | None, prefix: str | None, task: bool = False) -> None:
    first = True
    for c in _children(item):
        if first and c.get("type") == "paragraph":
            p = doc.add_paragraph(style=style)
            if prefix or task:
                p.paragraph_format.left_indent = Inches(0.35 + 0.3 * depth)
                p.paragraph_format.first_line_indent = Inches(-0.25)
                mark = prefix or ("☑" if (item.get("attrs") or {}).get("checked") else "☐")
                p.add_run(f"{mark} ")
            _docx_runs(p, _children(c))
            first = False
        else:
            _docx_block(doc, c, depth + 1)


def to_docx(doc_json: Node, title: str) -> bytes:
    doc = DocxDocument()
    normal = doc.styles["Normal"]
    normal.font.name = "Calibri"
    normal.font.size = Pt(11)
    doc.add_heading(title, level=0)
    for node in tidy(_children(doc_json)):
        _docx_block(doc, node)
    buf = io.BytesIO()
    doc.save(buf)
    return buf.getvalue()


# --------------------------------------------------------------------------- PDF
_FONTS_READY = False
BODY, MONO = "Helvetica", "Courier"


def _register_fonts() -> None:
    """Prefer Cambria (serif, covers Greek letters and math symbols like ∇ ∈ ⇒ ₂), then Arial,
    then ReportLab's built-in Helvetica. ReportLab has no per-glyph fallback, so coverage matters."""
    global _FONTS_READY, BODY, MONO
    if _FONTS_READY:
        return
    _FONTS_READY = True
    fonts = Path("C:/Windows/Fonts")
    families = [
        {"Body": ("cambria.ttc", 0), "Body-Bold": ("cambriab.ttf", None), "Body-Italic": ("cambriai.ttf", None), "Body-BoldItalic": ("cambriaz.ttf", None)},
        {"Body": ("arial.ttf", None), "Body-Bold": ("arialbd.ttf", None), "Body-Italic": ("ariali.ttf", None), "Body-BoldItalic": ("arialbi.ttf", None)},
    ]
    for fam in families:
        if not all((fonts / f).exists() for f, _i in fam.values()):
            continue
        try:
            for name, (f, idx) in fam.items():
                kwargs = {"subfontIndex": idx} if idx is not None else {}
                pdfmetrics.registerFont(TTFont(name, str(fonts / f), **kwargs))
            pdfmetrics.registerFontFamily("Body", normal="Body", bold="Body-Bold", italic="Body-Italic", boldItalic="Body-BoldItalic")
            BODY = "Body"
            break
        except Exception:  # noqa: BLE001 - try the next family
            continue
    try:
        if (fonts / "consola.ttf").exists():
            pdfmetrics.registerFont(TTFont("Mono", str(fonts / "consola.ttf")))
            MONO = "Mono"
    except Exception:  # noqa: BLE001
        MONO = "Courier"


def _styles() -> dict[str, ParagraphStyle]:
    base = getSampleStyleSheet()
    s: dict[str, ParagraphStyle] = {
        "title": ParagraphStyle("T", parent=base["Title"], fontName=BODY, fontSize=24, leading=30, spaceAfter=14),
        "body": ParagraphStyle("B", parent=base["BodyText"], fontName=BODY, fontSize=10.5, leading=15, spaceAfter=6),
        "quote": ParagraphStyle(
            "Q", parent=base["BodyText"], fontName=BODY, fontSize=10.5, leading=15, leftIndent=14,
            textColor=colors.HexColor("#555555"), borderColor=colors.HexColor("#cccccc"),
            borderWidth=0, borderPadding=(0, 0, 0, 6), spaceAfter=6,
        ),
        "code": ParagraphStyle(
            "C", parent=base["Code"], fontName=MONO, fontSize=9, leading=12, backColor=colors.HexColor("#f4f4f4"),
            borderPadding=6, leftIndent=6, rightIndent=6, spaceBefore=4, spaceAfter=10,
        ),
        "caption": ParagraphStyle("Cap", parent=base["BodyText"], fontName=BODY, fontSize=8.5, alignment=TA_CENTER, textColor=colors.HexColor("#666666")),
    }
    sizes = {1: 18, 2: 15, 3: 13, 4: 11.5, 5: 11, 6: 10.5}
    for lvl, size in sizes.items():
        s[f"h{lvl}"] = ParagraphStyle(
            f"H{lvl}", parent=base["Heading1"], fontName=BODY, fontSize=size, leading=size * 1.3,
            spaceBefore=10 if lvl > 1 else 14, spaceAfter=6,
        )
    return s


class _Heading(Paragraph):
    """A heading that also goes in the PDF's outline, so the note's contents can be listed when it's read."""

    outline_label = ""
    outline_level = 1

    def draw(self):
        if self.outline_label:
            # An outline can't skip a level (a ### straight after the title): it nests one deeper at most.
            depth = min(self.outline_level - 1, getattr(self.canv, "_outline_depth", -1) + 1)
            self.canv._outline_depth = depth
            key = f"h{id(self)}"
            self.canv.bookmarkPage(key)
            self.canv.addOutlineEntry(self.outline_label, key, level=depth)
        super().draw()


def _rl_math(latex: str, size: float) -> str:
    """A formula in a line of the PDF: a picture lowered onto the baseline, or the LaTeX as written."""
    pic = math_render.render(latex, size)
    if pic is None:
        return f'<font face="{MONO}">${escape(latex)}$</font>'
    uri = "data:image/png;base64," + base64.b64encode(pic.png).decode("ascii")
    return f'<img src="{uri}" width="{pic.width:.2f}" height="{pic.height:.2f}" valign="{-pic.descent:.2f}"/>'


def _rl_inline(nodes: list[Node], size: float = BODY_PT) -> str:
    out = []
    for n in nodes:
        t = n.get("type")
        if t == "hardBreak":
            out.append("<br/>")
            continue
        if t == "inlineMath":
            out.append(_rl_math(_latex(n), size))
            continue
        if t != "text":
            out.append(_rl_inline(_children(n), size))
            continue
        text = escape(n.get("text", ""))
        for mark in n.get("marks") or []:
            mt = mark.get("type")
            if mt == "bold":
                text = f"<b>{text}</b>"
            elif mt == "italic":
                text = f"<i>{text}</i>"
            elif mt == "underline":
                text = f"<u>{text}</u>"
            elif mt == "strike":
                text = f"<strike>{text}</strike>"
            elif mt == "code":
                text = f'<font face="{MONO}" backColor="#f0f0f0">{text}</font>'
            elif mt == "highlight":
                text = f'<font backColor="{_highlight_color(mark)}">{text}</font>'
            elif mt == "link":
                href = escape((mark.get("attrs") or {}).get("href", ""), {'"': "&quot;"})
                text = f'<a href="{href}" color="#1a56db"><u>{text}</u></a>'
        out.append(text)
    return "".join(out)


def _rl_image(node: Node, st: dict[str, ParagraphStyle], max_w: float = MAX_IMG_WIDTH_IN):
    """A picture and its caption: (picture, caption or None), or None if the picture can't be found."""
    attrs = node.get("attrs") or {}
    data = _load_image(attrs.get("src", ""))
    if data is None:
        return None
    w, h = _image_size_in(data, _px(attrs.get("width")))
    if w > max_w:
        w, h = max_w, h * max_w / w
    max_h = 8.5
    if h > max_h:
        w, h = w * max_h / h, max_h
    img = RLImage(data, width=w * inch, height=h * inch)
    caption = attrs.get("title") or attrs.get("alt")
    return img, (Paragraph(escape(caption), st["caption"]) if caption else None), w


def _missing_image(node: Node, st: dict[str, ParagraphStyle]) -> Paragraph:
    return Paragraph(escape(f"[image: {(node.get('attrs') or {}).get('alt') or 'not available'}]"), st["caption"])


class _Captioned(Table):
    """A picture with its caption under it, usable where ReportLab expects a picture (text wrapping round it)."""

    def _restrictSize(self, aW, aH):  # noqa: N802 - ReportLab's name
        return self.wrap(aW, aH)

    def _unRestrictSize(self):  # noqa: N802
        pass


def _rl_floating(node: Node, beside: list, st: dict[str, ParagraphStyle], side: str) -> list:
    """A picture at the left or right of the page with the following text laid out beside it, then below."""
    made = _rl_image(node, st, (A4[0] / inch - 1.8) * FLOAT_MAX_SHARE)
    if made is None:
        return [_missing_image(node, st), *beside]
    img, caption, w = made
    if caption is not None:
        box = _Captioned([[img], [caption]], colWidths=[w * inch])
        box.setStyle(TableStyle([("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 0),
                                 ("TOPPADDING", (0, 0), (-1, -1), 0), ("BOTTOMPADDING", (0, 0), (-1, -1), 2)]))
        img = box
    gap = 12
    return [
        Spacer(1, 4),
        ImageAndFlowables(
            img, beside or [Spacer(1, 1)], imageSide=side, imageTopPadding=2, imageBottomPadding=6,
            imageLeftPadding=gap if side == "right" else 0, imageRightPadding=gap if side == "left" else 0,
        ),
        Spacer(1, 6),
    ]


def _rl_display_math(latex: str, st: dict[str, ParagraphStyle]) -> list:
    """A formula set apart: centred on its own line, made smaller only if wider than the page."""
    pic = math_render.render(latex, BODY_PT + 0.5, display=True)
    if pic is None:
        return [XPreformatted(escape(f"$${latex}$$"), st["code"])]
    scale = min(1.0, MAX_IMG_WIDTH_IN * inch / pic.width)
    img = RLImage(io.BytesIO(pic.png), width=pic.width * scale, height=pic.height * scale)
    img.hAlign = "CENTER"
    return [Spacer(1, 4), img, Spacer(1, 8)]


def _rl_blocks(nodes: list[Node], st: dict[str, ParagraphStyle], quote: bool = False) -> list:
    flow: list = []
    i = 0
    while i < len(nodes):
        node = nodes[i]
        i += 1
        t = node.get("type")
        if side := _side(node):
            end = _beside(nodes, i)
            flow.extend(_rl_floating(node, _rl_blocks(nodes[i:end], st, quote), st, side))
            i = end
            continue
        if t == "paragraph":
            markup = _rl_inline(_children(node))
            flow.append(Paragraph(markup or "&nbsp;", st["quote" if quote else "body"]))
        elif t == "heading":
            level = min(max(int((node.get("attrs") or {}).get("level", 1)), 1), 6)
            heading = _Heading(_rl_inline(_children(node), st[f"h{level}"].fontSize), st[f"h{level}"])
            heading.outline_label, heading.outline_level = " ".join(plain_text(node).split())[:200], level
            flow.append(heading)
        elif t in ("bulletList", "orderedList", "taskList"):
            items = []
            for item in _children(node):
                inner = _rl_blocks(_children(item), st, quote)
                if t == "taskList":
                    box = "☑" if (item.get("attrs") or {}).get("checked") else "☐"
                    items.append(ListItem(inner or [Spacer(1, 1)], value=box))
                else:
                    items.append(ListItem(inner or [Spacer(1, 1)]))
            kwargs: dict[str, Any] = {"leftIndent": 16, "bulletFontName": BODY, "bulletFontSize": 9}
            if t == "orderedList":
                kwargs.update(bulletType="1", start=int((node.get("attrs") or {}).get("start", 1) or 1), bulletFormat="%s.")
            else:
                kwargs.update(bulletType="bullet", start="•")
            flow.append(ListFlowable(items, **kwargs))
        elif t == "blockquote":
            inner = _rl_blocks(_children(node), st, quote=True) or [Spacer(1, 1)]
            box = Table([[inner]], colWidths=["100%"])
            box.setStyle(TableStyle([
                ("LINEBEFORE", (0, 0), (0, -1), 2.5, colors.HexColor("#2f4b7c")),
                ("LEFTPADDING", (0, 0), (-1, -1), 10),
                ("RIGHTPADDING", (0, 0), (-1, -1), 0),
                ("TOPPADDING", (0, 0), (-1, -1), 2),
                ("BOTTOMPADDING", (0, 0), (-1, -1), 0),
            ]))
            flow.append(box)
            flow.append(Spacer(1, 6))
        elif t == "codeBlock":
            flow.append(XPreformatted(escape(plain_text(node)), st["code"]))
        elif t == "table":
            flow.extend(_rl_table(node, st))
        elif t == "blockMath":
            flow.extend(_rl_display_math(_latex(node), st))
        elif t == "horizontalRule":
            flow.append(HRFlowable(width="100%", thickness=0.6, color=colors.HexColor("#bbbbbb"), spaceBefore=6, spaceAfter=8))
        elif t == "image":
            made = _rl_image(node, st)
            if made is None:
                flow.append(_missing_image(node, st))
                continue
            img, caption, _w = made
            img.hAlign = "CENTER"
            flow.append(Spacer(1, 4))
            flow.append(img)
            if caption is not None:
                flow.append(caption)
            flow.append(Spacer(1, 8))
        else:
            flow.extend(_rl_blocks(_children(node), st, quote))
    return flow


def _rl_table(node: Node, st: dict[str, ParagraphStyle]) -> list:
    rows = _table_rows(node)
    if not rows:
        return []
    width = max(len(r) for r in rows)
    cell_style = ParagraphStyle("cell", parent=st["body"], spaceBefore=0, spaceAfter=0)
    head_style = ParagraphStyle("cellHead", parent=cell_style, fontName=f"{BODY}-Bold")
    data, header = [], False
    for r, row in enumerate(rows):
        line = []
        for cell in row:
            style = head_style if _cell_header(cell) else cell_style
            inner = []
            for b in _children(cell):
                markup = _rl_inline(_children(b)) if b.get("type") == "paragraph" else escape(plain_text(b))
                inner.append(Paragraph(markup or "&nbsp;", style))
            line.append(inner or [Paragraph("&nbsp;", style)])
        line += [[Paragraph("&nbsp;", cell_style)]] * (width - len(line))
        data.append(line)
        header = header or (r == 0 and all(_cell_header(c) for c in row))
    table = Table(data, colWidths=[f"{100 / width:.4f}%"] * width, repeatRows=1 if header else 0, hAlign="LEFT")
    style = [
        ("GRID", (0, 0), (-1, -1), 0.5, colors.HexColor("#bbbbbb")),
        ("VALIGN", (0, 0), (-1, -1), "TOP"),
        ("LEFTPADDING", (0, 0), (-1, -1), 5),
        ("RIGHTPADDING", (0, 0), (-1, -1), 5),
        ("TOPPADDING", (0, 0), (-1, -1), 3),
        ("BOTTOMPADDING", (0, 0), (-1, -1), 3),
    ]
    if header:
        style.append(("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#f1f1f4")))
    table.setStyle(TableStyle(style))
    return [Spacer(1, 4), table, Spacer(1, 8)]


def to_pdf(doc_json: Node, title: str) -> bytes:
    _register_fonts()
    st = _styles()
    buf = io.BytesIO()
    pdf = SimpleDocTemplate(
        buf, pagesize=A4, title=title, author="Socrates",
        leftMargin=0.9 * inch, rightMargin=0.9 * inch, topMargin=0.9 * inch, bottomMargin=0.9 * inch,
    )
    flow = [Paragraph(escape(title), st["title"])] + _rl_blocks(tidy(_children(doc_json)), st)

    def _footer(canvas, doc):
        canvas.saveState()
        canvas.setFont(BODY, 8)
        canvas.setFillColor(colors.HexColor("#888888"))
        canvas.drawRightString(A4[0] - 0.9 * inch, 0.5 * inch, f"{title}  ·  {doc.page}")
        canvas.restoreState()

    pdf.build(flow, onFirstPage=_footer, onLaterPages=_footer)
    return buf.getvalue()
