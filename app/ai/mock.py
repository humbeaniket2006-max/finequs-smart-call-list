"""Stand-in for Gemini with simple keyword rules: same notes, same answer, no network."""
import json
from datetime import timedelta

from app.ai.base import AIProvider, today_ist
from app.models import Lead

# First match wins, so "not interested" is checked before "interested".
INTEREST_RULES = (
    ("cold", ("not interested", "not now", "no plan", "too high", "unlikely")),
    ("hot", ("ready", "urgent", "keen", "this month")),
    ("warm", ("interested", "compare", "comparing", "asked about", "considering")),
)


class MockProvider(AIProvider):
    name = "mock"
    ok_status = "mock"

    def _generate(self, notes: str, lead: Lead) -> str:
        text = notes.lower()
        interest = next((level for level, words in INTEREST_RULES if any(w in text for w in words)), None)
        tomorrow = "tomorrow" in text
        return json.dumps(
            {
                "summary": f"MOCK AI: {notes}",  # shortened by AISuggestion
                "interest": interest,
                "next_action": "Call back tomorrow" if tomorrow else None,
                "next_date": (today_ist() + timedelta(days=1)).isoformat() if tomorrow else None,
            }
        )
