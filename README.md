# Smart Call List (Finequs Internship Challenge)

A single-screen call list for one telecaller: see today's leads, log calls, get Gemini suggestions you can edit, and see who to call next.

Status: scaffold with PIN auth and tests. Features in progress. See CLAUDE.md for the checklist.

## Run locally
```bash
python -m venv .venv
source .venv/bin/activate        # Windows: .venv\Scripts\activate
pip install -r requirements-dev.txt
cp .env.example .env             # fill in values
uvicorn app.main:app --reload
```
Open http://127.0.0.1:8000 and enter the PIN.

## Tests
```bash
pytest -q                        # smoke + security
BASE_URL=http://127.0.0.1:8000 APP_PIN=xxxx python scripts/smoke_live.py
```

## Environment variables
| Name | Purpose |
|---|---|
| APP_PIN | Single login PIN |
| SESSION_SECRET | Signs the session cookie (32+ chars) |
| DATABASE_URL | Supabase Postgres session pooler URL |
| GEMINI_API_KEY | Gemini API key (server only) |
| GEMINI_MODEL | Defaults to gemini-2.5-flash |
| AI_MODE | `live` or `mock` |
| APP_ENV | `local`, `test` or `production` |

## Note for reviewers
To be written: ranking logic, architecture diagram, AI integration and failure handling, trade-offs, AI tools used, known limitations, next steps.
