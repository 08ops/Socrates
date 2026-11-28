"""Paths and user settings (Gemini key and model, local Qwen via Ollama).

Settings come from, in order of priority:
  1. data/settings.json  (written by the in-app Settings dialog)
  2. .env / environment variables (GEMINI_API_KEY, GEMINI_MODEL, OLLAMA_URL, OLLAMA_MODEL)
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

# Flash-Lite has by far the largest free daily quota; switch to Flash or Pro in Settings.
DEFAULT_MODEL = "gemini-3.5-flash-lite"
DEFAULT_OLLAMA_URL = "http://localhost:11434"
DEFAULT_LOCAL_MODEL = "qwen3:4b"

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


def get_ollama_url() -> str:
    return (_read_settings_file().get("ollama_url") or os.environ.get("OLLAMA_URL") or DEFAULT_OLLAMA_URL).strip().rstrip("/")


def get_local_model() -> str:
    return (_read_settings_file().get("local_model") or os.environ.get("OLLAMA_MODEL") or DEFAULT_LOCAL_MODEL).strip()


def get_flag(name: str, default: bool = True) -> bool:
    """On/off settings: local_easy (Qwen does Define/Simplify), local_fallback (Qwen steps in at Gemini's limit)."""
    value = _read_settings_file().get(name)
    return default if value is None else bool(value)


def save_settings(**values: str | bool | None) -> None:
    """Save the given settings; None means 'leave unchanged'."""
    data = _read_settings_file()
    for name, value in values.items():
        if value is not None:
            data[name] = value.strip() if isinstance(value, str) else value
    SETTINGS_PATH.write_text(json.dumps(data, indent=2), encoding="utf-8")
