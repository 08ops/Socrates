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
