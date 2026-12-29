"""The Settings page: answer style, study sizes, keys, and opening the library folder."""
import json

import pytest

from app import config
from app.services import gemini_service as gem


@pytest.fixture
def settings_file(monkeypatch, tmp_path):
    path = tmp_path / "settings.json"
    monkeypatch.setattr(config, "SETTINGS_PATH", path)
    return path


def test_defaults(client, settings_file):
    s = client.get("/api/settings").json()
    assert s["tutor"] == {"answer_length": "balanced", "level": "", "language": ""}
    assert s["study"] == {"session_cards": 15, "session_quiz": 4, "session_practice": 2, "session_saved": 3, "set_size": "standard"}
    assert s["app"]["data_dir"] == str(config.DATA_DIR)


def test_welcome_tour_shows_until_finished(client, settings_file):
    assert client.get("/api/settings").json()["app"]["tour_done"] is False  # a new library sees the tour
    assert client.put("/api/settings", json={"tour_done": True}).json()["app"]["tour_done"] is True
    assert client.get("/api/settings").json()["app"]["tour_done"] is True
    assert client.put("/api/settings", json={"tour_done": False}).json()["app"]["tour_done"] is False  # shown again


def test_gemini_key_is_checked_before_saving(client, settings_file, monkeypatch):
    def rejects(key):
        raise gem.GeminiError("Gemini rejected the API key. Check it in Settings.", "bad_key")

    monkeypatch.setattr(gem, "check_key", rejects)
    r = client.post("/api/settings/gemini-key", json={"api_key": "AIza-wrong"})
    assert r.status_code == 400 and "didn't accept" in r.json()["detail"]
    assert client.get("/api/settings").json()["has_key"] is False  # a rejected key isn't kept

    def offline(key):
        raise gem.GeminiError("Couldn't reach Gemini.", "offline")

    monkeypatch.setattr(gem, "check_key", offline)
    s = client.post("/api/settings/gemini-key", json={"api_key": " AIza-maybe-1234 "}).json()
    assert s["has_key"] and s["key_hint"] == "…1234" and "couldn't be checked" in s["warning"]

    checked = []
    monkeypatch.setattr(gem, "check_key", checked.append)
    s = client.post("/api/settings/gemini-key", json={"api_key": "AIza-good-5678"}).json()
    assert checked == ["AIza-good-5678"] and s["key_hint"] == "…5678" and s["warning"] == ""
    assert client.post("/api/settings/gemini-key", json={"api_key": ""}).status_code == 422


def test_save_answer_style_and_study_sizes(client, settings_file):
    r = client.put("/api/settings", json={"answer_length": "short", "level": "advanced", "language": " French ", "session_cards": 30, "set_size": "more"})
    assert r.status_code == 200
    s = r.json()
    assert s["tutor"] == {"answer_length": "short", "level": "advanced", "language": "French"}
    assert s["study"]["session_cards"] == 30 and s["study"]["set_size"] == "more"
    assert json.loads(settings_file.read_text())["session_cards"] == 30


@pytest.mark.parametrize(
    "body",
    [{"answer_length": "huge"}, {"level": "expert"}, {"session_cards": 2}, {"session_quiz": 99}, {"set_size": "all"}, {"language": "x" * 41}],
)
def test_rejects_bad_values(client, settings_file, body):
    assert client.put("/api/settings", json=body).status_code == 422


def test_hand_edited_file_is_kept_in_range(settings_file):
    settings_file.write_text(json.dumps({"session_cards": 500, "session_quiz": "lots", "level": "guru", "answer_length": True}))
    assert config.get_study()["session_cards"] == 50
    assert config.get_study()["session_quiz"] == 4
    assert config.get_tutor() == {"answer_length": "balanced", "level": "", "language": ""}


def test_remove_key(client, settings_file):
    client.put("/api/settings", json={"api_key": "AIza-test-key-1234"})
    assert client.get("/api/settings").json()["has_key"] is True
    assert client.put("/api/settings", json={"api_key": ""}).json()["has_key"] is False


def test_ollama_address(client, settings_file):
    assert client.put("/api/settings", json={"ollama_url": "localhost:11434"}).status_code == 400
    s = client.put("/api/settings", json={"ollama_url": "http://192.168.1.5:11434/"}).json()
    assert s["local"]["url"] == "http://192.168.1.5:11434"


def test_preferences_reach_the_prompts(settings_file):
    inp = gem.AskInput(mode="explain", book_title="Biology", selection="Cells divide.")
    assert "preferences" not in gem.system_prompt(inp)

    config.save_settings(answer_length="detailed", level="beginner", language="Twi")
    system = gem.system_prompt(inp)
    assert gem.ANSWER_LENGTH_RULES["detailed"] in system
    assert gem.LEVEL_RULES["beginner"] in system
    assert "Write in Twi" in system
    # Groq and local Qwen get the same system prompt.
    assert gem.chat_messages(inp, 1000)[0]["content"] == system
    # Summaries and study sets keep their own length rules but follow the level and language.
    study = gem.preferences(answers=False)
    assert "Write in Twi" in study and gem.LEVEL_RULES["beginner"] in study
    assert gem.ANSWER_LENGTH_RULES["detailed"] not in study


def test_study_set_size():
    assert gem.study_counts(10) == gem.study_counts(10, "standard") == (15, 10, 15, 5)
    fewer, more = gem.study_counts(10, "fewer"), gem.study_counts(10, "more")
    assert all(f < s < m for f, s, m in zip(fewer, gem.study_counts(10), more, strict=True))


def test_mixed_session_uses_the_chosen_size(client, settings_file, sample_pdf):
    from sqlmodel import Session

    from app.db import engine
    from app.models import Card

    with open(sample_pdf, "rb") as f:
        book = client.post("/api/books", files={"file": ("bio.pdf", f, "application/pdf")}).json()
    with Session(engine) as session:
        for i in range(12):
            session.add(Card(book_id=book["id"], front=f"Q{i}", back=f"A{i}", page=1, due=0))
        session.commit()

    def cards(**sizes):
        client.put("/api/settings", json=sizes)
        items = client.get(f"/api/study/session?book_id={book['id']}&kind=mixed").json()["items"]
        return sum(1 for i in items if i["type"] == "card")

    assert cards(session_cards=5) == 5
    assert cards(session_cards=10) == 10


def test_open_folder(client, settings_file, monkeypatch):
    opened = []
    monkeypatch.setattr("app.routers.settings.os.startfile", opened.append, raising=False)
    monkeypatch.setattr("app.routers.settings.subprocess.Popen", lambda args: opened.append(args[-1]))
    assert client.post("/api/settings/open", json={"folder": "data"}).status_code == 200
    assert [str(p) for p in opened] == [str(config.DATA_DIR)]
    # Only a JSON request opens it, so another website can't trigger it with a plain form post.
    assert client.post("/api/settings/open", content=b"folder=data", headers={"Content-Type": "application/x-www-form-urlencoded"}).status_code == 422


def test_feedback_details_name_the_setup_but_not_the_student(client, monkeypatch):
    from pathlib import Path

    from app import config
    from app.routers import feedback

    home = str(Path.home())
    (config.DATA_DIR / "socrates-errors.log").write_text(
        f"--- 2026-12-10 09:00:01 http://127.0.0.1:48765/#/notes\nTypeError: x is undefined at {home}\\AppData\\x.js\nstack\n\n", encoding="utf-8"
    )
    monkeypatch.setattr(config, "get_api_key", lambda: "AIzaSECRETKEY123456")
    r = client.get("/api/feedback").json()
    text = r["details"]
    assert r["repo"] == "08ops/Socrates"
    assert text.startswith("Socrates ") and "AI: Gemini key set" in text and "Groq no key" in text
    assert "books" in text and "notes" in text
    assert "TypeError: x is undefined" in text and "2026-12-10 09:00:01" in text
    assert "SECRET" not in text and home not in text and Path.home().name not in text
    assert feedback.scrub(r"C:\Users\Ama\Desktop\a.pdf and /c/Users/Ama/x") == r"C:\Users\…\Desktop\a.pdf and /c/Users/…/x"


def test_legal_documents_are_served(client):
    privacy = client.get("/api/docs/privacy").json()
    assert privacy["title"] == "Privacy Policy" and privacy["markdown"] and "Gemini" in privacy["text"]
    licence = client.get("/api/docs/license").json()
    assert not licence["markdown"] and licence["text"].startswith("MIT License")
    assert client.get("/api/docs/terms").status_code == 200
    assert client.get("/api/docs/settings").status_code == 404  # only the listed documents, never other files
    assert client.get("/api/docs/..%2F.env").status_code == 404
