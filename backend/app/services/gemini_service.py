"""Talking to Gemini: tutor prompts, streaming answers, chapter summaries, study sets."""
from __future__ import annotations

import re
from collections.abc import Iterator
from dataclasses import dataclass, field

import httpx
from google import genai
from google.genai import errors, types
from pydantic import BaseModel, ValidationError

from .. import config

# Give up on a model that goes quiet (busy free-tier models can hang), so the next one can answer.
ANSWER_TIMEOUT_MS = 60_000
LONG_MODES = {"answers", "highlights", "order", "processes", "revise"}  # a long reply, after a long think: given the summary's time
SUMMARY_TIMEOUT_MS = 180_000

# Above this many characters a chapter is summarized in pieces first (map-reduce).
# ~300k chars is roughly 75k tokens, which keeps single requests inside free-tier limits.
DIRECT_SUMMARY_CHARS = 300_000
CHUNK_CHARS = 120_000
MAX_SCANNED_PAGES = 30


class GeminiError(Exception):
    """An error with a message that is safe and useful to show the user.

    `kind` lets callers react: "no_key" and "rate_limit" can be handed to local Qwen instead.
    """

    def __init__(self, message: str, kind: str = "other"):
        super().__init__(message)
        self.kind = kind
        self.daily = False  # for rate limits: the daily quota (not the per-minute one) is used up
        self.not_free = False  # for rate limits: the free tier allows 0 requests for this model


BASE_SYSTEM = """You are Socrates, a patient and brilliant tutor built into a PDF reader.
The student is reading the book "{book}". They highlight passages or snip images from the
page and ask you about them.

Guidelines:
- Ground your answer in the passage and the surrounding book context provided. If the
  passage seems wrong, outdated or ambiguous, say so briefly.
- Format with Markdown. Write math in LaTeX using $...$ inline and $$...$$ for display.
- Be clear and focused; prefer short paragraphs, lists and one good example over length.
- Never invent page numbers or quotes that are not in the context.
"""

# "12-18", "pp. 12 to 18": the pages a command like /summarize or /answers is given.
PAGE_RANGE = re.compile(r"\s*(?:pp?\.?|pages?)?\s*(\d{1,4})\s*(?:-|–|to)\s*(\d{1,4})\s*", re.I)

MODE_INSTRUCTIONS = {
    "explain": (
        "Explain the selected material clearly: state the core idea first, then the reasoning "
        "step by step, give one concrete example, and say how it connects to the surrounding text. "
        "Define any jargon as you use it."
    ),
    "simplify": (
        "Explain it like the student is 12 years old: plain words, a vivid everyday analogy and "
        "short sentences. Finish with a one-sentence precise 'grown-up' version."
    ),
    "socratic": (
        "Use the Socratic method. Do NOT hand over the full answer. Ask one or two guiding "
        "questions at a time that build on what the student already knows. Give a hint if they "
        "are stuck, correct misconceptions gently, and when they reach the idea, confirm it and "
        "summarize it in one or two sentences. Keep each turn short."
    ),
    "define": (
        "Define the term or phrase as it is used in this book: a one-line definition, a short "
        "explanation, an example, and 2-4 related terms the student should know."
    ),
    "ask": "Answer the student's question, using the passage and book context where relevant.",
    "summarize": (
        "Summarize these pages for revision: a two-sentence overview, then the key ideas as a short "
        "bulleted list with the page each comes from like (p. 12), then the terms worth remembering. "
        "Keep it tight; leave out anything that isn't on these pages."
    ),
    "quiz": (
        "Quiz me on these pages, one question at a time. Ask a single question that tests understanding "
        "rather than trivia, then stop and wait for my answer. When I answer, say whether I'm right, "
        "explain briefly with the page it's on, keep a running score, and ask the next question."
    ),
    "answers": (
        "Find every question on these pages (exercises, problems, review and discussion questions, "
        "multiple choice, true or false) and answer each one, in the book's order and with the book's numbering. "
        "For each, start with a bold heading giving its number and page, like **Exercise 3.2 (p. 41)**, restate the "
        "question in one short line, then answer it. Show the working for calculations step by step and end with "
        "the final answer in bold; for multiple choice give the letter and why it is right. Where a question needs "
        "a figure, table or data that isn't on these pages, say what is missing and answer as far as you can. "
        "Answer every question, without skipping; worked examples the book already solves are not questions. "
        "If there are no questions on these pages, say so in one line."
    ),
    "process": (
        "Write up one process for my notes: a method I carry out (like converting a decimal number to binary) or a "
        "sequence of stages (like a cycle). Take the one in the selected passage, or the one I name, or else the main "
        "one on the page I'm on; if that page has none, the nearest one in the pages around it. Under a ### heading "
        "with its name write: one sentence on what it does and when it is used; **Steps:** a short numbered list, "
        "one instruction (or, for stages, what happens) each, in the material's own terms; then **Worked example:** "
        "one small example worked from start to finish by those steps. If the material already works one, use "
        "different numbers or another case, so it's a second example. Lay the working out in a Markdown table "
        "where it goes in rows, write formulas in LaTeX, give the answer in bold and check it where you can. Work "
        "it carefully: every figure must be right. For stages that can't be worked through, give a short example "
        "of it happening instead. If figures are attached as [FIGURE n] and one is needed to follow a step, put "
        "its marker, like [[FIGURE 1]], on a line of its own where it helps; at most two, and none that only "
        "decorate. Keep it short: no introduction or closing remarks. If there is no process on these pages, say "
        "so in one line."
    ),
    "book": (
        "Answer the question from the pages below, which were found by searching the whole book. "
        "After each point, cite the page it comes from like this: (p. 12). If these pages don't answer the "
        "question, say so plainly and suggest what to look up instead; don't fill the gap from memory "
        "without saying that you are."
    ),
}

# Questions answered from several books: a folder of related books, or the whole library.
LIBRARY_MODES = ("folder", "library")
_LIBRARY_TASK = (
    "Answer the question from the pages below, which were found by searching several of my books. "
    "After each point, cite the book's tag and the page like this: [B1 p. 12]. Use only the tags listed. "
    "Where the books explain the idea differently or disagree, say so and compare them. If these pages "
    "don't answer the question, say so plainly and suggest what to look up instead; don't fill the gap "
    "from memory without saying that you are."
)
for _m in LIBRARY_MODES:
    MODE_INSTRUCTIONS[_m] = _LIBRARY_TASK

SUMMARY_STYLES = {
    "brief": (
        "Write a brief summary (150-250 words) that captures the main argument and the key "
        "takeaways."
    ),
    "detailed": (
        "Write a detailed study summary: a short overview paragraph, then the material section "
        "by section with ### headings, covering key concepts, important examples and arguments. "
        "End with a '### Key takeaways' bullet list."
    ),
    "keypoints": (
        "Write study notes with these sections: '### Key points' (bullets), '### Key terms' "
        "(**term** - definition), '### Important formulas and facts' (omit if none), and "
        "'### Test yourself' (3-5 questions, no answers)."
    ),
}

SUMMARY_SYSTEM = """You are Socrates, a study assistant that writes excellent chapter summaries
for a student reading "{book}". Base everything strictly on the text provided. Format with
Markdown, starting headings at ### (never # or ##). Write math in LaTeX ($...$)."""

# The student's choices in Settings > Socrates.
ANSWER_LENGTH_RULES = {
    "short": "Keep answers short: the key point in a few sentences. Say more only when the student asks.",
    "detailed": "Give thorough answers: walk through the reasoning fully, with worked examples where they help.",
}
LEVEL_RULES = {
    "beginner": "The student is new to this subject: assume no background and explain terms in plain words.",
    "intermediate": "The student knows the basics of this subject: skip elementary background.",
    "advanced": "The student is advanced in this subject: be rigorous and precise, and use technical vocabulary freely.",
}


def preferences(answers: bool = True) -> str:
    """The student's preferences as extra system-prompt lines ("" when they kept the defaults).

    `answers=False` is for summaries and study sets, which have their own length rules.
    """
    t = config.get_tutor()
    rules = []
    if answers and (rule := ANSWER_LENGTH_RULES.get(t["answer_length"])):
        rules.append(rule)
    if rule := LEVEL_RULES.get(t["level"]):
        rules.append(rule)
    if t["language"]:
        rules.append(f"Write in {t['language']}, whatever language the book is in. Quote the book in its own words.")
    return "\n\nThe student's preferences:\n" + "\n".join(f"- {r}" for r in rules) if rules else ""


@dataclass
class AskInput:
    mode: str
    book_title: str
    question: str = ""
    selection: str = ""
    quote: str = ""  # the part of an earlier answer the student is replying to
    page: int | None = None
    chapter_title: str | None = None
    context_pages: list[tuple[int, str]] = field(default_factory=list)
    context_images: list[tuple[int, bytes]] = field(default_factory=list)  # scanned pages
    pictures: list[tuple[str, bytes]] = field(default_factory=list)  # (label, PNG or JPEG), shown before the question
    snip_png: bytes | None = None
    history: list[tuple[str, str]] = field(default_factory=list)  # (role, text)
    # Folder / library questions: the books searched, as (tag, title), and the pages found, as (tag, page, text).
    library_books: list[tuple[str, str]] = field(default_factory=list)
    library_pages: list[tuple[str, int, str]] = field(default_factory=list)
    scope_name: str = ""  # e.g. 'the folder "Physics"' or "your whole library"
    # Asked while reading one of the student's notes, laid out in pages like a book: `page` is a page of the note,
    # `note_text` the whole note and `note_page_text` the page they're on.
    about_note: bool = False
    note_title: str = ""
    note_text: str = ""
    note_page_text: str = ""
    # A job that isn't tutoring (e.g. tidying notes): the whole system prompt, with `question` as the whole request.
    system: str = ""
    # How freely the model words its reply; None for the usual 0.6. Low for jobs that must copy faithfully.
    temperature: float | None = None

    @property
    def temp(self) -> float:
        return 0.6 if self.temperature is None else self.temperature


def _client() -> genai.Client:
    key = config.get_api_key()
    if not key:
        raise GeminiError("No Gemini API key yet. Open Settings (gear icon) and paste your key from aistudio.google.com/apikey.", "no_key")
    # v1beta: some models (e.g. gemini-2.5-flash) reject system instructions on the v1 API.
    return genai.Client(api_key=key, http_options=types.HttpOptions(api_version="v1beta"))


def _friendly(exc: Exception, model: str | None = None) -> GeminiError:
    if isinstance(exc, GeminiError):
        return exc
    model = model or config.get_model()
    if isinstance(exc, errors.APIError):
        code = getattr(exc, "code", None)
        full = getattr(exc, "message", None) or str(exc)
        msg = full[:300]
        low = full.lower()
        if code == 429:
            err = GeminiError(
                f"Gemini's free limit for {model} was reached. If it's the per-minute limit, wait a minute; daily "
                "limits reset at midnight Pacific time. Flash-Lite has the biggest free quota (Settings), and local "
                "Qwen can answer text questions for free.",
                "rate_limit",
            )
            err.not_free = "limit: 0" in low  # the model isn't on the free tier at all
            err.daily = "perday" in low or err.not_free
            return err
        if code in (400, 401, 403) and ("api key" in low or "api_key" in low):
            return GeminiError("Gemini rejected the API key. Check it in Settings.", "bad_key")
        if code == 404:
            return GeminiError(f"The model '{model}' isn't available to your key. Pick another model in Settings.", "not_found")
        if code == 403 or (code == 400 and ("billing" in low or "failed_precondition" in low or "free tier" in low)):
            return GeminiError(f"Your Gemini plan doesn't include '{model}' (it may need billing or API credits).", "denied")
        if code and code >= 500:
            return GeminiError(f"Gemini ({model}) is overloaded or having trouble right now. Please try again in a moment.", "unavailable")
        return GeminiError(f"Gemini error ({code}): {msg}")
    if isinstance(exc, (httpx.TimeoutException, TimeoutError)) or "timed out" in str(exc).lower():
        return GeminiError(f"Gemini ({model}) didn't respond in time. It may be busy; try again or pick another model in Settings.", "unavailable")
    if isinstance(exc, httpx.ConnectError):
        return GeminiError("Could not reach Gemini. Check your internet connection.", "offline")
    return GeminiError(f"Could not reach Gemini: {exc}")


def visible_prompt(inp: AskInput) -> str:
    """The part of the user turn that is kept in chat history (without bulky book context)."""
    if inp.system:
        return inp.question
    parts = []
    if inp.quote:
        parts.append(f'Replying to this part of your earlier answer:\n"""\n{inp.quote.strip()}\n"""')
    if inp.selection:
        page = f"page {inp.page} of my note" if inp.about_note and inp.page else "my note" if inp.about_note else f"page {inp.page}" if inp.page else ""
        where = f" (from {page})" if inp.about_note else f" ({page})" if page else ""
        parts.append(f'Selected passage{where}:\n"""\n{inp.selection.strip()}\n"""')
    if inp.snip_png:
        parts.append(f"[An image snipped from page {inp.page}{' of my note' if inp.about_note else ''} is attached.]")
    question = inp.question.strip()
    if inp.mode == "answers" and PAGE_RANGE.fullmatch(question):
        question = ""  # just which pages: the book context above says so
    has_material = bool(inp.selection or inp.snip_png)
    if inp.mode == "ask" or (inp.mode == "socratic" and not has_material) or (inp.mode == "quiz" and question):
        # Free-form question, or the student's reply inside a Socratic dialogue or a quiz.
        parts.append(question or ("Please explain this part." if inp.quote else "Please explain this."))
    else:
        task = MODE_INSTRUCTIONS.get(inp.mode, MODE_INSTRUCTIONS["explain"])
        if not (question or has_material or inp.quote) and inp.mode in ("explain", "simplify", "process"):
            if inp.about_note:
                question = f"Page {inp.page} of my note, the page I'm on." if inp.page else "The note I'm reading."
            elif inp.page:
                question = f"Page {inp.page}, the page I'm on."
        parts.append(f"Task: {task}" + (f"\n\nMy question: {question}" if question else ""))
    return "\n\n".join(parts)


NOTE_RULE = (
    "\nRight now the student is reading one of their own notes on this book, laid out in pages like a book, rather "
    "than the book itself. Treat the note as the material being studied: where a task or the student speaks of "
    "pages, it means the note's pages, and any page number you give is a page of the note."
)


def system_prompt(inp: AskInput) -> str:
    if inp.system:
        return inp.system
    system = BASE_SYSTEM.format(book=inp.book_title)
    if inp.mode == "socratic":
        system += "\nYou are currently in SOCRATIC MODE: " + MODE_INSTRUCTIONS["socratic"]
    if inp.mode == "quiz":
        system += "\nYou are currently QUIZZING the student: " + MODE_INSTRUCTIONS["quiz"]
    if inp.mode in LIBRARY_MODES:
        system += (
            "\nFor this question you can also see pages from the student's other books. Each book has a tag "
            "such as [B1]; cite pages as [B1 p. 12] so the student can open them."
        )
    if inp.about_note:
        system += NOTE_RULE
    return system + preferences()


def library_block(inp: AskInput, per_page_chars: int = 6000) -> str:
    """Pages found across several books, each headed with its book's tag."""
    body = "\n\n".join(f"--- [{tag}] page {p} ---\n{t.strip()[:per_page_chars]}" for tag, p, t in inp.library_pages if t.strip())
    if not body:
        return ""
    books = "\n".join(f'[{tag}] "{title}"' for tag, title in inp.library_books)
    where = f" in {inp.scope_name}" if inp.scope_name else ""
    return f"[Pages found by searching {len(inp.library_books)} books{where}. The books:\n{books}]\n<<<\n{body}\n>>>"


def context_block(inp: AskInput, per_page_chars: int = 6000) -> str:
    """The surrounding book pages as one text block ("" if there is no text)."""
    if inp.mode in LIBRARY_MODES:
        return library_block(inp, per_page_chars)
    if inp.about_note:
        title = f' "{inp.note_title}"' if inp.note_title else ""
        whole = f"[My note{title}, the one I'm reading]\n<<<\n{inp.note_text.strip()[: per_page_chars * 3]}\n>>>" if inp.note_text.strip() else ""
        here = f"[Page {inp.page} of the note, the page I'm on]\n<<<\n{inp.note_page_text.strip()[:per_page_chars]}\n>>>" if inp.page and inp.note_page_text.strip() else ""
        return "\n\n".join(x for x in (whole, here) if x)
    if not inp.context_pages:
        return ""
    first, last = inp.context_pages[0][0], inp.context_pages[-1][0]
    chap = f" - {inp.chapter_title}" if inp.chapter_title else ""
    body = "\n\n".join(f"--- page {p} ---\n{t.strip()[:per_page_chars]}" for p, t in inp.context_pages if t.strip())
    if inp.mode == "book":
        found = ", ".join(str(p) for p, _t in inp.context_pages)
        return f"[Pages found by searching the whole book: {found}]\n<<<\n{body}\n>>>" if body else ""
    return f"[Book context{chap}, pages {first}-{last}]\n<<<\n{body}\n>>>" if body else ""


def chat_messages(inp: AskInput, per_page_chars: int, history_chars: int = 4000) -> list[dict]:
    """The question as OpenAI-style chat messages, for text-only models (Groq, local Qwen).

    These models have tighter limits than Gemini, so book pages and old turns are trimmed.
    """
    messages = [{"role": "system", "content": system_prompt(inp)}]
    for role, text in inp.history:
        messages.append({"role": "assistant" if role == "model" else "user", "content": text[:history_chars]})
    user = "\n\n".join(x for x in (context_block(inp, per_page_chars), visible_prompt(inp)) if x)
    messages.append({"role": "user", "content": user})
    return messages


def _build_contents(inp: AskInput) -> list[types.Content]:
    contents: list[types.Content] = []
    for role, text in inp.history:
        contents.append(types.Content(role="model" if role == "model" else "user", parts=[types.Part.from_text(text=text)]))

    parts: list[types.Part] = []
    if context := context_block(inp):
        parts.append(types.Part.from_text(text=context))
    with_text = {p for p, t in inp.context_pages if t.strip()}
    for p, img in inp.context_images:
        # A scanned page, or a page whose text above loses its formulas and figures.
        label = f"[Picture of page {p}, whose text is above]" if p in with_text else f"[Scanned image of page {p}]"
        parts.append(types.Part.from_text(text=label))
        parts.append(types.Part.from_bytes(data=img, mime_type="image/jpeg" if img[:2] == b"\xff\xd8" else "image/png"))
    for label, img in inp.pictures:
        parts.append(types.Part.from_text(text=label))
        parts.append(types.Part.from_bytes(data=img, mime_type="image/jpeg" if img[:2] == b"\xff\xd8" else "image/png"))
    if inp.snip_png:
        parts.append(types.Part.from_bytes(data=inp.snip_png, mime_type="image/png"))
    parts.append(types.Part.from_text(text=visible_prompt(inp)))
    contents.append(types.Content(role="user", parts=parts))
    return contents


def stream_answer(inp: AskInput, model: str | None = None) -> Iterator[str]:
    client = _client()
    model = model or config.get_model()
    try:
        stream = client.models.generate_content_stream(
            model=model,
            contents=_build_contents(inp),
            config=types.GenerateContentConfig(
                system_instruction=system_prompt(inp),
                temperature=inp.temp,
                http_options=types.HttpOptions(timeout=SUMMARY_TIMEOUT_MS if inp.mode in LONG_MODES else ANSWER_TIMEOUT_MS),
            ),
        )
        for chunk in stream:
            if chunk.text:
                yield chunk.text
    except Exception as exc:  # noqa: BLE001 - convert everything into a user-facing message
        raise _friendly(exc, model) from exc


SUMMARY_FIGURES = (
    "Figures from these pages are attached, numbered [FIGURE n]. Where one is needed to understand a point (a "
    "diagram, a flowchart, a graph, a labelled drawing), put its marker, like [[FIGURE 2]], on a line of its own "
    "where it belongs, and say in a few words what it shows. Use only figures that carry information the summary "
    "needs: {limit}. Leave out logos, decorations and photos that only illustrate, and write a figure that is a "
    "table as a Markdown table instead."
)
FIGURE_LIMITS = {"brief": "at most one or two", "detailed": "as many as the summary needs", "keypoints": "at most a few"}


def _summary_request(
    book_title: str, title: str, style: str, material: list[types.Part], figures: list[tuple[str, bytes]] | None = None
) -> tuple[list[types.Content], types.GenerateContentConfig]:
    instruction = SUMMARY_STYLES.get(style, SUMMARY_STYLES["brief"])
    parts = list(material)
    for label, img in figures or []:
        parts.append(types.Part.from_text(text=label))
        parts.append(types.Part.from_bytes(data=img, mime_type="image/jpeg" if img[:2] == b"\xff\xd8" else "image/png"))
    if figures:
        instruction += "\n\n" + SUMMARY_FIGURES.format(limit=FIGURE_LIMITS.get(style, "only the few it needs"))
    parts.append(types.Part.from_text(text=f'Summarize "{title}".\n\n{instruction}'))
    cfg = types.GenerateContentConfig(
        system_instruction=SUMMARY_SYSTEM.format(book=book_title) + preferences(answers=False),
        temperature=0.3,
        http_options=types.HttpOptions(timeout=SUMMARY_TIMEOUT_MS),
    )
    return [types.Content(role="user", parts=parts)], cfg


def _chunk_pages(pages: list[tuple[int, str]]) -> list[list[tuple[int, str]]]:
    chunks: list[list[tuple[int, str]]] = [[]]
    size = 0
    for p, t in pages:
        if size + len(t) > CHUNK_CHARS and chunks[-1]:
            chunks.append([])
            size = 0
        chunks[-1].append((p, t))
        size += len(t)
    return chunks


def _pages_block(pages: list[tuple[int, str]]) -> str:
    return "\n\n".join(f"--- page {p} ---\n{t.strip()}" for p, t in pages if t.strip())


def stream_summary(
    book_title: str,
    title: str,
    style: str,
    pages: list[tuple[int, str]],
    page_images: list[tuple[int, bytes]] | None = None,
    model: str | None = None,
    figures: list[tuple[str, bytes]] | None = None,
) -> Iterator[str]:
    """Stream a summary of the given pages. Uses page images for scanned books; `figures` (label, picture) are
    the pages' figures, for the summary to put in where it needs one."""
    client = _client()
    model = model or config.get_model()
    try:
        if page_images:
            material: list[types.Part] = []
            for p, png in page_images[:MAX_SCANNED_PAGES]:
                material.append(types.Part.from_text(text=f"[page {p}]"))
                material.append(types.Part.from_bytes(data=png, mime_type="image/png"))
        else:
            total = sum(len(t) for _p, t in pages)
            if total == 0:
                raise GeminiError("These pages have no extractable text.")
            if total <= DIRECT_SUMMARY_CHARS:
                material = [types.Part.from_text(text=_pages_block(pages))]
            else:
                # Map: condense each chunk into notes. Reduce: summarize the notes.
                notes = []
                for chunk in _chunk_pages(pages):
                    resp = client.models.generate_content(
                        model=model,
                        contents=_pages_block(chunk)
                        + "\n\nWrite thorough, faithful notes on these pages (headings + bullets), "
                        "keeping every key concept, definition, example and formula.",
                        config=types.GenerateContentConfig(temperature=0.2, http_options=types.HttpOptions(timeout=SUMMARY_TIMEOUT_MS)),
                    )
                    notes.append(f"[Notes on pages {chunk[0][0]}-{chunk[-1][0]}]\n{resp.text or ''}")
                material = [types.Part.from_text(text="\n\n".join(notes))]

        contents, cfg = _summary_request(book_title, title, style, material, figures)
        for chunk in client.models.generate_content_stream(model=model, contents=contents, config=cfg):
            if chunk.text:
                yield chunk.text
    except Exception as exc:  # noqa: BLE001
        raise _friendly(exc, model) from exc


# --------------------------------------------------------------------------- study sets
STUDY_SYSTEM = """You are Socrates, making study materials for a student reading "{book}".
Base everything strictly on the pages provided; never add facts that are not in them.
Write maths in LaTeX ($...$). Keep answers short and precise."""
STUDY_MAX_CHARS = 120_000  # ~30k tokens of chapter text per request

# The kinds of material a study set can be made for: what it leans toward, and what "practice" means for it.
# Socrates decides which one a chapter is from its pages. "doing": learned mostly by carrying out tasks, so a
# session spreads practice through it instead of leaving it to the end.
COURSE_TYPES: dict[str, dict] = {
    "general": {
        "label": "General",
        "practice": "Short answers",
        "one": "Short answer",
        "doing": False,
        "mark": "whether the main points are there and correct",
        "focus": "the main ideas, how they connect and why they matter",
        "task": "short-answer questions that need a few sentences; the answer is a model answer",
    },
    "math": {
        "label": "Maths & physics",
        "practice": "Problems",
        "one": "Problem",
        "doing": True,
        "mark": "the working step by step, not just the final answer, naming the first step that goes wrong",
        "focus": "formulas, what each symbol means, when each method applies, and worked reasoning",
        "task": "problems to solve, with numbers, like the examples in these pages; the answer is a worked solution, step by step",
    },
    "science": {
        "label": "Sciences",
        "practice": "Explain-it questions",
        "one": "Explain-it question",
        "doing": True,
        "mark": "whether the mechanism is explained in the right order, with cause and effect",
        "focus": "processes, mechanisms, cause and effect, and experiments",
        "task": "questions asking to explain a process or predict what happens in a situation; the answer explains the mechanism step by step",
    },
    "medicine": {
        "label": "Medicine & health",
        "practice": "Cases",
        "one": "Case",
        "doing": True,
        "mark": "whether the reasoning goes from the facts of the case to the conclusion",
        "focus": "mechanisms, signs and symptoms, causes, and treatments and how they work",
        "task": "short cases (a few lines of facts) with a question; the answer reasons from the facts to a conclusion",
    },
    "humanities": {
        "label": "Humanities & social sciences",
        "practice": "Essay questions",
        "one": "Essay question",
        "doing": False,
        "mark": "the thesis, whether each point is backed by evidence, and the structure",
        "focus": "arguments, key thinkers or events, dates, causes and consequences, and competing views",
        "task": "essay or discussion questions; the answer is an outline: a thesis, three or four points with evidence from these pages, and a conclusion",
    },
    "law": {
        "label": "Law",
        "practice": "Problem scenarios",
        "one": "Problem scenario",
        "doing": True,
        "mark": "issue, rule, application and conclusion, and whether the right rules and cases are used",
        "focus": "rules, legal tests and their elements, and key cases and what they decided",
        "task": "short fact patterns asking for the legal outcome; the answer applies the rules to the facts (issue, rule, application, conclusion)",
    },
    "business": {
        "label": "Business & economics",
        "practice": "Applied questions",
        "one": "Applied question",
        "doing": True,
        "mark": "whether the right concepts or models are applied and the numbers worked correctly",
        "focus": "concepts, models and formulas, and how they are used in real decisions",
        "task": "short business or economic scenarios to analyse with this chapter's ideas, with numbers where the chapter has them; the answer is a worked analysis",
    },
    "computing": {
        "label": "Computing",
        "practice": "Coding tasks",
        "one": "Coding task",
        "doing": True,
        "mark": "whether the code would run and give the right result, edge cases included, and its efficiency where it matters",
        "focus": "concepts, algorithms and their trade-offs and complexity, and syntax",
        "task": "tasks to write or trace a short piece of code, or to design a solution; the answer is a model solution with a brief explanation",
    },
    "languages": {
        "label": "Languages",
        "practice": "Translation & usage",
        "one": "Translation",
        "doing": True,
        "mark": "grammar, vocabulary and spelling, naming each mistake and the rule it breaks",
        "focus": "vocabulary in both directions, grammar rules, and usage in context",
        "task": "sentences to translate or complete using this chapter's vocabulary and grammar; the answer is a correct version and the rule it uses",
    },
}
DEFAULT_COURSE = "general"


def course_type(value: str | None) -> str:
    """A known course type (anything else is "general")."""
    return value if value in COURSE_TYPES else DEFAULT_COURSE


class StudyCard(BaseModel):
    front: str
    back: str
    page: int | None = None


class StudyQuestion(BaseModel):
    question: str
    options: list[str]
    answer: int
    explanation: str = ""
    page: int | None = None


class StudyTerm(BaseModel):
    term: str
    definition: str
    page: int | None = None


class StudyPractice(BaseModel):
    kind: str = ""  # which of COURSE_TYPES the task is
    prompt: str
    answer: str
    page: int | None = None


class StudySet(BaseModel):
    subject: str = ""  # which of COURSE_TYPES the pages are most like (first, so it's decided before the rest)
    cards: list[StudyCard] = []
    quiz: list[StudyQuestion] = []
    glossary: list[StudyTerm] = []
    practice: list[StudyPractice] = []


STUDY_SET_SCALE = {"fewer": 0.6, "standard": 1.0, "more": 1.5}


def study_counts(pages: int, size: str = "standard") -> tuple[int, int, int, int]:
    """How many cards, quiz questions, glossary terms and practice tasks to ask for, by chapter length.

    `size` is the student's choice in Settings > Study: fewer, standard or more.
    """
    k = STUDY_SET_SCALE.get(size, 1.0)
    cards = max(6, min(20, round(pages * 1.5)))
    quiz = max(5, min(12, pages))
    practice = max(3, min(8, round(pages / 2)))
    return max(3, round(cards * k)), max(2, round(quiz * k)), max(5, round(15 * k)), max(1, round(practice * k))


def _fit_pages(pages: list[tuple[int, str]], limit: int = STUDY_MAX_CHARS) -> list[tuple[int, str]]:
    """Trim every page by the same share so a long chapter fits in one request."""
    total = sum(len(t) for _p, t in pages)
    if total <= limit:
        return pages
    share = limit / total
    return [(p, t[: int(len(t) * share)]) for p, t in pages]


def parse_study_set(raw: str) -> StudySet:
    """Read the model's JSON, dropping anything malformed instead of failing the whole set."""
    raw = re.sub(r"^```(?:json)?\s*|\s*```$", "", (raw or "").strip())
    try:
        data = StudySet.model_validate_json(raw)
    except ValidationError as exc:
        raise GeminiError("The AI's study set came back garbled. Please try again.") from exc
    seen: set[str] = set()

    def fresh(key: str) -> bool:
        k = re.sub(r"\W+", " ", key.lower()).strip()
        if not k or k in seen:
            return False
        seen.add(k)
        return True

    data.cards = [c for c in data.cards if c.back.strip() and fresh(c.front)]
    data.quiz = [
        q for q in data.quiz if 2 <= len(q.options) <= 6 and 0 <= q.answer < len(q.options) and fresh(q.question)
    ]
    data.glossary = [t for t in data.glossary if t.definition.strip() and fresh("term " + t.term)]
    data.practice = [p for p in data.practice if p.answer.strip() and fresh("practice " + p.prompt)]
    if not (data.cards or data.quiz or data.glossary or data.practice):
        raise GeminiError("The AI didn't make any study material from these pages. Please try again.")
    data.subject = course_type(data.subject.strip().lower())
    for p in data.practice:
        p.kind = p.kind.strip().lower() if p.kind.strip().lower() in COURSE_TYPES else data.subject
    return data


def practice_label(kinds: list[str]) -> str:
    """What some practice tasks are called: their kind's name when most are one kind, else "Practice"."""
    if not kinds:
        return "Practice"
    top = max(set(kinds), key=kinds.count)
    return COURSE_TYPES[course_type(top)]["practice"] if kinds.count(top) * 4 >= len(kinds) * 3 else "Practice"


def _kinds() -> str:
    return "\n".join(f"- {k} ({v['label']}): study {v['focus']}. Practice: {v['task']}." for k, v in COURSE_TYPES.items())


SLIDES_NOTE = (
    "These pages are lecture slides: short points, often without the explanation that went with them. Test what "
    "the slides state, and keep every answer to what they support."
)
MARKED_MAX = 25  # highlights listed in a study set's request


def study_task(title: str, counts: tuple[int, int, int, int], slides: bool = False, marked: list[tuple[int, str]] | None = None) -> str:
    """What a study set's request asks for, after the pages: decide the kind of material, then make the set for it."""
    n_cards, n_quiz, n_terms, n_practice = counts
    lines = [
        f'From the pages of "{title}" above, make study material.',
        "First, subject: which of these kinds of material the pages are most like, judged from what is in them (the "
        "formulas, worked methods, code, cases, vocabulary or arguments), not from the title:",
        _kinds(),
    ]
    if slides:
        lines.append(SLIDES_NOTE)
    lines += [
        "Then make the set the way that kind of material is studied, focused on what it says to study:",
        f"- cards: about {n_cards} flashcards. front = a question or prompt that tests ONE idea; back = a short answer "
        "(under 40 words). Make more when the material is mostly facts, terms or vocabulary to remember, fewer when it "
        "is mostly methods to carry out.",
        f"- quiz: {n_quiz} multiple-choice questions with 4 options each, exactly one correct (answer = its index, "
        "starting at 0), plausible wrong options, and a one-sentence explanation.",
        f"- glossary: up to {n_terms} key terms with their meaning as used in this book.",
        f"- practice: about {n_practice} tasks, up to {n_practice * 2} when the material is mostly methods to carry out "
        "(working, code, legal tests). kind = the kind of task (an id from the list above; material that mixes kinds "
        "gets tasks of each, such as problems as well as coding tasks for a computing chapter that works through a "
        "conversion method); prompt = the task; answer = the model answer (Markdown). Where the pages work through an "
        "example, set tasks like it with different numbers or facts.",
    ]
    if marked:
        lines.append("The student highlighted these as they read, so make sure the set covers them:")
        lines += [f"- (page {p}) {' '.join(text.split())[:300]}" for p, text in marked[:MARKED_MAX]]
    lines.append("Set page to the page number (from the page markers) where each item comes from.")
    return "\n".join(lines)


def generate_study_set(
    book_title: str,
    title: str,
    pages: list[tuple[int, str]],
    page_images: list[tuple[int, bytes]] | None = None,
    model: str | None = None,
    slides: bool = False,
    marked: list[tuple[int, str]] | None = None,
) -> StudySet:
    """Flashcards, multiple-choice questions, key terms and practice for one chapter, in a single request.

    The AI first decides what kind of material the pages are (see COURSE_TYPES) and makes the set the way that
    kind is studied. `slides`: the pages are lecture slides. `marked`: what the student highlighted, (page, text).
    """
    client = _client()
    model = model or config.get_model()
    counts = study_counts(len(page_images or pages), config.get_study()["set_size"])
    if page_images:
        material: list[types.Part] = []
        for p, png in page_images[:MAX_SCANNED_PAGES]:
            material += [types.Part.from_text(text=f"[page {p}]"), types.Part.from_bytes(data=png, mime_type="image/png")]
    else:
        if not any(t.strip() for _p, t in pages):
            raise GeminiError("These pages have no extractable text.")
        material = [types.Part.from_text(text=_pages_block(_fit_pages(pages)))]
    task = study_task(title, counts, slides, marked)
    try:
        resp = client.models.generate_content(
            model=model,
            contents=[types.Content(role="user", parts=material + [types.Part.from_text(text=task)])],
            config=types.GenerateContentConfig(
                system_instruction=STUDY_SYSTEM.format(book=book_title) + preferences(answers=False),
                temperature=0.4,
                response_mime_type="application/json",
                response_schema=StudySet,
                http_options=types.HttpOptions(timeout=SUMMARY_TIMEOUT_MS),
            ),
        )
        return parse_study_set(resp.text or "")
    except Exception as exc:  # noqa: BLE001
        raise _friendly(exc, model) from exc


# --------------------------------------------------------------------------- formula sheets
FORMULA_SYSTEM = """You are Socrates, compiling a formula sheet for a student reading "{book}".
List only formulas that are on the pages provided, exactly as the book writes them; never add any."""


class SheetFormula(BaseModel):
    name: str = ""
    latex: str
    symbols: str = ""
    page: int | None = None


class FormulaList(BaseModel):
    formulas: list[SheetFormula] = []


def parse_formulas(raw: str) -> FormulaList:
    """Read the model's JSON. Formulas without LaTeX are dropped, and $ signs around the LaTeX are taken off."""
    raw = re.sub(r"^```(?:json)?\s*|\s*```$", "", (raw or "").strip())
    try:
        data = FormulaList.model_validate_json(raw)
    except ValidationError as exc:
        raise GeminiError("The AI's list of formulas came back garbled. Please try again.") from exc
    kept = []
    for f in data.formulas:
        latex = re.sub(r"^\$+|\$+$", "", f.latex.strip()).strip()
        latex = re.sub(r"^\\\[|\\\]$|^\\\(|\\\)$", "", latex).strip()
        if latex:
            kept.append(SheetFormula(name=f.name.strip(), latex=latex, symbols=f.symbols.strip(), page=f.page))
    return FormulaList(formulas=kept)


def extract_formulas(
    book_title: str,
    pages: list[tuple[int, str]],
    page_images: list[tuple[int, bytes]],
    model: str | None = None,
) -> FormulaList:
    """The formulas on some pages of a book, read from a picture of each page together with its text."""
    client = _client()
    model = model or config.get_model()
    text = dict(pages)
    material: list[types.Part] = []
    for p, jpg in page_images:
        material.append(types.Part.from_text(text=f"[page {p}]"))
        material.append(types.Part.from_bytes(data=jpg, mime_type="image/jpeg"))
        if text.get(p, "").strip():
            material.append(types.Part.from_text(text=f"Text of page {p}:\n{text[p].strip()[:6000]}"))
    task = (
        "Above are pages of the book, each as a picture after its [page N] marker, with its text when it has some. "
        "List every formula a student would want on a formula sheet: definitions, laws, identities, key equations and "
        "results, and general chemical equations.\n"
        "- latex: the formula exactly as the picture shows it, in LaTeX that KaTeX can draw, without $ signs. Read "
        "fractions, powers and indices from the picture; the text is only there to help.\n"
        "- name: what the book calls it, or a short plain name (e.g. Quadratic formula, Ideal gas law).\n"
        "- symbols: one short line saying what each symbol stands for, with units when the book gives them, symbols "
        "in $...$ (e.g. $P$ pressure (Pa), $V$ volume (m^3)). Leave it empty when it is obvious.\n"
        "- page: the number from the marker of the page it is on.\n"
        "Leave out formulas that only put numbers into another formula (worked examples), lone variables and units, "
        "and repeats. If these pages have no formulas, return an empty list."
    )
    try:
        resp = client.models.generate_content(
            model=model,
            contents=[types.Content(role="user", parts=material + [types.Part.from_text(text=task)])],
            config=types.GenerateContentConfig(
                system_instruction=FORMULA_SYSTEM.format(book=book_title),
                temperature=0.1,
                response_mime_type="application/json",
                response_schema=FormulaList,
                http_options=types.HttpOptions(timeout=SUMMARY_TIMEOUT_MS),
            ),
        )
        return parse_formulas(resp.text or "")
    except Exception as exc:  # noqa: BLE001
        raise _friendly(exc, model) from exc


# Models that can't write text answers (image, speech and embedding models).
_NOT_FOR_TEXT = ("image", "banana", "tts", "embedding", "audio", "live")


def check_key(key: str) -> None:
    """Ask Google whether `key` works, before it is saved. Raises GeminiError ("bad_key" if Google rejects it)."""
    client = genai.Client(api_key=key, http_options=types.HttpOptions(api_version="v1beta"))
    try:
        next(iter(client.models.list()), None)
    except Exception as exc:  # noqa: BLE001
        raise _friendly(exc) from exc


def list_models() -> list[dict]:
    client = _client()
    try:
        out = []
        for m in client.models.list():
            actions = getattr(m, "supported_actions", None) or []
            name = (m.name or "").removeprefix("models/")
            if "generateContent" in actions and name.startswith(("gemini", "gemma")) and not any(x in name for x in _NOT_FOR_TEXT):
                out.append({"name": name, "display_name": m.display_name or name})
        return sorted(out, key=lambda x: x["name"])
    except Exception as exc:  # noqa: BLE001
        raise _friendly(exc) from exc
