"""Updates: finding a newer release on GitHub, downloading its installer, and running it."""
import hashlib
import importlib
import os
import subprocess
import sys
import time
from pathlib import Path

import httpx
import pytest

from app import config
from app.services import updates

INSTALLER = b"MZ fake installer " * 5000
REPO = updates.UPDATE_REPO
DL = f"{updates.DOWNLOAD_BASE}/{REPO}/releases/download"


def release_json(tag="v1.1.0", asset_name="Socrates-Setup-1.1.0.exe", body=b"", url=None, digest=True, **extra):
    data = INSTALLER if not body else body
    asset = {"name": asset_name, "size": len(data), "browser_download_url": url or f"{DL}/{tag}/{asset_name}"}
    if digest:
        asset["digest"] = "sha256:" + hashlib.sha256(data).hexdigest()
    return {"tag_name": tag, "body": "- Faster search", "published_at": "2026-12-02T10:00:00Z", "html_url": "https://example/rel", "assets": [asset], **extra}


def transport(release=None, status=200, data=INSTALLER, ranges=True, fail_first=0):
    calls = {"downloads": 0}

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/releases/latest"):
            return httpx.Response(status, json=release or {})
        calls["downloads"] += 1
        if calls["downloads"] <= fail_first:
            return httpx.Response(200, content=data[: len(data) // 3], headers={"Content-Length": str(len(data))})
        start = 0
        if ranges and (r := request.headers.get("Range")):
            start = int(r.removeprefix("bytes=").rstrip("-"))
            return httpx.Response(206, content=data[start:])
        return httpx.Response(200, content=data)

    return httpx.MockTransport(handler), calls


@pytest.fixture
def setup(monkeypatch, tmp_path):
    monkeypatch.setattr(config, "DATA_DIR", tmp_path)
    monkeypatch.setattr(config, "SETTINGS_PATH", tmp_path / "settings.json")
    monkeypatch.setattr(config, "APP_VERSION", "1.0.0")
    monkeypatch.setattr(config, "INSTALL_KIND", "installer")
    monkeypatch.setitem(updates._state, "release", None)
    monkeypatch.setitem(updates._state, "checked_at", 0.0)
    monkeypatch.setitem(updates._state, "error", "")
    return tmp_path


def test_versions():
    assert updates.parse_version("v1.2.3") == (1, 2, 3)
    assert updates.parse_version("1.10.0") == (1, 10, 0)
    assert updates.parse_version("v1.2") is None and updates.parse_version("beta") is None
    assert updates.is_newer("1.10.0", "1.9.9") and not updates.is_newer("1.0.0", "1.0.0")
    assert not updates.is_newer("2.0.0", "")  # a copy run from source never updates itself


def test_check_finds_a_newer_release(setup):
    mock, _ = transport(release_json())
    with httpx.Client(transport=mock) as c:
        release = updates.check(c)
    assert release["version"] == "1.1.0" and release["asset"]["size"] == len(INSTALLER)
    s = updates.status()
    assert s["available"] and s["latest"]["notes"] == "- Faster search" and s["error"] == ""


def test_same_version_is_not_an_update(setup):
    mock, _ = transport(release_json(tag="v1.0.0", asset_name="Socrates-Setup-1.0.0.exe"))
    with httpx.Client(transport=mock) as c:
        updates.check(c)
    assert not updates.status()["available"]


def test_no_releases_yet(setup):
    mock, _ = transport(status=404)
    with httpx.Client(transport=mock) as c:
        assert updates.check(c) is None
    assert updates.status()["error"] == "" and not updates.status()["available"]


def test_rate_limit_is_explained(setup):
    mock, _ = transport(status=403)
    with httpx.Client(transport=mock) as c:
        updates.check(c)
    assert "limiting" in updates.status()["error"]


@pytest.mark.parametrize(
    "release",
    [
        release_json(asset_name="Socrates-Setup-1.0.9.exe"),  # the installer doesn't match the tag
        release_json(asset_name="Other.exe"),
        release_json(url="https://evil.example/Socrates-Setup-1.1.0.exe"),  # not from this repo's releases
    ],
)
def test_only_the_matching_installer_from_this_repo_is_used(release):
    assert updates.read_release(release)["asset"] is None


def test_a_phone_release_marked_latest_is_passed_over(setup):
    phones = {"tag_name": "mobile-1.15.0", "body": "- Android", "assets": [{"name": "Socrates-Android-1.15.0.apk"}]}
    listed = [phones, release_json(tag="v1.2.0", asset_name="Socrates-Setup-1.2.0.exe"), release_json()]

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path.endswith("/releases/latest"):
            return httpx.Response(200, json=phones)
        assert request.url.path.endswith("/releases")
        return httpx.Response(200, json=listed)

    with httpx.Client(transport=httpx.MockTransport(handler)) as c:
        release = updates.check(c)
    assert release["version"] == "1.2.0" and release["asset"]["name"] == "Socrates-Setup-1.2.0.exe"
    assert updates.status()["available"]


def test_drafts_and_prereleases_are_ignored():
    assert updates.read_release(release_json(prerelease=True)) is None
    assert updates.read_release(release_json(draft=True)) is None


def test_download_resumes_and_is_verified(setup):
    release = updates.read_release(release_json())
    mock, calls = transport(fail_first=1)  # the first response stops a third of the way in
    with httpx.Client(transport=mock) as c:
        path = updates.download(release, client=c, sleep=lambda _s: None)
    assert calls["downloads"] == 2  # the second request picked up where the first stopped
    assert path.read_bytes() == INSTALLER
    assert updates.ready_installer() == path


def test_damaged_download_is_deleted(setup):
    release = updates.read_release(release_json())
    mock, _ = transport(data=INSTALLER[:-5] + b"XXXXX")
    with httpx.Client(transport=mock) as c, pytest.raises(updates.UpdateError, match="fingerprint"):
        updates.download(release, client=c, sleep=lambda _s: None)
    assert not list((setup / "updates").glob("*.exe*"))
    assert updates.ready_installer() is None


def test_installer_changed_on_disk_is_not_run(setup):
    release = updates.read_release(release_json())
    mock, _ = transport()
    with httpx.Client(transport=mock) as c:
        path = updates.download(release, client=c)
    path.write_bytes(INSTALLER[:-1] + b"!")  # same size, different bytes
    assert updates.ready_installer() is None


def test_old_downloads_are_removed_once_installed(setup, monkeypatch):
    release = updates.read_release(release_json())
    mock, _ = transport()
    with httpx.Client(transport=mock) as c:
        path = updates.download(release, client=c)
    monkeypatch.setattr(config, "APP_VERSION", "1.1.0")  # the update was installed
    updates.clean_up()
    assert not path.exists() and not (setup / "updates" / "ready.json").exists()


def test_api(client, setup, monkeypatch):
    mock, _ = transport(release_json())
    monkeypatch.setattr(updates, "_new_client", lambda: httpx.Client(transport=mock))
    client.post("/api/updates/check")
    for _ in range(100):
        s = client.get("/api/updates").json()
        if not s["checking"] and s["download"]["ready"]:
            break
        time.sleep(0.05)
    assert s["available"] and s["latest"]["version"] == "1.1.0"
    assert s["download"]["ready"]  # automatic updates are on by default, so it downloaded too
    assert client.put("/api/settings", json={"auto_update": False}).status_code == 200
    assert client.get("/api/updates").json()["auto"] is False


def test_download_needs_the_installed_version(client, setup, monkeypatch):
    monkeypatch.setattr(config, "INSTALL_KIND", "portable")
    assert client.post("/api/updates/download").status_code == 400


def test_the_store_copy_never_looks_for_updates(client, setup, monkeypatch):
    mock, _ = transport(release_json())
    with httpx.Client(transport=mock) as c:
        updates.check(c)  # a newer release is known...
    monkeypatch.setattr(config, "INSTALL_KIND", "store")
    monkeypatch.setattr(updates, "_new_client", lambda: pytest.fail("the Store's copy must not ask GitHub"))
    s = client.post("/api/updates/check").json()
    assert s["kind"] == "store" and not s["available"] and not s["checking"]  # ...but the Store updates this copy
    assert client.get("/api/updates").json()["available"] is False
    assert client.post("/api/updates/download").status_code == 400


# --------------------------------------------------------------------------- the desktop side
DESKTOP = Path(__file__).resolve().parents[2] / "desktop"


@pytest.fixture
def desktop():
    sys.path.insert(0, str(DESKTOP))
    return importlib.import_module("socrates_desktop")


def test_updater_script_quotes_paths(desktop):
    script = desktop.updater_script(123, Path(r"C:\Users\O'Neil\Socrates-Setup-1.1.0.exe"), Path(r"C:\Apps\Socrates.exe"))
    assert "Wait-Process -Id 123" in script
    assert r"'C:\Users\O''Neil\Socrates-Setup-1.1.0.exe'" in script
    assert "'/SILENT'" in script and script.rstrip().endswith(r"'C:\Apps\Socrates.exe'")


@pytest.mark.skipif(os.name != "nt", reason="the updater runs on Windows")
def test_updater_outlives_socrates_then_installs_and_reopens(tmp_path):
    """The real PowerShell helper, started by a stand-in Socrates that then closes, as the real one does."""
    log = tmp_path / "log.txt"
    installer = tmp_path / "fake setup.cmd"
    installer.write_text(f'@echo installer %* >> "{log}"\n', encoding="utf-8")
    app = tmp_path / "fake app.cmd"
    app.write_text(f'@echo app >> "{log}"\n', encoding="utf-8")
    socrates = (
        "import sys, time; sys.path.insert(0, sys.argv[1]); import socrates_desktop as d; from pathlib import Path; "
        "d.launch_installer(Path(sys.argv[2]), Path(sys.argv[3])); open(sys.argv[4], 'w').write('closing'); time.sleep(1.5)"
    )
    marker = tmp_path / "closed.txt"
    env = {**os.environ, "SOCRATES_DATA_DIR": str(tmp_path / "data")}
    started = time.time()
    subprocess.run([sys.executable, "-c", socrates, str(DESKTOP), str(installer), str(app), str(marker)], env=env, check=True, timeout=60)
    closed = time.time()
    for _ in range(300):
        if log.exists() and "app" in log.read_text():
            break
        time.sleep(0.1)
    lines = log.read_text().splitlines()
    assert lines[0].startswith("installer /SILENT") and lines[1].strip() == "app"
    assert log.stat().st_mtime >= closed - 0.5 >= started  # the installer only ran once "Socrates" had closed
