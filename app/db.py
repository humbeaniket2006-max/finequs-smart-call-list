"""Database engine and session (Supabase Postgres through the session pooler).

The engine is built on first use, not at import time, so tests and startup stay fast.
"""
from collections.abc import Iterator
from functools import lru_cache

from sqlalchemy import Engine, create_engine, make_url
from sqlalchemy.orm import Session

from app.config import get_settings


@lru_cache
def get_engine() -> Engine:
    url = make_url(get_settings().DATABASE_URL)
    # Supabase shows the URL as postgresql://. Name the driver we install (psycopg v3).
    if url.drivername in ("postgres", "postgresql"):
        url = url.set(drivername="postgresql+psycopg")
    return create_engine(
        url,
        pool_pre_ping=True,  # replace connections the pooler has dropped
        pool_size=3,  # small, to stay inside free tier connection limits
        max_overflow=2,
    )


def get_db() -> Iterator[Session]:
    """FastAPI dependency: one session per request, always closed."""
    with Session(get_engine()) as session:
        yield session
