# Smoke test plan

Run `pytest tests/smoke -q` after every change, and `scripts/smoke_live.py` against local and deployed URLs.

## Automated now
- /api/health returns ok
- /login loads; / redirects to /login without a session
- Login with correct PIN, then / loads and /api/me works
- Logout ends the session
- Static assets served

## Add as features land
- GET /api/leads returns 30+ leads, phones masked (match `XXX`)
- POST /api/leads/{id}/calls saves a log; lead status, attempt_count, last_contacted_at update; persists on refetch
- POST /api/calls/{id}/ai-suggest in mock mode returns labelled MOCK AI fields
- AI failure path: suggest endpoint fails, call log still present
- GET /api/queue excludes not_interested and opted_out; first item is the most overdue call-back; every item has a reason

## Demo walkthrough (manual, before recording)
1. Log in
2. Show the overdue call-back at the top of Call next with its reason
3. Open the not-interested lead: visible in the list, absent from the queue
4. Log a call, get an AI suggestion, change the interest level, save; history shows AI vs final
5. Break AI (AI_MODE=live with a bad key), log a call: notes saved, error shown
6. Refresh: everything still there
