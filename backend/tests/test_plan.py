"""The reading timetable: weekly sessions, goals that give each session its pages, and how the week went."""
import json
from datetime import date, datetime, timezone

import pytest
from sqlmodel import Session, select

from app.db import engine
from app.models import PlanSession, ReadingDay
from app.routers import progress
from app.services import plan

from .conftest import make_pdf

MON, TUE, WED, THU, FRI = (date(2026, 1, d) for d in (5, 6, 7, 8, 9))


@pytest.fixture
def day(monkeypatch):
    """Set the date the app thinks it is."""
    def set_day(d: date):
        monkeypatch.setattr(plan, "today", lambda: d)
        monkeypatch.setattr(progress, "today", lambda: d)
    set_day(MON)
    return set_day


@pytest.fixture
def book(client, tmp_path):
    with open(make_pdf(tmp_path / "long.pdf", pages=100, toc=False), "rb") as f:
        b = client.post("/api/books", files={"file": ("long.pdf", f, "application/pdf")}).json()
    yield b
    client.delete(f"/api/books/{b['id']}")


def add(client, book_id, weekday, start, minutes=60):
    return client.post("/api/plan/sessions", json={"book_id": book_id, "weekday": weekday, "start": start, "minutes": minutes})


def read(book_id, d: date, minutes, pages=()):
    with Session(engine) as s:
        s.add(ReadingDay(book_id=book_id, day=d.isoformat(), seconds=minutes * 60, pages=json.dumps(list(pages))))
        s.commit()


def added(d: date):
    """Say every session was put on the timetable on this day."""
    with Session(engine) as s:
        for row in s.exec(select(PlanSession)).all():
            row.created_at = datetime(d.year, d.month, d.day, 12, tzinfo=timezone.utc)
            s.add(row)
        s.commit()


def targets(client, week=None):
    data = client.get("/api/plan", params={"week": week} if week else {}).json()
    return {d: [(i["target"]["first"], i["target"]["last"]) if i["target"] else None for i in items] for d, items in data["plan"].items()}


def test_sessions_are_added_moved_and_kept_apart(client, book, day):
    first = add(client, book["id"], 0, 18 * 60)
    assert first.status_code == 200
    clash = add(client, book["id"], 0, 18 * 60 + 30)
    assert clash.status_code == 400 and "overlaps" in clash.json()["detail"] and "18:00–19:00" in clash.json()["detail"]
    assert add(client, book["id"], 0, 19 * 60).status_code == 200  # straight after is fine
    assert add(client, book["id"], 1, 23 * 60 + 30).status_code == 400  # past midnight
    assert add(client, book["id"], 1, 9 * 60, minutes=5).status_code == 400
    assert add(client, book["id"], 7, 9 * 60).status_code == 400
    assert add(client, 999999, 1, 9 * 60).status_code == 404

    sid = first.json()["id"]
    moved = client.patch(f"/api/plan/sessions/{sid}", json={"book_id": book["id"], "weekday": 0, "start": 17 * 60 + 30, "minutes": 30})
    assert moved.status_code == 200  # doesn't clash with itself
    data = client.get("/api/plan").json()
    assert data["days"][0] == MON.isoformat() and data["today"] == MON.isoformat()
    assert [(s["start"], s["minutes"]) for s in data["sessions"] if s["weekday"] == 0] == [(17 * 60 + 30, 30), (19 * 60, 60)]
    assert str(book["id"]) in data["books"] or book["id"] in data["books"]
    assert client.delete(f"/api/plan/sessions/{sid}").status_code == 200
    assert len(client.get("/api/plan").json()["sessions"]) == 1


def test_a_goal_shares_its_pages_over_the_sessions_before_the_deadline(client, book, day):
    for wd in (0, 2, 4):  # Monday, Wednesday, Friday evenings
        add(client, book["id"], wd, 18 * 60)
    r = client.put(f"/api/plan/goals/{book['id']}", json={"end_page": 60, "label": "page 60", "deadline": "2026-01-11"})
    assert r.status_code == 200
    t = targets(client)
    assert t[MON.isoformat()] == [(1, 20)]
    assert t[WED.isoformat()] == [(21, 40)]
    assert t[FRI.isoformat()] == [(41, 60)]
    assert t[TUE.isoformat()] == []
    # Next week is past the deadline: no targets.
    assert all(v in ([], [None]) for v in targets(client, "2026-01-12").values())

    goal = client.get("/api/plan").json()["goals"][0]
    assert goal["pages_left"] == 60 and goal["sessions_left"] == 3 and goal["pages_per_session"] == 20
    assert goal["status"] in ("on_track", "tight")


def test_reading_ahead_lightens_the_rest_and_a_days_targets_hold(client, book, day):
    for wd in (0, 2, 4):
        add(client, book["id"], wd, 18 * 60)
    client.put(f"/api/plan/goals/{book['id']}", json={"end_page": 60, "deadline": "2026-01-11"})

    # Monday: read up to page 30 (further than the 20 planned).
    client.patch(f"/api/books/{book['id']}", json={"last_page": 31})
    read(book["id"], MON, 50)
    assert targets(client)[MON.isoformat()] == [(1, 20)]  # today's targets don't move while reading
    items = client.get("/api/plan").json()["plan"][MON.isoformat()]
    assert items[0]["status"] == "done"

    # Wednesday: the 30 pages left are shared over Wednesday and Friday.
    day(WED)
    t = targets(client)
    assert t[WED.isoformat()] == [(31, 45)] and t[FRI.isoformat()] == [(46, 60)]
    assert client.get("/api/plan").json()["plan"][MON.isoformat()][0]["status"] == "done"
    client.post(f"/api/books/{book['id']}/activity", json={"seconds": 30, "pages": [31]})  # starts reading today
    client.patch(f"/api/books/{book['id']}", json={"last_page": 46})
    assert targets(client)[WED.isoformat()] == [(31, 45)]  # still
    assert client.get("/api/plan").json()["plan"][WED.isoformat()][0]["status"] == "done"  # reached its last page


def test_a_missed_session_spreads_its_pages_over_the_rest(client, book, day):
    for wd in (0, 2, 4):
        add(client, book["id"], wd, 18 * 60)
    client.put(f"/api/plan/goals/{book['id']}", json={"end_page": 60, "deadline": "2026-01-11"})
    read(book["id"], MON, 10)  # a few minutes, not the hour
    added(MON)
    day(WED)
    data = client.get("/api/plan").json()
    assert data["plan"][MON.isoformat()][0]["status"] == "missed"
    assert data["plan"][WED.isoformat()][0]["status"] == "upcoming"
    t = targets(client)
    assert t[WED.isoformat()] == [(1, 30)] and t[FRI.isoformat()] == [(31, 60)]


def test_a_session_added_mid_week_isnt_missed_earlier_that_week(client, book, day):
    day(THU)
    add(client, book["id"], 0, 18 * 60)
    added(THU)
    assert client.get("/api/plan").json()["plan"][MON.isoformat()][0]["status"] == "none"
    added(MON)
    assert client.get("/api/plan").json()["plan"][MON.isoformat()][0]["status"] == "missed"


def test_goal_checks_and_states(client, book, day):
    url = f"/api/plan/goals/{book['id']}"
    assert client.put(url, json={"end_page": 101, "deadline": "2026-01-11"}).status_code == 400
    assert client.put(url, json={"end_page": 50, "deadline": "2026-01-01"}).status_code == 400
    client.patch(f"/api/books/{book['id']}", json={"last_page": 40})
    r = client.put(url, json={"end_page": 30, "deadline": "2026-01-11"})
    assert r.status_code == 400 and "past page 30" in r.json()["detail"]

    assert client.put(url, json={"end_page": 100, "deadline": "2026-01-11"}).status_code == 200
    assert client.get("/api/plan").json()["goals"][0]["status"] == "no_sessions"
    add(client, book["id"], 3, 8 * 60, minutes=15)  # one short session for 61 pages
    goal = client.get("/api/plan").json()["goals"][0]
    assert goal["status"] == "tight" and goal["pages_per_session"] == 61 and goal["minutes_needed"] > 15

    client.patch(f"/api/books/{book['id']}", json={"last_page": 100})
    assert client.get("/api/plan").json()["goals"][0]["status"] == "done"
    client.patch(f"/api/books/{book['id']}", json={"last_page": 50})
    day(date(2026, 1, 12))
    assert client.get("/api/plan").json()["goals"][0]["status"] == "overdue"

    assert client.delete(url).status_code == 200
    assert client.get("/api/plan").json()["goals"] == []


def test_deleting_a_book_takes_its_sessions_and_goal(client, tmp_path, day):
    with open(make_pdf(tmp_path / "short.pdf", pages=10, toc=False), "rb") as f:
        b = client.post("/api/books", files={"file": ("short.pdf", f, "application/pdf")}).json()
    add(client, b["id"], 1, 10 * 60)
    client.put(f"/api/plan/goals/{b['id']}", json={"end_page": 10, "deadline": "2026-01-09"})
    client.delete(f"/api/books/{b['id']}")
    data = client.get("/api/plan").json()
    assert all(s["book_id"] != b["id"] for s in data["sessions"]) and all(g["book_id"] != b["id"] for g in data["goals"])


def test_reading_speed():
    rows = [ReadingDay(book_id=1, day="2026-01-01", seconds=600, pages=json.dumps(list(range(1, 11))))]
    assert plan.seconds_per_page(rows) == 60
    assert plan.seconds_per_page([ReadingDay(book_id=1, day="2026-01-01", seconds=100, pages="[1,2,3,4,5,6]")]) is None
    assert plan.seconds_per_page([ReadingDay(book_id=1, day="2026-01-01", seconds=99999, pages="[1,2,3,4,5]")]) == 900
