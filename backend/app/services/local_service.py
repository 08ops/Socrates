"""Local Qwen through Ollama (https://ollama.com): free, unlimited and private, but text only.

Ollama runs models on this computer and serves them at http://localhost:11434.
"""
from __future__ import annotations

import json
import time
from collections.abc import Iterator

import httpx

from .. import config
from .gemini_service import AskInput, GeminiError, context_block, system_prompt, visible_prompt

# Small local models have small context windows, so send less of the surrounding pages.
LOCAL_PAGE_CHARS = 2500
NUM_CTX = 8192
# How long to trust the last "is Ollama running?" check. "Not running" is trusted longer because
# on Windows a refused connection takes ~2 s, which would otherwise slow down every question.
STATUS_TTL_UP = 10.0
STATUS_TTL_DOWN = 30.0
# Ollama is on this computer, so a connection either works at once or not at all.
STATUS_TIMEOUT = httpx.Timeout(2.0, connect=0.5)

_status_cache: dict = {}


class _ThinkUnsupported(Exception):
    pass


def status(fresh: bool = False) -> dict:
    """Whether Ollama is running and has the chosen model downloaded."""
    url, model = config.get_ollama_url(), config.get_local_model()
    now = time.monotonic()
    cached = _status_cache.get(url)
    if fresh or not cached or now - cached[0] > (STATUS_TTL_UP if cached[1] else STATUS_TTL_DOWN):
        try:
            r = httpx.get(f"{url}/api/tags", timeout=STATUS_TIMEOUT)
            r.raise_for_status()
            names = [m["name"] for m in r.json().get("models", [])]
            cached = (now, True, names)
        except (httpx.HTTPError, ValueError, KeyError):
            cached = (now, False, [])
        _status_cache[url] = cached
    _t, running, names = cached
    has_model = model in names or f"{model}:latest" in names
    return {"running": running, "models": names, "model": model, "ready": running and has_model}


def label() -> str:
    return f"{config.get_local_model()} (local)"


class _ThinkFilter:
    """Qwen 3 can 'think out loud' in <think>...</think> before answering; hide that part."""

    def __init__(self) -> None:
        self.buf = ""
        self.state = "start"  # start | thinking | after | pass

    def feed(self, piece: str) -> str:
        if self.state == "pass":
            return piece
        self.buf += piece
        if self.state == "start":
            head = self.buf.lstrip()
            if len(head) < len("<think>") and "<think>".startswith(head):
                return ""  # could still become <think>
            if not head.startswith("<think>"):
                out, self.buf, self.state = self.buf, "", "pass"
                return out
            self.state = "thinking"
        if self.state == "thinking":
            end = self.buf.find("</think>")
            if end < 0:
                return ""
            self.buf, self.state = self.buf[end + len("</think>") :], "after"
        # After the thinking block: drop the blank lines before the real answer.
        out = self.buf.lstrip()
        if out:
            self.buf, self.state = "", "pass"
        return out


def _messages(inp: AskInput) -> list[dict]:
    messages = [{"role": "system", "content": system_prompt(inp)}]
    for role, text in inp.history:
        messages.append({"role": "assistant" if role == "model" else "user", "content": text})
    user = "\n\n".join(x for x in (context_block(inp, LOCAL_PAGE_CHARS), visible_prompt(inp)) if x)
    messages.append({"role": "user", "content": user})
    return messages


def _stream(url: str, body: dict) -> Iterator[str]:
    model = body["model"]
    with httpx.stream("POST", f"{url}/api/chat", json=body, timeout=httpx.Timeout(10.0, read=300.0)) as r:
        if r.status_code >= 400:
            r.read()
            try:
                detail = str(r.json().get("error", ""))
            except ValueError:
                detail = r.text
            if "think" in detail.lower() and "think" in body:
                raise _ThinkUnsupported
            if "not found" in detail.lower():
                raise GeminiError(f"The local model '{model}' isn't downloaded yet. In a terminal run:  ollama pull {model}", "local")
            raise GeminiError(f"Local Qwen error: {detail[:300]}", "local")
        filt = _ThinkFilter()
        for line in r.iter_lines():
            if not line.strip():
                continue
            data = json.loads(line)
            if data.get("error"):
                raise GeminiError(f"Local Qwen error: {str(data['error'])[:300]}", "local")
            if out := filt.feed(data.get("message", {}).get("content", "")):
                yield out


def stream_answer(inp: AskInput) -> Iterator[str]:
    url = config.get_ollama_url()
    body = {
        "model": config.get_local_model(),
        "messages": _messages(inp),
        "stream": True,
        "think": False,  # answer straight away; thinking is slow on a laptop GPU
        "options": {"temperature": 0.6, "num_ctx": NUM_CTX},
    }
    try:
        try:
            yield from _stream(url, body)
        except _ThinkUnsupported:  # older Ollama, or a model without a thinking mode
            body.pop("think")
            yield from _stream(url, body)
    except httpx.ConnectError as exc:
        raise GeminiError(
            "Local Qwen isn't running. Install Ollama from ollama.com, then run:  ollama pull " + body["model"], "local"
        ) from exc
    except httpx.TimeoutException as exc:
        raise GeminiError("Local Qwen took too long to answer. Try a smaller model in Settings.", "local") from exc
    except httpx.HTTPError as exc:
        raise GeminiError(f"Could not talk to local Qwen: {exc}", "local") from exc
