def upload(client, pdf):
    with pdf.open("rb") as f:
        return client.post("/api/books", files={"file": ("bio.pdf", f, "application/pdf")}).json()


def test_highlights_round_trip(client, sample_pdf):
    book = upload(client, sample_pdf)
    url = f"/api/books/{book['id']}/highlights"
    h = client.post(url, json={"page": 2, "text": " light energy ", "color": "green", "rects": [[0.1, 0.2, 0.5, 0.22], [2, -1, 3, 0]]}).json()
    assert h["text"] == "light energy" and h["color"] == "green" and h["rects"] == [[0.1, 0.2, 0.5, 0.22]]

    h2 = client.post(url, json={"page": 1, "text": "x", "color": "purple", "rects": [[0, 0, 0.1, 0.1]]}).json()
    assert h2["color"] == "yellow"  # unknown colours fall back to yellow
    assert [x["page"] for x in client.get(url).json()] == [1, 2]

    patched = client.patch(f"{url}/{h['id']}", json={"color": "pink", "note": "  exam!  "}).json()
    assert patched["color"] == "pink" and patched["note"] == "exam!"

    assert client.post(url, json={"page": 99, "text": "x", "rects": [[0, 0, 1, 1]]}).status_code == 400
    assert client.post(url, json={"page": 1, "text": "x", "rects": [[0.5, 0.5, 0.4, 0.6]]}).status_code == 400

    assert client.delete(f"{url}/{h2['id']}").json() == {"ok": True}
    assert client.delete(f"{url}/{h2['id']}").status_code == 404
    assert len(client.get(url).json()) == 1

    client.delete(f"/api/books/{book['id']}")
    assert client.get(url).status_code == 404


def _book_with_lines(path):
    import pymupdf

    doc = pymupdf.open()
    page = doc.new_page()
    page.insert_text((72, 100), "The mitochondria release energy from glucose in respiration.", fontsize=12)
    page.insert_text((72, 130), "Muscle cells have many of them because they need a lot of photo-", fontsize=12)
    page.insert_text((72, 145), "synthesis products and energy.", fontsize=12)
    page.insert_text((72, 300), "A line far below, about something else entirely.", fontsize=12)
    doc.save(path)
    return path


def _box(path, words):
    """Where some words are on page 1, as fractions of the page."""
    import pymupdf

    want = words.split()
    with pymupdf.open(path) as doc:
        page = doc[0]
        found = page.get_text("words")
        for i in range(len(found)):
            run = found[i : i + len(want)]
            if [w[4] for w in run] == want or [w[4].rstrip("-") for w in run] == want:
                r = pymupdf.Rect(run[0][:4])
                for w in run[1:]:
                    r |= pymupdf.Rect(w[:4])
                pw, ph = page.rect.width, page.rect.height
                return [r.x0 / pw, r.y0 / ph, r.x1 / pw, r.y1 / ph]
    raise AssertionError(f"{words!r} isn't on the page")


def test_highlighting_over_a_highlight_joins_them(client, tmp_path):
    pdf = _book_with_lines(tmp_path / "lines.pdf")
    book = upload(client, pdf)
    url = f"/api/books/{book['id']}/highlights"
    a = client.post(url, json={"page": 1, "text": "mitochondria release energy", "color": "yellow", "note": "key",
                               "rects": [_box(pdf, "mitochondria release energy")]}).json()
    assert a["merged"] == []

    # Over the end of it and on: one highlight, the words under both, the new colour, the note kept.
    b = client.post(url, json={"page": 1, "text": "energy from glucose", "color": "green", "note": "exam",
                               "rects": [_box(pdf, "energy from glucose")]}).json()
    assert b["id"] == a["id"] and b["merged"] == []
    assert b["text"] == "mitochondria release energy from glucose" and b["color"] == "green" and b["note"] == "key · exam"
    assert len(b["rects"]) == 1 and len(client.get(url).json()) == 1

    # A separate one further along the line, then one bridging the two: all three become one.
    c = client.post(url, json={"page": 1, "text": "respiration.", "rects": [_box(pdf, "respiration.")]}).json()
    assert c["id"] != a["id"] and len(client.get(url).json()) == 2
    d = client.post(url, json={"page": 1, "text": "glucose in respiration", "rects": [_box(pdf, "glucose in respiration.")]}).json()
    assert d["id"] == a["id"] and d["merged"] == [c["id"]]
    assert d["text"] == "mitochondria release energy from glucose in respiration."
    assert [h["id"] for h in client.get(url).json()] == [a["id"]]

    # Inside it: nothing new, just the colour.
    e = client.post(url, json={"page": 1, "text": "release", "color": "pink", "rects": [_box(pdf, "release")]}).json()
    assert e["id"] == a["id"] and e["color"] == "pink" and e["text"] == d["text"]

    # Another line, not touching: its own highlight.
    f = client.post(url, json={"page": 1, "text": "something else", "rects": [_box(pdf, "something else")]}).json()
    assert f["id"] != a["id"] and len(client.get(url).json()) == 2
    client.delete(f"/api/books/{book['id']}")


def test_a_highlight_over_two_lines_reads_as_one_passage(client, tmp_path):
    pdf = _book_with_lines(tmp_path / "lines.pdf")
    book = upload(client, pdf)
    url = f"/api/books/{book['id']}/highlights"
    first = _box(pdf, "need a lot of photo-")
    client.post(url, json={"page": 1, "text": "need a lot of photo-", "rects": [first]})
    joined = client.post(url, json={"page": 1, "text": "synthesis products", "rects": [first, _box(pdf, "synthesis products")]}).json()
    assert joined["text"] == "need a lot of photosynthesis products" and len(joined["rects"]) == 2
    client.delete(f"/api/books/{book['id']}")
