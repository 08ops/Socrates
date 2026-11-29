import pymupdf
from sqlmodel import create_engine

from app.services import gemini_service as gem
from app.services import search_service as ss

PAGES = [
    "Photosynthesis turns light energy into chemical energy in the chloroplast.",
    "The Calvin cycle fixes carbon dioxide using ATP and NADPH.",
    "Cellular respiration releases energy from glucose in the mitochondria.",
    "",  # a blank page
    "Enzymes speed up reactions. Photosynthetic enzymes include RuBisCO.",
]


def make_book(tmp_path):
    doc = pymupdf.open()
    for body in PAGES:
        doc.new_page().insert_text((72, 72), body, fontsize=10)
    path = tmp_path / "bio.pdf"
    doc.save(path)
    return path


def test_index_and_search(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'db.sqlite'}")
    ss.init(engine)
    assert ss.ensure_indexed(engine, 1, make_book(tmp_path)) == 4  # the blank page has no text

    hits = ss.search(engine, 1, "photosynth")  # unfinished word: prefix match, stems too
    assert [h["page"] for h in hits] == [1, 5]
    assert "[[Photosynthesis]]" in hits[0]["snippet"]
    assert [h["page"] for h in ss.search(engine, 1, "energy glucose")] == [3]  # every word must match
    assert ss.search(engine, 1, "   ") == [] and ss.search(engine, 1, "zebra") == []
    assert ss.search(engine, 1, 'quote " AND OR (') == []  # odd characters can't break the query
    assert ss.search(engine, 2, "energy") == []  # other books are separate

    # Questions: any meaningful word counts, best pages come back in book order.
    assert ss.best_pages(engine, 1, "What does the Calvin cycle do with carbon?", k=2)[0] == 2
    assert set(ss.best_pages(engine, 1, "Where is energy released from glucose?", k=2)) >= {3}

    ss.drop_book(engine, 1)
    assert ss.search(engine, 1, "energy") == []


def test_queries_are_safe():
    assert ss.all_words_query("Calvin cycle") == '"calvin" "cycle"*'
    assert ss.any_words_query("What is the Calvin cycle?") == '"calvin" OR "cycle"'
    assert ss.any_words_query("what is it") == '"what" OR "is" OR "it"'  # only stopwords: keep them
    assert ss.all_words_query("!!!") == ""


def test_whole_book_context_lists_the_found_pages():
    inp = gem.AskInput(mode="book", book_title="Bio", question="What is RuBisCO?", context_pages=[(2, "Calvin"), (5, "RuBisCO")])
    block = gem.context_block(inp)
    assert block.startswith("[Pages found by searching the whole book: 2, 5]")
    assert "cite the page" in gem.visible_prompt(inp)


def test_search_and_whole_book_endpoints(client, sample_pdf):
    with sample_pdf.open("rb") as f:
        book = client.post("/api/books", files={"file": ("bio.pdf", f, "application/pdf")}).json()
    r = client.get(f"/api/books/{book['id']}/search", params={"q": "photosynthesis"}).json()
    assert r["searchable_pages"] == 8 and len(r["results"]) == 8
    assert client.get(f"/api/books/{book['id']}/search").json()["results"] == []

    ask = f"/api/books/{book['id']}/ask"
    assert client.post(ask, json={"mode": "book", "question": ""}).status_code == 400
    assert "None of those words" in client.post(ask, json={"mode": "book", "question": "zebra quantum"}).json()["detail"]
    # Without a key, the search still runs and the AI step explains what's missing.
    assert "No Gemini API key" in client.post(ask, json={"mode": "book", "question": "What is photosynthesis?"}).text
    client.delete(f"/api/books/{book['id']}")
