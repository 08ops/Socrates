"""The secure address for phones: https on phone.SECURE_PORT, with a certificate from the computer's own authority.

An iPhone's home screen app can only keep books and open without the computer on a secure address (Safari's
offline worker needs one). The phone trusts the authority once: it opens /phone/certificate (a profile it
installs), then turns trust on in Settings › General › About › Certificate Trust Settings.

The authority can only vouch for addresses on home networks and names ending .local (its name constraints), so
it is no use for any real website even if its key got out. Its key stays in the data folder.
"""
from __future__ import annotations

import datetime as dt
import ipaddress
import plistlib
import re
import socket
import uuid
from pathlib import Path

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID

from .. import config

CA_PATH: Path = config.DATA_DIR / "phone-ca.pem"
CA_KEY_PATH: Path = config.DATA_DIR / "phone-ca-key.pem"
CERT_PATH: Path = config.DATA_DIR / "phone-https.pem"  # the computer's certificate, then the authority's
KEY_PATH: Path = config.DATA_DIR / "phone-https-key.pem"

# Home networks (and Tailscale's 100.64/10), and .local names: all the authority can vouch for.
HOME_NETWORKS = ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "100.64.0.0/10", "169.254.0.0/16")
LEAF_DAYS = 800  # iPhones refuse a server certificate valid for more than 825 days
CA_DAYS = 3650


def _name() -> str:
    return f"Socrates on {socket.gethostname()[:40]}"


def _local_name() -> str | None:
    host = socket.gethostname().lower()
    return f"{host}.local" if re.fullmatch(r"[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?", host) else None


def _now() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc)


def _write_key(path: Path, key: ec.EllipticCurvePrivateKey) -> None:
    path.write_bytes(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8, serialization.NoEncryption()))


def authority() -> tuple[ec.EllipticCurvePrivateKey, x509.Certificate]:
    """The computer's authority, made the first time."""
    try:
        key = serialization.load_pem_private_key(CA_KEY_PATH.read_bytes(), None)
        cert = x509.load_pem_x509_certificate(CA_PATH.read_bytes())
        if isinstance(key, ec.EllipticCurvePrivateKey) and cert.not_valid_after_utc > _now() + dt.timedelta(days=LEAF_DAYS):
            return key, cert
    except (OSError, ValueError):
        pass
    key = ec.generate_private_key(ec.SECP256R1())
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, _name()), x509.NameAttribute(NameOID.ORGANIZATION_NAME, "Socrates")])
    permitted: list[x509.GeneralName] = [x509.IPAddress(ipaddress.ip_network(n)) for n in HOME_NETWORKS]
    permitted.append(x509.DNSName("local"))
    cert = (
        x509.CertificateBuilder()
        .subject_name(name)
        .issuer_name(name)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(_now() - dt.timedelta(days=1))
        .not_valid_after(_now() + dt.timedelta(days=CA_DAYS))
        .add_extension(x509.BasicConstraints(ca=True, path_length=0), critical=True)
        .add_extension(x509.KeyUsage(True, False, False, False, False, True, True, False, False), critical=True)
        .add_extension(x509.NameConstraints(permitted_subtrees=permitted, excluded_subtrees=None), critical=True)
        .add_extension(x509.SubjectKeyIdentifier.from_public_key(key.public_key()), critical=False)
        .sign(key, hashes.SHA256())
    )
    _write_key(CA_KEY_PATH, key)
    CA_PATH.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    CERT_PATH.unlink(missing_ok=True)  # the old one was signed by the old authority
    return key, cert


def _covered(addresses: list[str]) -> list[str]:
    """The addresses the authority may vouch for."""
    nets = [ipaddress.ip_network(n) for n in HOME_NETWORKS]
    return [a for a in addresses if any(ipaddress.ip_address(a) in n for n in nets)]


def _current(addresses: list[str]) -> bool:
    try:
        cert = x509.load_pem_x509_certificate(CERT_PATH.read_bytes())
        if not KEY_PATH.exists() or cert.not_valid_after_utc < _now() + dt.timedelta(days=30):
            return False
        ips = {str(ip) for ip in cert.extensions.get_extension_for_class(x509.SubjectAlternativeName).value.get_values_for_type(x509.IPAddress)}
        return ips == set(_covered(addresses))
    except (OSError, ValueError, x509.ExtensionNotFound):
        return False


def ensure(addresses: list[str]) -> bool:
    """The computer's certificate, for these addresses (made again when they change). True if it was made now."""
    ca_key, ca = authority()
    if _current(addresses):
        return False
    ips = _covered(addresses)
    key = ec.generate_private_key(ec.SECP256R1())
    names: list[x509.GeneralName] = [x509.IPAddress(ipaddress.ip_address(a)) for a in ips]
    if local := _local_name():
        names.append(x509.DNSName(local))
    if not names:
        names.append(x509.DNSName("socrates.local"))
    cert = (
        x509.CertificateBuilder()
        .subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, ips[0] if ips else "socrates.local")]))
        .issuer_name(ca.subject)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(_now() - dt.timedelta(days=1))
        .not_valid_after(_now() + dt.timedelta(days=LEAF_DAYS))
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .add_extension(x509.KeyUsage(True, False, False, False, False, False, False, False, False), critical=True)
        .add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False)
        .add_extension(x509.SubjectAlternativeName(names), critical=False)
        .add_extension(x509.SubjectKeyIdentifier.from_public_key(key.public_key()), critical=False)
        .add_extension(x509.AuthorityKeyIdentifier.from_issuer_public_key(ca_key.public_key()), critical=False)
        .sign(ca_key, hashes.SHA256())
    )
    _write_key(KEY_PATH, key)
    CERT_PATH.write_bytes(cert.public_bytes(serialization.Encoding.PEM) + ca.public_bytes(serialization.Encoding.PEM))
    return True


def profile() -> bytes:
    """The authority as an iPhone configuration profile (it offers to install it in Settings)."""
    _, ca = authority()
    der = ca.public_bytes(serialization.Encoding.DER)
    fingerprint = ca.fingerprint(hashes.SHA256()).hex()
    name = ca.subject.get_attributes_for_oid(NameOID.COMMON_NAME)[0].value
    inner = str(uuid.uuid5(uuid.NAMESPACE_URL, f"socrates-ca:{fingerprint}")).upper()
    outer = str(uuid.uuid5(uuid.NAMESPACE_URL, f"socrates-profile:{fingerprint}")).upper()
    return plistlib.dumps(
        {
            "PayloadContent": [
                {
                    "PayloadCertificateFileName": "Socrates.cer",
                    "PayloadContent": der,
                    "PayloadDisplayName": name,
                    "PayloadIdentifier": f"com.socratesstudy.app.authority.{inner}",
                    "PayloadType": "com.apple.security.root",
                    "PayloadUUID": inner,
                    "PayloadVersion": 1,
                }
            ],
            "PayloadDisplayName": name,
            "PayloadIdentifier": f"com.socratesstudy.app.{outer}",
            "PayloadType": "Configuration",
            "PayloadUUID": outer,
            "PayloadVersion": 1,
        }
    )
