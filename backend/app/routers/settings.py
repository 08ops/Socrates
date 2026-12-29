from __future__ import annotations

import os
import subprocess
import sys
from typing import Literal

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field

from .. import config
from ..services import gemini_service as gem
from ..services import local_service as local
from ..services import model_download, tutor

router = APIRouter(prefix="/api/settings", tags=["settings"])


def _hint(key: str) -> str:
    return f"…{key[-4:]}" if len(key) >= 8 else ""


def _status(fresh: bool = False) -> dict:
    key, groq_key = config.get_api_key(), config.get_groq_key()
    return {
        "has_key": bool(key),
        "key_hint": _hint(key),
        "groq": {"has_key": bool(groq_key), "key_hint": _hint(groq_key), "models": config.get_groq_models()},
        "model": config.get_model(),
        "deep_model": config.get_deep_model(),
        "backup_models": config.get_backup_models(),
        "local": {
            **local.status(fresh=fresh),
            "url": config.get_ollama_url(),
            "easy": config.get_flag("local_easy"),
            "fallback": config.get_flag("local_fallback"),
            "download": model_download.progress(config.get_local_model()),
        },
        "tutor": config.get_tutor(),
        "study": config.get_study(),
        "app": {"version": config.APP_VERSION, "data_dir": str(config.DATA_DIR), "tour_done": config.get_flag("tour_done", False)},
    }


@router.get("")
def get_settings() -> dict:
    return _status(fresh=True)


class SettingsIn(BaseModel):
    api_key: str | None = None  # "" removes the saved key
    model: str | None = None
    deep_model: str | None = None  # "" turns the deep model off
    backup_models: list[str] | None = None  # [] turns the backups off
    groq_key: str | None = None
    groq_models: list[str] | None = None
    local_model: str | None = None
    ollama_url: str | None = None
    local_easy: bool | None = None
    local_fallback: bool | None = None
    auto_update: bool | None = None  # check for and download updates by itself
    tour_done: bool | None = None  # the welcome tour was finished or skipped
    answer_length: Literal["short", "balanced", "detailed"] | None = None
    level: Literal["", "beginner", "intermediate", "advanced"] | None = None
    language: str | None = Field(None, max_length=config.MAX_LANGUAGE)
    session_cards: int | None = Field(None, ge=config.SESSION_SIZES["session_cards"][1], le=config.SESSION_SIZES["session_cards"][2])
    session_quiz: int | None = Field(None, ge=config.SESSION_SIZES["session_quiz"][1], le=config.SESSION_SIZES["session_quiz"][2])
    session_practice: int | None = Field(None, ge=config.SESSION_SIZES["session_practice"][1], le=config.SESSION_SIZES["session_practice"][2])
    session_saved: int | None = Field(None, ge=config.SESSION_SIZES["session_saved"][1], le=config.SESSION_SIZES["session_saved"][2])
    set_size: Literal["fewer", "standard", "more"] | None = None


@router.put("")
def update_settings(body: SettingsIn) -> dict:
    values = body.model_dump()
    if values["ollama_url"] is not None:
        url = values["ollama_url"].strip().rstrip("/")
        if url and not url.startswith(("http://", "https://")):
            raise HTTPException(400, "The Ollama address should start with http://")
        values["ollama_url"] = url
    config.save_settings(**values)
    tutor.reset_cooldowns()
    return _status(fresh=True)


class KeyIn(BaseModel):
    api_key: str = Field(min_length=1, max_length=200)


@router.post("/gemini-key")
def connect_gemini(body: KeyIn) -> dict:
    """Check a Gemini key with Google, then save it (the welcome tour). A key Google rejects isn't saved. If Google
    can't be reached, the key is saved anyway and `warning` says it couldn't be checked."""
    key = body.api_key.strip()
    warning = ""
    try:
        gem.check_key(key)
    except gem.GeminiError as exc:
        if exc.kind == "bad_key":
            raise HTTPException(400, "Google didn't accept this key. Copy it again from aistudio.google.com/apikey.") from exc
        warning = f"The key is saved, but it couldn't be checked: {exc}"
    config.save_settings(api_key=key)
    tutor.reset_cooldowns()
    return {**_status(fresh=True), "warning": warning}


class OpenIn(BaseModel):
    folder: Literal["data"] = "data"


@router.post("/open")
def open_folder(body: OpenIn) -> dict:
    """Show the library folder in Explorer. The server runs on the student's own computer."""
    path = config.DATA_DIR
    try:
        if os.name == "nt":
            os.startfile(path)  # type: ignore[attr-defined]  # noqa: S606
        else:
            subprocess.Popen(["open" if sys.platform == "darwin" else "xdg-open", str(path)])  # noqa: S603
    except OSError as exc:
        raise HTTPException(500, f"Couldn't open {path}: {exc}") from exc
    return {"opened": str(path), "folder": body.folder}


@router.get("/local/download")
def download_progress() -> dict:
    """Cheap to poll: reads the disk only."""
    return model_download.progress(config.get_local_model())


@router.post("/local/download")
def start_download() -> dict:
    """Download the local model in the background, even before Ollama is installed. Resumes."""
    model_download.start_background(config.get_local_model(), on_done=lambda: local.status(fresh=True))
    return model_download.progress(config.get_local_model())


@router.delete("/local/download")
def pause_download() -> dict:
    model_download.stop_background()
    return model_download.progress(config.get_local_model())


@router.get("/models")
def models() -> list[dict]:
    try:
        return gem.list_models()
    except gem.GeminiError as exc:
        raise HTTPException(400, str(exc)) from exc
