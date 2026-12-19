"""AI suggestions. get_provider picks the implementation from AI_MODE."""
from typing import Annotated

from fastapi import Depends

from app.ai.base import AIProvider
from app.ai.fail import FailProvider
from app.ai.gemini import GeminiProvider
from app.ai.mock import MockProvider
from app.config import Settings, get_settings


def get_provider(settings: Annotated[Settings, Depends(get_settings)]) -> AIProvider:
    """FastAPI dependency, so tests can swap in a fake."""
    if settings.AI_MODE == "live":
        return GeminiProvider(settings.GEMINI_API_KEY, settings.GEMINI_MODEL)
    if settings.AI_MODE == "fail":
        return FailProvider()
    return MockProvider()
