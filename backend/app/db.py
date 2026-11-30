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
    search_service.init(engine)


# Columns added after v1. create_all() only makes new tables, so older databases get them here.
_NEW_COLUMNS = {
    "book": {"folder_id": "INTEGER", "course_type": "VARCHAR"},
    "folder": {"course_type": "VARCHAR"},
    "chatmessage": {"provider": "VARCHAR", "sources": "VARCHAR"},
    "notebook": {"folder_id": "INTEGER"},
    "summary": {"provider": "VARCHAR"},
}


def _columns(conn: Connection, table: str) -> dict[str, tuple]:
    return {row[1]: row for row in conn.exec_driver_sql(f"PRAGMA table_info({table})")}


def add_missing_columns(conn: Connection) -> None:
    for table, columns in _NEW_COLUMNS.items():
        existing = _columns(conn, table)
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


def get_session() -> Iterator[Session]:
    with Session(engine) as session:
        yield session
