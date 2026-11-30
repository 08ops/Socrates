"""Notes are saved as Markdown and exported from the editor's document (with image sizes)."""
import io

from docx import Document
from PIL import Image

from app.services import exporter, transport


def _book(client, sample_pdf):
    with sample_pdf.open("rb") as f:
        return client.post("/api/books", files={"file": ("bio.pdf", f, "application/pdf")}).json()


def test_markdown_notes_round_trip(client, sample_pdf):
    book = _book(client, sample_pdf)
    nb = client.get(f"/api/books/{book['id']}/notebook").json()
    assert nb["content"] == ""  # new notebooks start as empty Markdown

    md = "# Cells\n\n- **Mitochondria** make ATP\n\n![Biology Basics, p. 2|320](/api/images/x.png)\n"
    assert client.put(f"/api/notebooks/{nb['id']}", json={"content": md}).json()["ok"]
    assert client.get(f"/api/books/{book['id']}/notebook").json()["content"] == md

    # The plain GET export still works for Markdown notes (one paragraph per line).
    r = client.get(f"/api/notebooks/{nb['id']}/export?format=pdf")
    assert r.status_code == 200 and r.content[:4] == b"%PDF"


def test_export_uses_the_editor_document_and_image_width(client, sample_pdf):
    book = _book(client, sample_pdf)
    nb = client.get(f"/api/books/{book['id']}/notebook").json()
    snip = client.post(f"/api/books/{book['id']}/snip", json={"page": 2, "x0": 0.1, "y0": 0.2, "x1": 0.6, "y1": 0.5}).json()
    doc = {
        "type": "doc",
        "content": [
            {"type": "heading", "attrs": {"level": 1}, "content": [{"type": "text", "text": "Cells"}]},
            {"type": "image", "attrs": {"src": snip["url"], "alt": "p. 2", "width": 192}},
        ],
    }
    for fmt, magic in (("pdf", b"%PDF"), ("docx", b"PK")):
        r = client.post(f"/api/notebooks/{nb['id']}/export", json={"format": fmt, "doc": doc})
        # Disguised on the way (see services/transport.py); the page decodes it.
        assert r.status_code == 200 and r.content[:len(magic)] != magic and transport.scramble(r.content)[:len(magic)] == magic
        assert "content-disposition" not in r.headers

    # A 192 px wide image in the notes is 2 inches wide in Word.
    r = client.post(f"/api/notebooks/{nb['id']}/export", json={"format": "docx", "doc": doc})
    shape = Document(io.BytesIO(transport.scramble(r.content))).inline_shapes[0]
    assert abs(shape.width.inches - 2.0) < 0.01
    assert client.post(f"/api/notebooks/{nb['id']}/export", json={"format": "html", "doc": doc}).status_code == 422


def test_image_size_from_width():
    buf = io.BytesIO()
    Image.new("RGB", (1440, 720)).save(buf, "PNG")
    assert exporter._image_size_in(buf, 288) == (3.0, 1.5)
    assert exporter._image_size_in(buf, None)[0] == 6.0  # no width: snip default, capped at the page
    assert exporter._px("320px") == 320 and exporter._px(None) is None and exporter._px("wide") is None
