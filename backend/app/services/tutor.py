"""Decides who answers: the deep Gemini model, the everyday Gemini model, or local Qwen.

- Easy text tasks (Define, Simplify) go to local Qwen when it is ready, to save Gemini's quota.
- Deep tasks (summaries, Socratic mode, snips) go to the deep model (e.g. a Pro model).
- Everything else goes to the everyday model.
- Each step falls back to the next one: if the deep model isn't on your plan or its quota is used
  up, the everyday model answers. If Gemini has no key or hits its limit, local Qwen answers
  (text questions only: it can't see images, and summaries are too long for it).
"""
from __future__ import annotations

import time
from collections.abc import Callable, Iterator

from .. import config
from . import gemini_service as gem
from . import local_service as local

EASY_MODES = {"define", "simplify"}
DEEP_MODES = {"socratic"}
# Deep model problems that the everyday model can cover for.
NEXT_MODEL_KINDS = {"rate_limit", "not_found", "denied", "unavailable"}
# Gemini problems that local Qwen can cover for.
LOCAL_KINDS = {"no_key", "rate_limit", "unavailable", "offline"}
LOCAL_NOTES = {
    "no_key": "No Gemini key is set, so local Qwen answered.",
    "rate_limit": "Gemini's free limit was reached, so local Qwen answered.",
    "unavailable": "Gemini isn't responding right now, so local Qwen answered.",
    "offline": "Gemini can't be reached (are you offline?), so local Qwen answered.",
}
DEEP_REASONS = {
    "rate_limit": "used up its quota for now",
    "not_found": "isn't available to your key",
    "denied": "isn't included in your plan",
    "unavailable": "isn't responding right now",
}
PARK_SECONDS = {"not_found": 3600, "denied": 3600, "unavailable": 600}

# After the deep model fails, skip it for a while so every question doesn't pay for a failed call.
_skip_until: dict[str, float] = {}


def reset_cooldowns() -> None:
    """Called when settings change, so a newly chosen model is tried straight away."""
    _skip_until.clear()


def _park(model: str, exc: gem.GeminiError) -> None:
    if exc.kind == "rate_limit":
        seconds = 3600 if exc.daily else 60
    else:
        seconds = PARK_SECONDS.get(exc.kind, 600)
    _skip_until[model] = time.monotonic() + seconds


def gemini_models(deep: bool) -> list[str]:
    everyday, deep_model = config.get_model(), config.get_deep_model()
    if deep and deep_model and deep_model != everyday and time.monotonic() >= _skip_until.get(deep_model, 0):
        return [deep_model, everyday]
    return [everyday]


def is_deep(inp: gem.AskInput) -> bool:
    return inp.mode in DEEP_MODES or bool(inp.snip_png)


def _local_ready() -> bool:
    return local.status()["ready"]


def _run(models: list[str], make: Callable[[str], Iterator[str]], local_fallback: Callable[[], Iterator[str]] | None) -> Iterator[dict]:
    note = None
    for i, model in enumerate(models):
        started = False
        try:
            for piece in make(model):
                if not started:
                    started = True
                    yield {"provider": f"Gemini ({model})", **({"note": note} if note else {})}
                yield {"t": piece}
            return
        except gem.GeminiError as exc:
            if started:
                raise
            if i < len(models) - 1 and exc.kind in NEXT_MODEL_KINDS:
                _park(model, exc)
                reason = "isn't on the free tier (it needs API credits)" if exc.not_free else DEEP_REASONS[exc.kind]
                note = f"The deep model ({model}) {reason}, so {models[i + 1]} answered."
                continue
            if local_fallback and exc.kind in LOCAL_KINDS and config.get_flag("local_fallback") and _local_ready():
                yield {"provider": local.label(), "note": LOCAL_NOTES[exc.kind]}
                for piece in local_fallback():
                    yield {"t": piece}
                return
            raise


def stream_answer(inp: gem.AskInput) -> Iterator[dict]:
    """Yields {"provider": name, "note"?: str} once, then {"t": text} pieces."""
    text_only = not inp.snip_png and not inp.context_images

    if text_only and inp.mode in EASY_MODES and config.get_flag("local_easy") and _local_ready():
        yield {"provider": local.label()}
        for piece in local.stream_answer(inp):
            yield {"t": piece}
        return

    yield from _run(
        gemini_models(is_deep(inp)),
        lambda model: gem.stream_answer(inp, model),
        (lambda: local.stream_answer(inp)) if text_only else None,
    )


def stream_summary(
    book_title: str,
    title: str,
    style: str,
    pages: list[tuple[int, str]],
    page_images: list[tuple[int, bytes]] | None = None,
) -> Iterator[dict]:
    """Summaries always want the deep model. Same events as stream_answer."""
    yield from _run(
        gemini_models(deep=True),
        lambda model: gem.stream_summary(book_title, title, style, pages, page_images, model=model),
        None,
    )
