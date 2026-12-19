"""Log a call against a lead. Included in app/main.py with require_session.

Saving never depends on the AI: the notes are committed here first, and any AI
suggestion is requested afterwards for the saved call.
"""
from datetime import UTC, datetime, timedelta
from typing import Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException, Response
from pydantic import AwareDatetime, BaseModel, ConfigDict, Field, field_validator
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.models import CallLog, Lead, utcnow
from app.routers.leads import MAX_ID, DbDep, LeadDetail

router = APIRouter(prefix="/api/leads", tags=["calls"])
MAX_NOTES = 4000
MAX_FOLLOW_UP = timedelta(days=365)


class CallIn(BaseModel):
    model_config = ConfigDict(extra="forbid")

    outcome: Literal["answered", "no_answer", "call_back", "not_interested"]
    notes: str = Field(default="", max_length=MAX_NOTES)
    client_request_id: UUID | None = None  # send the same id when retrying a save
    follow_up_at: AwareDatetime | None = None  # must include a timezone, so IST and UTC are never mixed up

    @field_validator("notes")
    @classmethod
    def drop_nul(cls, value: str) -> str:
        # Postgres text cannot store NUL characters and would raise an error.
        return value.replace("\x00", "")


def check_follow_up(call: CallIn, now: datetime) -> None:
    """Reject follow-up times that do not fit the outcome, with a message the caller can act on."""
    if call.follow_up_at is None:
        if call.outcome == "call_back":
            raise HTTPException(status_code=422, detail="A call back needs a follow-up date and time")
        return
    if call.outcome == "not_interested":
        raise HTTPException(status_code=422, detail="A not interested lead cannot have a follow-up")
    if not now < call.follow_up_at <= now + MAX_FOLLOW_UP:
        raise HTTPException(status_code=422, detail="Follow-up must be in the future, within one year")


def update_lead(lead: Lead, outcome: str, follow_up_at: datetime | None, now: datetime) -> None:
    """Apply one call to the lead."""
    lead.attempt_count += 1
    lead.last_contacted_at = now

    if outcome == "no_answer":
        # We did not reach them, so a promised call-back still stands unless a new time is given.
        lead.follow_up_at = follow_up_at or lead.follow_up_at
        if lead.status == "new":
            lead.status = "contacted"
        return

    # We spoke to them, so any earlier follow-up is done. Keep only a new one.
    lead.follow_up_at = follow_up_at
    if outcome in ("call_back", "not_interested"):
        lead.status = outcome
    elif lead.status in ("new", "call_back"):
        lead.status = "contacted"
    # Otherwise "answered" keeps the status: interested and not_interested are not undone by accident.


def is_retry(db: Session, request_id: UUID | None, lead_id: int) -> bool:
    """True if this call is already saved. 409 if the id was used for a different lead."""
    if request_id is None:
        return False
    saved = db.scalar(select(CallLog).where(CallLog.client_request_id == request_id))
    if saved is not None and saved.lead_id != lead_id:
        raise HTTPException(status_code=409, detail="This request id was already used for another lead")
    return saved is not None


@router.post("/{lead_id}/calls", response_model=LeadDetail, status_code=201)
def log_call(lead_id: int, call: CallIn, db: DbDep, response: Response):
    """Save the call and update the lead together. Returns the lead with its history.

    201 means saved now. 200 means a retry of a call that was already saved; nothing changes.
    """
    # Lock the row so two saves at once cannot both read the same attempt_count.
    lead = db.get(Lead, lead_id, with_for_update=True) if 0 < lead_id <= MAX_ID else None
    if lead is None:
        raise HTTPException(status_code=404, detail="Lead not found")
    # Before the checks below: a late retry must succeed even if its follow-up time has since passed.
    if is_retry(db, call.client_request_id, lead_id):
        response.status_code = 200
        return lead
    if lead.opted_out:
        raise HTTPException(status_code=409, detail="This lead has opted out and must not be called")

    now = utcnow()
    check_follow_up(call, now)
    follow_up_at = call.follow_up_at.astimezone(UTC) if call.follow_up_at else None

    db.add(
        CallLog(
            lead_id=lead.id, client_request_id=call.client_request_id, outcome=call.outcome,
            notes=call.notes, follow_up_at=follow_up_at, created_at=now,
        )
    )
    update_lead(lead, call.outcome, follow_up_at, now)
    try:
        db.commit()  # one commit: the call and the lead change are saved together or not at all
    except IntegrityError:
        # Another request saved the same id after our check. The unique index stopped this
        # one, so undo it (including the lead update) and answer as a retry.
        db.rollback()
        if not is_retry(db, call.client_request_id, lead_id):
            raise  # some other database rule failed
        response.status_code = 200
    return lead
