# Spec: Smart Call List

Source: Finequs Engineering Internship Challenge PDF (3 pages).

## User and problem
A telecaller opens a list of people who expressed interest in a loan. Calls go unanswered, notes get scattered, promised call-backs are missed. Success: the caller sees the queue, records what happened and knows who to call next, without losing notes or contacting someone who opted out.

## Required features
1. **Leads list.** 30+ seeded fictional leads: name, masked phone, loan amount, source, status, scheduled follow-up if any.
2. **Log a call.** Outcome (answered / no_answer / call_back / not_interested), rough notes, follow-up date/time when applicable. Call history and lead changes persist across refreshes.
3. **Gemini assist.** One-line summary, interest (hot / warm / cold), suggested next action and date, only when supported by notes. No invented details. Caller reviews or edits before saving.
4. **Call next.** Prioritise overdue call-backs and interested leads. Exclude not-interested / opted-out. Short reason per lead. Documented tie handling.

Optional: one improvement of my choice. Not required: real calling, telephony, multi-user roles, loan processing.

## Demo must show
- An overdue call-back
- A not-interested lead (excluded from the queue)
- An AI suggestion corrected by the caller
- An API failure that does not lose call notes

## Ground rules
- No paid services. Free-tier hosting, or local run steps + walkthrough video.
- If Gemini is blocked, document it and use a clearly labelled mock AI response.
- Synthetic data only. No real calls.
- Single PIN, no sign-up, enforced server-side. PIN and Gemini key out of browser code and Git. Env vars. Graceful handling of invalid AI output and errors.
- Disclose AI coding tools used.

## Data model
leads: id, name, phone_masked, loan_amount_inr, source, status (new / contacted / call_back / interested / not_interested), interest (hot / warm / cold / null), opted_out, follow_up_at, attempt_count, last_contacted_at, created_at

call_logs: id, lead_id, outcome, notes, follow_up_at, ai_status (not_requested / ok / failed / mock), ai_summary, ai_interest, ai_next_action, ai_next_date, final_summary, final_interest, final_next_action, final_next_date, created_at

All timestamps UTC in DB, shown in IST in the UI.

## Ranking (starting point)
Excluded: status not_interested, opted_out true.

| Tier | Rule | Within tier |
|---|---|---|
| 1 | Call-back overdue (follow_up_at < now) | Most overdue first |
| 2 | Call-back due today | Earliest first |
| 3 | Hot, no future follow-up | |
| 4 | New, never contacted | Oldest lead first |
| 5 | Warm | |
| 6 | No answer, attempt_count < 3, last attempt > 2h ago | |
| 7 | Cold | |

Ties (in order): fewer attempts, older last contact, higher loan amount, lower id. Deterministic.

Each item returns `reason`, e.g. "Call-back overdue by 3h", "Hot lead, no follow-up set", "New lead, not contacted yet".

## Submission
1. Live demo link + PIN (privately)
2. GitHub repo with setup, env var names, known limitations
3. 1 to 2 page note: ranking logic, architecture diagram, AI integration and failure handling, trade-offs, AI tools used, next improvements

## Assessment weights
Working core and reliability 35%, Product judgement and usability 25%, Engineering quality and security 20%, AI integration and reasoning 10%, Clarity and ownership 10%.
