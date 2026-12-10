"""Download a local model for Ollama ahead of time, with pause and resume, even before Ollama is installed.

Made for slow or patchy internet: stop at any time (or lose the connection) and the next run picks
up where it left off. Every file is checked against its SHA-256 before it is used. When all files
are in, they are moved into Ollama's model folder together with the manifest, exactly where
`ollama pull` would put them, so the model is there the moment Ollama runs.

Until then the files wait in a separate folder, because Ollama deletes files it doesn't recognise
from its own folders when it starts.

    python start.py --get-qwen            (or: python -m app.services.model_download [model])
"""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import sys
import threading
import time
from collections.abc import Callable
from pathlib import Path

import httpx

REGISTRY = "https://registry.ollama.ai"
MANIFEST_TYPE = "application/vnd.docker.distribution.manifest.v2+json"
CHUNK = 1 << 20  # for checking files
NET_CHUNK = 64 << 10  # small, so Pause reacts quickly even on a slow connection
RETRIES = 30
TIMEOUT = httpx.Timeout(30.0, read=60.0)


class DownloadError(Exception):
    pass


class Stopped(Exception):
    pass


def models_dir() -> Path:
    env = os.environ.get("OLLAMA_MODELS")
    return Path(env) if env else Path.home() / ".ollama" / "models"


def _repo_tag(name: str) -> tuple[str, str]:
    """'qwen3.5:4b' -> ('library/qwen3.5', '4b')."""
    repo, _, tag = name.strip().partition(":")
    return (repo if "/" in repo else f"library/{repo}"), (tag or "latest")


def _manifest_path(name: str) -> Path:
    repo, tag = _repo_tag(name)
    return models_dir() / "manifests" / "registry.ollama.ai" / repo / tag


def _staging(name: str) -> Path:
    return models_dir() / "socrates-download" / name.strip().replace(":", "-").replace("/", "_")


def _file_name(digest: str) -> str:
    return digest.replace(":", "-")


def _layers(manifest: dict) -> list[dict]:
    return [manifest["config"], *manifest["layers"]]


def _blob_ok(path: Path, size: int) -> bool:
    return path.is_file() and path.stat().st_size == size


def installed(name: str) -> bool:
    path = _manifest_path(name)
    if not path.is_file():
        return False
    try:
        layers = _layers(json.loads(path.read_bytes()))
    except (ValueError, KeyError):
        return False
    return all(_blob_ok(models_dir() / "blobs" / _file_name(x["digest"]), x["size"]) for x in layers)


def progress(name: str) -> dict:
    """How far the download is, from what's on disk (no network)."""
    staging = _staging(name)
    out = {"model": name, "installed": installed(name), "started": False, "done_bytes": 0, "total_bytes": 0}
    raw = staging / "manifest.json"
    if out["installed"] or not raw.is_file():
        return {**out, **_job_state(name)}
    try:
        layers = _layers(json.loads(raw.read_bytes()))
    except (ValueError, KeyError):
        return {**out, **_job_state(name)}
    done = 0
    for layer in layers:
        staged = staging / _file_name(layer["digest"])
        part = staged.with_name(staged.name + ".part")
        if _blob_ok(models_dir() / "blobs" / staged.name, layer["size"]) or staged.is_file():
            done += layer["size"]
        elif part.is_file():
            done += min(part.stat().st_size, layer["size"])
    out.update(started=True, done_bytes=done, total_bytes=sum(x["size"] for x in layers))
    return {**out, **_job_state(name)}


def _fetch_manifest(client: httpx.Client, name: str, staging: Path) -> bytes:
    repo, tag = _repo_tag(name)
    cached = staging / "manifest.json"
    try:
        r = client.get(f"{REGISTRY}/v2/{repo}/manifests/{tag}", headers={"Accept": MANIFEST_TYPE})
    except httpx.HTTPError as exc:
        if cached.is_file():
            return cached.read_bytes()
        raise DownloadError(f"Could not reach the Ollama model library: {exc}") from exc
    if r.status_code == 404:
        raise DownloadError(f"There is no model called '{name}' in the Ollama library.")
    if r.status_code >= 400:
        if cached.is_file():
            return cached.read_bytes()
        raise DownloadError(f"The Ollama model library answered {r.status_code}.")
    staging.mkdir(parents=True, exist_ok=True)
    cached.write_bytes(r.content)
    return r.content


def _sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        while block := f.read(CHUNK):
            h.update(block)
    return "sha256:" + h.hexdigest()


def _download_blob(
    client: httpx.Client,
    repo: str,
    layer: dict,
    dest: Path,
    on_bytes: Callable[[int], None],
    stop: threading.Event | None,
    sleep: Callable[[float], None],
) -> None:
    size, digest = layer["size"], layer["digest"]
    part = dest.with_name(dest.name + ".part")
    url = f"{REGISTRY}/v2/{repo}/blobs/{digest}"
    for attempt in range(RETRIES):
        have = part.stat().st_size if part.exists() else 0
        if have >= size:
            break
        try:
            headers = {"Range": f"bytes={have}-"} if have else {}
            with client.stream("GET", url, headers=headers) as r:
                if r.status_code >= 400:
                    raise DownloadError(f"The model library answered {r.status_code} for {digest[:19]}.")
                if have and r.status_code != 206:  # the server ignored the range: start this file over
                    have = 0
                with part.open("ab" if have else "wb") as f:
                    for chunk in r.iter_bytes(NET_CHUNK):
                        if stop and stop.is_set():
                            raise Stopped
                        f.write(chunk)
                        on_bytes(len(chunk))
        except (httpx.HTTPError, OSError) as exc:
            if attempt == RETRIES - 1:
                raise DownloadError(f"The download keeps failing ({exc}). Try again later.") from exc
            sleep(min(60, 2**attempt))
    if not part.exists() or part.stat().st_size < size:
        raise DownloadError("The download keeps stopping early. Try again later.")
    if _sha256(part) != digest:
        part.unlink()
        raise DownloadError(f"A downloaded file was damaged ({digest[:19]}), so it was deleted. Run the download again.")
    part.replace(dest)


def download(
    name: str,
    on_progress: Callable[[int, int], None] | None = None,
    stop: threading.Event | None = None,
    client: httpx.Client | None = None,
    sleep: Callable[[float], None] = time.sleep,
) -> None:
    """Download `name` (e.g. 'qwen3.5:4b') and hand it to Ollama. Safe to stop and run again."""
    if installed(name):
        return
    own = client is None
    client = client or httpx.Client(follow_redirects=True, timeout=TIMEOUT)
    try:
        staging = _staging(name)
        raw = _fetch_manifest(client, name, staging)
        manifest = json.loads(raw)
        layers = _layers(manifest)
        total = sum(x["size"] for x in layers)
        state = {"done": progress(name)["done_bytes"]}

        def on_bytes(n: int) -> None:
            state["done"] += n
            if on_progress:
                on_progress(state["done"], total)

        repo, _tag = _repo_tag(name)
        blobs = models_dir() / "blobs"
        for layer in layers:
            staged = staging / _file_name(layer["digest"])
            if staged.is_file() or _blob_ok(blobs / staged.name, layer["size"]):
                continue
            _download_blob(client, repo, layer, staged, on_bytes, stop, sleep)

        # Everything is here and checked: move it where Ollama looks.
        blobs.mkdir(parents=True, exist_ok=True)
        for layer in layers:
            staged = staging / _file_name(layer["digest"])
            if staged.is_file() and not _blob_ok(blobs / staged.name, layer["size"]):
                staged.replace(blobs / staged.name)
        target = _manifest_path(name)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(raw)
        shutil.rmtree(staging, ignore_errors=True)
    finally:
        if own:
            client.close()


# --------------------------------------------------------------------------- background job (Settings button)
_job: dict = {"name": None, "thread": None, "stop": threading.Event(), "error": "", "speed": 0.0}


def _job_state(name: str) -> dict:
    running = _job["name"] == name and _job["thread"] is not None and _job["thread"].is_alive()
    return {"running": running, "speed": _job["speed"] if running else 0.0, "error": _job["error"] if _job["name"] == name else ""}


def start_background(name: str, on_done: Callable[[], None] | None = None) -> None:
    if _job["thread"] is not None and _job["thread"].is_alive():
        return
    stop = threading.Event()
    _job.update(name=name, stop=stop, error="", speed=0.0)
    window: dict = {"t": time.monotonic(), "last": None}

    def on_progress(done: int, _total: int) -> None:  # bytes per second over the last ~2 seconds
        now = time.monotonic()
        if window["last"] is None:
            window.update(t=now, last=done)
        elif now - window["t"] >= 2:
            _job["speed"] = (done - window["last"]) / (now - window["t"])
            window.update(t=now, last=done)

    def run() -> None:
        try:
            download(name, on_progress, stop)
            if on_done:
                on_done()
        except Stopped:
            pass
        except DownloadError as exc:
            _job["error"] = str(exc)
        except Exception as exc:  # noqa: BLE001 - show anything unexpected in Settings
            _job["error"] = f"The download stopped: {exc}"

    _job["thread"] = threading.Thread(target=run, name="model-download", daemon=True)
    _job["thread"].start()


def stop_background() -> None:
    _job["stop"].set()
    if _job["thread"] is not None:
        _job["thread"].join(timeout=5)


# --------------------------------------------------------------------------- command line
def _gb(n: int) -> str:
    return f"{n / 1e9:.2f} GB"


def main(argv: list[str]) -> int:
    from .. import config

    name = argv[0] if argv else config.get_local_model()
    if installed(name):
        print(f"{name} is already downloaded.")
    else:
        print(f"Downloading {name} for local Qwen. Press Ctrl+C to pause; run this again to continue.\n")
        last = {"t": 0.0, "done": None, "t0": time.monotonic()}

        def show(done: int, total: int) -> None:
            now = time.monotonic()
            if now - last["t"] < 1 and done < total:
                return
            if last["done"] is None:
                last.update(done=done, t0=now)
            speed = (done - last["done"]) / max(now - last["t0"], 1e-6)
            pct = 100 * done / total if total else 0
            print(f"\r  {_gb(done)} of {_gb(total)}  ({pct:4.1f}%)  {speed / 1e3:7.0f} KB/s   ", end="", flush=True)
            last["t"] = now

        try:
            download(name, show)
        except KeyboardInterrupt:
            print("\n\nPaused. Run the same command again to continue from here.")
            return 1
        except DownloadError as exc:
            print(f"\n\n{exc}")
            return 1
        print(f"\n\n{name} is downloaded and checked.")
    ollama = shutil.which("ollama") or (Path(os.environ.get("LOCALAPPDATA", "")) / "Programs" / "Ollama" / "ollama.exe").is_file()
    if ollama:
        print("Ollama is installed, so Socrates will use the model straight away (press the refresh button in Settings).")
    else:
        print("Next: install Ollama from https://ollama.com/download. The model will be ready the moment Ollama runs.")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
