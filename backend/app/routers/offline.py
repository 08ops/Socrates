"""What the Android app keeps to open Socrates with the computer off: the interface's files (see mobile/README.md).

The app downloads these, the kept books' files and their notes while it can reach the computer, and serves them
itself when it can't (the page keeps the rest: services aren't involved).
"""
from __future__ import annotations

import hashlib

from fastapi import APIRouter

from .. import config

router = APIRouter(tags=["offline"])


@router.get("/api/offline/ui")
def offline_ui() -> dict:
    """The built interface's files as the paths they're served at, and a version that changes with the build."""
    dist = config.FRONTEND_DIST
    index = dist / "index.html"
    if not index.exists():
        return {"version": "", "files": []}
    files = sorted("/" + p.relative_to(dist).as_posix() for p in dist.rglob("*") if p.is_file())
    return {"version": hashlib.sha256(index.read_bytes()).hexdigest()[:16], "files": files}
