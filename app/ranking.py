"""Who to call next. Pure functions: no database and no clock, so the same input gives the same order.

All datetimes must be timezone-aware. "Today" is the calendar day in India.
"""
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta, timezone
from typing import Any

IST = timezone(timedelta(hours=5, minutes=30))
COOLDOWN = timedelta(hours=2)
MAX_UNANSWERED = 3

OVERDUE, DUE_TODAY, HOT, NEW, WARM, NO_ANSWER, OTHER, COOLING_DOWN = range(1, 9)
TIER_LABELS = {
    OVERDUE: "Overdue call-back",
    DUE_TODAY: "Call-back due today",
    HOT: "Hot lead",
    NEW: "New lead",
    WARM: "Warm lead",
    NO_ANSWER: "No-answer retry",
    OTHER: "Other",
    COOLING_DOWN: "Cooling down",
}
ALWAYS_FIRST = datetime.min.replace(tzinfo=UTC)  # sorts before any real time


@dataclass(frozen=True)
class QueueEntry:
    lead: Any
    tier: int
    reason: str
    rank: int  # 1 = call first


@dataclass(frozen=True)
class ExcludedEntry:
    lead: Any
    reason: str


def _clock(moment: datetime) -> str:
    return moment.astimezone(IST).strftime("%I:%M %p").lstrip("0")  # "4:05 PM"


def _overdue_by(late: timedelta) -> str:
    if late.days >= 1:
        return f"{late.days} day{'s' if late.days > 1 else ''}"
    hours, minutes = divmod(int(late.total_seconds()) // 60, 60)
    return f"{hours}h {minutes}m" if hours else f"{minutes}m"


def _exclusion(lead, latest_outcome: str | None, tomorrow: datetime) -> str | None:
    """Why this lead must not be called today, or None if it can be."""
    if lead.opted_out:
        return "Opted out"
    if lead.status == "not_interested":
        return "Not interested"
    if lead.follow_up_at and lead.follow_up_at >= tomorrow:
        day = lead.follow_up_at.astimezone(IST)
        return f"Scheduled for {day.day} {day:%b %Y}, {_clock(day)} IST"
    unanswered = lead.attempt_count >= MAX_UNANSWERED and latest_outcome == "no_answer"
    # A promised call-back is never dropped, however many attempts it takes.
    if unanswered and lead.interest is None and lead.follow_up_at is None:
        return f"{MAX_UNANSWERED} unanswered attempts"
    return None


def _tier(lead, latest_outcome: str | None, now: datetime) -> tuple[int, str]:
    """First matching rule wins. Follow-ups after today were already excluded."""
    if lead.follow_up_at:
        if lead.follow_up_at < now:
            return OVERDUE, f"Call-back overdue by {_overdue_by(now - lead.follow_up_at)}"
        return DUE_TODAY, f"Call-back due at {_clock(lead.follow_up_at)}"
    if lead.interest == "hot":
        return HOT, "Hot lead, no follow-up set"
    if lead.status == "new" and lead.attempt_count == 0:
        return NEW, "New lead, not contacted yet"
    if lead.interest == "warm":
        return WARM, "Warm lead, no follow-up set"
    if latest_outcome == "no_answer" and lead.attempt_count < MAX_UNANSWERED:
        return NO_ANSWER, f"No answer, attempt {lead.attempt_count} of {MAX_UNANSWERED}"
    return OTHER, "Cold lead" if lead.interest == "cold" else "Contacted, no next step"


def _cool_down(lead, tier: int, reason: str, now: datetime) -> tuple[int, str]:
    """Move a lead we tried under 2 hours ago to the bottom, whatever its tier."""
    if lead.last_contacted_at is None:
        return tier, reason
    retry_at = lead.last_contacted_at + COOLDOWN
    # "Call me in 30 minutes": a follow-up later than the last call ends the cooldown when it is
    # due. One from before the last call was just tried, so the full cooldown applies.
    if lead.follow_up_at and lead.follow_up_at > lead.last_contacted_at:
        retry_at = min(retry_at, lead.follow_up_at)
    if now >= retry_at:
        return tier, reason
    minutes = int((now - lead.last_contacted_at).total_seconds()) // 60
    return COOLING_DOWN, f"Tried {minutes} min ago, retry after {_clock(retry_at)}. {reason}"


def _sort_key(lead, tier: int) -> tuple:
    if tier in (OVERDUE, DUE_TODAY):
        first = lead.follow_up_at  # earliest first, which for overdue means most overdue
    elif tier == NEW:
        first = lead.created_at
    else:
        first = ALWAYS_FIRST  # the same for the whole tier, so the tie-breaks below decide
    return (
        tier,
        first,
        lead.attempt_count,  # fewer attempts
        lead.last_contacted_at or ALWAYS_FIRST,  # older contact, never contacted first
        -lead.loan_amount_inr,  # higher amount
        lead.id,  # unique, so the order is always the same
    )


def rank_leads(
    leads: Iterable[Any], latest_outcomes: Mapping[int, str], now: datetime
) -> tuple[list[QueueEntry], list[ExcludedEntry]]:
    """Split leads into a ranked queue and an excluded list, each with a reason.

    latest_outcomes maps lead id to the outcome of its newest call. Leads with no calls are absent.
    """
    tomorrow = (now.astimezone(IST) + timedelta(days=1)).replace(hour=0, minute=0, second=0, microsecond=0)
    ranked, excluded = [], []
    for lead in leads:
        outcome = latest_outcomes.get(lead.id)
        why_not = _exclusion(lead, outcome, tomorrow)
        if why_not:
            excluded.append(ExcludedEntry(lead, why_not))
            continue
        tier, reason = _cool_down(lead, *_tier(lead, outcome, now), now)
        ranked.append((lead, tier, reason))

    ranked.sort(key=lambda item: _sort_key(item[0], item[1]))
    excluded.sort(key=lambda entry: entry.lead.id)
    queue = [QueueEntry(lead, tier, reason, rank) for rank, (lead, tier, reason) in enumerate(ranked, start=1)]
    return queue, excluded
