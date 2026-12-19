"""Create the tables if they do not exist. Existing tables and data are left alone.

Usage (from the repo root): python -m scripts.init_db
"""
from app.db import get_engine
from app.models import Base


def main() -> None:
    Base.metadata.create_all(get_engine())
    print("Tables ready:", ", ".join(Base.metadata.tables))


if __name__ == "__main__":
    main()
