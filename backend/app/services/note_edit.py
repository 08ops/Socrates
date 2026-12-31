"""Edit with AI: a part of a note rewritten the way the student asks, streamed so the editor shows it changing.

The note goes a part at a time (a section, or the passage selected), to the same chain as questions (Gemini, then
Groq, then local Qwen). A part the request doesn't touch comes back as UNCHANGED and is left alone. Pictures go
as [[IMAGE n]] markers and are put back afterwards; the editor puts them back while the text streams too."""

from __future__ import annotations

from collections.abc import Iterator

from . import drafts
from . import gemini_service as gem
from . import tutor
from .note_format import clean_reply, separate_lines

TEMPERATURE = 0.3
MAX_CHARS = 12_000  # of one part
OUTLINE_CHARS = 1500
UNCHANGED = "UNCHANGED"

SYSTEM = f"""You edit a student's study notes the way they ask.

You get one part of their notes in Markdown and their request. The note's title and headings come first, only so you know what the note is about: change just the part you are given.

Do what the request asks, and nothing else: keep everything it doesn't touch word for word. Keep the notes' style: Markdown, the same heading levels, lists, tables, formulas in LaTeX between $ signs. Anything you add must be correct; keep additions to what the request asks for.

When a passage of the part is given as the one to change, change only that passage and keep the rest of the part as it is.

PICTURES: a line holding just [[IMAGE n]] is a picture. Keep it where it is, unless the request is about it.

If the request doesn't apply to this part at all, reply with just: {UNCHANGED}

Otherwise reply with the whole part after the change, and only that: no introduction, no remarks about what you changed, and don't wrap it in a code fence."""


def outline(title: str, headings: list[str]) -> str:
    """The note's title and headings, as context."""
    lines = [f"Title: {title}"] if title.strip() else []
    lines += [f"- {h.strip()}" for h in headings if h.strip()]
    return "\n".join(lines)[:OUTLINE_CHARS]


def request(markdown: str, instruction: str, about: str, focus: str) -> str:
    bits = []
    if about.strip():
        bits.append(f"The note:\n{about.strip()}")
    bits.append(f"\nThe part to edit:\n{markdown}")
    if focus.strip():
        bits.append(f"\nThe passage to change (in the part above):\n{focus.strip()}")
    bits.append(f"\nThe student's request: {instruction.strip()}")
    return "\n".join(bits)


def unchanged(reply: str) -> bool:
    return reply.strip().strip(".*`").upper() == UNCHANGED


def stream_edit(markdown: str, instruction: str, about: str = "", focus: str = "") -> Iterator[dict]:
    """Yields {"images": [...]} (what each [[IMAGE n]] in the text is), the AI's {"provider"}, {"note"} and {"t"}
    events, then {"done": True, "markdown": the part after the change, "unchanged": bool}. Raises GeminiError."""
    (text,), images = drafts.protect([markdown])
    yield {"images": images}
    reply: list[str] = []
    inp = gem.AskInput(mode="revise", book_title="", question=request(text, instruction, about, focus), system=SYSTEM, temperature=TEMPERATURE)
    for event in tutor.stream_answer(inp):
        if "t" in event:
            reply.append(event["t"])
        yield event
    full = "".join(reply)
    if unchanged(full) or not full.strip():
        yield {"done": True, "markdown": markdown, "unchanged": True}
        return
    yield {"done": True, "markdown": separate_lines(drafts.restore(clean_reply(full), images)).strip(), "unchanged": False}
