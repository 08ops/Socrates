"""Tables in the book: found on the page with their captions and cells, for the reader to mark."""
from pathlib import Path

import pymupdf

from app.services import book_tables as bt

BODY = "The cell is the smallest unit of life, and every living thing is made of one or more of them, as we will see."
GRID = [["Light", "Rate", "Oxygen"], ["Low", "2.1", "0.4 ml"], ["Medium", "5.8", "1.2 ml"], ["High", "9.3", "2.0 ml"]]
PIGMENTS = [["Chlorophyll a", "Blue-green", "430"], ["Chlorophyll b", "Yellow-green", "453"], ["Carotene", "Orange", "449"]]


def table_book(path: Path) -> Path:
    doc = pymupdf.open()

    # 1: ruled all over, its caption over it.
    pg = doc.new_page()
    pg.insert_text((72, 80), BODY, fontsize=10)
    pg.insert_text((100, 118), "Table 1.1: Rates of photosynthesis by light.", fontsize=9)
    cols = [100, 220, 330, 450]
    for i in range(len(GRID) + 1):
        pg.draw_line((100, 125 + 22 * i), (450, 125 + 22 * i))
    for x in cols:
        pg.draw_line((x, 125), (x, 125 + 22 * len(GRID)))
    for i, row in enumerate(GRID):
        for j, cell in enumerate(row):
            pg.insert_text((cols[j] + 6, 140 + 22 * i), cell, fontsize=9)
    pg.insert_text((72, 260), BODY, fontsize=10)

    # 2: ruled between its rows, its columns only spaced apart.
    pg = doc.new_page()
    pg.insert_text((72, 80), BODY, fontsize=10)
    pg.insert_text((200, 120), "Table 2: Sizes of cells", fontsize=9)
    for i in range(5):
        pg.draw_line((200, 130 + 25 * i), (420, 130 + 25 * i))
    pg.draw_line((200, 130), (200, 230))
    pg.draw_line((420, 130), (420, 230))
    for i in range(4):
        pg.insert_text((210, 147 + 25 * i), f"cell {i + 1}", fontsize=9)
        pg.insert_text((330, 147 + 25 * i), f"{10 * (i + 1)} um", fontsize=9)
    pg.insert_text((72, 270), BODY, fontsize=10)

    # 3: a rule over it, one under its head and one at its foot; and a title over a ruled table with no caption.
    pg = doc.new_page()
    pg.insert_text((72, 80), BODY, fontsize=10)
    pg.insert_text((120, 118), "Table 3.2: Pigments and the light they absorb.", fontsize=9)
    pg.draw_line((120, 126), (470, 126), width=1)
    for x, head in ((125, "Pigment"), (260, "Colour"), (380, "Peak (nm)")):
        pg.insert_text((x, 140), head, fontsize=9)
    pg.draw_line((120, 146), (470, 146), width=0.5)
    for i, row in enumerate(PIGMENTS):
        for x, cell in zip((125, 260, 380), row):
            pg.insert_text((x, 160 + 16 * i), cell, fontsize=9)
    pg.draw_line((120, 206), (470, 206), width=1)
    pg.insert_text((100, 300), "Hub or switch", fontsize=12)
    for i in range(3):
        pg.draw_line((100, 310 + 22 * i), (400, 310 + 22 * i))
    for x in (100, 250, 400):
        pg.draw_line((x, 310), (x, 354))
    for i, (a, b) in enumerate([("Hub", "Switch"), ("Layer 1", "Layer 2")]):
        pg.insert_text((106, 325 + 22 * i), a, fontsize=9)
        pg.insert_text((256, 325 + 22 * i), b, fontsize=9)

    # 4: a paragraph in a frame and a photo with its caption aren't tables; 5: nor is a page of text.
    pg = doc.new_page()
    pg.draw_rect(pymupdf.Rect(90, 100, 500, 190), color=(0, 0, 0))
    pg.insert_textbox(pymupdf.Rect(100, 110, 490, 180), (BODY + " ") * 3, fontsize=9)
    pix = pymupdf.Pixmap(pymupdf.csRGB, pymupdf.IRect(0, 0, 120, 80), False)
    pix.set_rect(pix.irect, (200, 40, 40))
    pg.insert_image(pymupdf.Rect(200, 230, 400, 370), pixmap=pix)
    pg.insert_text((230, 390), "Figure 4.1: A red cell under the microscope.", fontsize=9)
    pg = doc.new_page()
    pg.insert_text((72, 80), BODY, fontsize=10)
    doc.save(path)
    return path


def test_tables_are_found_with_their_captions_and_cells(tmp_path):
    path = table_book(tmp_path / "cells.pdf")
    [grid] = bt.find(path, 1)
    assert (grid["label"], grid["caption"]) == ("Table 1.1", "Table 1.1: Rates of photosynthesis by light.")
    assert grid["rows"] == GRID
    w, h = pymupdf.paper_size("a4")
    x0, y0, x1, y1 = grid["box"]
    assert abs(x0 * w - 97) < 2 and abs(x1 * w - 453) < 2 and abs(y0 * h - 122) < 2 and abs(y1 * h - 216) < 2  # its lines, a little room round them

    # Columns from the gaps between the words, not every space: "cell 1" is one cell.
    [sizes] = bt.find(path, 2)
    assert sizes["label"] == "Table 2" and sizes["rows"] == [[f"cell {i}", f"{10 * i} um"] for i in range(1, 5)]

    pigments, hub = bt.find(path, 3)
    assert pigments["label"] == "Table 3.2" and pigments["rows"] == [["Pigment", "Colour", "Peak (nm)"], *PIGMENTS]
    assert (hub["label"], hub["caption"], hub["rows"]) == ("", "Hub or switch", [["Hub", "Switch"], ["Layer 1", "Layer 2"]])

    assert bt.find(path, 4) == [] and bt.find(path, 5) == [] and bt.find(path, 0) == [] and bt.find(path, 9) == []


def test_the_reader_gets_a_pages_tables_and_no_picture_of_them(client, tmp_path):
    path = table_book(tmp_path / "cells.pdf")
    with path.open("rb") as f:
        bid = client.post("/api/books", files={"file": ("cells.pdf", f, "application/pdf")}).json()["id"]
    tables = client.get(f"/api/books/{bid}/pages/2/tables").json()
    assert [t["label"] for t in tables] == ["Table 2"] and tables[0]["rows"][0] == ["cell 1", "10 um"]
    # The picture marks found it as a figure (ruled, captioned): it's marked once, as a table.
    from app.services import book_figures

    assert [f["label"] for f in book_figures.find(path, 2)] == ["Table 2"]
    assert client.get(f"/api/books/{bid}/pages/2/figures").json() == []
    assert "Figure 4.1" in [f["label"] for f in client.get(f"/api/books/{bid}/pages/4/figures").json()]
    assert client.get(f"/api/books/{bid}/pages/5/tables").json() == []
    assert client.get(f"/api/books/{bid}/pages/99/tables").status_code == 404
