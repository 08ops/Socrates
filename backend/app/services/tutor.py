"""Decides who answers a question: Gemini or local Qwen.

- Easy text tasks (Define, Simplify) go to local Qwen when it is ready, to save Gemini's quota.
- Everything else goes to Gemini. If Gemini has no key or hits its free limit before answering,
  local Qwen steps in, as long as the question has no image (local Qwen can't see images).
"""
from __future__ import annotations

from collections.abc import Iterator

from .. import config
from . import gemini_service as gem
from . import local_service as local

EASY_MODES = {"define", "simplify"}
FALLBACK_KINDS = {"no_key", "rate_limit"}
NOTES = {
    "no_key": "No Gemini key is set, so local Qwen answered.",
    "rate_limit": "Gemini's free limit was reached, so local Qwen answered.",
}


def stream_answer(inp: gem.AskInput) -> Iterator[dict]:
    """Yields {"provider": name, "note"?: str} once, then {"t": text} pieces."""
    text_only = not inp.snip_png and not inp.context_images

    if text_only and inp.mode in EASY_MODES and config.get_flag("local_easy") and local.status()["ready"]:
        yield {"provider": local.label()}
        for piece in local.stream_answer(inp):
            yield {"t": piece}
        return

    started = False
    try:
        for piece in gem.stream_answer(inp):
            if not started:
                started = True
                yield {"provider": f"Gemini ({config.get_model()})"}
            yield {"t": piece}
    except gem.GeminiError as exc:
        can_fall_back = (
            not started
            and exc.kind in FALLBACK_KINDS
            and text_only
            and config.get_flag("local_fallback")
            and local.status()["ready"]
        )
        if not can_fall_back:
            raise
        yield {"provider": local.label(), "note": NOTES[exc.kind]}
        for piece in local.stream_answer(inp):
            yield {"t": piece}
