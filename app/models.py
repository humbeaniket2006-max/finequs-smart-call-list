"""Database tables. See "Data model" in docs/SPEC.md. All timestamps are UTC."""
from datetime import UTC, date, datetime
from typing import ClassVar
from uuid import UUID

from sqlalchemy import CheckConstraint, Date, DateTime, ForeignKey, Index, String, Text
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship

LEAD_STATUSES = ("new", "contacted", "call_back", "interested", "not_interested")
INTERESTS = ("hot", "warm", "cold")
SOURCES = ("website", "facebook_ad", "referral", "partner_dsa", "walk_in")
OUTCOMES = ("answered", "no_answer", "call_back", "not_interested")
AI_STATUSES = ("not_requested", "ok", "failed", "mock")
AI_PROVIDERS = ("gemini", "mock")


def one_of(column: str, values: tuple[str, ...]) -> CheckConstraint:
    """CHECK that a column holds one of our fixed values. NULL passes, so nullable columns work."""
    allowed = ", ".join(f"'{v}'" for v in values)  # constants above, never user input
    return CheckConstraint(f"{column} IN ({allowed})", name=f"ck_{column}")


def utcnow() -> datetime:
    return datetime.now(UTC)


class Base(DeclarativeBase):
    type_annotation_map: ClassVar = {datetime: DateTime(timezone=True)}


class Lead(Base):
    __tablename__ = "leads"
    __table_args__ = (
        one_of("status", LEAD_STATUSES),
        one_of("interest", INTERESTS),
        one_of("source", SOURCES),
        Index("ix_leads_status", "status"),
        Index("ix_leads_follow_up_at", "follow_up_at"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(120))
    phone_masked: Mapped[str] = mapped_column(String(20))
    loan_amount_inr: Mapped[int]
    source: Mapped[str] = mapped_column(String(20))
    status: Mapped[str] = mapped_column(String(20), default="new")
    interest: Mapped[str | None] = mapped_column(String(10))
    opted_out: Mapped[bool] = mapped_column(default=False)
    follow_up_at: Mapped[datetime | None]
    attempt_count: Mapped[int] = mapped_column(default=0)
    last_contacted_at: Mapped[datetime | None]  # last attempt, answered or not
    created_at: Mapped[datetime] = mapped_column(default=utcnow)

    # Newest first; id breaks ties between calls logged at the same moment.
    call_logs: Mapped[list["CallLog"]] = relationship(
        back_populates="lead", order_by="(CallLog.created_at.desc(), CallLog.id.desc())"
    )


class CallLog(Base):
    __tablename__ = "call_logs"
    __table_args__ = (
        one_of("outcome", OUTCOMES),
        one_of("ai_status", AI_STATUSES),
        one_of("ai_provider", AI_PROVIDERS),
        one_of("ai_interest", INTERESTS),
        one_of("final_interest", INTERESTS),
        Index("ix_call_logs_lead_id_created_at", "lead_id", "created_at"),
        # Same name as in scripts/init_db.py, which adds it to tables made before this column existed.
        Index("ux_call_logs_client_request_id", "client_request_id", unique=True),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    lead_id: Mapped[int] = mapped_column(ForeignKey("leads.id"))
    # Made by the browser for each call, so a retried save is recognised and not logged twice.
    client_request_id: Mapped[UUID | None]
    outcome: Mapped[str] = mapped_column(String(20))
    notes: Mapped[str] = mapped_column(Text, default="")
    follow_up_at: Mapped[datetime | None]

    # What the AI suggested, kept on the row so it can be reused without a second call.
    ai_status: Mapped[str] = mapped_column(String(20), default="not_requested")
    ai_provider: Mapped[str | None] = mapped_column(String(10))
    ai_error: Mapped[str | None] = mapped_column(String(300))
    ai_requested_at: Mapped[datetime | None]
    ai_summary: Mapped[str | None] = mapped_column(Text)
    ai_interest: Mapped[str | None] = mapped_column(String(10))
    ai_next_action: Mapped[str | None] = mapped_column(Text)
    ai_next_date: Mapped[date | None] = mapped_column(Date)

    # What the caller actually saved after reviewing the suggestion.
    final_summary: Mapped[str | None] = mapped_column(Text)
    final_interest: Mapped[str | None] = mapped_column(String(10))
    final_next_action: Mapped[str | None] = mapped_column(Text)
    final_next_date: Mapped[date | None] = mapped_column(Date)

    created_at: Mapped[datetime] = mapped_column(default=utcnow)

    lead: Mapped[Lead] = relationship(back_populates="call_logs")
