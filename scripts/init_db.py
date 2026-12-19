"""Create or upgrade the tables and block access through Supabase's public API.

Safe to re-run: existing tables and data are left alone.
Usage (from the repo root): python -m scripts.init_db
"""
from sqlalchemy import text

from app.db import get_engine
from app.models import Base

# create_all only creates missing tables, so columns added later need their own statements.
UPGRADES = (
    "ALTER TABLE public.call_logs ADD COLUMN IF NOT EXISTS client_request_id UUID",
    "CREATE UNIQUE INDEX IF NOT EXISTS ux_call_logs_client_request_id ON public.call_logs (client_request_id)",
)

# Supabase can expose tables in the public schema over its own REST API, which would skip
# our PIN. Row Level Security with no policies returns no rows to its API roles (anon,
# authenticated), and REVOKE removes their access altogether. The app is not affected
# because it connects as the role that owns the tables.
LOCK_DOWN = (
    "ALTER TABLE public.leads ENABLE ROW LEVEL SECURITY",
    "ALTER TABLE public.call_logs ENABLE ROW LEVEL SECURITY",
    "REVOKE ALL ON TABLE public.leads, public.call_logs FROM anon, authenticated",
    "REVOKE ALL ON SEQUENCE public.leads_id_seq, public.call_logs_id_seq FROM anon, authenticated",
)


def main() -> None:
    with get_engine().begin() as conn:  # one transaction, so tables are never left half locked
        Base.metadata.create_all(conn)
        for statement in UPGRADES + LOCK_DOWN:
            conn.execute(text(statement))
    print("Tables ready and locked down:", ", ".join(Base.metadata.tables))


if __name__ == "__main__":
    main()
