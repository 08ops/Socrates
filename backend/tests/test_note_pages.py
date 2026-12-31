"""A note read like a book: laid out as pages, with contents, search, pictures and highlights."""
import pymupdf

from app.config import RENDERS_DIR
from app.services import exporter, transport


def _text(t):
    return [{"type": "text", "text": t}]


def _doc(*blocks):
    return {"type": "doc", "content": list(blocks)}


def h(level, text):
    return {"type": "heading", "attrs": {"level": level}, "content": _text(text)}


def p(text):
    return {"type": "paragraph", "content": _text(text)}


FILLER = [p(f"Line {i}: the mitochondria makes energy for the cell in many small steps.") for i in range(70)]
LONG = _doc(h(1, "Energy"), *FILLER, h(3, "Respiration"), p("Glucose and oxygen become carbon dioxide and water."))


def _note(client, title="Cells"):
    return client.post("/api/notebooks", json={"title": title, "content": "x"}).json()


def _render(client, note_id, doc):
    r = client.post(f"/api/notebooks/{note_id}/render", json={"doc": doc})
    assert r.status_code == 200, r.text
    return r.json()


def test_headings_go_in_the_pdfs_outline():
    pdf = exporter.to_pdf(_doc(h(1, "One"), p("a"), h(3, "Deep"), h(2, "Two")), "T")
    with pymupdf.open(stream=pdf, filetype="pdf") as doc:
        assert doc.get_toc(simple=True) == [[1, "One", 1], [2, "Deep", 1], [2, "Two", 1]]  # a skipped level nests one deeper


def test_a_note_is_laid_out_as_pages_with_contents(client):
    note = _note(client)
    out = _render(client, note["id"], LONG)
    assert out["title"] == "Cells" and out["page_count"] >= 2 and len(out["version"]) == 12
    energy, resp = out["contents"]
    assert (energy["title"], energy["level"], energy["start_page"], energy["end_page"]) == ("Energy", 1, 1, out["page_count"])
    assert resp["title"] == "Respiration" and resp["level"] == 2 and resp["start_page"] == out["page_count"]
    assert sorted(RENDERS_DIR.glob(f"note-{note['id']}-*.pdf")) == [RENDERS_DIR / f"note-{note['id']}-{out['version']}.pdf"]

    # The same note gives the same pages; a changed one is laid out again, and the old pages go.
    assert _render(client, note["id"], LONG)["version"] == out["version"]
    again = _render(client, note["id"], _doc(p("Short now.")))
    assert again["version"] != out["version"] and again["page_count"] == 1 and again["contents"] == []
    assert [x.name for x in RENDERS_DIR.glob(f"note-{note['id']}-*.pdf")] == [f"note-{note['id']}-{again['version']}.pdf"]


def test_reading_a_notes_pages(client):
    note = _note(client)
    nid = note["id"]
    assert client.get(f"/api/notebooks/{nid}/pdf").status_code == 404  # not laid out yet
    out = _render(client, nid, LONG)

    pdf = client.get(f"/api/notebooks/{nid}/pdf")
    assert pdf.status_code == 200 and transport.scramble(pdf.content)[:4] == b"%PDF"
    assert "Line 0: the mitochondria" in client.get(f"/api/notebooks/{nid}/pages/1/text").json()["text"]
    assert client.get(f"/api/notebooks/{nid}/pages/99/text").status_code == 404

    found = client.get(f"/api/notebooks/{nid}/search", params={"q": "glucose oxygen"}).json()
    assert found["searchable_pages"] == out["page_count"]
    assert [r["page"] for r in found["results"]] == [out["page_count"]] and "[[Glucose]]" in found["results"][0]["snippet"]
    assert client.get(f"/api/notebooks/{nid}/search", params={"q": "zebra"}).json()["results"] == []

    snip = client.post(f"/api/notebooks/{nid}/snip", json={"page": 1, "x0": 0.1, "y0": 0.1, "x1": 0.6, "y1": 0.3}).json()
    assert snip["page"] == 1 and client.get(snip["url"]).status_code == 200
    assert client.get(f"/api/notebooks/{nid}/pages/1/pictures").status_code == 200

    assert client.post("/api/notebooks/9999/render", json={"doc": LONG}).status_code == 404


def _rects(client, nid, words, page=1):
    """Boxes over these words on a page of the note, as the reader would send them."""
    from app.routers.note_pages import current_pages, find_words

    with pymupdf.open(current_pages(nid)) as doc:
        found = find_words(doc, words, page)
    assert found and found[0] == page
    return found[1]


def test_highlights_in_a_note_follow_it_when_it_changes(client):
    note = _note(client)
    nid = note["id"]
    _render(client, nid, _doc(p("Osmosis moves water across membranes."), p("Diffusion spreads particles out.")))
    base = f"/api/notebooks/{nid}/highlights"
    keep = client.post(base, json={"page": 1, "text": "moves water", "rects": _rects(client, nid, "moves water")}).json()
    gone = client.post(base, json={"page": 1, "text": "spreads particles", "rects": _rects(client, nid, "spreads particles"), "color": "green"}).json()
    assert keep["note_id"] == nid and keep["merged"] == [] and gone["color"] == "green"
    assert client.patch(f"{base}/{keep['id']}", json={"note": "key idea"}).json()["note"] == "key idea"
    assert client.post(base, json={"page": 9, "text": "x", "rects": [[0.1, 0.1, 0.2, 0.2]]}).status_code == 400

    # The note grows a page in front and loses the second sentence: one highlight moves with its words, one goes.
    moved = _render(client, nid, _doc(*FILLER, p("Osmosis moves water across membranes.")))
    listed = client.get(base).json()
    assert [x["id"] for x in listed] == [keep["id"]]
    assert listed[0]["page"] == moved["page_count"] > 1 and listed[0]["note"] == "key idea" and listed[0]["version"] == moved["version"]
    assert listed[0]["rects"] == _rects(client, nid, "moves water", moved["page_count"])

    assert client.delete(f"{base}/{keep['id']}").json() == {"ok": True}
    assert client.get(base).json() == []
    # The one whose words went is gone.
    assert client.delete(f"{base}/{gone['id']}").status_code == 404


def test_deleting_a_note_takes_its_pages_highlights_and_conversation(client, sample_pdf, monkeypatch):
    with sample_pdf.open("rb") as f:
        b = client.post("/api/books", files={"file": ("bio.pdf", f, "application/pdf")}).json()
    note = client.post("/api/notebooks", json={"book_id": b["id"], "content": "Osmosis"}).json()
    nid = note["id"]
    _render(client, nid, _doc(p("Osmosis moves water.")))
    client.post(f"/api/notebooks/{nid}/highlights", json={"page": 1, "text": "moves water", "rects": _rects(client, nid, "moves water")})

    def fake_answer(inp):
        yield {"t": "Water."}

    monkeypatch.setattr("app.routers.ai.tutor.stream_answer", fake_answer)
    client.post(f"/api/books/{b['id']}/ask", json={"mode": "explain", "note_id": nid, "page": 1})
    assert len(client.get(f"/api/books/{b['id']}/chat", params={"note_id": nid}).json()) == 2

    client.delete(f"/api/notebooks/{nid}")
    assert list(RENDERS_DIR.glob(f"note-{nid}-*.pdf")) == []
    assert client.get(f"/api/books/{b['id']}/chat", params={"note_id": nid}).json() == []
    assert client.get(f"/api/notebooks/{nid}/highlights").status_code == 404
