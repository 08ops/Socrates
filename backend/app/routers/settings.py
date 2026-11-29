from __future__ import annotations

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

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
    }


@router.get("")
def get_settings() -> dict:
    return _status(fresh=True)


class SettingsIn(BaseModel):
    api_key: str | None = None
    model: str | None = None
    deep_model: str | None = None  # "" turns the deep model off
    backup_models: list[str] | None = None  # [] turns the backups off
    groq_key: str | None = None
    groq_models: list[str] | None = None
    local_model: str | None = None
    ollama_url: str | None = None
    local_easy: bool | None = None
    local_fallback: bool | None = None


@router.put("")
def update_settings(body: SettingsIn) -> dict:
    config.save_settings(**body.model_dump())
    tutor.reset_cooldowns()
    return _status(fresh=True)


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
