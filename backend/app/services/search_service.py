"""Full-text search over every page of a book, with SQLite's built-in FTS5 (free, offline, instant).

Used for the Search tab and for "ask the whole book": the pages that best match a question are
found here, so only those pages (not the whole book) go to the AI.
"""
from __future__ import annotations

import re
from pathlib import Path

import pymupdf
from sqlalchemy import Engine, bindparam, text

from . import pdf_service

# Common words that would match almost every page.
STOPWORDS = set(
    """a an and are as at be been but by can could did do does for from had has have how i if in into is it its
    me my not of on or our so than that the their them then there these they this those to was we were what when
    where which who why will with would you your about explain tell please does mean means page book chapter""".split()
)
SNIPPET_WORDS = 14


def init(engine: Engine) -> None:
    with engine.begin() as conn:
        conn.exec_driver_sql(
            "CREATE VIRTUAL TABLE IF NOT EXISTS page_fts USING fts5(book_id UNINDEXED, page UNINDEXED, body, tokenize='porter unicode61')"
        )
        conn.exec_driver_sql("CREATE TABLE IF NOT EXISTS page_index (book_id INTEGER PRIMARY KEY, pages INTEGER NOT NULL)")


def index_book(engine: Engine, book_id: int, path: Path) -> int:
    """(Re)build the search index for one book. Returns the number of pages with text."""
    rows = []
    with pymupdf.open(path) as doc:
        for i, page in enumerate(doc):
            body = pdf_service.clean(page.get_text("text")).strip()
            if body:
                rows.append({"b": book_id, "p": i + 1, "t": body})
    with engine.begin() as conn:
        conn.execute(text("DELETE FROM page_fts WHERE book_id = :b"), {"b": book_id})
        if rows:
            conn.execute(text("INSERT INTO page_fts (book_id, page, body) VALUES (:b, :p, :t)"), rows)
        conn.execute(text("INSERT OR REPLACE INTO page_index (book_id, pages) VALUES (:b, :n)"), {"b": book_id, "n": len(rows)})
    return len(rows)


def ensure_indexed(engine: Engine, book_id: int, path: Path) -> int:
    with engine.connect() as conn:
        row = conn.execute(text("SELECT pages FROM page_index WHERE book_id = :b"), {"b": book_id}).first()
    return row[0] if row else index_book(engine, book_id, path)


def drop_book(engine: Engine, book_id: int) -> None:
    with engine.begin() as conn:
        conn.execute(text("DELETE FROM page_fts WHERE book_id = :b"), {"b": book_id})
        conn.execute(text("DELETE FROM page_index WHERE book_id = :b"), {"b": book_id})


def _words(q: str) -> list[str]:
    return [w for w in re.findall(r"\w+", q.lower()) if len(w) > 1 or w.isdigit()]


def all_words_query(q: str) -> str:
    """Pages containing every word (the last one may be unfinished, so it matches as a prefix)."""
    words = _words(q)
    if not words:
        return ""
    return " ".join(f'"{w}"' for w in words[:-1]) + (" " if len(words) > 1 else "") + f'"{words[-1]}"*'


def any_words_query(q: str) -> str:
    """Pages containing any of the meaningful words, best matches first (for questions)."""
    words = [w for w in dict.fromkeys(_words(q)) if w not in STOPWORDS] or _words(q)
    return " OR ".join(f'"{w}"' for w in words[:20])


def search(engine: Engine, book_id: int, q: str, limit: int = 50) -> list[dict]:
    """[{page, snippet}] where the snippet marks matches as [[word]]."""
    match = all_words_query(q)
    if not match:
        return []
    sql = text(
        f"SELECT page, snippet(page_fts, 2, '[[', ']]', '…', {SNIPPET_WORDS}) FROM page_fts "
        "WHERE page_fts MATCH :m AND book_id = :b ORDER BY bm25(page_fts) LIMIT :n"
    )
    with engine.connect() as conn:
        rows = conn.execute(sql, {"m": match, "b": book_id, "n": limit}).all()
    return sorted(({"page": int(p), "snippet": s} for p, s in rows), key=lambda r: r["page"])


def best_pages(engine: Engine, book_id: int, question: str, k: int = 6) -> list[int]:
    """The k pages that best match a question, in book order."""
    match = any_words_query(question)
    if not match:
        return []
    sql = text("SELECT page FROM page_fts WHERE page_fts MATCH :m AND book_id = :b ORDER BY bm25(page_fts) LIMIT :n")
    with engine.connect() as conn:
        rows = conn.execute(sql, {"m": match, "b": book_id, "n": k}).all()
    return sorted(int(r[0]) for r in rows)


# --------------------------------------------------------------------------- across books
def search_books(engine: Engine, book_ids: list[int], q: str, limit: int = 400) -> list[dict]:
    """Matches in any of these books, best first: [{book_id, page, snippet}]."""
    match = all_words_query(q)
    if not match or not book_ids:
        return []
    sql = text(
        f"SELECT book_id, page, snippet(page_fts, 2, '[[', ']]', '…', {SNIPPET_WORDS}) FROM page_fts "
        "WHERE page_fts MATCH :m AND book_id IN :ids ORDER BY bm25(page_fts) LIMIT :n"
    ).bindparams(bindparam("ids", expanding=True))
    with engine.connect() as conn:
        rows = conn.execute(sql, {"m": match, "ids": list(book_ids), "n": limit}).all()
    return [{"book_id": int(b), "page": int(p), "snippet": s} for b, p, s in rows]


def best_pages_across(engine: Engine, book_ids: list[int], question: str, k: int = 8, per_book: int = 4) -> list[tuple[int, int]]:
    """The pages across several books that best match a question, best first: [(book_id, page)].

    At most `per_book` pages come from one book, so a long book can't crowd out the others.
    """
    match = any_words_query(question)
    if not match or not book_ids:
        return []
    sql = text(
        "SELECT book_id, page FROM page_fts WHERE page_fts MATCH :m AND book_id IN :ids ORDER BY bm25(page_fts) LIMIT :n"
    ).bindparams(bindparam("ids", expanding=True))
    with engine.connect() as conn:
        rows = conn.execute(sql, {"m": match, "ids": list(book_ids), "n": k * 6}).all()
    picked: list[tuple[int, int]] = []
    counts: dict[int, int] = {}
    for b, p in rows:
        b = int(b)
        if counts.get(b, 0) < per_book:
            counts[b] = counts.get(b, 0) + 1
            picked.append((b, int(p)))
            if len(picked) == k:
                break
    return picked
