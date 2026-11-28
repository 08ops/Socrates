"""Who answers: Gemini or local Qwen."""
import pytest

from app import config
from app.services import gemini_service as gem
from app.services import local_service as local
from app.services import tutor


@pytest.fixture
def fake(monkeypatch):
    """Fake both models. Set state["gemini_error"] to make Gemini fail."""
    state = {"ready": True, "gemini_error": None, "calls": []}

    def fake_gemini(inp):
        state["calls"].append("gemini")
        if state["gemini_error"]:
            raise gem.GeminiError("limit", state["gemini_error"])
        yield "from gemini"

    def fake_local(inp):
        state["calls"].append("local")
        yield "from qwen"

    monkeypatch.setattr(gem, "stream_answer", fake_gemini)
    monkeypatch.setattr(local, "stream_answer", fake_local)
    monkeypatch.setattr(local, "status", lambda fresh=False: {"ready": state["ready"]})
    monkeypatch.setattr(config, "get_flag", lambda name, default=True: state.get(name, default))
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
    assert text == "from gemini" and first["provider"].startswith("Gemini")


def test_easy_tasks_use_gemini_when_local_is_off_or_missing(fake):
    fake["local_easy"] = False
    assert run(mode="simplify", selection="x")[1] == "from gemini"
    fake["local_easy"] = True
    fake["ready"] = False
    assert run(mode="simplify", selection="x")[1] == "from gemini"


def test_images_always_go_to_gemini(fake):
    assert run(mode="define", selection="x", snip_png=b"png")[1] == "from gemini"


@pytest.mark.parametrize("kind", ["rate_limit", "no_key"])
def test_falls_back_to_local_at_gemini_limit(fake, kind):
    fake["gemini_error"] = kind
    first, text = run(mode="explain", selection="x")
    assert text == "from qwen" and first["note"] == tutor.NOTES[kind]


def test_no_fallback_for_images_other_errors_or_when_disabled(fake):
    fake["gemini_error"] = "rate_limit"
    with pytest.raises(gem.GeminiError):
        run(mode="explain", snip_png=b"png")
    fake["local_fallback"] = False
    with pytest.raises(gem.GeminiError):
        run(mode="explain", selection="x")
    fake["local_fallback"] = True
    fake["gemini_error"] = "bad_key"
    with pytest.raises(gem.GeminiError):
        run(mode="explain", selection="x")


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
