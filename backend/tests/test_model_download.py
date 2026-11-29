"""Downloading a local model ahead of time, against a fake Ollama model library."""
import hashlib
import json
import threading

import httpx
import pytest

from app.services import model_download as md

NAME = "qwen-test:4b"
BLOBS = {"config": b'{"model_format":"gguf"}', "model": bytes(range(256)) * 40, "template": b"{{ .Prompt }}"}


def digest(data: bytes) -> str:
    return "sha256:" + hashlib.sha256(data).hexdigest()


MANIFEST = json.dumps(
    {
        "schemaVersion": 2,
        "config": {"digest": digest(BLOBS["config"]), "size": len(BLOBS["config"])},
        "layers": [{"digest": digest(BLOBS[k]), "size": len(BLOBS[k])} for k in ("model", "template")],
    }
).encode()
BY_DIGEST = {digest(v): v for v in BLOBS.values()}


@pytest.fixture
def ollama_dir(tmp_path, monkeypatch):
    monkeypatch.setenv("OLLAMA_MODELS", str(tmp_path / "models"))
    return tmp_path / "models"


@pytest.fixture
def server():
    state = {"requests": [], "drop_once": set(), "corrupt": set()}

    def handler(request: httpx.Request) -> httpx.Response:
        state["requests"].append(request)
        path = request.url.path
        if path == "/v2/library/qwen-test/manifests/4b":
            return httpx.Response(200, content=MANIFEST)
        d = path.rsplit("/", 1)[-1]
        if d not in BY_DIGEST:
            return httpx.Response(404)
        if d in state["drop_once"]:
            state["drop_once"].discard(d)
            raise httpx.ReadError("connection reset")
        data = b"x" * len(BY_DIGEST[d]) if d in state["corrupt"] else BY_DIGEST[d]
        if rng := request.headers.get("range"):
            start = int(rng.removeprefix("bytes=").rstrip("-"))
            return httpx.Response(206, content=data[start:])
        return httpx.Response(200, content=data)

    state["client"] = httpx.Client(transport=httpx.MockTransport(handler))
    return state


def run(server, **kw):
    md.download(NAME, client=server["client"], sleep=lambda s: None, **kw)


def test_download_puts_everything_where_ollama_looks(ollama_dir, server):
    run(server)
    assert md.installed(NAME)
    assert (ollama_dir / "manifests/registry.ollama.ai/library/qwen-test/4b").read_bytes() == MANIFEST
    for data in BLOBS.values():
        assert (ollama_dir / "blobs" / digest(data).replace(":", "-")).read_bytes() == data
    assert not (ollama_dir / "socrates-download").exists() or not any((ollama_dir / "socrates-download").iterdir())
    assert md.progress(NAME)["installed"]
    run(server)  # nothing left to do
    assert len(server["requests"]) == 4


def test_a_paused_download_resumes_from_where_it_stopped(ollama_dir, server, monkeypatch):
    monkeypatch.setattr(md, "NET_CHUNK", 1000)
    stop = threading.Event()
    seen = []

    def pause_after_first_chunk(done, total):
        seen.append((done, total))
        if len(seen) == 2:
            stop.set()

    with pytest.raises(md.Stopped):
        run(server, on_progress=pause_after_first_chunk, stop=stop)
    p = md.progress(NAME)
    assert p["started"] and not p["installed"] and 0 < p["done_bytes"] < p["total_bytes"] == sum(map(len, BLOBS.values()))

    server["requests"].clear()
    run(server)
    assert md.installed(NAME)
    model_request = next(r for r in server["requests"] if r.url.path.endswith(digest(BLOBS["model"])))
    assert model_request.headers["range"].startswith("bytes=") and model_request.headers["range"] != "bytes=0-"


def test_a_dropped_connection_is_retried(ollama_dir, server):
    server["drop_once"].add(digest(BLOBS["model"]))
    run(server)
    assert md.installed(NAME)


def test_a_damaged_file_is_thrown_away_and_nothing_is_installed(ollama_dir, server):
    server["corrupt"].add(digest(BLOBS["model"]))
    with pytest.raises(md.DownloadError, match="damaged"):
        run(server)
    assert not md.installed(NAME)
    assert not (ollama_dir / "manifests").exists()
    assert not list((ollama_dir / "socrates-download").rglob("*.part"))


def test_an_unknown_model_gives_a_clear_message(ollama_dir, server):
    with pytest.raises(md.DownloadError, match="no model called"):
        md.download("nope:1b", client=server["client"], sleep=lambda s: None)


def test_model_names_map_to_ollama_paths(ollama_dir):
    assert md._repo_tag("qwen3.5:4b") == ("library/qwen3.5", "4b")
    assert md._repo_tag("someone/model") == ("someone/model", "latest")
    assert md.progress("qwen3.5:4b") == {
        "model": "qwen3.5:4b", "installed": False, "started": False, "done_bytes": 0, "total_bytes": 0,
        "running": False, "speed": 0.0, "error": "",
    }
