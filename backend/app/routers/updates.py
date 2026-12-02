"""Settings > Updates. The desktop app installs a downloaded update itself (desktop/socrates_desktop.py)."""
from __future__ import annotations

from fastapi import APIRouter, HTTPException

from .. import config
from ..services import updates

router = APIRouter(prefix="/api/updates", tags=["updates"])


@router.get("")
def update_status() -> dict:
    """Where updates stand. With automatic updates on, this also starts a check when the last one is old,
    and the download when a new version turns up."""
    if config.get_flag("auto_update"):
        updates.check_in_background(then_download=True)
    return updates.status()


@router.post("/check")
def check_now() -> dict:
    updates.check_in_background(force=True, then_download=config.get_flag("auto_update"))
    return updates.status()


@router.post("/download")
def start_download() -> dict:
    if config.INSTALL_KIND != "installer":
        raise HTTPException(400, "Only the installed version of Socrates can update itself.")
    if not updates.can_download():
        raise HTTPException(400, "There's no newer version to download.")
    updates.start_download()
    return updates.status()


@router.delete("/download")
def stop_download() -> dict:
    updates.stop_download()
    return updates.status()
