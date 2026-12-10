"""How the built UI is served, and page errors being logged."""
import pytest

from app import main


@pytest.mark.skipif(not (main.FRONTEND_DIST / "index.html").exists(), reason="the UI isn't built")
def test_page_is_never_stale_and_assets_are_kept(client):
    page = client.get("/")
    assert page.status_code == 200 and page.headers["cache-control"] == "no-cache"
    asset = next((main.FRONTEND_DIST / "assets").glob("index-*.js")).name
    r = client.get(f"/assets/{asset}")
    assert r.status_code == 200 and "immutable" in r.headers["cache-control"]
    missing = client.get("/assets/index-gone.js")
    assert missing.status_code == 404 and "immutable" not in missing.headers.get("cache-control", "")


def test_page_errors_are_logged(client):
    main.ERROR_LOG.unlink(missing_ok=True)
    assert client.post("/api/client-error", json={"message": "TypeError: x is undefined", "stack": "at Reader", "url": "http://localhost/#/book/2"}).json()["ok"]
    text = main.ERROR_LOG.read_text(encoding="utf-8")
    assert "TypeError: x is undefined" in text and "#/book/2" in text and "at Reader" in text


def test_health_says_when_the_server_started(client):
    """start.py restarts a server that started before its code last changed."""
    import os

    h = client.get("/api/health").json()
    assert h["ok"] and h["pid"] == os.getpid() and h["started"] == main.STARTED
