"""Read-only lead endpoints. Included in app/main.py with require_session."""
from datetime import UTC, date, datetime
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import AfterValidator, BaseModel, ConfigDict
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.db import get_db
from app.models import CallLog, Lead

router = APIRouter(prefix="/api/leads", tags=["leads"])
DbDep = Annotated[Session, Depends(get_db)]
MAX_ID = 2**31 - 1  # Postgres INTEGER limit


def as_utc(value: datetime) -> datetime:
    # Postgres returns aware datetimes. SQLite (tests) drops the timezone, so add it back.
    return value.replace(tzinfo=UTC) if value.tzinfo is None else value.astimezone(UTC)


UtcDatetime = Annotated[datetime, AfterValidator(as_utc)]


class LeadOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    phone_masked: str
    loan_amount_inr: int
    source: str
    status: str
    interest: str | None
    opted_out: bool
    follow_up_at: UtcDatetime | None
    attempt_count: int
    last_contacted_at: UtcDatetime | None
    created_at: UtcDatetime


class LeadListItem(LeadOut):
    latest_summary: str | None  # from the newest call the caller reviewed


class CallLogOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    client_request_id: UUID | None
    outcome: str
    notes: str
    follow_up_at: UtcDatetime | None
    ai_status: str
    ai_provider: str | None
    ai_error: str | None
    ai_requested_at: UtcDatetime | None
    ai_summary: str | None
    ai_interest: str | None
    ai_next_action: str | None
    ai_next_date: date | None
    final_summary: str | None
    final_interest: str | None
    final_next_action: str | None
    final_next_date: date | None
    created_at: UtcDatetime


class LeadDetail(LeadOut):
    call_logs: list[CallLogOut]  # newest first, ordered by the relationship


@router.get("", response_model=list[LeadListItem])
def list_leads(db: DbDep):
    # Part of the same query, so the list does not need one extra query per lead.
    latest_summary = (
        select(CallLog.final_summary)
        .where(CallLog.lead_id == Lead.id, CallLog.final_summary.is_not(None))
        .order_by(CallLog.created_at.desc(), CallLog.id.desc())
        .limit(1)
        .scalar_subquery()
    )
    rows = db.execute(select(Lead, latest_summary).order_by(Lead.created_at, Lead.id))
    return [
        LeadListItem(**LeadOut.model_validate(lead).model_dump(), latest_summary=summary)
        for lead, summary in rows
    ]


@router.get("/{lead_id}", response_model=LeadDetail)
def get_lead(lead_id: int, db: DbDep):
    # An id too big for the column would make Postgres raise an error, so treat it as not found.
    lead = db.get(Lead, lead_id) if 0 < lead_id <= MAX_ID else None
    if lead is None:
        raise HTTPException(status_code=404, detail="Lead not found")
    return lead
