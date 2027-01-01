"""The secure address for phones: guarded like the phone port, a certificate an iPhone accepts, and an authority
that can vouch for nothing beyond home networks."""
import datetime as dt
import ipaddress
import plistlib
import socket
import ssl
import threading
from types import SimpleNamespace

import pytest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID
from fastapi.testclient import TestClient

from app.main import app
from app.services import phone, phone_cert
from tests.test_phone import ANDROID, on  # noqa: F401  (the fixture)


@pytest.fixture
def certs(monkeypatch, tmp_path):
    for name in ("CA_PATH", "CA_KEY_PATH", "CERT_PATH", "KEY_PATH"):
        monkeypatch.setattr(phone_cert, name, tmp_path / getattr(phone_cert, name).name)
    return tmp_path


def secure_phone() -> TestClient:
    return TestClient(app, base_url=f"https://testserver:{phone.SECURE_PORT}", follow_redirects=False, headers={"User-Agent": ANDROID})


def leaf() -> x509.Certificate:
    return x509.load_pem_x509_certificate(phone_cert.CERT_PATH.read_bytes())


def test_the_secure_port_is_guarded_like_the_phone_port(on, certs):  # noqa: F811
    p = secure_phone()
    assert p.get("/api/books").status_code == 401
    assert p.get("/").headers["location"] == "/pair"
    code = on.get("/api/phone").json()["code"]
    assert p.post("/api/phone/pair", json={"code": code}).status_code == 200
    assert p.get("/api/books").status_code == 200
    assert p.put("/api/phone", json={"enabled": False}).status_code == 403


def test_the_certificate_profile_is_open_to_phones(on, certs):  # noqa: F811
    for p in (secure_phone(), TestClient(app, base_url=f"http://testserver:{phone.PORT}", follow_redirects=False)):
        r = p.get("/phone/certificate")
        assert r.status_code == 200 and r.headers["content-type"] == "application/x-apple-aspen-config"
    profile = plistlib.loads(r.content)
    [payload] = profile["PayloadContent"]
    assert payload["PayloadType"] == "com.apple.security.root" and profile["PayloadType"] == "Configuration"
    ca = x509.load_der_x509_certificate(payload["PayloadContent"])
    assert ca.extensions.get_extension_for_class(x509.BasicConstraints).value.ca
    assert payload["PayloadDisplayName"].startswith("Socrates on ")
    assert plistlib.loads(TestClient(app).get("/phone/certificate").content)["PayloadUUID"] == profile["PayloadUUID"]  # the same each time


def test_a_certificate_an_iphone_accepts(certs):
    assert phone_cert.ensure(["192.168.1.5", "100.73.206.77", "8.8.8.8"])
    cert = leaf()
    ips = set(cert.extensions.get_extension_for_class(x509.SubjectAlternativeName).value.get_values_for_type(x509.IPAddress))
    assert ips == {ipaddress.ip_address("192.168.1.5"), ipaddress.ip_address("100.73.206.77")}  # not a public one
    assert cert.not_valid_after_utc - cert.not_valid_before_utc <= dt.timedelta(days=825)
    assert ExtendedKeyUsageOID.SERVER_AUTH in cert.extensions.get_extension_for_class(x509.ExtendedKeyUsage).value
    assert not cert.extensions.get_extension_for_class(x509.BasicConstraints).value.ca
    # kept while the addresses stay; made again (by the same authority) when they change
    ca = phone_cert.CA_PATH.read_bytes()
    assert not phone_cert.ensure(["192.168.1.5", "100.73.206.77"])
    assert phone_cert.ensure(["10.0.0.9"])
    assert phone_cert.CA_PATH.read_bytes() == ca
    assert [str(i) for i in leaf().extensions.get_extension_for_class(x509.SubjectAlternativeName).value.get_values_for_type(x509.IPAddress)] == ["10.0.0.9"]


def handshake(server_ctx: ssl.SSLContext, name: str) -> dict:
    """Connect as a phone that trusts the authority, to `name`. Returns the server's certificate, or raises."""
    listener = socket.socket()
    listener.bind(("127.0.0.1", 0))
    listener.listen(1)

    def serve():
        conn, _ = listener.accept()
        try:
            server_ctx.wrap_socket(conn, server_side=True).close()
        except (ssl.SSLError, OSError):
            conn.close()

    threading.Thread(target=serve, daemon=True).start()
    client = ssl.create_default_context(cafile=str(phone_cert.CA_PATH))
    try:
        with socket.create_connection(listener.getsockname(), timeout=5) as raw, client.wrap_socket(raw, server_hostname=name) as tls:
            return tls.getpeercert()
    finally:
        listener.close()


def test_a_phone_that_trusts_the_authority_connects(certs):
    phone_cert.ensure(["192.168.1.5"])
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(phone_cert.CERT_PATH, phone_cert.KEY_PATH)
    assert ("IP Address", "192.168.1.5") in handshake(ctx, "192.168.1.5")["subjectAltName"]
    with pytest.raises(ssl.SSLCertVerificationError):
        handshake(ctx, "192.168.1.6")


def test_a_new_network_renews_the_running_servers_certificate(certs, monkeypatch):
    monkeypatch.setattr(phone, "addresses", lambda: ["192.168.1.5"])
    phone_cert.ensure(phone.addresses())
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(phone_cert.CERT_PATH, phone_cert.KEY_PATH)
    monkeypatch.setitem(phone._run, "secure", SimpleNamespace(config=SimpleNamespace(loaded=True, ssl=ctx)))
    monkeypatch.setattr(phone, "addresses", lambda: ["192.168.0.20"])
    phone._renew()
    assert ("IP Address", "192.168.0.20") in handshake(ctx, "192.168.0.20")["subjectAltName"]


def test_the_authority_can_vouch_for_nothing_else(certs):
    """Even with its key, a certificate for a real website isn't trusted: the name constraints rule it out."""
    phone_cert.authority()
    ca_key = serialization.load_pem_private_key(phone_cert.CA_KEY_PATH.read_bytes(), None)
    ca = x509.load_pem_x509_certificate(phone_cert.CA_PATH.read_bytes())
    for name, general in (("example.com", x509.DNSName("example.com")), ("8.8.8.8", x509.IPAddress(ipaddress.ip_address("8.8.8.8")))):
        key = ec.generate_private_key(ec.SECP256R1())
        now = dt.datetime.now(dt.timezone.utc)
        forged = (
            x509.CertificateBuilder()
            .subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, name)]))
            .issuer_name(ca.subject)
            .public_key(key.public_key())
            .serial_number(x509.random_serial_number())
            .not_valid_before(now - dt.timedelta(days=1))
            .not_valid_after(now + dt.timedelta(days=30))
            .add_extension(x509.SubjectAlternativeName([general]), critical=False)
            .add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False)
            .sign(ca_key, hashes.SHA256())
        )
        cert_file, key_file = certs / "forged.pem", certs / "forged-key.pem"
        cert_file.write_bytes(forged.public_bytes(serialization.Encoding.PEM) + ca.public_bytes(serialization.Encoding.PEM))
        key_file.write_bytes(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))
        ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        ctx.load_cert_chain(cert_file, key_file)
        with pytest.raises(ssl.SSLCertVerificationError, match="(?i)name constraint|permitted"):
            handshake(ctx, name)
