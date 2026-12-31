"""What the Android app keeps to open Socrates with the computer off."""
from app import config
from tests.test_phone import a_phone, on  # noqa: F401  (on is a fixture)


def test_the_interface_files_and_their_version(client, monkeypatch, tmp_path):
    (tmp_path / "assets").mkdir()
    (tmp_path / "index.html").write_text("<html>one</html>", encoding="utf-8")
    (tmp_path / "assets" / "index-abc.js").write_text("1", encoding="utf-8")
    (tmp_path / "favicon.svg").write_text("<svg/>", encoding="utf-8")
    monkeypatch.setattr(config, "FRONTEND_DIST", tmp_path)
    first = client.get("/api/offline/ui").json()
    assert first["files"] == ["/assets/index-abc.js", "/favicon.svg", "/index.html"]
    assert len(first["version"]) == 16
    (tmp_path / "index.html").write_text("<html>two</html>", encoding="utf-8")
    assert client.get("/api/offline/ui").json()["version"] != first["version"]


def test_no_interface_built(client, monkeypatch, tmp_path):
    monkeypatch.setattr(config, "FRONTEND_DIST", tmp_path)
    assert client.get("/api/offline/ui").json() == {"version": "", "files": []}


def test_only_a_paired_phone_gets_the_list(on):  # noqa: F811
    p = a_phone()
    assert p.get("/api/offline/ui").status_code == 401
    p.post("/api/phone/pair", json={"code": on.get("/api/phone").json()["code"]})
    assert p.get("/api/offline/ui").status_code == 200
