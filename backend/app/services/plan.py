"""The reading timetable: weekly sessions, goals that give them page targets, and how the week went.

A goal ("up to page 240 by 15 January") splits the pages still to read evenly over the book's sessions from
today to the deadline, so each session gets a target ("pp. 45–62"). The split starts from where the student
was when they first read the book today, so a day's targets hold while they read, and it is worked out
afresh each day: reading ahead makes later sessions lighter, missing one spreads its pages over the rest.

A session is done when the student read that book for most of it that day (or reached its target).
"""
from __future__ import annotations

import json
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone

from sqlmodel import Session, select

from ..models import Book, PlanGoal, PlanSession, ReadingDay

DEFAULT_SECONDS_PER_PAGE = 150  # before there's any reading to measure
DONE_SHARE_TODAY = 0.8  # of a session's length read today counts it as done
DONE_SHARE_PAST = 0.5  # looking back, half of it will do
TIGHT = 1.2  # a target needing this much longer than the session is flagged


@dataclass
class Target:
    first: int  # pages, inclusive
    last: int


def today() -> date:
    return datetime.now().date()


def mark_day(session: Session, book: Book, day: str) -> None:
    """On the first reading of a book each day, note where the student started: today's targets count from there."""
    goal = session.get(PlanGoal, book.id)
    if goal and goal.day != day:
        goal.day, goal.day_start_page = day, book.last_page
        session.add(goal)


def added_on(s: PlanSession) -> str:
    """The local day a session was put on the timetable (stored in UTC)."""
    at = s.created_at if s.created_at.tzinfo else s.created_at.replace(tzinfo=timezone.utc)
    return at.astimezone().date().isoformat()


def monday(d: date) -> date:
    return d - timedelta(days=d.weekday())


def seconds_per_page(rows: list[ReadingDay]) -> float | None:
    """How long a page takes, from reading time and the pages read (None with too little to go on)."""
    seconds = sum(r.seconds for r in rows)
    pages = {(r.book_id, p) for r in rows for p in json.loads(r.pages or "[]")}
    if seconds < 300 or len(pages) < 5:
        return None
    return min(900.0, max(20.0, seconds / len(pages)))


def reading_speed(session: Session, book_id: int) -> float:
    """Seconds a page in this book; else across the library; else a guess."""
    rows = list(session.exec(select(ReadingDay)))
    return seconds_per_page([r for r in rows if r.book_id == book_id]) or seconds_per_page(rows) or DEFAULT_SECONDS_PER_PAGE


def occurrences(sessions: list[PlanSession], first: date, last: date) -> list[tuple[date, PlanSession]]:
    """Each weekly session on each day from first to last, in time order."""
    out: list[tuple[date, PlanSession]] = []
    d = first
    while d <= last:
        out += [(d, s) for s in sorted(sessions, key=lambda s: s.start) if s.weekday == d.weekday()]
        d += timedelta(days=1)
    return out


def start_page(goal: PlanGoal, book: Book, today: date) -> int:
    """The first page still to read, as of the start of today."""
    return goal.day_start_page if goal.day == today.isoformat() else book.last_page


def schedule(goal: PlanGoal, book: Book, sessions: list[PlanSession], today: date) -> dict[tuple[str, int], Target]:
    """Each session's pages from today to the deadline, by (day, session id)."""
    try:
        deadline = date.fromisoformat(goal.deadline)
    except ValueError:
        return {}
    base = start_page(goal, book, today)
    left = goal.end_page - base + 1
    occ = occurrences(sessions, today, deadline)
    if left <= 0 or not occ:
        return {}
    out: dict[tuple[str, int], Target] = {}
    done = base - 1
    for i, (d, s) in enumerate(occ, 1):
        end = base - 1 + round(left * i / len(occ))
        if end > done:
            out[(d.isoformat(), s.id or 0)] = Target(done + 1, end)
        done = max(done, end)
    return out


def goal_state(goal: PlanGoal, book: Book, sessions: list[PlanSession], speed: float, today: date) -> dict:
    """How a goal is going: pages and sessions left, the pages each session needs, and whether that fits."""
    deadline = date.fromisoformat(goal.deadline)
    base = start_page(goal, book, today)
    left = max(0, goal.end_page - max(base, book.last_page) + 1)
    targets = schedule(goal, book, sessions, today)
    count = len(occurrences(sessions, today, deadline)) if deadline >= today else 0
    per = max((t.last - t.first + 1 for t in targets.values()), default=0)
    lengths = [s.minutes for s in sessions]
    usual = round(sum(lengths) / len(lengths)) if lengths else 0
    needs = round(per * speed / 60)
    if book.last_page >= goal.end_page:
        status = "done"
    elif deadline < today:
        status = "overdue"
    elif not count:
        status = "no_sessions"
    elif usual and needs > usual * TIGHT:
        status = "tight"
    else:
        status = "on_track"
    span = max(1, goal.end_page - goal.from_page)
    return {
        "book_id": book.id,
        "title": book.title,
        "end_page": goal.end_page,
        "label": goal.label,
        "deadline": goal.deadline,
        "position": book.last_page,
        "progress": max(0.0, min(1.0, (book.last_page - goal.from_page) / span)),
        "pages_left": left,
        "sessions_left": count,
        "pages_per_session": per,
        "minutes_needed": needs,
        "session_minutes": usual,
        "status": status,
    }


def week(session: Session, any_day: date, today: date) -> dict:
    """The timetable, the week around `any_day` with each session's target and whether it was done, and the goals."""
    first = monday(any_day)
    days = [first + timedelta(days=i) for i in range(7)]
    sessions = list(session.exec(select(PlanSession)))
    books = {b.id: b for b in session.exec(select(Book)) if b.id is not None}
    sessions = [s for s in sessions if s.book_id in books]
    goals = {g.book_id: g for g in session.exec(select(PlanGoal)) if g.book_id in books}
    by_book: dict[int, list[PlanSession]] = {}
    for s in sessions:
        by_book.setdefault(s.book_id, []).append(s)
    targets: dict[tuple[str, int], Target] = {}
    for book_id, goal in goals.items():
        targets.update(schedule(goal, books[book_id], by_book.get(book_id, []), today))
    read: dict[tuple[str, int], int] = {
        (r.day, r.book_id): r.seconds
        for r in session.exec(select(ReadingDay).where(ReadingDay.day >= days[0].isoformat(), ReadingDay.day <= days[-1].isoformat()))
    }

    out_days: dict[str, list[dict]] = {}
    for d in days:
        key = d.isoformat()
        items: list[dict] = []
        planned: dict[int, int] = {}  # minutes of this book's sessions so far that day
        for _d, s in occurrences(sessions, d, d):
            planned[s.book_id] = planned.get(s.book_id, 0) + s.minutes
            seconds = read.get((key, s.book_id), 0)
            target = targets.get((key, s.id or 0))
            if d > today:
                status = "upcoming"
            elif d == today:
                reached = target is not None and books[s.book_id].last_page >= target.last
                status = "done" if reached or seconds >= planned[s.book_id] * 60 * DONE_SHARE_TODAY else "upcoming"
            elif seconds >= planned[s.book_id] * 60 * DONE_SHARE_PAST:
                status = "done"
            else:  # not missed if it wasn't on the timetable yet
                status = "missed" if key >= added_on(s) else "none"
            items.append({
                "session_id": s.id,
                "book_id": s.book_id,
                "start": s.start,
                "minutes": s.minutes,
                "status": status,
                "read_minutes": round(seconds / 60),
                "target": {"first": target.first, "last": target.last} if target else None,
            })
        out_days[key] = items

    used = {s.book_id for s in sessions} | set(goals)
    return {
        "today": today.isoformat(),
        "days": [d.isoformat() for d in days],
        "sessions": [{"id": s.id, "book_id": s.book_id, "weekday": s.weekday, "start": s.start, "minutes": s.minutes} for s in sessions],
        "plan": out_days,
        "goals": [goal_state(g, books[b], by_book.get(b, []), reading_speed(session, b), today) for b, g in goals.items()],
        "books": {
            b: {"id": b, "title": books[b].title, "page_count": books[b].page_count, "last_page": books[b].last_page, "original_name": books[b].original_name}
            for b in used
        },
    }


def overlap(sessions: list[PlanSession], weekday: int, start: int, minutes: int, skip: int | None = None) -> PlanSession | None:
    """A session on that day whose time overlaps start … start + minutes."""
    for s in sessions:
        if s.id != skip and s.weekday == weekday and start < s.start + s.minutes and s.start < start + minutes:
            return s
    return None
