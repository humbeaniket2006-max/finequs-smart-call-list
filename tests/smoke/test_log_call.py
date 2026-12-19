"""Smoke tests for POST /api/leads/{id}/calls."""
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest

from app.routers import calls


def in_hours(hours):
    return (datetime.now(UTC) + timedelta(hours=hours)).isoformat()


def find(client, **want):
    """First seeded lead whose fields match."""
    return next(x for x in client.get("/api/leads").json() if all(x[k] == v for k, v in want.items()))


def log(client, lead, **body):
    return client.post(f"/api/leads/{lead['id']}/calls", json=body)


def test_log_call_saves_and_persists(authed):
    lead = find(authed, status="new")
    r = log(authed, lead, outcome="answered", notes="Wants 5 lakh for a shop.")
    assert r.status_code == 201

    saved = authed.get(f"/api/leads/{lead['id']}").json()  # read again, as a page refresh would
    assert saved == r.json()
    assert saved["status"] == "contacted"
    assert saved["attempt_count"] == 1
    assert len(saved["call_logs"]) == 1
    call = saved["call_logs"][0]
    assert call["notes"] == "Wants 5 lakh for a shop."
    assert call["ai_status"] == "not_requested"
    assert call["created_at"] == saved["last_contacted_at"]


def test_call_back_sets_follow_up_in_utc(authed):
    lead = find(authed, status="new")
    ist = (datetime.now(UTC) + timedelta(days=1)).astimezone().replace(microsecond=0)
    body = log(authed, lead, outcome="call_back", follow_up_at=ist.isoformat()).json()
    assert body["status"] == "call_back"
    assert body["follow_up_at"].endswith("Z")
    assert datetime.fromisoformat(body["follow_up_at"]) == ist
    assert body["call_logs"][0]["follow_up_at"] == body["follow_up_at"]


def test_no_answer_keeps_a_promised_call_back(authed):
    lead = find(authed, status="call_back")
    body = log(authed, lead, outcome="no_answer").json()
    assert body["status"] == "call_back"
    assert body["follow_up_at"] == lead["follow_up_at"]
    assert body["attempt_count"] == lead["attempt_count"] + 1


def test_answered_completes_a_call_back(authed):
    body = log(authed, find(authed, status="call_back"), outcome="answered", notes="Done").json()
    assert body["status"] == "contacted"
    assert body["follow_up_at"] is None


def test_not_interested_clears_follow_up(authed):
    body = log(authed, find(authed, status="call_back"), outcome="not_interested").json()
    assert body["status"] == "not_interested"
    assert body["follow_up_at"] is None


@pytest.mark.parametrize("status", ["interested", "not_interested"])
def test_answered_does_not_undo_status(authed, status):
    assert log(authed, find(authed, status=status), outcome="answered").json()["status"] == status


@pytest.mark.parametrize(
    "outcome, hours",
    [("call_back", None), ("call_back", -1), ("answered", 24 * 400), ("not_interested", 5)],
)
def test_bad_follow_up_rejected_and_nothing_saved(authed, outcome, hours):
    lead = find(authed, status="new")
    body = {"outcome": outcome, "notes": "keep me"}
    if hours is not None:
        body["follow_up_at"] = in_hours(hours)
    r = log(authed, lead, **body)
    assert r.status_code == 422
    assert "ollow-up" in r.json()["detail"], "Caller should be told what to fix"
    after = authed.get(f"/api/leads/{lead['id']}").json()
    assert after["attempt_count"] == 0
    assert after["call_logs"] == []


def test_opted_out_lead_cannot_be_called(authed):
    lead = find(authed, opted_out=True)
    assert log(authed, lead, outcome="answered").status_code == 409
    assert authed.get(f"/api/leads/{lead['id']}").json()["attempt_count"] == lead["attempt_count"]


def test_retry_with_same_id_saves_once(authed):
    lead = find(authed, status="new")
    body = {"outcome": "no_answer", "notes": "Rang out", "client_request_id": str(uuid4())}
    first, second = log(authed, lead, **body), log(authed, lead, **body)
    assert (first.status_code, second.status_code) == (201, 200)
    assert second.json() == first.json()
    assert second.json()["attempt_count"] == 1
    assert [c["client_request_id"] for c in second.json()["call_logs"]] == [body["client_request_id"]]


def test_same_id_on_another_lead_returns_409(authed):
    lead, other = find(authed, status="new"), find(authed, status="interested")
    body = {"outcome": "answered", "client_request_id": str(uuid4())}
    assert log(authed, lead, **body).status_code == 201
    assert log(authed, other, **body).status_code == 409
    assert authed.get(f"/api/leads/{other['id']}").json()["attempt_count"] == other["attempt_count"]


@pytest.mark.parametrize("same_lead, status", [(True, 200), (False, 409)])
def test_race_is_caught_by_the_unique_index(authed, monkeypatch, same_lead, status):
    """Make the first check miss the saved row, as it would if both requests arrived together."""
    lead, other = find(authed, status="new"), find(authed, status="interested")
    body = {"outcome": "answered", "client_request_id": str(uuid4())}
    assert log(authed, lead, **body).status_code == 201

    real, seen = calls.is_retry, []

    def misses_once(*args):
        seen.append(args)
        return False if len(seen) == 1 else real(*args)

    monkeypatch.setattr(calls, "is_retry", misses_once)
    target = lead if same_lead else other
    before = authed.get(f"/api/leads/{target['id']}").json()
    assert log(authed, target, **body).status_code == status
    assert len(seen) == 2
    assert authed.get(f"/api/leads/{target['id']}").json() == before


def test_calls_without_an_id_are_separate(authed):
    lead = find(authed, status="new")
    log(authed, lead, outcome="no_answer")
    assert log(authed, lead, outcome="no_answer").json()["attempt_count"] == 2
