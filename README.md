# <img src="static/logo.svg" alt="" width="32" height="32"> Smart Call List (Finequs Internship Challenge)

**Status:** Working. All four core features built and tested.

**Live demo:** https://finequs-call-list.onrender.com

PIN shared privately. Free hosting: the first load can take up to a minute.

![Demo: overdue call-back first, not-in-queue reasons, logging a call, live Gemini suggestion corrected by the caller, then the next lead](docs/media/demo.gif)

Recorded on the live site, 19 Dec 2026. The AI suggestion is real Gemini output.

## The problem
A telecaller works through people who asked about a loan. Calls go unanswered, notes get scattered and promised call-backs are missed.

I built one screen that:
- shows who to call next, with the reason for each lead
- logs each call and keeps the notes, even if the connection or the AI fails
- asks Gemini for a short suggestion, which the caller reviews and edits
- keeps people who opted out or said no out of the call queue

## Screenshots
All leads are fictional.

**Call next and the open lead.** Overdue call-backs come first, and every lead says why it is there. The top lead opens by itself, ready to call.

![Call-next queue grouped by tier, beside the open lead with its last call and the call form](docs/screenshots/call-next.png)

**AI suggestion.** Gemini fills in the review, and the caller can edit every field before saving.

<img src="docs/screenshots/ai-review.png" alt="Review form filled in by a Gemini suggestion" width="820">

**Caller corrects the AI.** History keeps the final value next to what the AI suggested. This example uses mock mode.

<img src="docs/screenshots/ai-corrected.png" alt="Call history showing Hot, with the mock AI suggestion Warm struck through" width="560">

**AI unavailable.** The call notes are already saved, and the caller can fill in the review by hand.

<img src="docs/screenshots/ai-failure.png" alt="AI unavailable message above an empty, editable review form" width="820">

**Keyboard shortcuts.** A caller can open, log, review and move to the next lead without a mouse.

![Keyboard shortcuts panel over the call list](docs/screenshots/keyboard-help.png)

**On a phone.**

<img src="docs/screenshots/mobile.png" alt="Call-next queue on a 390px wide screen" width="280">

More: [sign-in page](docs/screenshots/login.png), [buttons and their states](docs/screenshots/buttons.png), [logo sizes](docs/screenshots/favicon-sizes.png).

## Note for reviewers

### Architecture
```mermaid
flowchart LR
    B["Browser<br/>plain HTML, CSS, JS"] -->|"JSON + session cookie"| F
    subgraph R["Render (free tier)"]
        F["FastAPI<br/>auth, leads, calls, AI, queue"] --> K["ranking.py<br/>pure function"]
    end
    F -->|SQLAlchemy| D[("Supabase Postgres")]
    F -->|"notes + today's date"| G["Gemini"]
```

- One FastAPI service serves both the page and the API. There is no build step.
- Only the server talks to Postgres and Gemini, so the browser never holds a key.
- Ranking has no database access and takes the time as an input, so I can test it with fixed dates.

### Ranking
The first matching tier wins. "Today" is the calendar day in India.

| Tier | Who | Order inside the tier |
|---|---|---|
| 1 | Call-back overdue | Most overdue first |
| 2 | Call-back due later today | Earliest first |
| 3 | Hot, no follow-up | Tie-breaks |
| 4 | New, never contacted | Oldest lead first |
| 5 | Warm, no follow-up | Tie-breaks |
| 6 | Last call unanswered, under 3 attempts | Tie-breaks |
| 7 | Cold, or no next step | Tie-breaks |
| 8 | Cooling down: tried in the last 2 hours | Tie-breaks |

- **Why this order:** a missed promise damages trust most. New leads come before warm ones because I expect a fast first call to matter more.
- **Cooldown:** it stops one lead blocking the top. It ends early if the last call set a follow-up that is now due.
- **Excluded, with a reason:** opted out, not interested, scheduled after today, or 3 or more attempts with the last unanswered, no interest and no follow-up.
- **Tie-breaks:** fewer attempts, older last contact, higher loan amount, lower id. The id is unique, so the order is always the same.

### AI integration
- AI runs only when the caller asks. Gemini gets the notes and today's date, not the lead's name, phone or loan amount.
- It must return JSON, which I validate with Pydantic. The prompt says to use null for anything the notes do not support.
- Dates in the past or more than 60 days away become null. Notes under 5 words skip the AI.
- Notes sit inside random markers and the prompt treats them as data. If an injected instruction still got through, it could only change four fields that the caller reviews.
- The suggestion is stored on the call, so asking again does not call Gemini again.

### Failure handling
- **Notes first:** the call is saved before any AI request, so an AI failure cannot lose it.
- **Drafts:** every edit to the call form is kept in localStorage until the server confirms the save.
- **Safe retries:** each draft has a `client_request_id` with a unique index, so a retry does not log the call twice.
- **AI errors:** a 429 is retried once after 2 seconds. Failures come back as `timeout`, `rate_limited`, `invalid_output` or `provider_error`, and the caller can fill in the review by hand.
- **Demo modes:** `AI_MODE=mock` gives labelled keyword-based answers. `AI_MODE=fail` always fails.

### Security
- The PIN is checked on the server. The session is a signed, HttpOnly cookie, and Secure in production.
- Login allows 5 failures per IP and 30 in total within 5 minutes.
- Supabase's public API roles have no access: Row Level Security has no policies and grants are revoked.
- A Content Security Policy blocks inline scripts, and notes are always shown as plain text.
- Secrets live only in environment variables.

### Decisions and trade-offs
- **No answer keeps a promised call-back.** It stays due until the lead is reached or rescheduled.
- **Answered never downgrades a lead.** Interested and not interested stay as they are.
- **Call back revives a not-interested lead,** because they agreed to another call.
- **Opted-out leads cannot be logged.** The API refuses the call.
- **A review keeps a time already promised for that day.** Otherwise 10:00 IST, or in about an hour if that has passed.
- **Shared PIN, not SSO.** It fits one caller, but does not record who made a call.
- **Logout does not revoke the session.** A copied cookie works for up to 12 hours.
- **The global login cap can lock everyone out** for up to 5 minutes. That is the cost of stopping PIN guessing from many IPs. The limits are held in memory, so they reset on restart and assume one server.

### Optional improvement: AI correction history
Every call keeps what the AI suggested and what the caller saved, and the history shows where they differ. I chose this because a suggestion is only useful if you can see how often it is wrong. The corrections could later be used to improve the prompt.

### AI tools used
- **Claude (chat):** planning, breaking down the brief and writing prompts.
- **Claude Code:** implementation, tests, the security audit and fixes.
- **Gemini (`gemini-3.5-flash-lite`):** the suggestion feature inside the app.

I reviewed every change, made the product decisions and can explain the code.

### Testing
- **183 automated tests:** 45 security, 18 ranking, 106 smoke and 14 in a real browser. The browser ones are skipped unless Playwright is installed. One security test finds every `/api` route and fails if a non-public one works without a session.
- **`scripts/smoke_live.py`:** 11 of 11 checks passed on a local server using the real database.
- **Demo checklist:** all items passed in a scripted Chromium run against Supabase, including an AI failure and a server killed during a save. The retry left exactly one call. Three leads were worked using only the keyboard, and Lighthouse accessibility scored 100.

### Known limitations
- Seed dates are set when the script runs, so "due today" goes stale until I seed again.
- The page does not update by itself, and drafts stay in the browser where they were typed.

### What I would improve next
- Accounts with SSO, so each call records who made it
- Click-to-call telephony, with a DND and consent registry check before each call
- Ranking weights tuned from conversion data
- A shared rate limit store (Redis) and sessions that can be revoked
- Browser tests in CI

## Run locally
You need Python 3.11+ and a Supabase project.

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
2. Fill in `APP_PIN`, `DATABASE_URL` and `GEMINI_API_KEY`. Render generates `SESSION_SECRET`.
3. Deploy. Later pushes to `main` deploy automatically.

Before a demo, run `python -m scripts.seed` locally with the same `DATABASE_URL`. This wipes all leads and call logs first.

**Keep-alive:** the free tier sleeps after 15 minutes without traffic, so `.github/workflows/keep-alive.yml` calls `/api/health` every 10 minutes. GitHub's schedule is best effort and has run hours late in practice, so the app still sleeps between runs. Some runs also fail because Render answers with its own 502 (`x-render-routing: no-deploy`) instead of waking the app. I will disable it after the review period.

## Tests
```bash
pytest -q                        # no database or network needed
pip install playwright && playwright install chromium   # optional, also runs tests/browser
ruff check .
bandit -r app -q
BASE_URL=http://127.0.0.1:8000 APP_PIN=xxxx python scripts/smoke_live.py   # needs a running server
```
