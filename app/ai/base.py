"""What every AI provider shares: the result types, the single retry and output validation.

A provider only has to fetch raw JSON text. Everything that can go wrong is turned into
an AIError here, so a route never sees an exception from the AI.
"""
import logging
import time
from abc import ABC, abstractmethod
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta, timezone
from typing import Annotated, ClassVar, Literal

from pydantic import BaseModel, BeforeValidator, ValidationError, field_validator

from app.models import Lead

logger = logging.getLogger("uvicorn.error")

IST = timezone(timedelta(hours=5, minutes=30))  # India has no daylight saving, so a fixed offset is enough
RETRY_DELAY_SECONDS = 2
MAX_DAYS_AHEAD = 60
MIN_WORDS = 5

ErrorCode = Literal["timeout", "rate_limited", "invalid_output", "provider_error"]


def today_ist() -> date:
    return datetime.now(UTC).astimezone(IST).date()


def too_short(notes: str) -> bool:
    """Too little text to summarise, so asking the AI would only invite guessing."""
    return len(notes.split()) < MIN_WORDS


def _clean(limit: int):
    """Trim text to the limit. A slightly long summary is still useful, so do not reject it."""

    def clean(value):
        if not isinstance(value, str):
            return value  # let Pydantic accept None and reject anything else
        value = value.replace("\x00", "").strip()  # Postgres cannot store NUL
        if len(value) > limit:
            value = value[: limit - 3].rstrip() + "..."
        return value or None

    return BeforeValidator(clean)


class AISuggestion(BaseModel):
    """Null means the notes did not say."""

    summary: Annotated[str | None, _clean(140)] = None
    interest: Literal["hot", "warm", "cold"] | None = None
    next_action: Annotated[str | None, _clean(120)] = None
    next_date: date | None = None

    @field_validator("next_date")
    @classmethod
    def drop_unlikely_date(cls, value: date | None) -> date | None:
        if value is None:
            return None
        today = today_ist()
        return value if today <= value <= today + timedelta(days=MAX_DAYS_AHEAD) else None


@dataclass(frozen=True)
class AIError:
    code: ErrorCode


class ProviderFailure(Exception):
    """Raised by a provider's _generate() when it knows what went wrong."""

    def __init__(self, code: ErrorCode):
        super().__init__(code)
        self.code = code


class AIProvider(ABC):
    name: ClassVar[str | None]  # stored in call_logs.ai_provider
    ok_status: ClassVar[str]  # stored in call_logs.ai_status on success

    @abstractmethod
    def _generate(self, notes: str, lead: Lead) -> str:
        """Return the suggestion as JSON text, or raise."""

    def suggest(self, notes: str, lead: Lead) -> AISuggestion | AIError:
        """Never raises."""
        result = self._attempt(notes, lead)
        if result == AIError("rate_limited"):
            time.sleep(RETRY_DELAY_SECONDS)
            result = self._attempt(notes, lead)
        return result

    def _attempt(self, notes: str, lead: Lead) -> AISuggestion | AIError:
        try:
            return AISuggestion.model_validate_json(self._generate(notes, lead))
        except ProviderFailure as exc:
            code = exc.code
        except ValidationError:
            code = "invalid_output"
        except Exception as exc:  # noqa: BLE001 - a route must never see an AI exception
            # Log only the type: the message could contain notes or request details.
            logger.warning("Unexpected AI error: %s", type(exc).__name__)
            code = "provider_error"
        logger.warning("AI suggestion failed: provider=%s code=%s", self.name, code)
        return AIError(code)
