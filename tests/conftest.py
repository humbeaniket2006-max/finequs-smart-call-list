"""Test setup. Env vars are set BEFORE the app is imported so Settings validates."""
import os
from datetime import UTC, datetime

TEST_PIN = "48261957"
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

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session
from sqlalchemy.pool import StaticPool

from app.auth import reset_rate_limits
from app.db import get_db
from app.main import app
from app.models import Base
from scripts.seed import build_leads


@pytest.fixture(autouse=True)
def _clear_limits():
    reset_rate_limits()
    yield
    reset_rate_limits()


@pytest.fixture
def db_session():
    """Fresh in-memory SQLite with the seed data. Tests never touch Supabase."""
    # StaticPool shares one connection, otherwise each one would get its own empty database.
    engine = create_engine("sqlite://", connect_args={"check_same_thread": False}, poolclass=StaticPool)
    Base.metadata.create_all(engine)
    with Session(engine) as session:
        session.add_all(build_leads(datetime.now(UTC)))
        session.commit()
        yield session
    engine.dispose()


@pytest.fixture
def client(db_session):
    def override_get_db():
        with Session(db_session.get_bind()) as session:
            yield session

    app.dependency_overrides[get_db] = override_get_db
    yield TestClient(app, follow_redirects=False)
    app.dependency_overrides.clear()


@pytest.fixture
def authed(client):
    r = client.post("/api/login", json={"pin": TEST_PIN})
    assert r.status_code == 200
    return client
