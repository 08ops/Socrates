from app.services import transport


def test_idle_check_ignores_itself(client):
    client.get("/api/health")
    first = client.get("/api/idle").json()["idle_seconds"]
    assert 0 <= first < 5
    assert client.get("/api/idle").json()["idle_seconds"] >= first  # checking doesn't reset it


def test_end_to_end_without_ai(client, sample_pdf):
    with sample_pdf.open("rb") as f:
        r = client.post("/api/books", files={"file": ("bio.pdf", f, "application/pdf")})
    assert r.status_code == 200, r.text
    book = r.json()
    assert book["title"] == "Biology Basics" and book["page_count"] == 8

    chapters = client.get(f"/api/books/{book['id']}/chapters").json()
    assert [c["title"] for c in chapters][:2] == ["Chapter 1", "Section 1.1"]

    pdf = client.get(f"/api/books/{book['id']}/file")
    assert pdf.content[:4] == b"%PDF" and pdf.headers["content-type"] == "application/pdf"
    # The reader's copy doesn't look like a PDF on the way (Edge or IDM would swallow it), but decodes to the same file.
    data = client.get(f"/api/books/{book['id']}/data")
    assert data.headers["content-type"].startswith("text/plain") and data.headers["x-content-type-options"] == "nosniff"
    assert b"%PDF" not in data.content[:1024] and transport.scramble(data.content) == pdf.content
    assert int(data.headers["content-length"]) == len(pdf.content)
    cover = client.get(f"/api/books/{book['id']}/cover")
    assert cover.status_code == 200 and cover.content[:4] == b"\x89PNG"
    assert client.get(f"/api/books/{book['id']}/cover").content == cover.content  # made once, then kept
    assert "Page 3: photosynthesis" in client.get(f"/api/books/{book['id']}/pages/3/text").json()["text"]
    assert client.get(f"/api/books/{book['id']}/pages/99/text").status_code == 404

    snip = client.post(f"/api/books/{book['id']}/snip", json={"page": 2, "x0": 0.1, "y0": 0.2, "x1": 0.6, "y1": 0.5}).json()
    assert client.get(snip["url"]).status_code == 200

    nb = client.post("/api/notebooks", json={"book_id": book["id"]}).json()
    doc = {"type": "doc", "content": [{"type": "paragraph", "content": [{"type": "text", "text": "hi"}]}, {"type": "image", "attrs": {"src": snip["url"]}}]}
    assert client.put(f"/api/notebooks/{nb['id']}", json={"content": doc}).status_code == 200
    for fmt, magic in (("pdf", b"%PDF"), ("docx", b"PK")):
        r = client.get(f"/api/notebooks/{nb['id']}/export?format={fmt}")
        assert r.status_code == 200 and r.content[:len(magic)] == magic
        assert "attachment" in r.headers["content-disposition"]

    # Without an API key the AI endpoints stream back a friendly error.
    r = client.post(f"/api/books/{book['id']}/ask", json={"mode": "explain", "selection": "photosynthesis", "page": 1})
    assert "No Gemini API key" in r.text
    assert '"kind": "no_key"' in r.text  # so the page offers to connect Gemini
    assert client.get(f"/api/books/{book['id']}/chat").json() == []
    r = client.post(f"/api/books/{book['id']}/summarize", json={"chapter_id": chapters[0]["id"], "style": "brief"})
    assert "No Gemini API key" in r.text
    assert '"kind": "no_key"' in r.text

    r = client.post("/api/books", files={"file": ("x.pdf", b"not a pdf", "application/pdf")})
    assert r.status_code == 400
    assert client.delete(f"/api/books/{book['id']}").json() == {"ok": True}
