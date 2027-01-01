"""Socrates on a phone: the same app, served over Wi-Fi to phones the student has paired.

Off until it's turned on in Settings. Then a second server listens on the computer's network addresses on PORT
(the computer's own window keeps using 127.0.0.1). A phone pairs once with the six-digit code shown in Settings
and keeps a token as a cookie; every request on PORT needs one (see main.py). The phone app finds the computer by
asking "SOCRATES?" on DISCOVERY_PORT (UDP); the computer answers "SOCRATES <port> <name>".

Wrong codes are limited: after MAX_FAILURES the code changes, so it can't be guessed.

The same app is also served over https on SECURE_PORT (services/phone_cert.py), for an iPhone's home screen app
that keeps books to read without the computer.
"""
from __future__ import annotations

import hashlib
import json
import os
import secrets
import socket
import threading
import time
from pathlib import Path

from .. import config

HOST = "0.0.0.0"  # every network the computer is on
PORT = int(os.environ.get("SOCRATES_PHONE_PORT") or 48766)  # another only to test beside a running Socrates
DISCOVERY_PORT = 48767
SECURE_PORT = PORT + 2
PORTS = (PORT, SECURE_PORT)
COOKIE = "socrates_phone"
MAX_FAILURES = 5
STATE_PATH: Path = config.DATA_DIR / "phone.json"  # the paired phones (tokens are kept hashed)

_lock = threading.Lock()
_run: dict = {"server": None, "secure": None, "udp": None, "error": "", "code": "", "failures": 0}


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


def _devices() -> list[dict]:
    try:
        return list(json.loads(STATE_PATH.read_text(encoding="utf-8")).get("devices", []))
    except (OSError, ValueError):
        return []


def _save(devices: list[dict]) -> None:
    STATE_PATH.write_text(json.dumps({"devices": devices}, indent=2), encoding="utf-8")


def enabled() -> bool:
    return config.get_flag("phone_access", False)


def addresses() -> list[str]:
    """The computer's addresses on its networks, the likeliest first (the one its internet traffic leaves by)."""
    found: list[str] = []
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("10.255.255.255", 1))  # sends nothing: only picks the outgoing interface
            found.append(s.getsockname()[0])
    except OSError:
        pass
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ip = str(info[4][0])
            if ip not in found:
                found.append(ip)
    except OSError:
        pass
    return [ip for ip in found if not ip.startswith(("127.", "169.254."))]


def code() -> str:
    with _lock:
        if not _run["code"]:
            _run["code"] = f"{secrets.randbelow(1_000_000):06d}"
        return _run["code"]


def new_code() -> str:
    with _lock:
        _run["code"], _run["failures"] = "", 0
    return code()


def pair(given: str, name: str) -> str | None:
    """A token for a phone that gave the right code (the code is then used up), or None."""
    with _lock:
        right = bool(_run["code"]) and secrets.compare_digest(given.strip(), _run["code"])
        if not right:
            _run["failures"] += 1
            if _run["failures"] >= MAX_FAILURES:
                _run["code"], _run["failures"] = "", 0  # a new one is made when Settings next shows it
            return None
        _run["code"], _run["failures"] = "", 0
        token = secrets.token_urlsafe(32)
        devices = _devices()
        devices.append({"id": secrets.token_hex(4), "name": name.strip()[:80] or "Phone", "token": _hash(token), "paired_at": time.time(), "seen_at": time.time()})
        _save(devices)
        return token


def allowed(token: str | None) -> bool:
    if not token:
        return False
    h = _hash(token)
    with _lock:
        devices = _devices()
        for d in devices:
            if secrets.compare_digest(d.get("token", ""), h):
                if time.time() - d.get("seen_at", 0) > 600:  # noted now and then, not on every request
                    d["seen_at"] = time.time()
                    _save(devices)
                return True
    return False


def devices() -> list[dict]:
    return [{k: d.get(k) for k in ("id", "name", "paired_at", "seen_at")} for d in _devices()]


def forget(device_id: str) -> None:
    with _lock:
        _save([d for d in _devices() if d.get("id") != device_id])


def status() -> dict:
    running = _run["server"] is not None
    if running:
        _renew()
    return {
        "enabled": enabled(),
        "running": running,
        "error": _run["error"],
        "port": PORT,
        "secure_port": SECURE_PORT if _run["secure"] is not None else 0,
        "addresses": addresses() if running else [],
        "code": code() if running else "",
        "devices": devices(),
    }


# --------------------------------------------------------------------------- the server for phones
def _answer_discovery(sock: socket.socket) -> None:
    name = socket.gethostname()[:60]
    while True:
        try:
            data, sender = sock.recvfrom(64)
        except OSError:
            return  # closed: phone access was turned off
        if data.strip() == b"SOCRATES?":
            try:
                sock.sendto(f"SOCRATES {PORT} {name}".encode("utf-8"), sender)
            except OSError:
                pass


def start() -> None:
    """Listen for phones (if not already). Errors (the port taken, say) show in status()."""
    import uvicorn

    from ..main import app

    with _lock:
        if _run["server"] is not None:
            return
        try:
            probe = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            probe.bind((HOST, PORT))
            probe.close()
        except OSError:
            _run["error"] = f"Port {PORT} is in use by another program."
            return
        server = uvicorn.Server(uvicorn.Config(app, host=HOST, port=PORT, log_level="warning", access_log=False, log_config=None, lifespan="off"))
        threading.Thread(target=server.run, name="socrates-phone", daemon=True).start()
        _run["server"], _run["error"] = server, ""
        _run["secure"] = _start_secure(app)
        try:
            udp = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
            udp.bind((HOST, DISCOVERY_PORT))
            threading.Thread(target=_answer_discovery, args=(udp,), name="socrates-phone-find", daemon=True).start()
            _run["udp"] = udp
        except OSError:
            _run["udp"] = None  # the phone can still be given the address


def _start_secure(app):
    """The https server, or None if it can't be (its port taken, say): the plain one works without it."""
    import uvicorn

    from . import phone_cert

    try:
        phone_cert.ensure(addresses())
        probe = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        probe.bind((HOST, SECURE_PORT))
        probe.close()
    except Exception as exc:  # noqa: BLE001
        print(f"No secure address for phones: {exc}")
        return None
    tls = {"ssl_certfile": str(phone_cert.CERT_PATH), "ssl_keyfile": str(phone_cert.KEY_PATH)}
    server = uvicorn.Server(uvicorn.Config(app, host=HOST, port=SECURE_PORT, log_level="warning", access_log=False, log_config=None, lifespan="off", **tls))
    threading.Thread(target=server.run, name="socrates-phone-secure", daemon=True).start()
    threading.Thread(target=_keep_renewing, args=(server,), name="socrates-phone-renew", daemon=True).start()
    return server


def _renew() -> None:
    """A new certificate when the computer's addresses have changed (a new network), used from the next connection."""
    server = _run["secure"]
    if server is None:
        return
    from . import phone_cert

    try:
        if phone_cert.ensure(addresses()) and server.config.loaded and server.config.ssl is not None:
            server.config.ssl.load_cert_chain(str(phone_cert.CERT_PATH), str(phone_cert.KEY_PATH))
    except Exception as exc:  # noqa: BLE001
        print(f"Couldn't renew the phones' certificate: {exc}")


def _keep_renewing(server) -> None:
    time.sleep(30)
    while _run["secure"] is server:
        _renew()
        time.sleep(30)


def stop() -> None:
    with _lock:
        server, secure, udp = _run["server"], _run["secure"], _run["udp"]
        _run["server"] = _run["secure"] = _run["udp"] = None
        _run["code"], _run["failures"] = "", 0
    if server is not None:
        server.should_exit = True
    if secure is not None:
        secure.should_exit = True
    if udp is not None:
        udp.close()


def start_if_enabled() -> None:
    if enabled():
        start()
