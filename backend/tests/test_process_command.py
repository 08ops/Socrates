"""/process: one process from the page the student is on (or the passage they selected), with steps and a worked
example, as a chat answer they can add to their notes. It reads the page and the pages around it, sees the figures
on the page and its neighbours, and a figure it marks is cut out of the page and put in the answer."""
import json
import re

from app.config import IMAGES_DIR
from app.services import gemini_service as gem
from app.services import tutor

from .test_processes import make_book


def _upload(client, path):
    with open(path, "rb") as f:
        return client.post("/api/books", files={"file": (path.name, f, "application/pdf")}).json()


def _done(text):
    events = [json.loads(line[6:]) for line in text.splitlines() if line.startswith("data: ")]
    return next(e for e in events if e.get("done"))["message"]


REPLY = """### Decimal to binary

Turns a whole number into base 2.

**Steps:**

1. Divide by 2 and write down the remainder.
2. Repeat with the quotient until it is 0.
3. Read the remainders from the last to the first.

[[FIGURE 1]]

**Worked example:** convert 6.

| Division | Quotient | Remainder |
|---|---|---|
| 6 / 2 | 3 | 0 |
| 3 / 2 | 1 | 1 |
| 1 / 2 | 0 | 1 |

So $6 = \\mathbf{110_2}$. Check: $4 + 2 = 6$."""


def test_process_reads_around_the_page_and_puts_in_the_figure(client, tmp_path, monkeypatch):
    b = _upload(client, make_book(tmp_path / "deck.pdf"))
    seen = []

    def fake_answer(inp):
        seen.append(inp)
        yield {"provider": "Gemini (stand-in)"}
        yield {"t": REPLY}

    monkeypatch.setattr("app.routers.ai.tutor.stream_answer", fake_answer)
    r = client.post(f"/api/books/{b['id']}/ask", json={"mode": "process", "page": 2})
    assert r.status_code == 200 and '"done": true' in r.text
    inp = seen[-1]
    assert inp.mode == "process" and tutor.is_deep(inp)
    assert [p for p, _t in inp.context_pages] == [1, 2, 3, 4]  # the page and two each side (the deck has 4)
    assert [p for p, _img in inp.context_images] == [1]  # page 1's working has an "=" in it
    assert [label for label, _img in inp.pictures] == ["[FIGURE 1] on page 1:"]  # the diagram, not the template's band
    assert inp.pictures[0][1][:8] == b"\x89PNG\r\n\x1a\n"
    prompt = gem.visible_prompt(inp)
    assert prompt.startswith("Task: Write up one process") and "Page 2, the page I'm on." in prompt

    content = _done(r.text)["content"]
    assert "[[FIGURE" not in content and "**Worked example:**" in content and "| 6 / 2 | 3 | 0 |" in content
    m = re.search(r"!\[p\. 1\|420\]\(/api/images/(process-[0-9a-f]+\.png)\)", content)
    assert m and (IMAGES_DIR / m.group(1)).read_bytes()[:4] == b"\x89PNG"
    assert client.get(f"/api/books/{b['id']}/chat").json()[-1]["content"] == content  # kept with the figure in


def test_process_on_a_selection_or_a_named_process(client, tmp_path, monkeypatch):
    b = _upload(client, make_book(tmp_path / "deck.pdf"))
    seen = []
    monkeypatch.setattr("app.routers.ai.tutor.stream_answer", lambda inp: seen.append(inp) or iter([{"provider": "Fake"}, {"t": "No process here."}]))
    client.post(f"/api/books/{b['id']}/ask", json={"mode": "process", "page": 1, "selection": "divide it by 2 again and again"})
    prompt = gem.visible_prompt(seen[-1])
    assert 'Selected passage (page 1):\n"""\ndivide it by 2 again and again' in prompt and "Page 1, the page I'm on." not in prompt
    client.post(f"/api/books/{b['id']}/ask", json={"mode": "process", "page": 4, "question": "decimal to binary"})
    assert "My question: decimal to binary" in gem.visible_prompt(seen[-1])
    assert [p for p, _t in seen[-1].context_pages] == [2, 3, 4]
    assert seen[-1].pictures == []  # no figures on pages 3 and 4


def test_process_without_gemini_goes_again_as_text(client, tmp_path, monkeypatch):
    b = _upload(client, make_book(tmp_path / "deck.pdf"))
    calls = []

    def fake_answer(inp):
        calls.append(inp)
        if inp.pictures or inp.context_images:
            raise gem.GeminiError("Gemini's free limit was reached.", "rate_limit")
        yield {"provider": "Groq (stand-in)"}
        yield {"t": REPLY}

    monkeypatch.setattr("app.routers.ai.tutor.stream_answer", fake_answer)
    r = client.post(f"/api/books/{b['id']}/ask", json={"mode": "process", "page": 1})
    assert '"error"' not in r.text
    assert len(calls) == 2 and calls[0].pictures and not calls[1].pictures and not calls[1].context_images
    assert calls[1].context_pages == calls[0].context_pages
    content = _done(r.text)["content"]
    assert _done(r.text)["provider"] == "Groq (stand-in)"
    assert "[[FIGURE" not in content and "/api/images/" not in content  # a figure it didn't see isn't put in


def test_process_stops_at_an_error_once_it_has_written(client, tmp_path, monkeypatch):
    b = _upload(client, make_book(tmp_path / "deck.pdf"))
    calls = []

    def fake_answer(inp):
        calls.append(inp)
        yield {"provider": "Gemini (stand-in)"}
        yield {"t": "### Decimal"}
        raise gem.GeminiError("Gemini stopped.", "unavailable")

    monkeypatch.setattr("app.routers.ai.tutor.stream_answer", fake_answer)
    r = client.post(f"/api/books/{b['id']}/ask", json={"mode": "process", "page": 1})
    assert len(calls) == 1 and "Gemini stopped." in r.text


def test_other_commands_dont_go_again_without_their_pictures(client, tmp_path, monkeypatch):
    b = _upload(client, make_book(tmp_path / "deck.pdf"))
    calls = []

    def fake_answer(inp):
        calls.append(inp)
        raise gem.GeminiError("Gemini's free limit was reached.", "rate_limit")
        yield {}

    monkeypatch.setattr("app.routers.ai.tutor.stream_answer", fake_answer)
    client.post(f"/api/books/{b['id']}/ask", json={"mode": "answers", "page": 1})
    assert len(calls) == 1


def test_process_needs_nothing_typed(client, tmp_path):
    b = _upload(client, make_book(tmp_path / "deck.pdf"))
    r = client.post(f"/api/books/{b['id']}/ask", json={"mode": "process", "page": 2})
    assert r.status_code == 200 and "No Gemini API key" in r.text  # past validation; no AI in the tests
