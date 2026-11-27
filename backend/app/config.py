"""Paths and user settings (Gemini key + model).

Settings come from, in order of priority:
  1. data/settings.json  (written by the in-app Settings dialog)
  2. .env / environment variables (GEMINI_API_KEY, GEMINI_MODEL)
"""
from __future__ import annotations

import json
import os
from pathlib import Path

from dotenv import load_dotenv

ROOT_DIR = Path(__file__).resolve().parents[2]
DATA_DIR = Path(os.environ.get("SOCRATES_DATA_DIR", ROOT_DIR / "data"))
BOOKS_DIR = DATA_DIR / "books"
IMAGES_DIR = DATA_DIR / "images"
DB_PATH = DATA_DIR / "socrates.db"
SETTINGS_PATH = DATA_DIR / "settings.json"
FRONTEND_DIST = ROOT_DIR / "frontend" / "dist"

DEFAULT_MODEL = "gemini-2.5-flash"

load_dotenv(ROOT_DIR / ".env")

for _d in (DATA_DIR, BOOKS_DIR, IMAGES_DIR):
    _d.mkdir(parents=True, exist_ok=True)


def _read_settings_file() -> dict:
    if SETTINGS_PATH.exists():
        try:
            return json.loads(SETTINGS_PATH.read_text(encoding="utf-8"))
        except (json.JSONDecodeError, OSError):
            return {}
    return {}


def get_api_key() -> str:
    return (_read_settings_file().get("api_key") or os.environ.get("GEMINI_API_KEY") or "").strip()


def get_model() -> str:
    return (_read_settings_file().get("model") or os.environ.get("GEMINI_MODEL") or DEFAULT_MODEL).strip()


def save_settings(api_key: str | None = None, model: str | None = None) -> None:
    data = _read_settings_file()
    if api_key is not None:
        data["api_key"] = api_key.strip()
    if model is not None:
        data["model"] = model.strip()
    SETTINGS_PATH.write_text(json.dumps(data, indent=2), encoding="utf-8")
