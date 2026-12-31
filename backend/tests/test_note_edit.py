"""Edit with AI: a part of a note rewritten as the student asks, streamed for the editor to show as it comes."""
import json

from app.services import gemini_service as gem
from app.services import note_edit as ne

PART = "## Osmosis\n\nWater moves across a membrane.\n\n![p. 4](/api/images/snip-aaaaaaaaaaaa.png)\n\nIt goes from dilute to concentrated."


def _events(r) -> list[dict]:
    assert r.status_code == 200, r.text
    return [json.loads(line[6:]) for line in r.text.splitlines() if line.startswith("data: ")]


def fake(calls, *pieces, error=None):
    def stream(inp):
        calls.append(inp)
        if error:
            raise gem.GeminiError(error, "rate_limit")
        yield {"provider": "Gemini (stand-in)"}
        for p in pieces:
            yield {"t": p}

    return stream


def test_a_part_is_rewritten_as_it_streams_with_its_pictures_kept(client, monkeypatch):
    calls = []
    monkeypatch.setattr(ne.tutor, "stream_answer", fake(calls, "```markdown\n## Osmosis\n\nWater moves ", "through a membrane.\n\n[[IMAGE 1]]\n\nFrom dilute to concentrated.\n```"))
    body = {"markdown": PART, "instruction": "simpler", "title": "Cells", "headings": ["Diffusion", "Osmosis"], "focus": "Water moves across a membrane."}
    ev = _events(client.post("/api/notebooks/edit", json=body))

    # The picture goes as a marker, so the editor can put it back while the text streams.
    assert ev[0] == {"images": ["![p. 4](/api/images/snip-aaaaaaaaaaaa.png)"]} and ev[1] == {"provider": "Gemini (stand-in)"}
    assert [e["t"] for e in ev if "t" in e] == ["```markdown\n## Osmosis\n\nWater moves ", "through a membrane.\n\n[[IMAGE 1]]\n\nFrom dilute to concentrated.\n```"]
    assert ev[-1] == {
        "done": True,
        "markdown": "## Osmosis\n\nWater moves through a membrane.\n\n![p. 4](/api/images/snip-aaaaaaaaaaaa.png)\n\nFrom dilute to concentrated.",
        "unchanged": False,
    }
    q = calls[0].question
    assert "Title: Cells\n- Diffusion\n- Osmosis" in q and "[[IMAGE 1]]" in q and "/api/images" not in q
    assert "The passage to change (in the part above):\nWater moves across a membrane." in q and q.endswith("The student's request: simpler")
    assert calls[0].system == ne.SYSTEM and calls[0].temperature == ne.TEMPERATURE


def test_a_part_the_request_doesnt_touch_is_left_alone(client, monkeypatch):
    monkeypatch.setattr(ne.tutor, "stream_answer", fake([], "UNCHANGED."))
    ev = _events(client.post("/api/notebooks/edit", json={"markdown": PART, "instruction": "translate the code into Python"}))
    assert ev[-1] == {"done": True, "markdown": PART, "unchanged": True}


def test_editing_needs_something_to_change_and_says_when_the_ai_cant(client, monkeypatch):
    assert client.post("/api/notebooks/edit", json={"markdown": PART, "instruction": "  "}).status_code == 400
    assert client.post("/api/notebooks/edit", json={"markdown": " ", "instruction": "simpler"}).status_code == 400
    monkeypatch.setattr(ne.tutor, "stream_answer", fake([], error="Gemini's free limit was reached."))
    ev = _events(client.post("/api/notebooks/edit", json={"markdown": PART, "instruction": "simpler"}))
    assert ev[-1] == {"error": "Gemini's free limit was reached.", "kind": "rate_limit"}
