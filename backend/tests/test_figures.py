"""Pictures in the book: found on the page with their captions, for the reader to mark."""
from pathlib import Path

import pymupdf

from app.services import book_figures as bf

BODY = "The cell is the smallest unit of life, and every living thing is made of one or more of them, as we will see."


def figure_book(path: Path) -> Path:
    doc = pymupdf.open()

    # A photo with its caption under it, and a diagram drawn small in pieces, its labels written beside it.
    pg = doc.new_page()
    pg.insert_text((72, 80), BODY, fontsize=10)
    pix = pymupdf.Pixmap(pymupdf.csRGB, pymupdf.IRect(0, 0, 120, 80), False)
    pix.set_rect(pix.irect, (200, 40, 40))
    pg.insert_image(pymupdf.Rect(200, 110, 400, 250), pixmap=pix)
    pg.insert_text((230, 270), "Figure 1.2: A red cell under the microscope.", fontsize=9)
    pg.insert_text((72, 320), BODY, fontsize=10)
    pg.draw_rect(pymupdf.Rect(260, 360, 330, 385), color=(0, 0, 0), fill=(0.9, 0.9, 0.9))
    pg.draw_rect(pymupdf.Rect(260, 395, 330, 420), color=(0, 0, 0), fill=(0.9, 0.9, 0.9))
    pg.insert_text((200, 377), "nucleus", fontsize=9)
    pg.insert_text((200, 412), "wall", fontsize=9)
    pg.insert_text((250, 445), "Figure 1.3: Two parts of a cell.", fontsize=9)
    pg.insert_text((72, 490), BODY, fontsize=10)

    # A table ruled with lines, its caption over it.
    pg = doc.new_page()
    pg.insert_text((72, 80), BODY, fontsize=10)
    pg.insert_text((200, 120), "Table 2: Sizes of cells", fontsize=9)
    for i in range(5):
        pg.draw_line((200, 130 + 25 * i), (420, 130 + 25 * i))
    pg.draw_line((200, 130), (200, 230))
    pg.draw_line((420, 130), (420, 230))
    for i in range(4):
        pg.insert_text((210, 147 + 25 * i), f"cell {i + 1}    {10 * (i + 1)} um", fontsize=9)
    pg.insert_text((72, 270), BODY, fontsize=10)

    # Prose about a figure isn't a caption, and a page of text has no figures.
    pg = doc.new_page()
    pg.insert_text((72, 80), "Figure 1.2 shows a cell that has been stained so its parts can be seen.", fontsize=10)
    doc.save(path)
    return path


def test_figures_on_a_page_are_found_with_their_captions(tmp_path):
    path = figure_book(tmp_path / "cells.pdf")
    one = bf.find(path, 1)
    assert [(f["label"], f["caption"]) for f in one] == [
        ("Figure 1.2", "Figure 1.2: A red cell under the microscope."),
        ("Figure 1.3", "Figure 1.3: Two parts of a cell."),
    ]
    photo, diagram = (f["box"] for f in one)
    w, h = pymupdf.paper_size("a4")  # a new page's size
    # The picture (kept its shape: 200 x 133 points) with a little room round it.
    assert abs(photo[0] * w - 196) < 1 and abs(photo[1] * h - 109.3) < 1 and abs(photo[2] * w - 404) < 1 and abs(photo[3] * h - 250.7) < 1
    # The diagram is its drawings and the labels beside them, not the caption or the text round it.
    assert diagram[0] * w < 200 and diagram[2] * w > 330 and 350 < diagram[1] * h < 370 and diagram[3] * h < 430

    two = bf.find(path, 2)
    assert [(f["label"], f["caption"]) for f in two] == [("Table 2", "Table 2: Sizes of cells")]
    assert two[0]["box"][1] * h > 120  # under its caption

    assert bf.find(path, 3) == [] and bf.find(path, 0) == [] and bf.find(path, 9) == []


def test_the_reader_gets_a_pages_figures(client, tmp_path):
    path = figure_book(tmp_path / "cells.pdf")
    with path.open("rb") as f:
        bid = client.post("/api/books", files={"file": ("cells.pdf", f, "application/pdf")}).json()["id"]
    figs = client.get(f"/api/books/{bid}/pages/1/figures").json()
    assert [f["label"] for f in figs] == ["Figure 1.2", "Figure 1.3"]
    assert client.get(f"/api/books/{bid}/pages/3/figures").json() == []
    assert client.get(f"/api/books/{bid}/pages/99/figures").status_code == 404
    # Taking one whole is a snip of its box.
    x0, y0, x1, y1 = figs[0]["box"]
    snip = client.post(f"/api/books/{bid}/snip", json={"page": 1, "x0": x0, "y0": y0, "x1": x1, "y1": y1}).json()
    assert snip["url"].startswith("/api/images/snip-")
