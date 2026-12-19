# Smart Call List (Finequs Internship Challenge)

A single-screen call list for one telecaller: see today's leads, log calls, get Gemini suggestions you can edit, and see who to call next.

Status: scaffold with PIN auth and tests. Features in progress. See CLAUDE.md for the checklist.

## Screenshots
All leads are fictional.

**Call next and all leads.** Overdue call-backs come first, and every lead says why it is there.

![Call-next queue beside the table of all leads](docs/screenshots/call-next.png)

**AI suggestion.** Gemini fills in the review, and the caller can edit every field before saving.

<img src="docs/screenshots/ai-review.png" alt="Review form filled in by a Gemini suggestion" width="560">

**Caller corrects the AI.** History keeps the final value next to what the AI suggested. This example uses mock mode.

<img src="docs/screenshots/ai-corrected.png" alt="Call history showing Hot, with the mock AI suggestion Warm struck through" width="560">

**AI unavailable.** The call notes are already saved, and the caller can fill in the review by hand.

<img src="docs/screenshots/ai-failure.png" alt="AI unavailable message above an empty, editable review form" width="560">

**On a phone.**

<img src="docs/screenshots/mobile.png" alt="Call-next queue on a 390px wide screen" width="280">

## Run locally
```bash
python -m venv .venv
source .venv/bin/activate        # Windows: .venv\Scripts\activate
pip install -r requirements-dev.txt
cp .env.example .env             # fill in values
python -m scripts.init_db        # create tables
python -m scripts.seed           # WARNING: wipes leads and call logs, then adds 32 fictional leads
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
| APP_PIN | Single login PIN (8+ characters) |
| SESSION_SECRET | Signs the session cookie (32+ chars) |
| DATABASE_URL | Supabase Postgres session pooler URL |
| GEMINI_API_KEY | Gemini API key (server only) |
| GEMINI_MODEL | Defaults to gemini-3.5-flash-lite |
| AI_MODE | `live`, `mock` (labelled MOCK AI) or `fail` (always errors, to show the failure path) |
| APP_ENV | `local`, `test` or `production` |

## Deploy
The app runs on Render's free tier from `render.yaml`.

1. In Render: **New > Blueprint**, then pick this repo.
2. Fill in `APP_PIN` (8+ characters), `DATABASE_URL` and `GEMINI_API_KEY`. Render generates `SESSION_SECRET` itself (44 characters, above the 32 the app needs).
3. Deploy. Later pushes to `main` deploy automatically.

- **First load can take about a minute.** The free tier sleeps after 15 minutes without traffic.
- **Before a demo,** run `python -m scripts.seed` locally, with the same `DATABASE_URL`, so "overdue" and "due today" are current. This wipes all leads and call logs first.

## Security
- Row Level Security is on for `leads` and `call_logs` with no policies, and all access is revoked from Supabase's `anon` and `authenticated` roles, so Supabase's public API key cannot read or change the data.

## Ranking
`GET /api/queue` sorts leads by tier. The first matching rule wins, and every item says why it is there. The rules are in `app/ranking.py`. "Today" is the calendar day in India.

| Tier | Who | Order inside the tier |
|---|---|---|
| 1 | Call-back overdue | Most overdue first |
| 2 | Call-back due later today | Earliest first |
| 3 | Hot, no follow-up set | Tie-breaks |
| 4 | New, never contacted | Oldest lead first |
| 5 | Warm, no follow-up set | Tie-breaks |
| 6 | Last call not answered, fewer than 3 attempts | Tie-breaks |
| 7 | Cold, or contacted with no next step | Tie-breaks |
| 8 | Cooling down | Tie-breaks |

- **Cooldown:** a lead tried in the last 2 hours moves to tier 8, whatever its tier was, then returns to its place. If the last call set a follow-up sooner than that, the cooldown ends when the follow-up is due, so "call me in 30 minutes" is not missed.
- **Excluded, with a reason:** opted out, not interested, follow-up scheduled after today, or 3 or more attempts with the last one unanswered, no interest recorded and no follow-up set. A promised call-back is never dropped for being unanswered.
- **Tie-breaks, in order:** fewer attempts, older last contact (never contacted first), higher loan amount, lower id. The id is unique, so the order never changes between refreshes.
- **Why this order:** overdue promises come first because a missed call-back damages trust most. New leads come before warm ones because a fast response drives conversion. The cooldown stops one lead from blocking the top.

## Decisions
- **No answer keeps a promised call-back.** It stays due until someone reaches the lead or sets a new time.
- **Answered never downgrades a lead.** Interested and not interested stay as they are.
- **Call back revives a not-interested lead,** because they agreed to another call.
- **Opted-out leads cannot be logged.** The API refuses the call.
- **A review keeps a time already promised for that day.** Otherwise the follow-up is 10:00 IST, or about an hour from now if 10:00 has passed.

## Known limitations
- **Logout does not revoke the session on the server.** Sessions are signed cookies with no server-side record. Logging out clears the cookie in that browser, but a copied cookie keeps working until it expires (12 hours). Changing SESSION_SECRET ends all sessions at once.
- **Failed logins can lock everyone out for a few minutes.** Login stops after 5 failed attempts per IP, or 30 across all IPs, within 5 minutes. The global cap stops someone guessing the PIN from many IPs. The trade-off is that an attacker can use it to block new logins, including with the correct PIN. Existing sessions keep working.
- **Login limits are held in memory.** They reset when the app restarts and assume a single instance.

## Note for reviewers
To be written: ranking logic, architecture diagram, AI integration and failure handling, trade-offs, AI tools used, known limitations, next steps.
