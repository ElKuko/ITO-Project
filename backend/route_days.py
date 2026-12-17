"""Route days, including days that alternate every other week ("Martes A" / "Martes B").

A route that visits different stores on alternating weeks uses "<day> A" and "<day> B".
The route's alt_week_anchor is the Monday of a week that is an "A" week; weeks alternate
from there (A, B, A, B…). Without an anchor, the first week of 2026-01-05 counts as A.
"""

from datetime import date, datetime, timedelta, timezone

from .timeutil import PR_TZ

WEEKDAYS = ("Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado", "Domingo")
ROUTE_DAYS = ("Lunes", "Martes", "Martes A", "Martes B", "Miércoles", "Miércoles A", "Miércoles B",
              "Jueves", "Jueves A", "Jueves B", "Viernes", "Viernes A", "Viernes B",
              "Lunes A", "Lunes B", "Sábado")
DEFAULT_ANCHOR = date(2026, 1, 5)


def pr_today() -> date:
    return datetime.now(timezone.utc).astimezone(PR_TZ).date()


def monday(d: date) -> date:
    return d - timedelta(days=d.weekday())


def week_letter(anchor, d: date) -> str:
    """"A" or "B" for the week containing d."""
    weeks = (monday(d) - monday(anchor or DEFAULT_ANCHOR)).days // 7
    return "A" if weeks % 2 == 0 else "B"


def anchor_for(letter: str, d: date) -> date:
    """The anchor that makes the week containing d an `letter` week."""
    return monday(d) if letter == "A" else monday(d) - timedelta(days=7)


def base_day(day: str) -> str:
    return day[:-2] if day.endswith((" A", " B")) else day


def days_on(route_days: set, anchor, d: date) -> list[str]:
    """Route day names that apply on date d: the plain weekday, plus "<weekday> A" or
    "<weekday> B" depending on the week."""
    name = WEEKDAYS[d.weekday()]
    letter = week_letter(anchor, d)
    return [x for x in (name, f"{name} {letter}") if x in route_days]
