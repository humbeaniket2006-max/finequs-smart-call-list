# CLAUDE.md

Context for Claude Code working in this repo. Read this and docs/SPEC.md before any change.

## What this is
Finequs Engineering Internship Challenge: one working screen, a smart call list for a single telecaller at an Indian lending company. Individual assessment. The owner (Aniket) must be able to explain every line, so keep code simple and commented where logic is non-obvious.

Deadline: Sunday 20 Dec 2026, 12:00 PM IST. Target submit 11:00 AM. A simple, reliable core beats extra features. Flag scope creep.

## Stack
- FastAPI (Python 3.11+), plain HTML/CSS/JS in static/ (no framework, no build step)
- Supabase Postgres via SQLAlchemy 2.0 + psycopg v3 (session pooler URL)
- Gemini via google-genai SDK, JSON schema output validated with Pydantic
- Deploy: Render free tier

## Commands
- Setup: `python -m venv .venv && source .venv/bin/activate && pip install -r requirements-dev.txt`
- Run: `uvicorn app.main:app --reload`
- All tests: `pytest -q`
- Smoke only: `pytest tests/smoke -q`
- Security only: `pytest tests/security -q`
- Live smoke (local or deployed): `BASE_URL=http://127.0.0.1:8000 APP_PIN=xxxx python scripts/smoke_live.py`
- Lint: `ruff check .`   Static security scan: `bandit -r app -q`   Dependency audit: `pip-audit -r requirements.txt`

## Hard rules
1. Every new /api route is included with `dependencies=[Depends(require_session)]`. tests/security/test_auth_security.py::test_every_api_route_requires_session enforces this automatically.
2. Secrets (APP_PIN, SESSION_SECRET, GEMINI_API_KEY, DATABASE_URL) live only in env vars and app/config.py. Never in static/, never logged, never returned in a response, never committed.
3. Gemini is called only from the server. The browser never sees the key or calls Google directly.
4. Save the call log BEFORE calling Gemini. An AI failure (timeout, quota, bad JSON) must never lose notes or block saving.
5. AI output is validated with Pydantic. Fields the notes do not support come back null. Never invent details.
6. Store both the AI suggestion and the caller's final values on the call log.
7. not_interested and opted_out leads never appear in the call-next queue.
8. Use parameterised queries / ORM only. No f-string SQL.
9. Render user-supplied text (notes, names) with textContent, never innerHTML.
10. Synthetic data only. Phones stored pre-masked (+91 98XXX XX123).

## Working style
- Diagnose before fixing: state the cause and the files you will touch, then change only those.
- Do not refactor unrelated code.
- After each change, run `pytest -q` and report results.
- Add a smoke test for every new endpoint and a security test for any new input surface.
- Plain, direct writing in docs and comments. No em dashes.

## Security testing scope
Testing is authorised ONLY against:
- the local app (http://127.0.0.1:8000 / localhost)
- the owner's own Render deployment URL, when given in the session
Do not scan or probe Supabase, Google, Render infrastructure or any other host. No load or DoS testing against the deployed app (free tier). Follow docs/SECURITY_TEST_PLAN.md.

## Status
- [x] Scaffold, PIN auth, session cookie, security headers, smoke + security tests
- [ ] DB models + seed (32 leads, dates relative to now)
- [ ] Leads list API + UI
- [ ] Log call API + UI (localStorage draft until server confirms)
- [ ] Gemini assist (live + mock, failure handling, editable suggestions)
- [ ] Call-next ranking with reasons
- [ ] Deploy to Render
- [ ] README note: ranking, architecture diagram, AI + failure handling, trade-offs, AI tools used, next steps
- [ ] Walkthrough video
