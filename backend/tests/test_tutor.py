"""Who answers: the Gemini chain, or local Qwen."""
import pytest

from app import config
from app.services import gemini_service as gem
from app.services import local_service as local
from app.services import tutor


@pytest.fixture
def fake(monkeypatch):
    """Fake every model. state["errors"][model] = kind makes that model fail ("local" for Qwen)."""
    state = {"ready": True, "errors": {}, "daily": True, "deep_model": "", "backups": [], "calls": []}

    def fail_if_set(model):
        state["calls"].append(model)
        if kind := state["errors"].get(model) or state["errors"].get("*gemini" if model != "local" else ""):
            err = gem.GeminiError(f"{model} failed", kind)
            err.daily = state["daily"]
            raise err

    def fake_gemini(inp, model=None):
        fail_if_set(model)
        yield f"from {model}"

    def fake_summary(book_title, title, style, pages, page_images=None, model=None):
        return fake_gemini(None, model)

    def fake_local(inp):
        fail_if_set("local")
        yield "from qwen"

    monkeypatch.setattr(gem, "stream_answer", fake_gemini)
    monkeypatch.setattr(gem, "stream_summary", fake_summary)
    monkeypatch.setattr(local, "stream_answer", fake_local)
    monkeypatch.setattr(config, "get_model", lambda: "everyday-lite")
    monkeypatch.setattr(config, "get_deep_model", lambda: state["deep_model"])
    monkeypatch.setattr(config, "get_backup_models", lambda: state["backups"])
    monkeypatch.setattr(local, "status", lambda fresh=False: {"ready": state["ready"]})
    monkeypatch.setattr(config, "get_flag", lambda name, default=True: state.get(name, default))
    tutor.reset_cooldowns()
    return state


def run(**kw):
    inp = gem.AskInput(book_title="Bio", **kw)
    events = list(tutor.stream_answer(inp))
    return events[0], "".join(e.get("t", "") for e in events)


def test_easy_tasks_go_to_local_qwen(fake):
    first, text = run(mode="define", selection="osmosis")
    assert text == "from qwen" and "local" in first["provider"]
    assert fake["calls"] == ["local"]


def test_hard_tasks_go_to_gemini(fake):
    first, text = run(mode="explain", selection="osmosis")
    assert text == "from everyday-lite" and first["provider"] == "Gemini (everyday-lite)"


def test_easy_tasks_use_gemini_when_local_is_off_missing_or_broken(fake):
    fake["local_easy"] = False
    assert run(mode="simplify", selection="x")[1] == "from everyday-lite"
    fake["local_easy"] = True
    fake["ready"] = False
    assert run(mode="simplify", selection="x")[1] == "from everyday-lite"
    fake["ready"] = True
    fake["errors"] = {"local": "local"}  # Ollama crashed: Gemini covers, and says why
    first, text = run(mode="simplify", selection="x")
    assert text == "from everyday-lite" and first["note"] == "local Qwen isn't working right now, so everyday-lite answered."


def test_images_always_go_to_gemini(fake):
    assert run(mode="define", selection="x", snip_png=b"png")[1] == "from everyday-lite"


@pytest.mark.parametrize(
    "kind, note",
    [
        ("rate_limit", "everyday-lite used up its free quota for now, so local Qwen answered."),
        ("no_key", "No Gemini key is set, so local Qwen answered."),
    ],
)
def test_falls_back_to_local_at_gemini_limit(fake, kind, note):
    fake["errors"] = {"*gemini": kind}
    first, text = run(mode="explain", selection="x")
    assert text == "from qwen" and first["note"] == note


def test_no_fallback_for_images_other_errors_or_when_disabled(fake):
    fake["errors"] = {"*gemini": "rate_limit"}
    with pytest.raises(gem.GeminiError):
        run(mode="explain", snip_png=b"png")
    tutor.reset_cooldowns()
    fake["local_fallback"] = False
    with pytest.raises(gem.GeminiError):
        run(mode="explain", selection="x")
    tutor.reset_cooldowns()
    fake["local_fallback"] = True
    fake["errors"] = {"*gemini": "bad_key"}
    with pytest.raises(gem.GeminiError, match="failed"):
        run(mode="explain", selection="x")
    assert "local" not in fake["calls"]


@pytest.mark.parametrize(
    "pieces, expected",
    [
        (["Hello", " world"], "Hello world"),
        (["<thi", "nk>hmm, let me", " think</think>", "\n\nAnswer"], "Answer"),
        (["<think></think>", "Hi"], "Hi"),
        (["<", "b>bold</b>"], "<b>bold</b>"),
    ],
)
def test_think_filter_hides_reasoning(pieces, expected):
    f = local._ThinkFilter()
    assert "".join(f.feed(p) for p in pieces) == expected


def test_deep_tasks_use_the_deep_model(fake):
    fake["deep_model"] = "deep-pro"
    assert run(mode="socratic", selection="x")[1] == "from deep-pro"
    assert run(mode="explain", snip_png=b"png")[1] == "from deep-pro"
    assert run(mode="explain", selection="x")[1] == "from everyday-lite"  # not a deep task


def test_no_deep_model_means_everyday_model(fake):
    fake["deep_model"] = ""
    assert run(mode="socratic", selection="x")[1] == "from everyday-lite"


@pytest.mark.parametrize("kind", ["rate_limit", "not_found", "denied"])
def test_deep_model_falls_back_to_everyday_then_is_skipped(fake, kind):
    fake["deep_model"] = "deep-pro"
    fake["errors"] = {"deep-pro": kind}
    first, text = run(mode="socratic", selection="x")
    assert text == "from everyday-lite" and "deep-pro" in first["note"]
    fake["calls"].clear()
    first, text = run(mode="socratic", selection="x")  # deep model is parked: no wasted call, no note
    assert fake["calls"] == ["everyday-lite"] and "note" not in first
    tutor.reset_cooldowns()  # e.g. after changing settings
    run(mode="socratic", selection="x")
    assert fake["calls"][-2:] == ["deep-pro", "everyday-lite"]


def test_backup_models_take_over_in_order_and_used_up_models_are_skipped(fake):
    fake["backups"] = ["backup-a", "backup-b"]
    fake["errors"] = {"everyday-lite": "rate_limit", "backup-a": "unavailable"}
    first, text = run(mode="explain", selection="x")
    assert text == "from backup-b" and fake["calls"] == ["everyday-lite", "backup-a", "backup-b"]
    assert first["note"] == "everyday-lite used up its free quota for now; backup-a isn't responding right now, so backup-b answered."
    fake["calls"].clear()
    assert run(mode="explain", selection="x")[1] == "from backup-b"
    assert fake["calls"] == ["backup-b"]


def test_parked_models_are_retried_when_nothing_else_can_answer(fake):
    fake["errors"] = {"everyday-lite": "rate_limit"}
    fake["ready"] = False  # no local Qwen
    with pytest.raises(gem.GeminiError):
        run(mode="explain", selection="x")
    fake["errors"] = {}  # quota is back
    assert run(mode="explain", selection="x")[1] == "from everyday-lite"


def test_repeats_are_dropped_from_the_chain(fake):
    fake["deep_model"] = "everyday-lite"
    fake["backups"] = ["everyday-lite", "backup-a"]
    fake["errors"] = {"*gemini": "rate_limit"}
    fake["ready"] = False
    with pytest.raises(gem.GeminiError, match="No model could answer right now") as info:
        run(mode="socratic", selection="x")
    assert fake["calls"] == ["everyday-lite", "backup-a"]
    assert "midnight Pacific" in str(info.value)


def test_whole_chain_ends_at_local_qwen(fake):
    fake["deep_model"] = "deep-pro"
    fake["backups"] = ["backup-a"]
    fake["errors"] = {"*gemini": "rate_limit"}
    first, text = run(mode="socratic", selection="x")
    assert text == "from qwen" and fake["calls"] == ["deep-pro", "everyday-lite", "backup-a", "local"]


def test_summaries_use_deep_model_and_never_local(fake):
    fake["deep_model"] = "deep-pro"
    events = list(tutor.stream_summary("Bio", "Ch 1", "brief", [(1, "text")]))
    assert events[0]["provider"] == "Gemini (deep-pro)"
    fake["errors"] = {"*gemini": "rate_limit"}
    with pytest.raises(gem.GeminiError):
        list(tutor.stream_summary("Bio", "Ch 1", "brief", [(1, "text")]))
    assert "local" not in fake["calls"]


def test_gemini_errors_are_classified():
    import httpx
    from google.genai import errors

    def api_error(cls, code, message):
        return gem._friendly(cls(code, {"error": {"code": code, "message": message}}), "m")

    assert api_error(errors.ClientError, 404, "This model models/gemini-2.5-pro is no longer available to new users.").kind == "not_found"
    pro = api_error(errors.ClientError, 429, "You exceeded your current quota. Quota exceeded for metric: generate_content_free_tier_requests, limit: 0")
    assert pro.kind == "rate_limit" and pro.daily and pro.not_free
    minute = api_error(errors.ClientError, 429, "Quota exceeded for metric: GenerateRequestsPerMinutePerProjectPerModel-FreeTier, limit: 5")
    assert minute.kind == "rate_limit" and not minute.daily
    assert api_error(errors.ServerError, 504, "Deadline expired before operation could complete.").kind == "unavailable"
    assert api_error(errors.ServerError, 503, "This model is currently experiencing high demand.").kind == "unavailable"
    assert api_error(errors.ClientError, 400, "API key not valid. Please pass a valid API key.").kind == "bad_key"
    assert gem._friendly(httpx.ReadTimeout("slow"), "m").kind == "unavailable"
    assert gem._friendly(TimeoutError("The read operation timed out"), "m").kind == "unavailable"
    assert gem._friendly(httpx.ConnectError("offline"), "m").kind == "offline"


def test_hanging_deep_model_falls_back(fake):
    fake["deep_model"] = "deep-pro"
    fake["errors"] = {"deep-pro": "unavailable"}
    first, text = run(mode="socratic", selection="x")
    assert text == "from everyday-lite" and "isn't responding" in first["note"]


def test_backup_models_setting(monkeypatch, tmp_path):
    monkeypatch.setattr(config, "SETTINGS_PATH", tmp_path / "settings.json")
    monkeypatch.delenv("GEMINI_BACKUP_MODELS", raising=False)
    assert config.get_backup_models() == config.DEFAULT_BACKUP_MODELS
    monkeypatch.setenv("GEMINI_BACKUP_MODELS", " gemma-4-31b-it , ,gemini-2.5-flash")
    assert config.get_backup_models() == ["gemma-4-31b-it", "gemini-2.5-flash"]
    config.save_settings(backup_models=[])
    assert config.get_backup_models() == []  # an empty list in Settings turns them off
