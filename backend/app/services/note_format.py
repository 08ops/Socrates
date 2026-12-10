"""Format with AI: lay a note out better (headings, bold key terms, lists) without changing its words.

The note goes to the same chain as questions (Gemini, then Groq, then local Qwen) in parts of a few
thousand characters, so any of them can take it. Pictures never go to the AI: each is swapped for a
placeholder and put back afterwards. The result is checked against the original, and if the AI left
words out or added many of its own, the note is left as it was.
"""
from __future__ import annotations

import re
from collections import Counter

from . import gemini_service as gem
from . import tutor

PART_CHARS = 3500
MAX_CHARS = 60_000

SYSTEM = """You format a student's study notes so they are easy to read and revise from.
You are given notes in Markdown. Reply with the same notes in Markdown, laid out better.

Do:
- Make lines that introduce a topic into headings: ## for main topics, ### for subtopics. Keep the headings already there, at their level.
- Make key terms, names and definitions **bold** where they are first introduced, not every time they appear.
- Where a line is a term followed by its definition, like "Cache - a small fast memory", write it as **Cache**: a small fast memory. Never put a colon into the middle of an ordinary sentence.
- Make runs of related points, steps or items into bulleted or numbered lists.
- Split long walls of text into short paragraphs.
- You may add a short heading (2 to 5 words) above a section that has none, only when its topic is obvious. Never put a heading straight under another heading.
- You may capitalise the first letter of sentences and headings, and add a missing full stop.
- Put a blank line between paragraphs, list items' groups and headings.

Never:
- Never add, remove, reword, shorten, translate or reorder the student's words. Every sentence stays, word for word.
- Never add a title, an introduction, a summary, a comment, or anything the student didn't write.
- Keep every [[IMAGE n]] line exactly as written, on its own line, in the same place.
- Keep formatting that is already there: **bold**, *italic*, ==highlights==, <u>underline</u>, <mark ...>...</mark>, links, $math$ and code.
- Leave code blocks and tables exactly as they are.

Reply with the formatted notes only: no code fences around them, and no remarks before or after."""

_IMAGE = re.compile(r"!\[[^\]\n]*\]\([^)\n]*\)")
_PLACEHOLDER = re.compile(r"\[\[\s*image\s*(\d+)\s*\]\]", re.IGNORECASE)
_FENCE = re.compile(r"^\s*```")


class FormatError(gem.GeminiError):
    pass


def split_parts(markdown: str, limit: int = PART_CHARS) -> list[str]:
    """Split at blank lines (never inside a code block) into parts of about `limit` characters."""
    blocks: list[str] = []
    current: list[str] = []
    in_code = False
    for line in markdown.split("\n"):
        if _FENCE.match(line):
            in_code = not in_code
        if not line.strip() and not in_code:
            if current:
                blocks.append("\n".join(current))
                current = []
            continue
        current.append(line)
    if current:
        blocks.append("\n".join(current))

    parts: list[str] = []
    for block in blocks:
        if parts and len(parts[-1]) + len(block) + 2 <= limit:
            parts[-1] += "\n\n" + block
        else:
            parts.append(block)
    return parts


def hide_images(markdown: str) -> tuple[str, list[str]]:
    images: list[str] = []

    def swap(m: re.Match) -> str:
        images.append(m.group(0))
        return f"\n\n[[IMAGE {len(images)}]]\n\n"

    text = _IMAGE.sub(swap, markdown)
    return re.sub(r"\n{3,}", "\n\n", text).strip(), images


def restore_images(markdown: str, images: list[str]) -> str:
    used: set[int] = set()

    def back(m: re.Match) -> str:
        n = int(m.group(1))
        if 1 <= n <= len(images) and n not in used:
            used.add(n)
            return images[n - 1]
        return ""

    text = _PLACEHOLDER.sub(back, markdown)
    # A picture the AI dropped goes back at the end of its part rather than being lost.
    missing = [img for i, img in enumerate(images, 1) if i not in used]
    if missing:
        text = text.rstrip() + "\n\n" + "\n\n".join(missing)
    return text


def clean_reply(text: str) -> str:
    """Remove what models wrap replies in: code fences, the <<< >>> markers from the request."""
    text = text.strip()
    fenced = re.fullmatch(r"```[a-zA-Z]*\n(.*)\n```", text, re.DOTALL)
    if fenced:
        text = fenced.group(1).strip()
    text = re.sub(r"^<<<\s*\n", "", text)
    text = re.sub(r"\n\s*>>>$", "", text)
    return text.strip()


_BLOCK_START = re.compile(r"^\s*(?:[-*+]\s|\d+[.)]\s|>|\||#{1,6}\s|```|\[\[IMAGE)")


def separate_lines(markdown: str) -> str:
    """Lines of text the AI put one under another become paragraphs; in Markdown they would run together."""
    out: list[str] = []
    in_code = False
    for line in markdown.split("\n"):
        if _FENCE.match(line):
            in_code = not in_code
        prev = out[-1] if out else ""
        if (
            not in_code
            and line.strip()
            and prev.strip()
            and not _BLOCK_START.match(line)
            and not _BLOCK_START.match(prev)
            and not prev.endswith("  ")  # a hard line break the student made
        ):
            out.append("")
        out.append(line)
    return "\n".join(out)


def words(markdown: str) -> Counter:
    """The note's words, without Markdown, HTML tags, entities, link targets or pictures."""
    text = _PLACEHOLDER.sub(" ", _IMAGE.sub(" ", markdown))
    text = re.sub(r"\]\([^)]*\)", "] ", text)  # link targets
    text = re.sub(r"<[^>]+>|&[a-z]+;|&#\d+;", " ", text)
    return Counter(re.findall(r"[^\W_]+(?:'[^\W_]+)?", text.lower()))


def check_same_words(before: str, after: str) -> None:
    old, new = words(before), words(after)
    total = sum(old.values())
    lost = sum((old - new).values())
    added = sum((new - old).values())
    if lost > max(3, total * 0.06):
        raise FormatError("The AI left out part of the note, so nothing was changed. Try again, or select a smaller part.", "format")
    if added > max(24, total * 0.25):
        raise FormatError("The AI added words of its own, so nothing was changed. Try again, or select a smaller part.", "format")


def drop_added_title(reply: str, source: str, title: str) -> str:
    """Models like to start with the note's title as a heading even when told not to; the note has its own title."""
    first, _, rest = reply.lstrip().partition("\n")
    m = re.fullmatch(r"#{1,6}\s+\**(.+?)\**\s*", first)
    if m and title and m.group(1).strip().lower() == title.strip().lower() and not re.search(rf"^#{{1,6}}\s+\**{re.escape(title.strip())}", source, re.IGNORECASE | re.MULTILINE):
        return rest.lstrip()
    return reply


def _format_part(text: str, title: str, index: int, count: int) -> tuple[str, str | None, str | None]:
    where = f"This is part {index} of {count} of the note, so don't add a title or an introduction.\n" if count > 1 else ""
    about = f'The note is called "{title}".\n' if title else ""
    request = f"{about}{where}Format these notes:\n<<<\n{text}\n>>>"
    inp = gem.AskInput(mode="format", book_title="", question=request, system=SYSTEM)
    provider = note = None
    pieces: list[str] = []
    for event in tutor.stream_answer(inp):
        if "t" in event:
            pieces.append(event["t"])
        else:
            provider, note = event.get("provider"), event.get("note")
    return separate_lines(drop_added_title(clean_reply("".join(pieces)), text, title)), provider, note


def format_note(markdown: str, title: str = "") -> dict:
    """The note laid out better: {"markdown", "provider", "note"}. Raises GeminiError if no AI could do it."""
    source = markdown.replace("\r\n", "\n").strip()
    if not source:
        raise FormatError("There's nothing to format yet.", "format")
    if len(source) > MAX_CHARS:
        raise FormatError("This note is too long to format in one go. Select a part of it and try again.", "format")
    parts = split_parts(source)
    out: list[str] = []
    provider = note = None
    for i, part in enumerate(parts, 1):
        hidden, images = hide_images(part)
        if not words(hidden):  # only pictures, rules or blank lines: nothing to lay out
            out.append(part)
            continue
        reply, who, why = _format_part(hidden, title, i, len(parts))
        check_same_words(hidden, reply)
        out.append(restore_images(reply, images))
        provider, note = provider or who, note or why
    return {"markdown": "\n\n".join(out), "provider": provider, "note": note}
