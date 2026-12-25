"""The reading timetable: weekly sessions and goals with deadlines (see services/plan.py)."""
from __future__ import annotations

from datetime import date

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlmodel import Session, select

from ..db import get_session
from ..models import PlanGoal, PlanSession
from ..services import plan
from .books import get_book

router = APIRouter(prefix="/api/plan", tags=["plan"])

DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]


def clock(minutes: int) -> str:
    return f"{minutes // 60:02d}:{minutes % 60:02d}"


@router.get("")
def get_plan(week: str | None = None, session: Session = Depends(get_session)) -> dict:
    """The timetable and the week containing `week` (YYYY-MM-DD, default this week)."""
    t = plan.today()
    try:
        day = date.fromisoformat(week) if week else t
    except ValueError:
        raise HTTPException(400, "That isn't a date.")
    return plan.week(session, day, t)


class SessionIn(BaseModel):
    book_id: int
    weekday: int
    start: int  # minutes after midnight
    minutes: int = 60


def _check(session: Session, body: SessionIn, skip: int | None = None) -> None:
    get_book(body.book_id, session)
    if not 0 <= body.weekday <= 6:
        raise HTTPException(400, "Pick a day of the week.")
    if not 15 <= body.minutes <= 480:
        raise HTTPException(400, "A session can be 15 minutes to 8 hours long.")
    if not 0 <= body.start <= 24 * 60 - body.minutes:
        raise HTTPException(400, "A session has to end by midnight.")
    other = plan.overlap(list(session.exec(select(PlanSession))), body.weekday, body.start, body.minutes, skip)
    if other:
        title = get_book(other.book_id, session).title
        end = other.start + other.minutes
        raise HTTPException(400, f"That overlaps {title} on {DAYS[other.weekday]}, {clock(other.start)}–{clock(end)}.")


@router.post("/sessions")
def add_session(body: SessionIn, session: Session = Depends(get_session)) -> PlanSession:
    _check(session, body)
    row = PlanSession(book_id=body.book_id, weekday=body.weekday, start=body.start, minutes=body.minutes)
    session.add(row)
    session.commit()
    session.refresh(row)
    return row


def _session(session: Session, session_id: int) -> PlanSession:
    row = session.get(PlanSession, session_id)
    if not row:
        raise HTTPException(404, "Session not found")
    return row


@router.patch("/sessions/{session_id}")
def update_session(session_id: int, body: SessionIn, session: Session = Depends(get_session)) -> PlanSession:
    row = _session(session, session_id)
    _check(session, body, skip=session_id)
    row.book_id, row.weekday, row.start, row.minutes = body.book_id, body.weekday, body.start, body.minutes
    session.add(row)
    session.commit()
    session.refresh(row)
    return row


@router.delete("/sessions/{session_id}")
def delete_session(session_id: int, session: Session = Depends(get_session)) -> dict:
    session.delete(_session(session, session_id))
    session.commit()
    return {"ok": True}


class GoalIn(BaseModel):
    end_page: int
    label: str = ""
    deadline: str  # YYYY-MM-DD


@router.put("/goals/{book_id}")
def set_goal(book_id: int, body: GoalIn, session: Session = Depends(get_session)) -> PlanGoal:
    book = get_book(book_id, session)
    if not 1 <= body.end_page <= book.page_count:
        raise HTTPException(400, f"Pick a page from 1 to {book.page_count}.")
    if body.end_page <= book.last_page:
        raise HTTPException(400, f"You're already past page {body.end_page}.")
    try:
        deadline = date.fromisoformat(body.deadline)
    except ValueError:
        raise HTTPException(400, "That isn't a date.")
    if deadline < plan.today():
        raise HTTPException(400, "Pick a date from today on.")
    goal = session.get(PlanGoal, book_id)
    if not goal:
        start = book.last_page
        goal = PlanGoal(book_id=book_id, end_page=body.end_page, deadline=body.deadline, from_page=start, day=plan.today().isoformat(), day_start_page=start)
    goal.end_page, goal.label, goal.deadline = body.end_page, body.label.strip()[:200], deadline.isoformat()
    goal.from_page = min(goal.from_page, book.last_page)
    session.add(goal)
    session.commit()
    session.refresh(goal)
    return goal


@router.delete("/goals/{book_id}")
def delete_goal(book_id: int, session: Session = Depends(get_session)) -> dict:
    goal = session.get(PlanGoal, book_id)
    if goal:
        session.delete(goal)
        session.commit()
    return {"ok": True}
