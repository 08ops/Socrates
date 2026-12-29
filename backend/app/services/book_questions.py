"""The questions printed in a book: exercises, problems, review questions, worked examples, questions in the text.

Found on this computer from the page's text and layout, so marking them costs nothing:
- a word and a number: "Exercise 2.1", "Problem 4", "Q3", "Example 1.2" (an example only when it asks something),
- a numbered item ("4.", "4)", "(4)", or a bold "4") in a list of exercises, or one that asks something,
- a paragraph of its own that ends in a question mark.

A question takes in its parts ((a), (b), i., bullets, a numbered list inside an exercise) and carries on at the
top of the next page when it runs over. A worked example's solution, when it follows, is kept as its answer.
"""
from __future__ import annotations

import re
from dataclasses import dataclass, field
from functools import lru_cache
from pathlib import Path

import pymupdf

from .formula_sheet import MATH_CHARS, MATH_FONT

MAX_LINES = 40  # a question longer than this is cut there
MAX_ANSWER_LINES = 30
MAX_PLAIN_WORDS = 70  # a paragraph ending in "?" longer than this is prose, not a question
MAX_LEAD = 300  # instructions for the questions after them ("Solve each equation."), at most this long

_NUM = r"\d{1,3}(?:[.\-–]\d{1,3}){0,2}[a-z]?"
WORD_LABEL = re.compile(
    r"^(?P<label>(?P<word>Exercise|Problem|Question|Practice problem|Practice question|Review question|Self[- ]check|Checkpoint"
    r"|Activity|Task|Try it|Your turn|Worked example|Example|Q|Ex|Prob)(?P<plural>s)?\.?\s*(?P<num>" + _NUM + r"))(?!\d)\s*[.:)\-–]?\s*",
    re.I,
)
# A star or dagger before the number marks a harder one.
NUMBER_LABEL = re.compile(r"^(?P<label>[*†‡]?\(?(?P<num>\d{1,3}(?:\.\d{1,2})?)[.)])\s+(?=\S)")
BARE_NUMBER = re.compile(r"^(?P<label>[*†‡]?(?P<num>\d{1,3}))(?:\s+(?=\S)|[.)]?$)")  # "1 Modify the program…", a bold "18" before "(a)…"
PART = re.compile(
    r"^(?:\(?[a-hj-z]\)|\((?:i{1,3}|iv|vi{0,3}|ix|x)\)|(?:i{1,3}|iv|vi{0,3}|ix|x)[.)]\s|[a-h]\.\s|[A-E][.)]\s|\([A-E]\)"
    r"|[•●◦▪■‣∙·\-–\uf0b7\uf0a7\ufffd]\s?)"
)
SOLUTION = re.compile(r"^(?:Solution|Answer|Ans\.|Proof|Worked solution)s?\b\s*[.:\-–]?\s*", re.I)
CONTEXT_HEAD = re.compile(
    r"^(?:[\d.]+\s*)?(?:(?:review|revision|practice|study|discussion|critical[- ]thinking|end[- ]of[- ]chapter|self[- ]assessment"
    r"|chapter|section|additional|supplementary|homework|tutorial)\s+)?"
    r"(?P<word>exercises?|problems?|questions?|activit(?:y|ies)|tasks?|self[- ]?(?:test|check|assessment)|test yourself"
    r"|check your (?:understanding|progress|learning)|try (?:it|these)|problem set|worksheet|assignments?|homework)\b[\w\s,.:&\-–]{0,30}$",
    re.I,
)
NOT_A_QUESTION = re.compile(r"^(?:any\s+)?(?:more\s+|further\s+)?questions?\s*\??$|^q\s*&\s*a\b", re.I)
_QWORDS = r"what|why|how|when|where|which|who|whom|whose|is|are|was|were|do|does|did|can|could|should|would|will|has|have"
_DOING = (
    r"find|calculate|compute|determine|evaluate|solve|show|prove|derive|simplify|express|convert|estimate|write|factori[sz]e|factor"
    r"|differentiate|integrate|expand|sketch|graph|plot|draw|work out"
)
_ASKING = (
    _DOING + r"|explain|describe|define|state|discuss|compare|contrast|identify|list|name|give|outline|suggest|predict|construct"
    r"|design|implement|use|verify|analy[sz]e|assess|justify|classify|distinguish|illustrate|summari[sz]e|translate|complete"
    r"|fill|match|rewrite|label|choose|select|consider|suppose|let|modify|create|develop|investigate|demonstrate|apply|check"
    r"|decide|argue|examine|interpret|recall|mention|enumerate|elaborate|account for|comment|propose|formulate|obtain|establish"
    r"|deduce|arrange|rank|measure|imagine|assume|recommend|reflect|prepare|plan|perform|tell|indicate|relate|test|try|make"
)
_STARTS = r"(?:^|(?<=[.!?:;)])\s+|\n)(?:\(?[a-z]\)\s*)?"
ASKS = re.compile(_STARTS + r"(?:" + _QWORDS + "|" + _ASKING + r")\b", re.I)
INSTRUCTION = re.compile(r"^(?:(?:" + _ASKING + r")\b|(?:for|in)\s+(?:each|all|the following|questions?|exercises?|problems?)\b)", re.I)
EXAMPLE_ASKS = re.compile(_STARTS + r"(?:" + _QWORDS + "|" + _DOING + r")\b", re.I)
MATHY = set("²³⁰¹⁴⁵⁶⁷⁸⁹ⁿ₀₁₂₃₄₅₆₇₈₉∈∉⊂⊆∪∩∀∃→←↔⊥∠°′″×÷√∛∜") | MATH_CHARS | {chr(c) for c in range(0x391, 0x3CA)}
_CODE_FONT = re.compile(r"mono|courier|consol|menlo|inconsolata|SFTT|CMTT|LMMono|\bTT|code", re.I)
_BOLD_FONT = re.compile(r"bold|black|heavy|semibold|demi|CMBX|(?:-|\b)(?:B|Bd|BX\d*)$", re.I)


@dataclass(eq=False)
class Line:
    rect: pymupdf.Rect  # on the page as shown, in points
    text: str
    size: float
    bold: bool  # all of it
    lead_bold: bool  # its first word
    block: int
    first_in_block: bool
    mathy: bool  # a maths font, symbols, or raised or lowered text: its words alone would lose something
    code: bool = False  # all in a typewriter font
    label: str = ""  # "word" or "number" when a question starts with it
    heading: bool = False


@dataclass(eq=False)
class Item:
    kind: str  # "word" (Exercise 2.1), "number" (4.), "plain" (a paragraph ending in "?")
    label: str
    lines: list[Line]
    num: str = ""
    text: list[str] = field(default_factory=list)
    answer: list[str] = field(default_factory=list)
    lead: str = ""
    open_end: bool = False  # still going when the page ended
    in_answer: bool = False
    listed: bool = False  # a numbered item that asks nothing itself: a question only in a list of exercises


@dataclass(eq=False)
class PageScan:
    rect: pymupdf.Rect  # the page as shown
    items: list[Item]
    lines: list[Line]
    margin: float  # where its lines start
    gap: float  # a space between lines bigger than this ends a question
    figures: list[pymupdf.Rect]  # pictures and drawings bigger than a rule
    context: str  # what its numbered questions are called when a heading says ("Exercise"); "" when none does
    fresh: bool  # another heading comes before its first numbered question: no list runs on from the last page


def _word_of(head: str) -> str:
    w = head.lower()
    for key, word in (("exercise", "Exercise"), ("problem", "Problem"), ("activit", "Activity"), ("task", "Task")):
        if key in w:
            return word
    return "Question"


def _mathy(spans: list[dict], text: str) -> bool:
    """A maths font, maths symbols, or raised or lowered text (an exponent): words alone would lose something."""
    size = max(s["size"] for s in spans)
    return any(MATH_FONT.search(s["font"]) for s in spans) or any(c in MATHY for c in text) or any(s["size"] < size * 0.8 for s in spans)


def _lines(pg: pymupdf.Page) -> tuple[list[Line], list[str], float]:
    """The page's lines in reading order without running heads and page numbers, those heads, and the size of
    its body text."""
    shown = pg.rect
    out: list[Line] = []
    sizes: dict[float, int] = {}
    blocks = pg.get_text("dict", flags=pymupdf.TEXT_PRESERVE_WHITESPACE | pymupdf.TEXT_MEDIABOX_CLIP)["blocks"]
    for bi, block in enumerate(blocks):
        if block.get("type") != 0:
            continue
        first = True
        for line in block["lines"]:
            spans = [s for s in line["spans"] if s["text"].strip()]
            if not spans:
                continue
            text = re.sub(r"\s+", " ", "".join(s["text"] for s in line["spans"])).strip()
            size = max(s["size"] for s in spans)
            for s in spans:
                sizes[round(s["size"], 1)] = sizes.get(round(s["size"], 1), 0) + len(s["text"].strip())
            bold = [bool(s["flags"] & 16) or bool(_BOLD_FONT.search(s["font"])) for s in spans]
            mathy = _mathy(spans, text)
            rect = pymupdf.Rect(line["bbox"]) * pg.rotation_matrix
            rect.normalize()
            code = all(_CODE_FONT.search(s["font"]) for s in spans)
            out.append(Line(rect & shown, text, size, all(bold), bold[0], bi, first, mathy, code))
            first = False
    body = max(sizes, key=sizes.get) if sizes else 10.0
    # Running heads and page numbers: a row at the very top or bottom with a page number in it.
    h = shown.height or 1
    edge = [ln for ln in out if ln.rect.y1 < shown.y0 + 0.16 * h or ln.rect.y0 > shown.y0 + 0.9 * h]
    heads: set[int] = set()
    for ln in edge:
        row = [x for x in edge if abs(x.rect.y0 - ln.rect.y0) < 2.5]
        if any(re.fullmatch(r"(?:page\s+)?\d{1,4}|[ivxlc]{1,6}", x.text, re.I) or re.match(r"^\d{1,4}\s{2,}|\s{2,}\d{1,4}$", x.text) for x in row):
            heads.update(id(x) for x in row)
    return [ln for ln in out if id(ln) not in heads], [ln.text for ln in out if id(ln) in heads], body


def _figures(pg: pymupdf.Page) -> list[pymupdf.Rect]:
    boxes: list[pymupdf.Rect] = []
    try:
        boxes = [pymupdf.Rect(i["bbox"]) * pg.rotation_matrix for i in pg.get_image_info()]
        boxes += [pymupdf.Rect(d["rect"]) * pg.rotation_matrix for d in pg.get_drawings()]
    except Exception:  # noqa: BLE001 - only decides how a question goes into notes
        pass
    return [b for b in boxes if b.width > 12 and b.height > 12 and b.get_area() < 0.85 * pg.rect.get_area()]


def _asks(text: str, strict: bool = False) -> bool:
    return "?" in text or bool((EXAMPLE_ASKS if strict else ASKS).search(text))


def _join(lines: list[str]) -> str:
    """Lines as text: a word broken over a line end joined again, each part of a question on a line of its own."""
    out = ""
    for t in lines:
        if not out:
            out = t
        elif PART.match(t) or NUMBER_LABEL.match(t):
            out += "\n" + t
        elif re.search(r"[a-zß-ÿ]-$", out) and t[:1].islower():
            out = out[:-1] + t
        else:
            out += " " + t
    return out.strip()


def _bare(head: str) -> str:
    """A heading without its section number or page number: "2.10. Exercises 15" → "Exercises"."""
    return re.sub(r"^[\d.]+\s*|\s*\d+$", "", head.strip())


def _scan(pg: pymupdf.Page) -> PageScan:
    lines, heads, body = _lines(pg)
    shown = pg.rect
    gap_limit = max(body * 1.6, 9.0)
    margin = min((ln.rect.x0 for ln in lines), default=0.0)

    def is_heading(ln: Line) -> bool:
        if len(ln.text) >= 120 or not re.search(r"[^\W\d_]{2}", ln.text):  # a number on its own is a label
            return False
        return ln.size >= body * 1.15 or (ln.bold and len(ln.text) < 70 and not ln.text.endswith((".", "?", ":")))

    def starts_item(i: int) -> bool:
        """A label counts at the start of a paragraph, not where a sentence happens to wrap onto a new line."""
        ln, prev = lines[i], lines[i - 1] if i else None
        return ln.first_in_block or not prev or prev.text.rstrip().endswith((".", "?", "!", ":", ";", ")")) or ln.rect.y0 - prev.rect.y1 > body * 0.6

    def word_label(i: int) -> re.Match | None:
        m = WORD_LABEL.match(lines[i].text)
        return m if m and starts_item(i) else None

    def number_label(i: int) -> re.Match | None:
        ln = lines[i]
        m = NUMBER_LABEL.match(ln.text) or (BARE_NUMBER.match(ln.text) if ln.lead_bold and (not ln.bold or len(ln.text) <= 4) else None)
        return m if m and starts_item(i) else None

    # Is this a page of exercises? A heading or the running head says so, or most of its numbered items ask something.
    context = ""
    for t in [*heads, *(ln.text for ln in lines if is_heading(ln))]:
        m = CONTEXT_HEAD.match(_bare(t))
        if m:
            context = _word_of(m["word"])
    named = context  # what a heading calls them
    if not context:
        numbered = [i for i in range(len(lines)) if number_label(i)]
        if len(numbered) >= 3:
            asking = 0
            for k, i in enumerate(numbered):
                end = numbered[k + 1] if k + 1 < len(numbered) else min(len(lines), i + 8)
                asking += _asks(" ".join(ln.text for ln in lines[i:end]))
            if asking * 2 >= len(numbered):
                context = "Question"

    items: list[Item] = []
    fresh = False
    cur: Item | None = None
    free: list[str] = []  # the paragraph just read that isn't a question (instructions for those after it)
    free_block = -1

    def close(open_end: bool = False) -> None:
        nonlocal cur
        if cur:
            cur.open_end = open_end and cur.kind != "plain"
            items.append(cur)
        cur = None

    def lead() -> str:
        """The instructions for a list of questions: "Solve each equation.", "For each of these, …:"."""
        text = " ".join(free).strip()
        return text if context and len(text) <= MAX_LEAD and text[:1].isupper() and (text.endswith(":") or INSTRUCTION.match(text)) else ""

    for i, ln in enumerate(lines):
        t = ln.text
        w = word_label(i)
        n = None if w else number_label(i)
        ln.label = "word" if w else "number" if n else ""
        ln.heading = is_heading(ln) and not (w or "?" in t)
        # A numbered list set in under a question is its parts (more than a star or a digit's width in).
        inside = cur is not None and cur.kind != "plain" and ln.rect.x0 > cur.lines[0].rect.x0 + 8
        if ln.heading:
            close()
            free, free_block = [], -1
            m = CONTEXT_HEAD.match(_bare(t))
            if m:
                context = named = _word_of(m["word"])
            elif not any(it.kind == "number" for it in items):
                fresh = True
            continue
        if w and w["plural"]:  # "Exercises 1–4: Find the derivative." introduces the ones after it
            close()
            context = named = _word_of(w["word"])
            free, free_block = [t[w.end() :]], ln.block
            continue
        if w and not inside:
            close()
            word = w["word"].strip()
            name = _word_of(word) if word.lower() in ("q", "ex", "prob") else word[:1].upper() + word[1:].lower()
            rest = t[w.end() :]
            cur = Item("word", f"{name} {w['num']}", [ln], text=[rest] if rest else [])
            continue
        if n and not inside:
            close()
            cur = Item("number", f"{context or 'Question'} {n['num']}", [ln], text=[t[n.end() :]], num=n["num"], lead=lead())
            continue
        if cur:
            gap = ln.rect.y0 - cur.lines[-1].rect.y1
            moved_up = ln.rect.y1 < cur.lines[-1].rect.y0
            indented = ln.rect.x0 > cur.lines[0].rect.x0 + 3 or PART.match(t) is not None
            if cur.kind == "plain" or ln.size < body * 0.85 or len(cur.lines) >= MAX_LINES or ((gap > gap_limit or moved_up) and not indented):
                close()
            else:
                s = SOLUTION.match(t)
                if s:
                    cur.in_answer = True
                    t = t[s.end() :]
                if cur.in_answer:
                    if t and len(cur.answer) < MAX_ANSWER_LINES:
                        cur.answer.append(t)
                else:
                    cur.text.append(t)
                cur.lines.append(ln)
                continue
        # Not part of a question: a paragraph of its own may be one, if it ends in a question mark.
        if ln.block != free_block:
            free, free_block = [], ln.block
        free.append(t)
        rest = [x for x in lines[i + 1 :] if x.block == ln.block]
        if not rest:
            block = [x for x in lines if x.block == ln.block]
            whole = _join([x.text for x in block])
            words = len(whole.split())
            asks = whole.rstrip("”\"')0123456789 ").endswith("?") and not whole[:1].islower()  # lower case: the end of a sentence
            code = sum(x.code for x in block) * 2 > len(block)  # a program's output, say
            if asks and not code and 3 <= words <= MAX_PLAIN_WORDS and not NOT_A_QUESTION.match(whole):
                items.append(Item("plain", "", block, text=[whole]))
    close(open_end=True)

    # A question that asks nothing isn't one: a numbered list in the text, an example that only shows.
    kept: list[Item] = []
    for it in items:
        text = _join(it.text)
        if it.kind == "number" and "?" not in text:
            if not context:
                it.listed = True  # find() keeps it if the page carries on a list of exercises
        if it.lead and _asks(text):
            it.lead = ""  # it says what to do itself
        if it.kind == "word" and it.label.lower().startswith(("example", "worked")) and not _asks(text[:300], strict=True):
            continue
        if it.kind != "plain" and len(text.split()) < 2 and not it.lead and not it.answer:
            continue
        kept.append(it)
    return PageScan(shown, kept, lines, margin, gap_limit, _figures(pg), named, fresh)


@lru_cache(maxsize=256)
def _scan_cached(path: str, mtime: float, page: int) -> PageScan | None:
    with pymupdf.open(path) as doc:
        if page < 1 or page > doc.page_count:
            return None
        return _scan(doc[page - 1])


def _page_scan(path: Path, page: int) -> PageScan | None:
    if page < 1:
        return None
    try:
        return _scan_cached(str(path), path.stat().st_mtime, page)
    except (OSError, RuntimeError, ValueError):
        return None


def _carried(before: PageScan | None, scan: PageScan | None) -> list[Line]:
    """The lines at the top of `scan` that finish the last question on `before` (the page before it): set in from
    the margin, its parts, a sentence carrying on, or (in an exercise) its numbered list."""
    if not before or not scan or not before.items:
        return []
    last = before.items[-1]
    if not last.open_end or last.lines[-1].rect.y1 < before.rect.y0 + 0.7 * before.rect.height:
        return []
    indent = last.lines[0].rect.x0 - before.margin
    out: list[Line] = []
    for ln in scan.lines:
        rel = ln.rect.x0 - scan.margin
        if ln.heading or ln.label == "word" or (ln.label == "number" and (last.kind != "word" or rel <= indent + 3)):
            break
        if out and ln.rect.y0 - out[-1].rect.y1 > scan.gap:
            break
        if not out and not (ln.label or PART.match(ln.text) or rel > 3 or ln.text[:1].islower()):
            break
        out.append(ln)
    return out[:MAX_LINES]


def _named(path: Path, page: int, scan: PageScan) -> str:
    """What a page's numbered questions are called: as a heading on it says, or on the pages before it that the
    list of exercises runs on from."""
    for p in range(page, max(0, page - 6), -1):
        s = scan if p == page else _page_scan(path, p)
        if not s:
            break
        if s.context:
            return s.context
        if s.fresh or not any(it.kind == "number" for it in s.items):
            break
    return ""


def _answer(text: str) -> str:
    """The book's answer, unless it only points somewhere else (a web address)."""
    words = re.sub(r"\S*(?:://|www\.)\S*(?:\s+\S+\s*\.(?:py|html?|pdf|zip)\b)?", " ", text).split()
    return text if len(words) >= 3 else ""


def _frac(r: pymupdf.Rect, scan: PageScan) -> list[float]:
    s = scan.rect
    return [round((r.x0 - s.x0) / s.width, 5), round((r.y0 - s.y0) / s.height, 5), round((r.x1 - s.x0) / s.width, 5), round((r.y1 - s.y0) / s.height, 5)]


def find(path: Path, page: int) -> list[dict]:
    """The questions that start on a page, in reading order:
    {"label", "text", "lead", "answer", "parts": [{"page", "rects"}], "picture"}, rects as fractions of each page.
    `picture` says whether its words alone would lose something (formulas, a figure)."""
    scan = _page_scan(path, page)
    if not scan:
        return []
    items = scan.items
    carried = _carried(_page_scan(path, page - 1), scan)  # the top of this page belongs to the last page's question
    if carried:
        items = [it for it in items if not any(it.lines[0] is c for c in carried)]
    after = _page_scan(path, page + 1)
    more = _carried(scan, after)
    named = _named(path, page, scan)
    if not named:
        items = [it for it in items if not it.listed]
    out: list[dict] = []
    for it in items:
        lines, text, answer, in_answer = list(it.lines), list(it.text), list(it.answer), it.in_answer
        parts = [{"page": page, "rects": [_frac(ln.rect, scan) for ln in lines]}]
        if it is scan.items[-1] and after and more:
            parts.append({"page": page + 1, "rects": [_frac(ln.rect, after) for ln in more]})
            for ln in more:
                t = ln.text
                s = SOLUTION.match(t)
                if s:
                    in_answer, t = True, t[s.end() :]
                if t:
                    (answer if in_answer else text).append(t)
            lines += more
        box = pymupdf.Rect(it.lines[0].rect)
        for ln in it.lines:
            box |= ln.rect
        figure = any(f.width * f.height > 0 and (f & box).get_area() > 0.5 * f.get_area() for f in scan.figures)
        out.append(
            {
                "label": f"{named} {it.num}" if it.kind == "number" and named else it.label,
                "text": _join(text),
                "lead": it.lead,
                "answer": _answer(_join(answer)),
                "parts": parts,
                "picture": figure or any(ln.mathy for ln in lines),
            }
        )
    return out


def loses_words(path: Path, parts: list[dict]) -> bool:
    """Whether the words of a question the student marked out (fractions of each page) would lose something on
    their own: formulas, an exponent, a figure."""
    try:
        with pymupdf.open(path) as doc:
            for part in parts:
                pg = doc[part["page"] - 1]
                s = pg.rect
                boxes = [pymupdf.Rect(s.x0 + r[0] * s.width, s.y0 + r[1] * s.height, s.x0 + r[2] * s.width, s.y0 + r[3] * s.height) for r in part["rects"]]
                for block in pg.get_text("dict")["blocks"]:
                    for line in block.get("lines", []):
                        spans = [x for x in line["spans"] if x["text"].strip()]
                        r = pymupdf.Rect(line["bbox"]) * pg.rotation_matrix
                        middle = pymupdf.Point((r.x0 + r.x1) / 2, (r.y0 + r.y1) / 2)
                        if spans and any(b.contains(middle) for b in boxes) and _mathy(spans, "".join(x["text"] for x in spans)):
                            return True
                box = boxes[0]
                for b in boxes[1:]:
                    box |= b
                if any((f & box).get_area() > 0.5 * f.get_area() for f in _figures(pg)):
                    return True
    except (IndexError, KeyError, RuntimeError, ValueError):
        return False
    return False


def box_of(rects: list[list[float]], pad_x: float = 0.01, pad_y: float = 0.004) -> list[float]:
    """The box around a question's lines (fractions of the page), with a little room around it: less above and
    below, where the lines before and after it are close."""
    return [
        max(0.0, min(r[0] for r in rects) - pad_x),
        max(0.0, min(r[1] for r in rects) - pad_y),
        min(1.0, max(r[2] for r in rects) + pad_x),
        min(1.0, max(r[3] for r in rects) + pad_y),
    ]


def overlap(a: list[float], b: list[float]) -> float:
    """How much of the smaller of two boxes the other covers (0..1)."""
    w = min(a[2], b[2]) - max(a[0], b[0])
    h = min(a[3], b[3]) - max(a[1], b[1])
    if w <= 0 or h <= 0:
        return 0.0
    smaller = min((a[2] - a[0]) * (a[3] - a[1]), (b[2] - b[0]) * (b[3] - b[1])) or 1e-9
    return w * h / smaller


PICTURE_ZOOM = 2.5  # pixels per point: sharp on big screens (the study session shows it at 1.5)


def picture(path: Path, parts: list[dict], zoom: float = PICTURE_ZOOM) -> bytes:
    """A PNG of the question as printed: each page's part, one under the other."""
    with pymupdf.open(path) as src:
        clips = []
        for part in parts:
            if not part.get("rects") or not 1 <= part["page"] <= src.page_count:
                continue
            pg = src[part["page"] - 1]
            x0, y0, x1, y1 = box_of(part["rects"])
            shown = pg.rect
            r = pymupdf.Rect(shown.x0 + x0 * shown.width, shown.y0 + y0 * shown.height, shown.x0 + x1 * shown.width, shown.y0 + y1 * shown.height)
            clip = r * pg.derotation_matrix
            clip.normalize()
            if clip.width >= 2 and clip.height >= 2:
                clips.append((part["page"] - 1, clip, r))
        if not clips:
            raise ValueError("Nothing to show")
        out = pymupdf.open()
        sheet = out.new_page(width=max(r.width for _p, _c, r in clips), height=sum(r.height for _p, _c, r in clips))
        y = 0.0
        for pno, clip, r in clips:
            sheet.show_pdf_page(pymupdf.Rect(0, y, r.width, y + r.height), src, pno, clip=clip)
            y += r.height
        png = sheet.get_pixmap(matrix=pymupdf.Matrix(zoom, zoom)).tobytes("png")
        out.close()
        return png
