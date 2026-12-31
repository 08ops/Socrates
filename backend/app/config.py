"""Paths and user settings (Gemini key and model, local Qwen via Ollama).

Settings come from, in order of priority:
  1. data/settings.json  (written by the in-app Settings page)
  2. .env / environment variables (GEMINI_API_KEY, GEMINI_MODEL, GEMINI_DEEP_MODEL,
     GEMINI_BACKUP_MODELS, GROQ_API_KEY, GROQ_MODELS, OLLAMA_URL, OLLAMA_MODEL)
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
COVERS_DIR = DATA_DIR / "covers"
RENDERS_DIR = DATA_DIR / "renders"  # notes laid out as pages, to read like a book
DB_PATH = DATA_DIR / "socrates.db"
SETTINGS_PATH = DATA_DIR / "settings.json"
# The desktop app (desktop/socrates_desktop.py) points these at its bundle and at %LOCALAPPDATA%\Socrates.
FRONTEND_DIST = Path(os.environ.get("SOCRATES_FRONTEND_DIST", ROOT_DIR / "frontend" / "dist"))

# Flash-Lite has by far the largest free daily quota; switch to Flash or Pro in Settings.
DEFAULT_MODEL = "gemini-3.5-flash-lite"
# The "deep" model handles summaries, Socratic mode and snips. A smarter Flash is free (with a
# small daily quota); with AI Pro API credits, pick a Pro model in Settings.
DEFAULT_DEEP_MODEL = "gemini-3.6-flash"
# Each Gemini model has its own free daily quota, so these step in (in order) when the ones above
# are used up. Both were checked on the free tier in Nov 2026.
DEFAULT_BACKUP_MODELS = ["gemini-2.5-flash", "gemini-4-hydrogen"]
# Groq's free plan (text only): ~1,000 requests and 200,000 tokens a day for each model.
DEFAULT_GROQ_MODELS = ["openai/gpt-oss-120b", "qwen/qwen3.8-27b"]
DEFAULT_OLLAMA_URL = "http://127.0.0.1:11434"  # not "localhost": on Windows that tries IPv6 first and is slower
DEFAULT_LOCAL_MODEL = "qwen3.5:4b"

# How Socrates answers (Settings > Socrates). "" for the level means "let Socrates judge".
ANSWER_LENGTHS = ("short", "balanced", "detailed")
LEVELS = ("", "beginner", "intermediate", "advanced")
MAX_LANGUAGE = 40
# Study sessions and study sets (Settings > Study): (default, lowest, highest).
SESSION_SIZES = {"session_cards": (15, 5, 50), "session_quiz": (4, 0, 20), "session_practice": (2, 0, 10), "session_saved": (3, 0, 10)}
STUDY_SET_SIZES = ("fewer", "standard", "more")

# Set by the desktop app (desktop/socrates_desktop.py); empty when run from source.
APP_VERSION = os.environ.get("SOCRATES_VERSION", "")
# How this copy was installed: "installer" (it can update itself), "portable" (the zip), or "source" (start.py).
INSTALL_KIND = os.environ.get("SOCRATES_INSTALL_KIND", "source")

load_dotenv(ROOT_DIR / ".env")
load_dotenv(DATA_DIR / ".env")  # a .env beside the library also works (handy for the desktop app)

for _d in (DATA_DIR, BOOKS_DIR, IMAGES_DIR, COVERS_DIR, RENDERS_DIR):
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


def get_deep_model() -> str:
    """The Gemini model for heavy tasks. An empty string means 'just use the everyday model'."""
    data = _read_settings_file()
    if "deep_model" in data:
        return str(data["deep_model"] or "").strip()
    return os.environ.get("GEMINI_DEEP_MODEL", DEFAULT_DEEP_MODEL).strip()


def _model_list(value: object) -> list[str]:
    items = value.split(",") if isinstance(value, str) else value if isinstance(value, list) else []
    return [str(m).strip() for m in items if str(m).strip()]


def get_backup_models() -> list[str]:
    """Extra free Gemini models to try when the everyday model is used up. [] turns them off."""
    data = _read_settings_file()
    if "backup_models" in data:
        return _model_list(data["backup_models"])
    env = os.environ.get("GEMINI_BACKUP_MODELS")
    return _model_list(env) if env is not None else list(DEFAULT_BACKUP_MODELS)


def get_groq_key() -> str:
    return (_read_settings_file().get("groq_key") or os.environ.get("GROQ_API_KEY") or "").strip()


def get_groq_models() -> list[str]:
    data = _read_settings_file()
    if "groq_models" in data:
        return _model_list(data["groq_models"])
    env = os.environ.get("GROQ_MODELS")
    return _model_list(env) if env is not None else list(DEFAULT_GROQ_MODELS)


def get_ollama_url() -> str:
    return (_read_settings_file().get("ollama_url") or os.environ.get("OLLAMA_URL") or DEFAULT_OLLAMA_URL).strip().rstrip("/")


def get_local_model() -> str:
    return (_read_settings_file().get("local_model") or os.environ.get("OLLAMA_MODEL") or DEFAULT_LOCAL_MODEL).strip()


def get_flag(name: str, default: bool = True) -> bool:
    """On/off settings: local_easy (Qwen does Define/Simplify), local_fallback (Qwen steps in at Gemini's limit),
    auto_update (check for and download updates by itself)."""
    value = _read_settings_file().get(name)
    return default if value is None else bool(value)


def _choice(data: dict, name: str, choices: tuple[str, ...], default: str) -> str:
    value = data.get(name)
    return value if value in choices else default


def _bounded(data: dict, name: str, default: int, lo: int, hi: int) -> int:
    value = data.get(name)
    if isinstance(value, bool) or not isinstance(value, (int, float, str)):
        return default
    try:
        return max(lo, min(hi, int(value)))
    except ValueError:
        return default


def get_tutor() -> dict:
    """How Socrates answers: answer length, the student's level, and the language to reply in."""
    data = _read_settings_file()
    return {
        "answer_length": _choice(data, "answer_length", ANSWER_LENGTHS, "balanced"),
        "level": _choice(data, "level", LEVELS, ""),
        "language": str(data.get("language") or "").strip()[:MAX_LANGUAGE],
    }


def get_study() -> dict:
    """Study session sizes and how much each new study set holds."""
    data = _read_settings_file()
    out: dict = {name: _bounded(data, name, *limits) for name, limits in SESSION_SIZES.items()}
    out["set_size"] = _choice(data, "set_size", STUDY_SET_SIZES, "standard")
    return out


def save_settings(**values: str | bool | int | list[str] | None) -> None:
    """Save the given settings; None means 'leave unchanged'."""
    data = _read_settings_file()
    for name, value in values.items():
        if value is not None:
            data[name] = value.strip() if isinstance(value, str) else _model_list(value) if isinstance(value, list) else value
    SETTINGS_PATH.write_text(json.dumps(data, indent=2), encoding="utf-8")
