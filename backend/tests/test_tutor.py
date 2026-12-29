"""Who answers: the Gemini chain, Groq, or local Qwen."""
import httpx
import pytest

from app import config
from app.services import gemini_service as gem
from app.services import groq_service as groq
from app.services import local_service as local
from app.services import model_download
from app.services import tutor


@pytest.fixture
def fake(monkeypatch):
    """Fake every model. state["errors"][model] = kind makes that model fail.

    "*gemini" / "*groq" make every model of that family fail; Qwen is called "local".
    """
    state = {"ready": True, "running": False, "downloaded": False, "errors": {}, "daily": True, "deep_model": "", "backups": [], "groq_key": "", "groq_models": ["groq-big"], "calls": []}

    def fail_if_set(model, family):
        state["calls"].append(model)
        if kind := state["errors"].get(model) or state["errors"].get(f"*{family}"):
            err = gem.GeminiError(f"{model} failed", kind)
            err.daily = state["daily"]
            raise err

    def fake_gemini(inp, model=None):
        fail_if_set(model, "gemini")
        yield f"from {model}"

    def fake_summary(book_title, title, style, pages, page_images=None, model=None, figures=None):
        return fake_gemini(None, model)

    def fake_groq(inp, model):
        fail_if_set(model, "groq")
        yield f"from {model}"

    def fake_local(inp):
        fail_if_set("local", "local")
        yield "from qwen"

    monkeypatch.setattr(gem, "stream_answer", fake_gemini)
    monkeypatch.setattr(gem, "stream_summary", fake_summary)
    monkeypatch.setattr(groq, "stream_answer", fake_groq)
    monkeypatch.setattr(local, "stream_answer", fake_local)
    monkeypatch.setattr(config, "get_model", lambda: "everyday-lite")
    monkeypatch.setattr(config, "get_deep_model", lambda: state["deep_model"])
    monkeypatch.setattr(config, "get_backup_models", lambda: state["backups"])
    monkeypatch.setattr(config, "get_groq_key", lambda: state["groq_key"])
    monkeypatch.setattr(config, "get_groq_models", lambda: state["groq_models"])
    monkeypatch.setattr(local, "status", lambda fresh=False: {"ready": state["ready"], "running": state["running"] or state["ready"], "model": "qwen-test"})
    monkeypatch.setattr(model_download, "installed", lambda name: state["downloaded"])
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
    f = local.ThinkFilter()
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


# --------------------------------------------------------------------------- Groq
def test_groq_steps_in_after_gemini_and_before_local(fake):
    fake["groq_key"] = "gsk_test"
    fake["groq_models"] = ["groq-big", "groq-small"]
    fake["errors"] = {"*gemini": "rate_limit", "groq-big": "rate_limit"}
    first, text = run(mode="explain", selection="x")
    assert text == "from groq-small" and fake["calls"] == ["everyday-lite", "groq-big", "groq-small"]
    assert first["provider"] == "Groq (groq-small)" and first["note"].endswith("so Groq (groq-small) answered.")
    fake["errors"]["*groq"] = "rate_limit"
    tutor.reset_cooldowns()
    assert run(mode="explain", selection="x")[1] == "from qwen"


def test_groq_is_skipped_without_a_key_and_never_sees_images(fake):
    fake["errors"] = {"*gemini": "rate_limit"}
    assert run(mode="explain", selection="x")[1] == "from qwen"
    assert "groq-big" not in fake["calls"]
    fake["groq_key"] = "gsk_test"
    with pytest.raises(gem.GeminiError):
        run(mode="explain", snip_png=b"png")
    assert "groq-big" not in fake["calls"]


def test_easy_tasks_go_to_groq_when_local_qwen_is_missing(fake):
    fake["groq_key"] = "gsk_test"
    fake["ready"] = False
    first, text = run(mode="define", selection="osmosis")
    assert text == "from groq-big" and fake["calls"] == ["groq-big"]
    fake["ready"] = True  # once Qwen is installed it takes the easy jobs, with Groq behind it
    fake["errors"] = {"local": "local"}
    assert run(mode="define", selection="osmosis")[1] == "from groq-big"


def test_a_too_long_question_moves_on_without_parking_groq(fake):
    fake["groq_key"] = "gsk_test"
    fake["errors"] = {"*gemini": "rate_limit", "groq-big": "too_large"}
    first, text = run(mode="explain", selection="x")
    assert text == "from qwen" and "Groq (groq-big) can't take a question this long" in first["note"]
    fake["errors"] = {"*gemini": "rate_limit"}
    fake["calls"].clear()
    assert run(mode="explain", selection="x")[1] == "from groq-big"  # not parked


def _response(code, message="", headers=None):
    return httpx.Response(code, json={"error": {"message": message, "type": "x"}}, headers=headers or {})


def test_groq_errors_are_classified():
    assert groq._error(_response(401, "Invalid API Key"), "m").kind == "bad_key"
    day = groq._error(_response(429, "Rate limit reached for model `m` on tokens per day (TPD): Limit 200000"), "m")
    assert day.kind == "rate_limit" and day.daily
    minute = groq._error(_response(429, "Rate limit reached on requests per minute (RPM)", {"retry-after": "7"}), "m")
    assert minute.kind == "rate_limit" and not minute.daily
    assert groq._error(_response(429, "slow down", {"retry-after": "900"}), "m").daily
    assert groq._error(_response(413, "Request too large on tokens per minute (TPM)"), "m").kind == "too_large"
    assert groq._error(_response(400, "The model `m` has been decommissioned"), "m").kind == "not_found"
    assert groq._error(_response(503, "busy"), "m").kind == "unavailable"


def test_groq_stream_is_parsed_and_thinking_is_hidden():
    def event(text):
        return 'data: {"choices": [{"delta": {"content": %s}}]}' % __import__("json").dumps(text)

    lines = [event("<think>let me"), event(" see</think>"), "", event("\n\nWater"), event(" moves."), "data: [DONE]", event("ignored")]
    assert "".join(groq.parse_stream(lines)) == "Water moves."
    with pytest.raises(gem.GeminiError):
        list(groq.parse_stream(['data: {"error": {"message": "boom"}}']))


def test_groq_requests_are_trimmed_to_fit_the_free_plan():
    inp = gem.AskInput(
        mode="explain",
        book_title="Bio",
        selection="osmosis",
        context_pages=[(1, "a" * 9000), (2, "b" * 9000)],
        history=[("user", "q" * 5000), ("model", "r" * 5000)] * 6,
    )
    body = groq._body(inp, "openai/gpt-oss-120b")
    assert body["include_reasoning"] is False and body["stream"] is True
    msgs = body["messages"]
    assert len(msgs) == 1 + groq.HISTORY_TURNS + 1  # system + trimmed history + question
    assert all(len(m["content"]) <= groq.HISTORY_CHARS for m in msgs[1:-1])
    assert len(msgs[-1]["content"]) < 2 * groq.PAGE_CHARS + 1000
    assert groq._body(inp, "qwen/qwen3.8-27b")["reasoning_effort"] == "none"


def test_offline_errors_say_why_local_qwen_did_not_step_in(fake):
    """A downloaded model with no Ollama to run it is named in the error, instead of only "offline"."""
    fake["ready"] = False
    fake["errors"]["*gemini"] = "offline"
    fake["downloaded"] = True
    with pytest.raises(gem.GeminiError) as e:
        run(mode="explain", selection="x")
    assert "can't be reached" in str(e.value) and "Ollama, which runs it, isn't installed" in str(e.value)

    fake["running"] = True  # Ollama runs, but without the model
    with pytest.raises(gem.GeminiError) as e:
        run(mode="explain", selection="x")
    assert "qwen-test) isn't downloaded into Ollama" in str(e.value)

    fake["running"], fake["downloaded"] = False, False  # never set up: nothing to explain
    with pytest.raises(gem.GeminiError) as e:
        run(mode="explain", selection="x")
    assert "Qwen" not in str(e.value)

    fake["downloaded"], fake["local_fallback"] = True, False  # switched off: not mentioned either
    with pytest.raises(gem.GeminiError) as e:
        run(mode="explain", selection="x")
    assert "Qwen" not in str(e.value)
