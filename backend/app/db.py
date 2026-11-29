from collections.abc import Iterator

from sqlmodel import Session, SQLModel, create_engine

from .config import DB_PATH

engine = create_engine(f"sqlite:///{DB_PATH}", connect_args={"check_same_thread": False})


def init_db() -> None:
    from . import models  # noqa: F401  (register tables)

    from .services import search_service

    SQLModel.metadata.create_all(engine)
    _add_missing_columns()
    search_service.init(engine)


# Columns added after v1. create_all() only makes new tables, so older databases get them here.
_NEW_COLUMNS = {"chatmessage": {"provider": "VARCHAR"}, "summary": {"provider": "VARCHAR"}}


def _add_missing_columns() -> None:
    with engine.begin() as conn:
        for table, columns in _NEW_COLUMNS.items():
            existing = {row[1] for row in conn.exec_driver_sql(f"PRAGMA table_info({table})")}
            for name, sql_type in columns.items():
                if name not in existing:
                    conn.exec_driver_sql(f"ALTER TABLE {table} ADD COLUMN {name} {sql_type}")


def get_session() -> Iterator[Session]:
    with Session(engine) as session:
        yield session
