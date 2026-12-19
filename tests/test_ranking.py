"""Ranking rules with a fixed time and no database."""
from datetime import datetime, timedelta
from types import SimpleNamespace

import pytest

from app.ranking import IST, rank_leads

NOW = datetime(2026, 12, 19, 14, 0, tzinfo=IST)


def lead(id, **changes):
    """A warm lead, contacted yesterday, with no follow-up."""
    values = {
        "id": id, "status": "contacted", "interest": "warm", "opted_out": False, "follow_up_at": None,
        "attempt_count": 1, "last_contacted_at": NOW - timedelta(days=1), "loan_amount_inr": 100_000,
        "created_at": NOW - timedelta(days=5),
    }
    return SimpleNamespace(**values | changes)


def new_lead(id, **changes):
    return lead(id, **{"status": "new", "interest": None, "attempt_count": 0, "last_contacted_at": None} | changes)


def rank(*leads, outcomes=None, now=NOW):
    return rank_leads(leads, outcomes or {}, now)


def order(*leads, **kwargs):
    return [entry.lead.id for entry in rank(*leads, **kwargs)[0]]


def only(a_lead, **kwargs):
    """Tier and reason for a single lead that should be in the queue."""
    queue, excluded = rank(a_lead, **kwargs)
    assert excluded == []
    return queue[0].tier, queue[0].reason


def excluded_reason(a_lead, **kwargs):
    queue, excluded = rank(a_lead, **kwargs)
    assert queue == []
    return excluded[0].reason


def test_all_tiers_in_order():
    leads = [
        lead(8, interest="hot", last_contacted_at=NOW - timedelta(minutes=5)),
        lead(7, interest="cold"),
        lead(6, interest=None),
        lead(5),
        new_lead(4),
        lead(3, interest="hot"),
        lead(2, follow_up_at=NOW + timedelta(hours=1)),
        lead(1, follow_up_at=NOW - timedelta(hours=1)),
    ]
    queue, _ = rank(*leads, outcomes={6: "no_answer"})
    assert [(e.lead.id, e.tier, e.rank) for e in queue] == [(n, n, n) for n in range(1, 9)]


def test_most_overdue_is_first():
    late, later = lead(1, follow_up_at=NOW - timedelta(hours=2)), lead(2, follow_up_at=NOW - timedelta(days=3))
    assert order(late, later, lead(3, interest="hot")) == [2, 1, 3]


@pytest.mark.parametrize(
    "late, text",
    [
        (timedelta(minutes=20), "20m"),
        (timedelta(hours=3, minutes=5), "3h 5m"),
        (timedelta(days=1), "1 day"),
        (timedelta(days=3, hours=4), "3 days"),
    ],
)
def test_overdue_reason(late, text):
    assert only(lead(1, follow_up_at=NOW - late)) == (1, f"Call-back overdue by {text}")


# Both would otherwise be tier 1.
@pytest.mark.parametrize(
    "changes, reason",
    [({"opted_out": True}, "Opted out"), ({"status": "not_interested"}, "Not interested")],
)
def test_do_not_call_leads_are_excluded(changes, reason):
    assert excluded_reason(lead(1, interest="hot", follow_up_at=NOW - timedelta(hours=1), **changes)) == reason


def test_follow_up_tomorrow_is_excluded_and_today_is_tier_2():
    tomorrow = datetime(2026, 12, 20, 16, 5, tzinfo=IST)
    assert excluded_reason(lead(1, follow_up_at=tomorrow)) == "Scheduled for 20 Dec 2026, 4:05 PM IST"
    assert only(lead(1, follow_up_at=tomorrow - timedelta(days=1))) == (2, "Call-back due at 4:05 PM")


def test_due_today_earliest_first():
    assert order(lead(1, follow_up_at=NOW + timedelta(hours=5)), lead(2, follow_up_at=NOW + timedelta(hours=1))) == [2, 1]


def test_today_follows_the_indian_calendar():
    assert only(lead(1, follow_up_at=datetime(2026, 12, 19, 23, 30, tzinfo=IST)))[0] == 2
    assert excluded_reason(lead(1, follow_up_at=datetime(2026, 12, 20, 0, 30, tzinfo=IST))).startswith("Scheduled")
    # At 01:00 IST the UTC date is still yesterday. A follow-up at 23:30 IST the same day is "today".
    early = datetime(2026, 12, 19, 1, 0, tzinfo=IST)
    evening = lead(1, follow_up_at=datetime(2026, 12, 19, 23, 30, tzinfo=IST), last_contacted_at=early - timedelta(days=1))
    assert only(evening, now=early)[0] == 2


def test_cooldown_then_return_to_tier_1():
    tried = lead(1, follow_up_at=NOW - timedelta(hours=3), last_contacted_at=NOW - timedelta(minutes=30))
    assert order(tried, lead(2, interest="cold")) == [2, 1]
    assert only(tried) == (8, "Tried 30 min ago, retry after 3:30 PM. Call-back overdue by 3h 0m")
    assert only(tried, now=NOW + timedelta(minutes=89))[0] == 8
    assert only(tried, now=NOW + timedelta(minutes=90)) == (1, "Call-back overdue by 4h 30m")


def test_short_call_back_ends_the_cooldown_when_due():
    """Spoke at 13:45, asked to be called in 30 minutes."""
    due = NOW + timedelta(minutes=15)
    promised = lead(1, follow_up_at=due, last_contacted_at=NOW - timedelta(minutes=15))
    assert only(promised) == (8, "Tried 15 min ago, retry after 2:15 PM. Call-back due at 2:15 PM")
    assert only(promised, now=due)[0] == 2
    assert only(promised, now=due + timedelta(minutes=1)) == (1, "Call-back overdue by 1m")
    # Tried again at 14:20 with no answer: now the promise is older than the last call.
    again = lead(1, follow_up_at=due, last_contacted_at=NOW + timedelta(minutes=20))
    assert only(again, now=NOW + timedelta(minutes=30))[0] == 8


def test_promised_call_back_survives_three_no_answers():
    promised = lead(1, interest=None, attempt_count=3, follow_up_at=NOW - timedelta(hours=5))
    assert only(promised, outcomes={1: "no_answer"}) == (1, "Call-back overdue by 5h 0m")


def test_no_answer_limit():
    two, three = lead(1, interest=None, attempt_count=2), lead(1, interest=None, attempt_count=3)
    assert only(two, outcomes={1: "no_answer"}) == (6, "No answer, attempt 2 of 3")
    assert excluded_reason(three, outcomes={1: "no_answer"}) == "3 unanswered attempts"
    # Someone who answered last time, or has shown interest, stays in the queue.
    assert only(three, outcomes={1: "answered"}) == (7, "Contacted, no next step")
    assert only(lead(1, attempt_count=3), outcomes={1: "no_answer"})[0] == 5


def test_remaining_reasons():
    assert only(lead(1, interest="hot")) == (3, "Hot lead, no follow-up set")
    assert only(new_lead(1)) == (4, "New lead, not contacted yet")
    assert only(lead(1)) == (5, "Warm lead, no follow-up set")
    assert only(lead(1, interest="cold")) == (7, "Cold lead")


def test_new_leads_oldest_first():
    older = new_lead(2, created_at=NOW - timedelta(days=2))
    assert order(new_lead(1, created_at=NOW - timedelta(days=1), loan_amount_inr=900_000), older) == [2, 1]


def test_tie_breaks():
    old = NOW - timedelta(days=3)
    expected = [
        lead(9, attempt_count=1),  # fewer attempts wins
        lead(8, attempt_count=2, last_contacted_at=None),  # then never contacted
        lead(7, attempt_count=2, last_contacted_at=old),  # then older contact
        lead(6, attempt_count=2, loan_amount_inr=500_000),  # then higher loan
        lead(4, attempt_count=2),  # then lower id
        lead(5, attempt_count=2),
    ]
    ids = [x.id for x in expected]
    assert order(*expected) == ids
    assert order(*reversed(expected)) == ids, "Order must not depend on the input order"
