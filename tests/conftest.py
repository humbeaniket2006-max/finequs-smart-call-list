"""Test setup. Env vars are set BEFORE the app is imported so Settings validates."""
import os

TEST_PIN = "4826"
os.environ.update(
    {
        "APP_PIN": TEST_PIN,
        "SESSION_SECRET": "test-secret-" + "x" * 40,
        "DATABASE_URL": "postgresql+psycopg://test:test@localhost:5432/test",
        "GEMINI_API_KEY": "test-gemini-key-do-not-leak",
        "AI_MODE": "mock",
        "APP_ENV": "test",
    }
)

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

from app.auth import reset_rate_limits  # noqa: E402
from app.main import app  # noqa: E402


@pytest.fixture(autouse=True)
def _clear_limits():
    reset_rate_limits()
    yield
    reset_rate_limits()


@pytest.fixture
def client():
    return TestClient(app, follow_redirects=False)


@pytest.fixture
def authed(client):
    r = client.post("/api/login", json={"pin": TEST_PIN})
    assert r.status_code == 200
    return client
