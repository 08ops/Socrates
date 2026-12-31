from collections.abc import Iterator

from sqlalchemy import Connection
from sqlmodel import Session, SQLModel, create_engine

from .config import DB_PATH

engine = create_engine(f"sqlite:///{DB_PATH}", connect_args={"check_same_thread": False})


def init_db() -> None:
    from . import models  # noqa: F401  (register tables)

    from .services import search_service

    SQLModel.metadata.create_all(engine)
    with engine.begin() as conn:
        allow_folder_notebooks(conn)
        add_missing_columns(conn)
        conn.exec_driver_sql("UPDATE notebook SET created_at = updated_at WHERE created_at IS NULL")
        drop_empty_starter_notes(conn)
        if conn.exec_driver_sql("PRAGMA user_version").scalar() < 1:
            file_folder_notes_under_books(conn)
            conn.exec_driver_sql("PRAGMA user_version = 1")
    search_service.init(engine)


# Columns added after v1. create_all() only makes new tables, so older databases get them here.
_NEW_COLUMNS = {
    "book": {"folder_id": "INTEGER", "course_type": "VARCHAR"},
    "folder": {"course_type": "VARCHAR"},
    "chatmessage": {"provider": "VARCHAR", "sources": "VARCHAR", "quote": "VARCHAR", "note_id": "INTEGER"},
    "notebook": {"folder_id": "INTEGER", "created_at": "DATETIME"},
    "summary": {"provider": "VARCHAR"},
    "highlight": {"kind": "VARCHAR NOT NULL DEFAULT 'text'", "image": "VARCHAR NOT NULL DEFAULT ''"},
    "highlightrecap": {"added": "VARCHAR NOT NULL DEFAULT '{}'"},
    "card": {
        "style": "VARCHAR NOT NULL DEFAULT ''",
        "origin": "VARCHAR NOT NULL DEFAULT ''",
        "label": "VARCHAR NOT NULL DEFAULT ''",
        "image": "VARCHAR NOT NULL DEFAULT ''",
        "place": "VARCHAR NOT NULL DEFAULT ''",
    },
}


def _columns(conn: Connection, table: str) -> dict[str, tuple]:
    return {row[1]: row for row in conn.exec_driver_sql(f"PRAGMA table_info({table})")}


def add_missing_columns(conn: Connection) -> None:
    for table, columns in _NEW_COLUMNS.items():
        existing = _columns(conn, table)
        if not existing:  # no such table: create_all() makes it whole
            continue
        for name, sql_type in columns.items():
            if name not in existing:
                conn.exec_driver_sql(f"ALTER TABLE {table} ADD COLUMN {name} {sql_type}")


def allow_folder_notebooks(conn: Connection) -> None:
    """Folder notes have no book, but older databases require notebook.book_id. Rebuild that table once.

    SQLite can't drop NOT NULL from a column, so the table is copied into a new one with the current shape.
    """
    from .models import Notebook

    book_id = _columns(conn, "notebook").get("book_id")
    if not book_id or not book_id[3]:  # row[3] is "notnull"
        return
    conn.exec_driver_sql("ALTER TABLE notebook RENAME TO notebook_old")
    for index in Notebook.__table__.indexes:  # the old indexes moved with the renamed table
        conn.exec_driver_sql(f"DROP INDEX IF EXISTS {index.name}")
    Notebook.__table__.create(conn)
    conn.exec_driver_sql(
        "INSERT INTO notebook (id, book_id, title, content, updated_at) SELECT id, book_id, title, content, updated_at FROM notebook_old"
    )
    conn.exec_driver_sql("DROP TABLE notebook_old")


def drop_empty_starter_notes(conn: Connection) -> None:
    """Before a book could have several notes, opening its Notes tab made an empty one ("Notes on <title>",
    "<folder> notes"). Now that notes are listed, those would only clutter the list, so empty ones go."""
    from .routers.notebooks import plain_text

    rows = conn.exec_driver_sql(
        "SELECT n.id, n.title, n.content, b.title, f.name FROM notebook n "
        "LEFT JOIN book b ON b.id = n.book_id LEFT JOIN folder f ON f.id = n.folder_id"
    ).all()
    for note_id, title, content, book_title, folder_name in rows:
        starter = title in (f"Notes on {book_title}", f"{folder_name} notes")
        text, images = plain_text(content or "")
        if starter and not text and not images:
            conn.exec_driver_sql("DELETE FROM notebook WHERE id = ?", (note_id,))


def file_folder_notes_under_books(conn: Connection) -> None:
    """Notes are kept by book now. A note filed under a folder as a whole goes under the one book of that folder
    it quotes ("Title, p. 12"); one that quotes several, or none, stays with the folder. Runs once."""
    from .routers.notebooks import quoted_books

    books = conn.exec_driver_sql("SELECT id, title, folder_id FROM book").all()
    notes = conn.exec_driver_sql("SELECT id, folder_id, content FROM notebook WHERE book_id IS NULL AND folder_id IS NOT NULL").all()
    for note_id, folder_id, content in notes:
        quoted = quoted_books(content or "", [(b, t) for b, t, f in books if f == folder_id])
        if len(quoted) == 1:
            conn.exec_driver_sql("UPDATE notebook SET book_id = ?, folder_id = NULL WHERE id = ?", (quoted[0], note_id))


def get_session() -> Iterator[Session]:
    with Session(engine) as session:
        yield session
