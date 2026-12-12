"""Groq (https://console.groq.com): free, very fast open models. Text only.

The free plan (checked Nov 2026) allows per model about 30 requests a minute, 1,000 a day,
8,000 tokens a minute and 200,000 tokens a day. The token limits bite first, so questions go
out with less book context and chat history than Gemini gets.
"""
from __future__ import annotations

import json
from collections.abc import Iterable, Iterator
from dataclasses import replace

import httpx

from .. import config
from .gemini_service import AskInput, GeminiError, chat_messages
from .local_service import ThinkFilter

API_URL = "https://api.groq.com/openai/v1/chat/completions"
PAGE_CHARS = 2000
HISTORY_TURNS = 6
HISTORY_CHARS = 1500
MAX_OUTPUT_TOKENS = 2048
TIMEOUT = httpx.Timeout(15.0, read=90.0)


def short_name(model: str) -> str:
    return f"Groq ({model.split('/')[-1]})"


def _body(inp: AskInput, model: str) -> dict:
    trimmed = replace(inp, history=inp.history[-HISTORY_TURNS:])
    body = {
        "model": model,
        "messages": chat_messages(trimmed, PAGE_CHARS, HISTORY_CHARS),
        "stream": True,
        "temperature": inp.temp,
        "max_completion_tokens": MAX_OUTPUT_TOKENS,
    }
    # Thinking costs tokens from the daily allowance; keep it short and out of the answer.
    if "gpt-oss" in model:
        body.update(include_reasoning=False, reasoning_effort="low")
    elif "qwen" in model:
        body["reasoning_effort"] = "none"
    return body


def _error(r: httpx.Response, model: str) -> GeminiError:
    try:
        detail = str((r.json().get("error") or {}).get("message", ""))
    except (ValueError, AttributeError):
        detail = r.text
    code, low = r.status_code, detail.lower()
    if code == 401:
        return GeminiError("Groq rejected the API key. Check it in Settings.", "bad_key")
    if code == 413 or "too large" in low or "reduce the length" in low:
        return GeminiError(f"This question is too long for Groq ({model}) on the free plan.", "too_large")
    if code == 429:
        err = GeminiError(f"Groq's free limit for {model} was reached. {detail[:200]}", "rate_limit")
        try:
            retry = float(r.headers.get("retry-after", "0"))
        except ValueError:
            retry = 0
        err.daily = "per day" in low or retry > 120
        return err
    if code == 404 or "decommissioned" in low or "does not exist" in low or "model_not_found" in low:
        return GeminiError(f"Groq doesn't offer '{model}' (any more). Pick another Groq model in Settings.", "not_found")
    if code == 403:
        return GeminiError(f"Groq won't let this key use '{model}'.", "denied")
    if code >= 500:
        return GeminiError(f"Groq ({model}) is having trouble right now.", "unavailable")
    return GeminiError(f"Groq error ({code}): {detail[:300]}")


def parse_stream(lines: Iterable[str]) -> Iterator[str]:
    """Turn Groq's Server-Sent Events into answer text."""
    filt = ThinkFilter()
    for line in lines:
        if not line.startswith("data:"):
            continue
        data = line[5:].strip()
        if data == "[DONE]":
            break
        chunk = json.loads(data)
        if chunk.get("error"):
            raise GeminiError(f"Groq error: {str(chunk['error'])[:300]}", "unavailable")
        for choice in chunk.get("choices") or []:
            if out := filt.feed((choice.get("delta") or {}).get("content") or ""):
                yield out


def stream_answer(inp: AskInput, model: str) -> Iterator[str]:
    key = config.get_groq_key()
    if not key:
        raise GeminiError("No Groq key yet. Get a free one at console.groq.com/keys and paste it in Settings.", "no_key")
    try:
        with httpx.stream("POST", API_URL, json=_body(inp, model), headers={"Authorization": f"Bearer {key}"}, timeout=TIMEOUT) as r:
            if r.status_code >= 400:
                r.read()
                raise _error(r, model)
            yield from parse_stream(r.iter_lines())
    except httpx.ConnectError as exc:
        raise GeminiError("Could not reach Groq. Check your internet connection.", "offline") from exc
    except httpx.TimeoutException as exc:
        raise GeminiError(f"Groq ({model}) didn't respond in time.", "unavailable") from exc
    except httpx.HTTPError as exc:
        raise GeminiError(f"Could not talk to Groq: {exc}", "unavailable") from exc
