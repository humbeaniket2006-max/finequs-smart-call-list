"""Always fails, to show that an AI outage never loses call notes (AI_MODE=fail)."""
from app.ai.base import AIProvider, ProviderFailure
from app.models import Lead


class FailProvider(AIProvider):
    name = None  # no real provider was used
    ok_status = "ok"  # never reached

    def _generate(self, notes: str, lead: Lead) -> str:
        raise ProviderFailure("provider_error")
