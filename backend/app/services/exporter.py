"""Export a TipTap (ProseMirror) JSON notebook to DOCX or PDF.

Supported nodes: paragraph, heading, bulletList, orderedList, listItem, taskList/taskItem,
blockquote, codeBlock, horizontalRule, hardBreak, image, text (marks: bold, italic,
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
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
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

from ..config import IMAGES_DIR

Node = dict[str, Any]
MAX_IMG_WIDTH_IN = 6.0


# --------------------------------------------------------------------------- helpers
def _children(node: Node) -> list[Node]:
    return node.get("content") or []


def plain_text(node: Node) -> str:
    if node.get("type") == "text":
        return node.get("text", "")
    if node.get("type") == "hardBreak":
        return "\n"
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


# --------------------------------------------------------------------------- DOCX
def _docx_runs(par, nodes: list[Node]) -> None:
    for n in nodes:
        t = n.get("type")
        if t == "hardBreak":
            par.add_run().add_break()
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
                from docx.enum.text import WD_COLOR_INDEX

                run.font.highlight_color = WD_COLOR_INDEX.YELLOW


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
    elif t == "image":
        attrs = node.get("attrs") or {}
        data = _load_image(attrs.get("src", ""))
        if data is None:
            doc.add_paragraph(f"[image: {attrs.get('alt') or 'not available'}]")
            return
        w, _h = _image_size_in(data, _px(attrs.get("width")))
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
    for node in _children(doc_json):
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


def _rl_inline(nodes: list[Node]) -> str:
    out = []
    for n in nodes:
        t = n.get("type")
        if t == "hardBreak":
            out.append("<br/>")
            continue
        if t != "text":
            out.append(_rl_inline(_children(n)))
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
                text = f'<font backColor="#fff3a3">{text}</font>'
            elif mt == "link":
                href = escape((mark.get("attrs") or {}).get("href", ""), {'"': "&quot;"})
                text = f'<a href="{href}" color="#1a56db"><u>{text}</u></a>'
        out.append(text)
    return "".join(out)


def _rl_blocks(nodes: list[Node], st: dict[str, ParagraphStyle], quote: bool = False) -> list:
    flow: list = []
    for node in nodes:
        t = node.get("type")
        if t == "paragraph":
            markup = _rl_inline(_children(node))
            flow.append(Paragraph(markup or "&nbsp;", st["quote" if quote else "body"]))
        elif t == "heading":
            level = min(max(int((node.get("attrs") or {}).get("level", 1)), 1), 6)
            flow.append(Paragraph(_rl_inline(_children(node)), st[f"h{level}"]))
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
        elif t == "horizontalRule":
            flow.append(HRFlowable(width="100%", thickness=0.6, color=colors.HexColor("#bbbbbb"), spaceBefore=6, spaceAfter=8))
        elif t == "image":
            attrs = node.get("attrs") or {}
            data = _load_image(attrs.get("src", ""))
            if data is None:
                flow.append(Paragraph(escape(f"[image: {attrs.get('alt') or 'not available'}]"), st["caption"]))
                continue
            w, h = _image_size_in(data, _px(attrs.get("width")))
            max_h = 8.5
            if h > max_h:
                w, h = w * max_h / h, max_h
            img = RLImage(data, width=w * inch, height=h * inch)
            img.hAlign = "CENTER"
            flow.append(Spacer(1, 4))
            flow.append(img)
            caption = attrs.get("title") or attrs.get("alt")
            if caption:
                flow.append(Paragraph(escape(caption), st["caption"]))
            flow.append(Spacer(1, 8))
        else:
            flow.extend(_rl_blocks(_children(node), st, quote))
    return flow


def to_pdf(doc_json: Node, title: str) -> bytes:
    _register_fonts()
    st = _styles()
    buf = io.BytesIO()
    pdf = SimpleDocTemplate(
        buf, pagesize=A4, title=title, author="Socrates",
        leftMargin=0.9 * inch, rightMargin=0.9 * inch, topMargin=0.9 * inch, bottomMargin=0.9 * inch,
    )
    flow = [Paragraph(escape(title), st["title"])] + _rl_blocks(_children(doc_json), st)

    def _footer(canvas, doc):
        canvas.saveState()
        canvas.setFont(BODY, 8)
        canvas.setFillColor(colors.HexColor("#888888"))
        canvas.drawRightString(A4[0] - 0.9 * inch, 0.5 * inch, f"{title}  ·  {doc.page}")
        canvas.restoreState()

    pdf.build(flow, onFirstPage=_footer, onLaterPages=_footer)
    return buf.getvalue()
