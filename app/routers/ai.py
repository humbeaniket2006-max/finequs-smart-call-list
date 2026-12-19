"""AI suggestion for a saved call, and the caller's review of it.

Both work on a call that is already saved, so nothing here can lose notes.
Included in app/main.py with require_session.
"""
from datetime import UTC, date, datetime, time, timedelta
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException
from pydantic import AfterValidator, BaseModel, ConfigDict, Field
from sqlalchemy.orm import Session

from app.ai import get_provider
from app.ai.base import IST, AIError, AIProvider, AISuggestion, today_ist, too_short
from app.models import CallLog, Lead, utcnow
from app.routers.leads import MAX_ID, DbDep, LeadDetail, as_utc

router = APIRouter(prefix="/api/calls", tags=["ai"])
FOLLOW_UP_TIME = time(10, 0, tzinfo=IST)


class SuggestOut(BaseModel):
    ai_status: str
    ai_provider: str | None = None  # "mock" tells the UI to show a MOCK AI badge
    suggestion: AISuggestion | None = None
    note: str | None = None
    error: str | None = None


# Postgres text cannot store NUL characters.
ReviewText = Annotated[str, Field(max_length=500), AfterValidator(lambda v: v.replace("\x00", ""))]


class ReviewIn(BaseModel):
    model_config = ConfigDict(extra="forbid")  # in particular, ai_* fields are refused

    final_summary: ReviewText | None = None
    final_interest: Literal["hot", "warm", "cold"] | None = None
    final_next_action: ReviewText | None = None
    final_next_date: date | None = None


def get_call(db: Session, call_id: int) -> CallLog:
    call = db.get(CallLog, call_id) if 0 < call_id <= MAX_ID else None
    if call is None:
        raise HTTPException(status_code=404, detail="Call not found")
    return call


def saved_suggestion(call: CallLog) -> SuggestOut:
    # model_construct skips validation: a date that was fine when suggested must not
    # turn into null just because the cached row is read after that date.
    return SuggestOut.model_construct(
        ai_status=call.ai_status,
        ai_provider=call.ai_provider,
        suggestion=AISuggestion.model_construct(
            summary=call.ai_summary,
            interest=call.ai_interest,
            next_action=call.ai_next_action,
            next_date=call.ai_next_date,
        ),
        note="Not enough detail in notes" if too_short(call.notes) else None,
    )


def follow_up_for(day: date, existing: datetime | None, now: datetime) -> datetime:
    """Turn the reviewed date (which has no time) into a follow-up time in UTC."""
    if existing is not None and existing.astimezone(IST).date() == day:
        return existing  # a time was already promised for that day, so do not move it
    follow_up = datetime.combine(day, FOLLOW_UP_TIME).astimezone(UTC)
    if follow_up > now:
        return follow_up
    # Today, and 10:00 has passed: an hour from now, rounded up to the next quarter hour.
    soon = now + timedelta(hours=1)
    quarter = timedelta(minutes=15)
    midnight = datetime.combine(soon.date(), time(0), tzinfo=UTC)
    return midnight + -(-(soon - midnight) // quarter) * quarter  # -(-a // b) rounds up


@router.post("/{call_id}/ai-suggest", response_model=SuggestOut, response_model_exclude_unset=True)
def ai_suggest(
    call_id: int, db: DbDep, provider: Annotated[AIProvider, Depends(get_provider)], refresh: bool = False
):
    """Runs only when the caller asks for it. An AI failure is a normal 200 answer, not an error."""
    call = get_call(db, call_id)
    has_suggestion = call.ai_status in ("ok", "mock")
    if has_suggestion and not refresh:
        return saved_suggestion(call)

    requested_at = utcnow()
    if too_short(call.notes):
        result, status, provider_name = AISuggestion(), "ok", None  # no AI was used
    else:
        notes, lead = call.notes, call.lead
        db.commit()  # give the connection back: the AI can take 20s and the pool is small
        result, status, provider_name = provider.suggest(notes, lead), provider.ok_status, provider.name

    if isinstance(result, AIError):
        if not has_suggestion:  # a failed refresh keeps the earlier good suggestion
            call.ai_status = "failed"
            call.ai_error = result.code
            call.ai_provider = provider_name
            call.ai_requested_at = requested_at
            db.commit()
        return SuggestOut(ai_status="failed", error=result.code)

    call.ai_status = status
    call.ai_error = None
    call.ai_provider = provider_name
    call.ai_requested_at = requested_at
    call.ai_summary = result.summary
    call.ai_interest = result.interest
    call.ai_next_action = result.next_action
    call.ai_next_date = result.next_date
    db.commit()
    return saved_suggestion(call)


@router.put("/{call_id}/review", response_model=LeadDetail)
def review_call(call_id: int, review: ReviewIn, db: DbDep):
    """Save the caller's final values, with or without an AI suggestion. Returns the updated lead.

    This is a PUT, so it replaces the whole review: a field left out is cleared.
    The ai_* fields are never touched, so AI and caller values can be compared.
    """
    call = get_call(db, call_id)
    if review.final_next_date is not None:
        today = today_ist()
        if not today <= review.final_next_date <= today + timedelta(days=365):
            raise HTTPException(status_code=422, detail="Follow-up date must be from today to one year ahead")

    for field, value in review.model_dump().items():
        setattr(call, field, value)

    lead = db.get(Lead, call.lead_id, with_for_update=True)
    if review.final_interest is not None:
        lead.interest = review.final_interest
        if review.final_interest in ("hot", "warm") and lead.status == "contacted":
            lead.status = "interested"
    if review.final_next_date is not None and lead.status != "not_interested" and not lead.opted_out:
        existing = as_utc(lead.follow_up_at) if lead.follow_up_at else None
        lead.follow_up_at = follow_up_for(review.final_next_date, existing, utcnow())
    db.commit()
    return lead
