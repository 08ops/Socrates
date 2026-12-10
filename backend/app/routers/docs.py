"""The Privacy Policy, Terms of Use and licences, read in the app (Settings > About). They ship with the app,
so they can be read offline and always match the version installed."""
from __future__ import annotations

import os
from pathlib import Path

from fastapi import APIRouter, HTTPException

from .. import config

router = APIRouter(prefix="/api/docs", tags=["docs"])

DOCS = {
    "privacy": ("Privacy Policy", "PRIVACY.md"),
    "terms": ("Terms of Use", "TERMS.md"),
    "license": ("MIT License", "LICENSE"),
    "notices": ("Third-party notices", "THIRD_PARTY_NOTICES.md"),
}


def docs_dir() -> Path:
    """Beside the source code, or the docs folder inside the Windows app (set by desktop/socrates_desktop.py)."""
    return Path(os.environ.get("SOCRATES_DOCS_DIR") or config.ROOT_DIR)


@router.get("/{name}")
def read_doc(name: str) -> dict:
    if name not in DOCS:
        raise HTTPException(404, "No such document")
    title, file = DOCS[name]
    path = docs_dir() / file
    if not path.is_file():
        raise HTTPException(404, f"{title} isn't included in this copy of Socrates.")
    text = path.read_text(encoding="utf-8")
    return {"title": title, "text": text, "markdown": file.endswith(".md")}
