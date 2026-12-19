"""The call-next queue. Loads the data; the rules live in app/ranking.py.

Included in app/main.py with require_session.
"""
from fastapi import APIRouter
from pydantic import BaseModel
from sqlalchemy import and_, func, select

from app.models import CallLog, Lead, utcnow
from app.ranking import TIER_LABELS, rank_leads
from app.routers.leads import DbDep, LeadOut, UtcDatetime

router = APIRouter(prefix="/api/queue", tags=["queue"])


class QueueItem(BaseModel):
    rank: int
    tier: int
    tier_label: str
    reason: str
    id: int
    name: str
    phone_masked: str
    loan_amount_inr: int
    source: str
    status: str
    interest: str | None
    follow_up_at: UtcDatetime | None
    attempt_count: int
    last_contacted_at: UtcDatetime | None


class ExcludedItem(BaseModel):
    id: int
    name: str
    status: str
    reason: str


class QueueOut(BaseModel):
    queue: list[QueueItem]
    excluded: list[ExcludedItem]
    generated_at: UtcDatetime


@router.get("", response_model=QueueOut)
def get_queue(db: DbDep):
    # Number each lead's calls from newest to oldest, then join only number 1.
    # This gets every lead with its latest outcome in a single query.
    newest_first = func.row_number().over(
        partition_by=CallLog.lead_id, order_by=(CallLog.created_at.desc(), CallLog.id.desc())
    )
    calls = select(CallLog.lead_id, CallLog.outcome, newest_first.label("position")).subquery()
    rows = db.execute(
        select(Lead, calls.c.outcome).outerjoin(calls, and_(calls.c.lead_id == Lead.id, calls.c.position == 1))
    ).all()

    leads = [LeadOut.model_validate(lead) for lead, _ in rows]  # also makes every time UTC-aware
    latest_outcomes = {lead.id: outcome for lead, outcome in rows if outcome}
    now = utcnow()
    queue, excluded = rank_leads(leads, latest_outcomes, now)
    return QueueOut(
        queue=[
            QueueItem(
                **entry.lead.model_dump(include=QueueItem.model_fields.keys()),
                rank=entry.rank, tier=entry.tier, tier_label=TIER_LABELS[entry.tier], reason=entry.reason,
            )
            for entry in queue
        ],
        excluded=[
            ExcludedItem(id=e.lead.id, name=e.lead.name, status=e.lead.status, reason=e.reason) for e in excluded
        ],
        generated_at=now,
    )
