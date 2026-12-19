"""Smoke tests for GET /api/queue with the seed data."""
from datetime import UTC, datetime

from sqlalchemy import event


def test_queue(authed):
    r = authed.get("/api/queue")
    assert r.status_code == 200
    body = r.json()
    queue, excluded = body["queue"], body["excluded"]
    assert len(queue) + len(excluded) == 32
    assert [x["rank"] for x in queue] == list(range(1, len(queue) + 1))
    assert all(x["reason"] for x in queue + excluded)
    assert (queue[0]["tier"], queue[0]["tier_label"]) == (1, "Overdue call-back")
    assert queue[0]["reason"] == "Call-back overdue by 3 days"
    assert [x["tier"] for x in queue] == sorted(x["tier"] for x in queue)
    # These reasons need each lead's latest outcome, so they prove the join works.
    assert {x["reason"] for x in excluded} == {"Opted out", "Not interested", "3 unanswered attempts"}
    assert "No answer, attempt 2 of 3" in {x["reason"] for x in queue}
    assert abs((datetime.now(UTC) - datetime.fromisoformat(body["generated_at"])).total_seconds()) < 60


def test_logged_call_moves_the_lead(authed):
    top = authed.get("/api/queue").json()["queue"][0]
    authed.post(f"/api/leads/{top['id']}/calls", json={"outcome": "no_answer"})
    moved = next(x for x in authed.get("/api/queue").json()["queue"] if x["id"] == top["id"])
    assert moved["tier"] == 8
    authed.post(f"/api/leads/{top['id']}/calls", json={"outcome": "not_interested"})
    body = authed.get("/api/queue").json()
    assert top["id"] not in {x["id"] for x in body["queue"]}
    assert {"id": top["id"], "name": top["name"], "status": "not_interested", "reason": "Not interested"} in body["excluded"]


def test_queue_uses_one_query(authed, db_session):
    statements = []
    engine = db_session.get_bind()
    event.listen(engine, "before_cursor_execute", lambda *args: statements.append(args[2]))
    authed.get("/api/queue")
    assert len(statements) == 1
