"""Format with AI: the same words, laid out better, and never a note with parts missing."""
import pytest

from app.services import gemini_service as gem
from app.services import note_format as nf
from app.services import tutor

NOTE = """Eight great ideas

Moore's law - chip resources double every 18-24 months
Use abstraction to simplify design - lower-level details are hidden

![Computer Organization, p. 36|273](/api/images/snip-1.png)

A compiler translates a high-level language into assembly language."""


@pytest.fixture
def ai(monkeypatch):
    """A stand-in AI: state["reply"](request text) gives its answer; every request is kept."""
    state = {"requests": [], "reply": None}

    def stream_answer(inp):
        assert inp.system == nf.SYSTEM and inp.mode == "format"
        state["requests"].append(inp.question)
        body = inp.question.split("<<<\n", 1)[1].rsplit("\n>>>", 1)[0]
        yield {"provider": "Gemini (test)"}
        yield {"t": state["reply"](body)}

    monkeypatch.setattr(tutor, "stream_answer", stream_answer)
    return state


def test_formats_and_keeps_pictures_out_of_the_request(ai):
    ai["reply"] = lambda body: (
        "```markdown\n## Eight great ideas\n\n- **Moore's law**: chip resources double every 18-24 months\n"
        "- Use **abstraction** to simplify design: lower-level details are hidden\n\n[[IMAGE 1]]\n\n"
        "A **compiler** translates a high-level language into assembly language.\n```"
    )
    out = nf.format_note(NOTE, "Chapter 1")
    assert out["provider"] == "Gemini (test)"
    md = out["markdown"]
    assert md.startswith("## Eight great ideas") and "**compiler**" in md
    assert "![Computer Organization, p. 36|273](/api/images/snip-1.png)" in md  # the picture is back, as it was
    assert "```" not in md
    sent = ai["requests"][0]
    assert "/api/images" not in sent and "[[IMAGE 1]]" in sent and 'called "Chapter 1"' in sent


def test_a_picture_the_ai_dropped_is_put_back(ai):
    ai["reply"] = lambda body: body.replace("[[IMAGE 1]]", "")
    assert "![Computer Organization, p. 36|273](/api/images/snip-1.png)" in nf.format_note(NOTE)["markdown"]


@pytest.mark.parametrize(
    "reply, message",
    [
        (lambda body: body.split("\n\n")[0], "left out part of the note"),
        (lambda body: body + "\n\n" + "This is a long extra paragraph the model wrote on its own. " * 4, "added words of its own"),
    ],
)
def test_a_reply_that_changes_the_words_is_refused(ai, reply, message):
    ai["reply"] = reply
    with pytest.raises(gem.GeminiError, match=message):
        nf.format_note(NOTE)


def test_long_notes_go_in_parts_and_code_blocks_are_never_split(ai):
    ai["reply"] = lambda body: body
    code = "```\n" + "\n\n".join(f"line {i}" for i in range(30)) + "\n```"
    paragraphs = [f"Paragraph {i} " + "word " * 60 for i in range(40)]
    note = "\n\n".join(paragraphs[:20] + [code] + paragraphs[20:])
    out = nf.format_note(note)
    assert len(ai["requests"]) > 3
    assert all(len(r) < nf.PART_CHARS + 400 for r in ai["requests"])
    assert any(code in r for r in ai["requests"])  # the code block went whole, in one part
    assert nf.words(out["markdown"]) == nf.words(note)


def test_nothing_to_format(ai):
    ai["reply"] = lambda body: pytest.fail("the AI shouldn't be asked")
    with pytest.raises(gem.GeminiError, match="nothing to format"):
        nf.format_note("  \n ")
    picture_only = "![p. 3](/api/images/snip-2.png)"
    assert nf.format_note(picture_only)["markdown"] == picture_only


def test_word_check_ignores_markup():
    before = "Moore's law: <u>chips</u> double. ==Key== [link](https://example.com/a-b-c) &nbsp;"
    after = "## Moore's law\n\n- **chips** double\n- <mark data-color=\"#a6e3a1\">Key</mark> [link](https://x.org)"
    assert nf.words(before) == nf.words(after)


def test_format_route(client, monkeypatch):
    monkeypatch.setattr(nf, "format_note", lambda md, title: {"markdown": md.upper(), "provider": "x", "note": None})
    r = client.post("/api/notebooks/format", json={"markdown": "hi", "title": "t"})
    assert r.status_code == 200 and r.json()["markdown"] == "HI"

    def fail(md, title):
        raise gem.GeminiError("No model could answer right now", "offline")

    monkeypatch.setattr(nf, "format_note", fail)
    r = client.post("/api/notebooks/format", json={"markdown": "hi"})
    assert r.status_code == 400 and "No model" in r.json()["detail"]


def test_lines_the_ai_put_one_under_another_become_paragraphs():
    md = "**Cache hit**: found\n**Cache miss**: not found\n\n- a\n- b\n1. one\n2. two\n> quote\n> more\n## H\nText  \nkept on its own line\n```\ncode\ncode\n```"
    out = nf.separate_lines(md)
    assert "**Cache hit**: found\n\n**Cache miss**: not found" in out
    assert "- a\n- b\n1. one\n2. two\n> quote\n> more\n## H\nText  \nkept on its own line\n```\ncode\ncode\n```" in out


def test_a_title_heading_the_ai_added_is_dropped():
    assert nf.drop_added_title("# Memory\n\n## Hierarchy\n\ntext", "hierarchy text", "Memory") == "## Hierarchy\n\ntext"
    assert nf.drop_added_title("# **Memory**\ntext", "memory text", "memory") == "text"
    kept = "# Memory\n\ntext"
    assert nf.drop_added_title(kept, "# Memory\n\ntext", "Memory") == kept  # the student's own heading stays
    assert nf.drop_added_title(kept, "text", "Other title") == kept
