"""Updates for the desktop app: find a newer release on GitHub, download its installer, and get it ready.

A release is a GitHub release on UPDATE_REPO tagged like v1.1.0, with the installer that desktop/build.py makes
(Socrates-Setup-1.1.0.exe) attached. Socrates checks at start-up (at most every CHECK_EVERY seconds) and from
Settings > Updates. The installer downloads in the background, resumes after a lost connection, and is checked
against the size and SHA-256 that GitHub lists for it. desktop/socrates_desktop.py then runs it once Socrates
has closed, and opens Socrates again.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import threading
import time
from collections.abc import Callable
from pathlib import Path

import httpx

from .. import config

UPDATE_REPO = os.environ.get("SOCRATES_UPDATE_REPO", "08ops/Socrates")
API_BASE = os.environ.get("SOCRATES_UPDATE_API", "https://api.github.com").rstrip("/")
DOWNLOAD_BASE = os.environ.get("SOCRATES_UPDATE_DOWNLOADS", "https://github.com").rstrip("/")
CHECK_EVERY = 6 * 3600
ASSET = re.compile(r"^Socrates-Setup-(\d+\.\d+\.\d+)\.exe$")
MAX_NOTES = 20_000
NET_CHUNK = 64 << 10
RETRIES = 20
TIMEOUT = httpx.Timeout(20.0, read=60.0)
HEADERS = {"Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28"}


class UpdateError(Exception):
    pass


class Stopped(Exception):
    pass


def parse_version(text: str | None) -> tuple[int, int, int] | None:
    m = re.fullmatch(r"v?(\d+)\.(\d+)\.(\d+)", (text or "").strip())
    return (int(m[1]), int(m[2]), int(m[3])) if m else None


def is_newer(version: str | None, than: str | None) -> bool:
    new, old = parse_version(version), parse_version(than)
    return bool(new and old and new > old)


def updates_dir() -> Path:
    return config.DATA_DIR / "updates"


def _user_agent() -> str:
    return f"Socrates-Updater/{config.APP_VERSION or 'source'}"


def _new_client() -> httpx.Client:
    return httpx.Client(follow_redirects=True, timeout=TIMEOUT, headers={"User-Agent": _user_agent()})


# --------------------------------------------------------------------------- checking
def read_release(data: dict) -> dict | None:
    """The parts of a GitHub release Socrates needs, or None if it isn't a usable release."""
    version = parse_version(data.get("tag_name"))
    if not version or data.get("draft") or data.get("prerelease"):
        return None
    text = ".".join(map(str, version))
    asset = None
    for a in data.get("assets") or []:
        m = ASSET.match(a.get("name") or "")
        url = a.get("browser_download_url") or ""
        if m and m[1] == text and url.startswith(f"{DOWNLOAD_BASE}/{UPDATE_REPO}/releases/download/"):
            digest = a.get("digest") or ""
            asset = {
                "name": a["name"],
                "url": url,
                "size": int(a.get("size") or 0),
                "sha256": digest.removeprefix("sha256:").lower() if digest.startswith("sha256:") else "",
            }
            break
    return {
        "version": text,
        "notes": (data.get("body") or "")[:MAX_NOTES],
        "published_at": data.get("published_at") or "",
        "url": data.get("html_url") or f"{DOWNLOAD_BASE}/{UPDATE_REPO}/releases",
        "asset": asset,
    }


def _github(client: httpx.Client, path: str) -> httpx.Response | None:
    """GET a path of the repo's API; None on 404."""
    try:
        r = client.get(f"{API_BASE}/repos/{UPDATE_REPO}/{path}", headers={**HEADERS, "User-Agent": _user_agent()})
    except httpx.HTTPError as exc:
        raise UpdateError("Couldn't reach GitHub to check for updates. Check your internet connection.") from exc
    if r.status_code == 404:
        return None
    if r.status_code in (403, 429):
        raise UpdateError("GitHub is limiting update checks from this network for now. Try again in an hour.")
    if r.status_code >= 400:
        raise UpdateError(f"GitHub answered {r.status_code} when checking for updates.")
    return r


def fetch_latest(client: httpx.Client) -> dict | None:
    """The newest published desktop release, or None if there is none yet.

    The phone apps have releases of their own (tagged like mobile-1.14.0), kept from being the repo's "latest".
    Should one become it anyway, the newest desktop release in the list is used instead.
    """
    r = _github(client, "releases/latest")
    if r is None:
        return None
    if release := read_release(r.json()):
        return release
    listed = _github(client, "releases?per_page=30")
    releases = [x for x in map(read_release, listed.json() if listed is not None else []) if x]
    return max(releases, key=lambda x: parse_version(x["version"]), default=None)


# --------------------------------------------------------------------------- state shared with the API
_lock = threading.Lock()
_state: dict = {
    "checked_at": 0.0,
    "checking": False,
    "error": "",
    "release": None,
    "thread": None,
    "dl_thread": None,
    "dl_stop": threading.Event(),
    "dl_done": 0,
    "dl_speed": 0.0,
    "dl_error": "",
}


def check(client: httpx.Client | None = None) -> dict | None:
    """Ask GitHub now. Stores and returns the latest release (None if there are no releases)."""
    own = client is None
    client = client or _new_client()
    try:
        release = fetch_latest(client)
        with _lock:
            _state.update(release=release, error="", checked_at=time.time())
        clean_up()
        return release
    except UpdateError as exc:
        with _lock:
            _state.update(error=str(exc), checked_at=time.time())
        return None
    finally:
        if own:
            client.close()


def check_in_background(force: bool = False, then_download: bool = False) -> None:
    """Check unless a check is running or one finished recently. Optionally start the download after.
    A copy from the Microsoft Store never checks: the Store updates it."""
    if config.INSTALL_KIND == "store":
        return
    with _lock:
        busy = _state["thread"] is not None and _state["thread"].is_alive()
        fresh = time.time() - _state["checked_at"] < CHECK_EVERY
        if busy or (fresh and not force):
            return
        _state.update(checking=True)

    def run() -> None:
        try:
            check()
            if then_download and can_download() and not _ready_info():
                start_download()  # before "checking" ends, so Settings keeps following along
        finally:
            with _lock:
                _state.update(checking=False)

    _state["thread"] = threading.Thread(target=run, name="update-check", daemon=True)
    _state["thread"].start()


def available() -> bool:
    release = _state["release"]
    return config.INSTALL_KIND != "store" and bool(release and is_newer(release["version"], config.APP_VERSION))


def can_download() -> bool:
    release = _state["release"]
    return config.INSTALL_KIND == "installer" and available() and bool(release["asset"])


# --------------------------------------------------------------------------- downloading
def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def _ready_file() -> Path:
    return updates_dir() / "ready.json"


def download(
    release: dict,
    on_bytes: Callable[[int], None] | None = None,
    stop: threading.Event | None = None,
    client: httpx.Client | None = None,
    sleep: Callable[[float], None] = time.sleep,
) -> Path:
    """Download the release's installer into updates_dir(), resuming a part already there. Returns its path."""
    asset = release.get("asset")
    if not asset:
        raise UpdateError("This release has no installer attached.")
    if not ASSET.match(asset["name"]) or not asset["url"].startswith(f"{DOWNLOAD_BASE}/{UPDATE_REPO}/releases/download/"):
        raise UpdateError("The update isn't from Socrates' releases, so it wasn't downloaded.")
    folder = updates_dir()
    folder.mkdir(parents=True, exist_ok=True)
    dest = folder / asset["name"]
    part = folder / (asset["name"] + ".part")
    size = asset["size"]
    own = client is None
    client = client or _new_client()
    try:
        for attempt in range(RETRIES):
            have = part.stat().st_size if part.exists() else 0
            if size and have >= size:
                break
            try:
                headers = {"Range": f"bytes={have}-"} if have else {}
                with client.stream("GET", asset["url"], headers=headers) as r:
                    if r.status_code == 416:  # already complete
                        break
                    if r.status_code >= 400:
                        raise UpdateError(f"GitHub answered {r.status_code} for the update.")
                    if have and r.status_code != 206:  # the server ignored the range: start over
                        have = 0
                    with part.open("ab" if have else "wb") as f:
                        for chunk in r.iter_bytes(NET_CHUNK):
                            if stop and stop.is_set():
                                raise Stopped
                            f.write(chunk)
                            if on_bytes:
                                on_bytes(len(chunk))
                if not size:
                    break  # no size to aim for: one complete response is the file
            except (httpx.HTTPError, OSError) as exc:
                if attempt == RETRIES - 1:
                    raise UpdateError(f"The update download keeps failing ({exc}). Try again later.") from exc
                sleep(min(60, 2**attempt))
        got = part.stat().st_size if part.exists() else 0
        if size and got != size:
            if got > size:
                part.unlink()
            raise UpdateError("The update download stopped early. Try again.")
        digest = _sha256(part)
        if asset["sha256"] and digest != asset["sha256"]:
            part.unlink()
            raise UpdateError("The downloaded update didn't match GitHub's fingerprint, so it was deleted. Try again.")
        part.replace(dest)
        _ready_file().write_text(json.dumps({"version": release["version"], "file": dest.name, "size": got, "sha256": digest}), encoding="utf-8")
        return dest
    finally:
        if own:
            client.close()


def start_download() -> None:
    with _lock:
        if _state["dl_thread"] is not None and _state["dl_thread"].is_alive():
            return
        release = _state["release"]
        stop = threading.Event()
        part = updates_dir() / (release["asset"]["name"] + ".part") if release and release.get("asset") else None
        _state.update(dl_stop=stop, dl_error="", dl_speed=0.0, dl_done=part.stat().st_size if part and part.exists() else 0)
    window = {"t": time.monotonic(), "last": _state["dl_done"]}

    def on_bytes(n: int) -> None:
        _state["dl_done"] += n
        now = time.monotonic()
        if now - window["t"] >= 2:
            _state["dl_speed"] = (_state["dl_done"] - window["last"]) / (now - window["t"])
            window.update(t=now, last=_state["dl_done"])

    def run() -> None:
        try:
            download(release, on_bytes, stop)
        except Stopped:
            pass
        except UpdateError as exc:
            _state["dl_error"] = str(exc)
        except Exception as exc:  # noqa: BLE001 - show anything unexpected in Settings
            _state["dl_error"] = f"The update download stopped: {exc}"

    _state["dl_thread"] = threading.Thread(target=run, name="update-download", daemon=True)
    _state["dl_thread"].start()


def stop_download() -> None:
    _state["dl_stop"].set()
    thread = _state["dl_thread"]
    if thread is not None:
        thread.join(timeout=5)


def _ready_info() -> dict | None:
    try:
        info = json.loads(_ready_file().read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    path = updates_dir() / str(info.get("file", ""))
    ok = (
        ASSET.match(path.name)
        and ASSET.match(path.name)[1] == info.get("version")
        and is_newer(info.get("version"), config.APP_VERSION)
        and path.is_file()
        and path.stat().st_size == info.get("size")
    )
    return {**info, "path": path} if ok else None


def ready_installer() -> Path | None:
    """The downloaded installer, if it is newer than this copy and still exactly what was downloaded."""
    info = _ready_info()
    if not info or _sha256(info["path"]) != info["sha256"]:
        return None
    return info["path"]


def clean_up() -> None:
    """Remove downloads that are no longer needed: old versions, and parts of anything but the latest release."""
    folder = updates_dir()
    if not folder.is_dir():
        return
    keep = None
    release = _state["release"]
    if release and release.get("asset") and is_newer(release["version"], config.APP_VERSION):
        keep = release["asset"]["name"]
    ready = _ready_info()
    for f in folder.iterdir():
        if f.name == "ready.json":
            if not ready:
                f.unlink(missing_ok=True)
            continue
        if f.name in (keep, keep and keep + ".part") or (ready and f == ready["path"]):
            continue
        if f.is_file():
            f.unlink(missing_ok=True)


# --------------------------------------------------------------------------- what Settings shows
def status() -> dict:
    release = _state["release"]
    dl_running = _state["dl_thread"] is not None and _state["dl_thread"].is_alive()
    ready = _ready_info()
    return {
        "current": config.APP_VERSION,
        "kind": config.INSTALL_KIND,
        "checking": _state["checking"],
        "checked_at": _state["checked_at"],
        "error": _state["error"],
        "latest": {k: v for k, v in release.items() if k != "asset"} | {"size": release["asset"]["size"] if release["asset"] else 0} if release else None,
        "available": available(),
        "download": {
            "running": dl_running,
            "done_bytes": _state["dl_done"],
            "total_bytes": release["asset"]["size"] if release and release.get("asset") else 0,
            "speed": _state["dl_speed"] if dl_running else 0.0,
            "error": _state["dl_error"],
            "ready": bool(ready and release and ready.get("version") == release["version"]) or bool(ready and not release),
        },
        "auto": config.get_flag("auto_update"),
    }
