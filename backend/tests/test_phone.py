"""Phone access: only paired phones get in on the phone port, and never to what changes the computer."""
import socket
import threading

import pytest
from fastapi.testclient import TestClient

from app.main import app
from app.routers.phone import _device_name
from app.services import phone

ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 7 Build/UQ1A.240205.004; wv) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36"


@pytest.fixture
def on(monkeypatch, tmp_path):
    """Phone access turned on (without really listening on the network)."""
    monkeypatch.setattr(phone, "STATE_PATH", tmp_path / "phone.json")
    monkeypatch.setattr(phone, "start", lambda: phone._run.update(server=object()))
    monkeypatch.setattr(phone, "stop", lambda: phone._run.update(server=None, code="", failures=0))
    computer = TestClient(app)
    assert computer.put("/api/phone", json={"enabled": True}).json()["running"]
    yield computer
    computer.put("/api/phone", json={"enabled": False})


def a_phone() -> TestClient:
    return TestClient(app, base_url=f"http://testserver:{phone.PORT}", follow_redirects=False, headers={"User-Agent": ANDROID})


def test_status_and_turning_on(on):
    s = on.get("/api/phone").json()
    assert s["enabled"] and s["port"] == phone.PORT and s["devices"] == []
    assert len(s["code"]) == 6 and s["code"].isdigit()
    assert on.post("/api/phone/code").json()["code"] != ""
    off = on.put("/api/phone", json={"enabled": False}).json()
    assert not off["enabled"] and not off["running"] and off["code"] == ""


def test_unpaired_phone_is_sent_to_pair(on):
    p = a_phone()
    assert p.get("/api/books").status_code == 401
    r = p.get("/")
    assert r.status_code == 303 and r.headers["location"] == "/pair"
    page = p.get("/pair")
    assert page.status_code == 200 and "Pairing code" in page.text


def test_pairing(on):
    p = a_phone()
    code = on.get("/api/phone").json()["code"]
    wrong = "000000" if code != "000000" else "111111"
    assert p.post("/api/phone/pair", json={"code": wrong}).status_code == 403
    r = p.post("/api/phone/pair", json={"code": code})
    assert r.status_code == 200 and phone.COOKIE in r.cookies
    assert p.get("/api/books").status_code == 200
    assert p.get("/").status_code != 303
    # the code is used up: another phone can't pair with it
    assert a_phone().post("/api/phone/pair", json={"code": code}).status_code == 403
    devices = on.get("/api/phone").json()["devices"]
    assert [d["name"] for d in devices] == ["Pixel 7"]
    assert "token" not in devices[0]
    assert r.cookies[phone.COOKIE] not in phone.STATE_PATH.read_text()  # kept hashed


def test_a_phone_can_keep_socrates_on_its_home_screen(on):
    p = a_phone()
    page = p.get("/pair").text
    assert 'rel="apple-touch-icon"' in page and 'rel="manifest"' in page
    for path in ("/apple-touch-icon.png", "/manifest.webmanifest", "/icon-512.png"):
        assert p.get(path).status_code not in (303, 401), path  # not held back for pairing
    # Kept from the pairing page and opened once paired: on to the library.
    p.post("/api/phone/pair", json={"code": on.get("/api/phone").json()["code"]})
    r = p.get("/pair")
    assert r.status_code == 303 and r.headers["location"] == "/"


def test_the_qr_link_pairs_a_phone_and_passes_a_paired_one_by(on):
    code = on.get("/api/phone").json()["code"]
    p = a_phone()
    r = p.get(f"/pair?code={code}")  # what the QR in Connect a phone holds
    assert r.status_code == 200 and "URLSearchParams(location.search).get('code')" in r.text
    p.post("/api/phone/pair", json={"code": code})  # what the page then does
    assert p.get("/api/books").status_code == 200
    # A phone already paired scanning it again goes on to the library and leaves the new code unused.
    fresh = on.get("/api/phone").json()["code"]
    r = p.get(f"/pair?code={fresh}")
    assert r.status_code == 303 and r.headers["location"] == "/"
    assert on.get("/api/phone").json()["code"] == fresh


def test_paired_phone_cannot_change_the_computer(on):
    p = a_phone()
    p.post("/api/phone/pair", json={"code": on.get("/api/phone").json()["code"]})
    assert p.get("/api/phone").status_code == 403
    assert p.put("/api/phone", json={"enabled": False}).status_code == 403
    assert p.post("/api/phone/code").status_code == 403
    assert p.post("/api/settings/open", json={"folder": "not-a-folder"}).status_code == 403
    assert p.post("/api/updates/download").status_code == 403
    assert p.get("/api/updates").status_code == 200
    assert on.get("/api/phone").json()["enabled"]


def test_forgetting_a_phone(on):
    p = a_phone()
    p.post("/api/phone/pair", json={"code": on.get("/api/phone").json()["code"]})
    device = on.get("/api/phone").json()["devices"][0]
    assert on.delete(f"/api/phone/devices/{device['id']}").json()["devices"] == []
    assert p.get("/api/books").status_code == 401


def test_wrong_codes_change_the_code(on):
    code = on.get("/api/phone").json()["code"]
    wrong = "000000" if code != "000000" else "111111"
    p = a_phone()
    for _ in range(phone.MAX_FAILURES):
        assert p.post("/api/phone/pair", json={"code": wrong}).status_code == 403
    assert p.post("/api/phone/pair", json={"code": code}).status_code == 403
    assert on.get("/api/phone").json()["code"] != code


def test_the_computer_port_needs_no_pairing(on):
    assert TestClient(app).get("/api/books").status_code == 200


def test_device_names():
    assert _device_name(ANDROID) == "Pixel 7"
    assert _device_name("Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36") == "Android phone"
    assert _device_name("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)") == "iPhone"
    # the iPhone app on an iPad, which WebKit gives a Mac's User-Agent
    assert _device_name("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Socrates (iPad)") == "iPad"
    assert _device_name("") == "Phone"


def test_discovery_answers():
    server = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    server.bind(("127.0.0.1", 0))
    threading.Thread(target=phone._answer_discovery, args=(server,), daemon=True).start()
    asker = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    asker.settimeout(5)
    try:
        asker.sendto(b"SOCRATES?", server.getsockname())
        reply = asker.recv(128).decode()
        assert reply.startswith(f"SOCRATES {phone.PORT} ")
    finally:
        asker.close()
        server.close()
