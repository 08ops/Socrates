"""Decides who answers a question, and who steps in when that one can't.

The chain, in order:
1. Easy text tasks (Define, Simplify) go first to local Qwen when it is ready, or else to Groq, to
   save Gemini's quota for harder questions.
2. Gemini: the deep model for deep tasks (summaries, Socratic mode, snips), then the everyday model,
   then the backup models. Each Gemini model has its own free daily quota, so a used-up model just
   hands over to the next one.
3. Text questions only: Groq's free models, then local Qwen as the last resort. Neither can see
   images, and a whole chapter is too long for both, so summaries stay with Gemini.

A model that fails before it starts answering hands over to the next step, and the answer carries a
note saying why. A model that ran out of quota or isn't on the plan is "parked" (skipped) for a
while, so every question doesn't pay for a failed call first.
"""
from __future__ import annotations

import time
from collections.abc import Callable, Iterator
from dataclasses import dataclass

from .. import config
from . import gemini_service as gem
from . import groq_service as groq
from . import local_service as local
from . import model_download

EASY_MODES = {"define", "simplify"}
DEEP_MODES = {"socratic", "summarize", "answers", "highlights", "order", "processes", "process"}
# Problems the next step in the chain can cover for. Anything else (a bad key, a bug) is shown as is.
MOVE_ON_KINDS = {"no_key", "rate_limit", "not_found", "denied", "unavailable", "offline", "too_large", "local"}
# Problems that last a while, so the model is skipped for that long.
PARK_SECONDS = {"not_found": 3600, "denied": 3600, "unavailable": 300}
REASONS = {
    "rate_limit": "used up its free quota for now",
    "not_found": "isn't available to your key",
    "denied": "isn't included in your plan",
    "unavailable": "isn't responding right now",
    "too_large": "can't take a question this long",
    "local": "isn't working right now",
}

_parked_until: dict[str, float] = {}


@dataclass
class Step:
    family: str  # "gemini" | "groq" | "local"
    model: str  # what gets parked
    label: str  # shown with the answer
    name: str  # used in notes ("so <name> answered")
    make: Callable[[], Iterator[str]]
    ready: Callable[[], bool] = lambda: True  # checked only when the chain gets this far
    why_not: Callable[[], str | None] = lambda: None  # when not ready: a reason worth telling the student


def reset_cooldowns() -> None:
    """Called when settings change, so a newly chosen model is tried straight away."""
    _parked_until.clear()


def _park(model: str, exc: gem.GeminiError) -> None:
    if exc.kind == "rate_limit":
        seconds = 3600 if exc.daily else 60
    elif exc.kind in PARK_SECONDS:
        seconds = PARK_SECONDS[exc.kind]
    else:
        return
    _parked_until[model] = time.monotonic() + seconds


def _is_parked(model: str) -> bool:
    return time.monotonic() < _parked_until.get(model, 0)


def gemini_models(deep: bool) -> list[str]:
    everyday, deep_model = config.get_model(), config.get_deep_model()
    chain = ([deep_model] if deep and deep_model else []) + [everyday] + config.get_backup_models()
    return list(dict.fromkeys(m for m in chain if m))  # drop repeats, keep the order


def is_deep(inp: gem.AskInput) -> bool:
    return inp.mode in DEEP_MODES or bool(inp.snip_png)


def _local_ready() -> bool:
    return local.status()["ready"]


def _gemini_steps(models: list[str], make: Callable[[str], Iterator[str]]) -> list[Step]:
    return [Step("gemini", m, f"Gemini ({m})", m, lambda m=m: make(m)) for m in models]


def _groq_steps(inp: gem.AskInput) -> list[Step]:
    if not config.get_groq_key():
        return []
    return [
        Step("groq", f"groq:{m}", f"Groq ({m})", groq.short_name(m), lambda m=m: groq.stream_answer(inp, m))
        for m in dict.fromkeys(config.get_groq_models())
    ]


def _local_why_not() -> str | None:
    """Why local Qwen can't step in, when the student has started setting it up (None if they haven't)."""
    if not config.get_flag("local_fallback"):
        return None
    st = local.status()
    model = st.get("model") or config.get_local_model()
    if st.get("running"):
        return f"Local Qwen ({model}) isn't downloaded into Ollama yet"
    if model_download.installed(model):
        return "Local Qwen is downloaded, but Ollama, which runs it, isn't installed or isn't running"
    return None


def _local_step(inp: gem.AskInput, check: bool = True) -> Step:
    return Step(
        "local",
        "local",
        local.label(),
        "local Qwen",
        lambda: local.stream_answer(inp),
        (lambda: config.get_flag("local_fallback") and _local_ready()) if check else (lambda: True),
        _local_why_not,
    )


def _reason(step: Step, exc: gem.GeminiError) -> str:
    who = {"gemini": "Gemini", "groq": "Groq", "local": "Local Qwen"}[step.family]
    if exc.kind == "no_key":
        return f"No {who} key is set"
    if exc.kind == "offline":
        return f"{who} can't be reached (are you offline?)"
    if exc.kind == "rate_limit" and exc.not_free:
        return f"{step.name} isn't on the free tier (it needs API credits)"
    return f"{step.name} {REASONS.get(exc.kind, 'had a problem')}"


def _run(steps: list[Step]) -> Iterator[dict]:
    """Try each step in turn. Yields {"provider", "note"?} once, then {"t": text} pieces."""
    # Parked steps go last: tried only if nothing else can answer (their quota may be back by now,
    # and if not, the student sees the real reason instead of a vague one).
    order = [s for s in steps if not _is_parked(s.model)] + [s for s in steps if _is_parked(s.model)]
    failures: list[gem.GeminiError] = []
    reasons: list[str] = []
    dead: set[str] = set()  # families that can't work for this question (no key, offline)
    for step in order:
        if step.family in dead:
            continue
        if not step.ready():
            if why := step.why_not():
                failures.append(gem.GeminiError(why, "local"))
                reasons.append(why)
            continue
        started = False
        try:
            for piece in step.make():
                if not started:
                    started = True
                    note = {"note": f"{'; '.join(reasons)}, so {step.name} answered."} if reasons else {}
                    yield {"provider": step.label, **note}
                yield {"t": piece}
            return
        except gem.GeminiError as exc:
            if started or exc.kind not in MOVE_ON_KINDS:
                raise
            _park(step.model, exc)
            if exc.kind in ("no_key", "offline"):
                dead.add(step.family)
            failures.append(exc)
            reasons.append(_reason(step, exc))
    if len(failures) == 1:
        raise failures[0]
    if not failures:
        raise gem.GeminiError("No AI is set up yet. Open Settings (gear icon) and add a free Gemini key.", "no_key")
    hint = (
        " Per-minute limits clear within a minute; daily limits reset at midnight Pacific time."
        if any(f.kind == "rate_limit" for f in failures)
        else " Please try again in a moment."
    )
    raise gem.GeminiError(f"No model could answer right now: {'; '.join(reasons)}.{hint}", failures[0].kind)


def stream_answer(inp: gem.AskInput) -> Iterator[dict]:
    """Yields {"provider": name, "note"?: str} once, then {"t": text} pieces."""
    text_only = not inp.snip_png and not inp.context_images and not inp.pictures
    gemini = _gemini_steps(gemini_models(is_deep(inp)), lambda model: gem.stream_answer(inp, model))
    if not text_only:
        yield from _run(gemini)
        return

    groq_steps = _groq_steps(inp)
    if inp.mode in EASY_MODES and config.get_flag("local_easy"):
        if _local_ready():
            yield from _run([_local_step(inp, check=False), *groq_steps, *gemini])
        else:
            yield from _run([*groq_steps, *gemini, _local_step(inp)])
        return
    yield from _run([*gemini, *groq_steps, _local_step(inp)])


def study_set(
    book_title: str,
    title: str,
    pages: list[tuple[int, str]],
    page_images: list[tuple[int, bytes]] | None = None,
    slides: bool = False,
    marked: list[tuple[int, str]] | None = None,
) -> tuple[gem.StudySet, str | None, str | None]:
    """A chapter's flashcards, quiz, glossary and practice from the Gemini chain, made for the kind of material the
    pages are. Returns (set, provider, note)."""

    def make(model: str) -> Iterator[str]:
        yield gem.generate_study_set(book_title, title, pages, page_images, model=model, slides=slides, marked=marked).model_dump_json()

    provider = note = None
    parts: list[str] = []
    for event in _run(_gemini_steps(gemini_models(deep=True), make)):
        if "t" in event:
            parts.append(event["t"])
        else:
            provider, note = event.get("provider"), event.get("note")
    return gem.StudySet.model_validate_json("".join(parts)), provider, note


def formula_batch(
    book_title: str, pages: list[tuple[int, str]], page_images: list[tuple[int, bytes]]
) -> tuple[gem.FormulaList, str | None, str | None]:
    """The formulas on some pages, from the everyday Gemini chain (only Gemini can read the page pictures).

    Returns (formulas, provider, note)."""

    def make(model: str) -> Iterator[str]:
        yield gem.extract_formulas(book_title, pages, page_images, model=model).model_dump_json()

    provider = note = None
    parts: list[str] = []
    for event in _run(_gemini_steps(gemini_models(deep=False), make)):
        if "t" in event:
            parts.append(event["t"])
        else:
            provider, note = event.get("provider"), event.get("note")
    return gem.FormulaList.model_validate_json("".join(parts)), provider, note


def stream_summary(
    book_title: str,
    title: str,
    style: str,
    pages: list[tuple[int, str]],
    page_images: list[tuple[int, bytes]] | None = None,
    figures: list[tuple[str, bytes]] | None = None,
) -> Iterator[dict]:
    """Summaries always want the deep model, and only Gemini can take a whole chapter."""
    yield from _run(
        _gemini_steps(
            gemini_models(deep=True),
            lambda model: gem.stream_summary(book_title, title, style, pages, page_images, model=model, figures=figures),
        )
    )
