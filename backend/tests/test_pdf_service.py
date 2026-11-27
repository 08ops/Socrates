from app.services.pdf_service import chapters_from_toc, read_meta, render_clip_png


def test_chapter_ranges_nest_correctly():
    toc = [[1, "Ch 1", 1], [2, "1.1", 2], [2, "1.2", 4], [1, "Ch 2", 7], [2, "2.1", 7]]
    r = {c.title: (c.start_page, c.end_page) for c in chapters_from_toc(toc, 10)}
    assert r == {"Ch 1": (1, 6), "1.1": (2, 3), "1.2": (4, 6), "Ch 2": (7, 10), "2.1": (7, 10)}


def test_invalid_toc_entries_are_skipped():
    toc = [[1, "Front", -1], [1, "", 2], [1, "Real", 3], [1, "Beyond", 99]]
    chs = chapters_from_toc(toc, 5)
    assert [(c.title, c.start_page, c.end_page) for c in chs] == [("Real", 3, 5)]


def test_read_meta(sample_pdf):
    meta = read_meta(sample_pdf, "bio.pdf")
    assert meta.title == "Biology Basics"
    assert meta.page_count == 8
    assert meta.has_text
    assert [c.title for c in meta.chapters] == ["Chapter 1", "Section 1.1", "Section 1.2", "Chapter 2"]


def test_render_clip(sample_pdf):
    png = render_clip_png(sample_pdf, 1, 0.1, 0.2, 0.6, 0.5)
    assert png[:8] == b"\x89PNG\r\n\x1a\n"
