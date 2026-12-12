"""The desktop app's own pieces (desktop/socrates_desktop.py and desktop/build.py)."""
import base64
import importlib
import sys
from pathlib import Path

DESKTOP = Path(__file__).resolve().parents[2] / "desktop"
sys.path.insert(0, str(DESKTOP))


def test_save_bridge_writes_the_exported_file(tmp_path):
    d = importlib.import_module("socrates_desktop")
    target = tmp_path / "Notes.pdf"
    assert d.write_file(str(target), base64.b64encode(b"%PDF-1.7 notes").decode()) == str(target)
    assert target.read_bytes() == b"%PDF-1.7 notes"


def test_version_is_kept_in_step(tmp_path, monkeypatch):
    build = importlib.import_module("build")
    d = importlib.import_module("socrates_desktop")
    assert build.version() == d.VERSION
    info = tmp_path / "version_info.txt"
    info.write_text((DESKTOP / "version_info.txt").read_text(encoding="utf-8"), encoding="utf-8")
    monkeypatch.setattr(build, "DESKTOP", tmp_path)
    build.sync_version_info("2.3.4")
    text = info.read_text(encoding="utf-8")
    assert "filevers=(2, 3, 4, 0)" in text and "prodvers=(2, 3, 4, 0)" in text
    assert 'StringStruct("FileVersion", "2.3.4")' in text and 'StringStruct("ProductVersion", "2.3.4")' in text


def test_installer_and_app_agree_on_the_mutex():
    d = importlib.import_module("socrates_desktop")
    assert f"AppMutex={d.MUTEX_NAME}" in (DESKTOP / "installer.iss").read_text(encoding="utf-8")


def test_only_a_gemini_key_is_taken_from_the_clipboard(monkeypatch):
    d = importlib.import_module("socrates_desktop")
    key = "AIza" + "Sy0-_abcdefghijklmnopqrstuvwxyz1234"[:35]
    assert len(key) == 39
    assert d.find_gemini_key(key) == key
    assert d.find_gemini_key(f"  {key}\r\n") == key  # copied with spaces or a line break
    assert d.find_gemini_key(f"my key is {key}, thanks") == key
    assert d.find_gemini_key(key[:-1]) is None  # too short
    assert d.find_gemini_key(key + "x") is None  # part of something longer
    assert d.find_gemini_key("gsk_" + "a" * 52) is None
    assert d.find_gemini_key("") is None
    # AI Studio's newer keys
    new = "AQ.Ab8" + "RN6-_abcdefghijklmnopqrstuvwxyz0123456789ABCDEFGHIJ"[:47]
    assert len(new) == 53
    assert d.find_gemini_key(new) == new
    assert d.find_gemini_key(f"my key is {new}.") == new  # not the full stop
    assert d.find_gemini_key(new[:-1]) is None
    assert d.find_gemini_key(new + "x") is None
    # The page gets the key and nothing else that was copied.
    monkeypatch.setattr(d, "clipboard_text", lambda: f"notes about my thesis\n{key}\nmore private text")
    assert d.Api().gemini_key_on_clipboard() == key
    monkeypatch.setattr(d, "clipboard_text", lambda: "notes about my thesis")
    assert d.Api().gemini_key_on_clipboard() is None


def test_clipboard_can_be_read():
    d = importlib.import_module("socrates_desktop")
    assert isinstance(d.clipboard_text(), str)


def test_a_copy_not_from_the_store_has_no_package():
    d = importlib.import_module("socrates_desktop")
    assert d.package_family_name() is None  # pytest isn't running from an MSIX package
    assert d.INSTALL_KIND == "source" and d.PACKAGE is None
