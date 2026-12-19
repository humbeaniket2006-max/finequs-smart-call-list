.PHONY: setup run test smoke security lint audit live-smoke check

setup:
	python -m venv .venv && . .venv/bin/activate && pip install -r requirements-dev.txt

run:
	uvicorn app.main:app --reload --port 8000

test:
	pytest -q

smoke:
	pytest tests/smoke -q

security:
	pytest tests/security -q

lint:
	ruff check .

audit:
	bandit -r app -q
	pip-audit -r requirements.txt

live-smoke:
	python scripts/smoke_live.py

check: lint test audit
