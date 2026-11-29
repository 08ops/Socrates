"""Spaced repetition: when to show a flashcard again (a simple form of the SM-2 method).

Grades: 0 = Again (forgot), 1 = Hard, 2 = Good, 3 = Easy. Cards you know well come back after
longer and longer gaps; cards you forget come back in ten minutes.
"""
from __future__ import annotations

from dataclasses import dataclass

DAY = 86400.0
AGAIN_SECONDS = 600.0
MIN_EASE, MAX_EASE = 1.3, 3.0


@dataclass
class Schedule:
    ease: float
    interval: float  # days
    reps: int
    lapses: int
    due: float  # Unix time


def next_schedule(ease: float, interval: float, reps: int, lapses: int, grade: int, now: float) -> Schedule:
    grade = max(0, min(3, grade))
    if grade == 0:
        return Schedule(max(MIN_EASE, ease - 0.2), 0.0, 0, lapses + 1, now + AGAIN_SECONDS)
    if grade == 1:
        new_interval = 1.0 if reps == 0 else max(1.0, interval * 1.2)
        ease = ease - 0.15
    elif grade == 2:
        new_interval = 1.0 if reps == 0 else 3.0 if reps == 1 else interval * ease
    else:
        new_interval = 3.0 if reps == 0 else max(4.0, interval * ease * 1.3)
        ease = ease + 0.15
    ease = max(MIN_EASE, min(MAX_EASE, ease))
    new_interval = min(new_interval, 365.0)
    return Schedule(ease, new_interval, reps + 1, lapses, now + new_interval * DAY)


def label(seconds: float) -> str:
    """'10m', '1d', '3d', '2mo' for the review buttons."""
    if seconds < 3600:
        return f"{max(1, round(seconds / 60))}m"
    if seconds < DAY:
        return f"{round(seconds / 3600)}h"
    days = seconds / DAY
    if days < 30:
        return f"{round(days)}d"
    if days < 365:
        return f"{round(days / 30)}mo"
    return f"{days / 365:.1f}y"


def previews(ease: float, interval: float, reps: int, lapses: int, now: float) -> list[str]:
    """What each of the four buttons would do, e.g. ['10m', '1d', '1d', '3d']."""
    return [label(next_schedule(ease, interval, reps, lapses, g, now).due - now) for g in range(4)]
