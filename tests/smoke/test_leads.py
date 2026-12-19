"""Smoke tests for the leads endpoints, using the seed data on SQLite."""
import re
from collections import Counter
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest
from sqlalchemy.exc import IntegrityError

from app.models import Lead
from scripts.seed import IST, build_leads

MASKED_PHONE = re.compile(r"\+91 \d{2}XXX XX\d{3}")


def test_list_leads(authed):
    r = authed.get("/api/leads")
    assert r.status_code == 200
    leads = r.json()
    assert len(leads) == 32
    created = [lead["created_at"] for lead in leads]
    assert created == sorted(created)
    assert all(c.endswith("Z") for c in created), "Timestamps must be ISO UTC"


def test_list_shows_the_latest_reviewed_summary(authed):
    lead = authed.get("/api/leads").json()[0]

    def log_call(summary):
        body = {"outcome": "answered", "notes": "Spoke", "client_request_id": str(uuid4())}
        call = authed.post(f"/api/leads/{lead['id']}/calls", json=body).json()["call_logs"][0]
        if summary:
            assert authed.put(f"/api/calls/{call['id']}/review", json={"final_summary": summary}).status_code == 200

    log_call("First summary")
    log_call("Second summary")
    log_call(None)  # not reviewed, so the earlier summary stays
    listed = {x["id"]: x["latest_summary"] for x in authed.get("/api/leads").json()}
    assert listed[lead["id"]] == "Second summary"


def test_every_phone_is_masked(authed):
    for lead in authed.get("/api/leads").json():
        assert MASKED_PHONE.fullmatch(lead["phone_masked"]), lead["name"]


def test_lead_detail_has_history_newest_first(authed):
    lead = next(x for x in authed.get("/api/leads").json() if x["attempt_count"] == 3)
    r = authed.get(f"/api/leads/{lead['id']}")
    assert r.status_code == 200
    logs = r.json()["call_logs"]
    times = [log["created_at"] for log in logs]
    assert len(logs) == 3
    assert times == sorted(times, reverse=True)
    assert times[0] == lead["last_contacted_at"]


@pytest.mark.parametrize("lead_id", ["999999", "0", "-1", "99999999999999999999999"])
def test_unknown_lead_returns_404(authed, lead_id):
    assert authed.get(f"/api/leads/{lead_id}").status_code == 404


def test_non_numeric_lead_id_returns_422(authed):
    assert authed.get("/api/leads/abc").status_code == 422


# Mid-day and one minute before midnight IST: "due today" must hold at both.
@pytest.mark.parametrize("now", [datetime(2026, 12, 19, 6, 30, tzinfo=UTC), datetime(2026, 12, 19, 18, 29, tzinfo=UTC)])
def test_seed_mix(now):
    leads = build_leads(now)
    assert Counter(x.status for x in leads) == {
        "new": 8, "contacted": 10, "interested": 7, "call_back": 6, "not_interested": 1,
    }
    due = [x.follow_up_at for x in leads if x.follow_up_at]
    assert sorted(now - d for d in due if d < now) == [timedelta(hours=2), timedelta(days=1), timedelta(days=3)]
    later = [d for d in due if d > now]
    assert len(later) == 3
    assert all(d.astimezone(IST).date() == now.astimezone(IST).date() for d in later)
    assert sum(x.interest == "hot" and x.follow_up_at is None for x in leads) == 4
    assert sum(x.opted_out for x in leads) == 1
    for lead in leads:
        assert 50_000 <= lead.loan_amount_inr <= 2_500_000
        assert len(lead.call_logs) == lead.attempt_count
        assert (lead.attempt_count == 0) == (lead.status == "new")
        assert all(lead.created_at < log.created_at < now for log in lead.call_logs)


def test_database_rejects_unknown_status(db_session):
    lead = build_leads(datetime.now(UTC))[0]
    lead.status = "maybe"
    db_session.add(lead)
    with pytest.raises(IntegrityError):
        db_session.commit()
    db_session.rollback()
    assert db_session.query(Lead).count() == 32
