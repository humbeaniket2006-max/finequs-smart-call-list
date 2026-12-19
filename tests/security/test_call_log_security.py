"""Security tests for the log call input."""
import pytest


def post(client, body, lead_id=1):
    return client.post(f"/api/leads/{lead_id}/calls", json=body)


@pytest.mark.parametrize(
    "body",
    [
        {},
        {"outcome": "maybe"},
        {"outcome": "answered", "notes": "x" * 4001},
        {"outcome": "answered", "notes": None},
        {"outcome": "answered", "ai_status": "ok"},  # fields the browser must not set
        {"outcome": "answered", "attempt_count": 0},
        {"outcome": "call_back", "follow_up_at": "tomorrow"},
        {"outcome": "call_back", "follow_up_at": "2027-01-01T10:00:00"},  # no timezone
    ],
)
def test_invalid_body_rejected_without_echo(authed, body):
    r = post(authed, body)
    assert r.status_code == 422
    assert r.json() == {"detail": "Invalid request"}


def test_extreme_date_is_rejected_not_500(authed):
    r = post(authed, {"outcome": "call_back", "follow_up_at": "9999-12-31T23:59:59-12:00"})
    assert r.status_code == 422


@pytest.mark.parametrize("lead_id", ["999999", "0", "-1", "99999999999999999999999"])
def test_unknown_lead_returns_404(authed, lead_id):
    assert post(authed, {"outcome": "answered"}, lead_id).status_code == 404


@pytest.mark.parametrize(
    "notes",
    ["<script>alert(1)</script>", "'); DROP TABLE leads; --", "x" * 4000, "कल फोन करें 📞"],
    ids=["script", "sql", "max-length", "unicode"],
)
def test_notes_stored_exactly_as_typed(authed, notes):
    assert post(authed, {"outcome": "answered", "notes": notes}).json()["call_logs"][0]["notes"] == notes
    assert len(authed.get("/api/leads").json()) == 32


def test_nul_characters_removed(authed):
    r = post(authed, {"outcome": "answered", "notes": "a\x00b"})
    assert r.status_code == 201
    assert r.json()["call_logs"][0]["notes"] == "ab"
