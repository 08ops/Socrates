from __future__ import annotations

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel

from .. import config
from ..services import gemini_service as gem

router = APIRouter(prefix="/api/settings", tags=["settings"])


def _status() -> dict:
    key = config.get_api_key()
    return {"has_key": bool(key), "key_hint": f"…{key[-4:]}" if len(key) >= 8 else "", "model": config.get_model()}


@router.get("")
def get_settings() -> dict:
    return _status()


class SettingsIn(BaseModel):
    api_key: str | None = None
    model: str | None = None


@router.put("")
def update_settings(body: SettingsIn) -> dict:
    config.save_settings(api_key=body.api_key, model=body.model)
    return _status()


@router.get("/models")
def models() -> list[dict]:
    try:
        return gem.list_models()
    except gem.GeminiError as exc:
        raise HTTPException(400, str(exc)) from exc
