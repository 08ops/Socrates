import time
from datetime import timedelta

from sqlmodel import Session, delete

from app.db import engine
from app.models import ReadingDay, ReviewLog
from app.routers import progress as pr


def test_progress_dashboard(client, sample_pdf):
    with Session(engine) as s:  # other tests share this database
        s.exec(delete(ReadingDay))
        s.exec(delete(ReviewLog))
        s.commit()
    with sample_pdf.open("rb") as f:
        book = client.post("/api/books", files={"file": ("bio.pdf", f, "application/pdf")}).json()
    bid = book["id"]

    empty = client.get("/api/progress").json()
    assert empty["streak"] == 0 and len(empty["days"]) == pr.CHART_DAYS and empty["today"]["minutes"] == 0

    act = f"/api/books/{bid}/activity"
    client.post(act, json={"seconds": 30, "pages": [1, 2]})
    client.post(act, json={"seconds": 999, "pages": [2, 3, 99]})  # one report adds at most a minute; page 99 doesn't exist
    p = client.get("/api/progress").json()
    me = next(b for b in p["books"] if b["id"] == bid)
    assert me["pages_read"] == 3 and me["percent"] == round(100 * 3 / 8) and me["minutes"] == round(90 / 60)
    assert p["today"]["minutes"] == 2 and p["week"]["pages"] == 3
    assert p["streak"] == 1  # 90 seconds today

    # Two earlier days in a row extend the streak; a gap ends it.
    t = pr.today()
    with Session(engine) as s:
        for back in (1, 2, 4):
            s.add(ReadingDay(book_id=bid, day=(t - timedelta(days=back)).isoformat(), seconds=600, pages="[4]"))
        s.add(ReviewLog(book_id=bid, card_id=1, grade=2, at=time.time()))
        s.commit()
    p = client.get("/api/progress").json()
    assert p["streak"] == 3 and p["today"]["reviews"] == 1
    assert p["days"][-2]["minutes"] == 10 and p["days"][-1]["day"] == t.isoformat()

    client.delete(f"/api/books/{bid}")
    assert all(b["id"] != bid for b in client.get("/api/progress").json()["books"])
