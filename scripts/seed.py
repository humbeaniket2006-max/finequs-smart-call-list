"""Replace all data with 32 fictional leads, dated relative to now.

WARNING: deletes every row in leads and call_logs first.
Usage (from the repo root): python -m scripts.seed
"""
from collections import Counter
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import delete
from sqlalchemy.orm import Session

from app.db import get_engine
from app.models import CallLog, Lead

IST = ZoneInfo("Asia/Kolkata")


def build_leads(now: datetime) -> list[Lead]:
    """Build the 32 leads in memory. Every date is worked out from `now`."""
    leads: list[Lead] = []

    def ago(hours: float) -> datetime:
        return now - timedelta(hours=hours)

    def add(name, phone, amount, source, created_h, status="new", interest=None, follow_up=None,
            opted_out=False, calls=()):
        """calls: (hours ago, outcome, notes), oldest first. created_h: hours since the lead arrived."""
        logs = [CallLog(outcome=o, notes=n, ai_status="not_requested", created_at=ago(h)) for h, o, n in calls]
        # The call that agreed a call-back also records when it is due.
        if follow_up:
            logs[-1].follow_up_at = follow_up
        leads.append(
            Lead(
                name=name, phone_masked=phone, loan_amount_inr=amount, source=source,
                status=status, interest=interest, opted_out=opted_out, follow_up_at=follow_up,
                attempt_count=len(logs), last_contacted_at=logs[-1].created_at if logs else None,
                created_at=ago(created_h), call_logs=logs,
            )
        )

    # 3 overdue call-backs: 2 hours, 1 day and 3 days late
    add("Rohan Deshmukh", "+91 98XXX XX123", 450_000, "website", 50, "call_back", "warm", ago(2), calls=[
        (26, "call_back", "Was in a meeting. Wants details on a 4.5 lakh personal loan, asked to call tomorrow.")])
    add("Kavita Iyer", "+91 97XXX XX418", 1_200_000, "referral", 96, "call_back", "hot", ago(24), calls=[
        (72, "no_answer", "Rang out."),
        (48, "call_back", "Keen on 12 lakh for shop renovation. Will have bank statements ready, call back tomorrow.")])
    add("Imran Shaikh", "+91 99XXX XX307", 200_000, "facebook_ad", 150, "call_back", None, ago(72), calls=[
        (98, "call_back", "Driving, could not talk. Asked for a call the next day.")])

    # 3 call-backs due later today. "Today" is the caller's day (IST), so spread them over
    # what is left of it. This holds at whatever time the script is run.
    midnight = (now.astimezone(IST) + timedelta(days=1)).replace(hour=0, minute=0, second=0, microsecond=0)
    left = midnight - now
    add("Sneha Kulkarni", "+91 98XXX XX652", 800_000, "website", 60, "call_back", "warm", now + left * 0.2, calls=[
        (22, "call_back", "Comparing rates with her bank. Asked for a call today after checking with her husband.")])
    add("Arjun Nair", "+91 96XXX XX291", 350_000, "partner_dsa", 80, "call_back", None, now + left * 0.4, calls=[
        (46, "no_answer", "No answer."),
        (21, "call_back", "At work, said to try again today.")])
    add("Farah Qureshi", "+91 93XXX XX874", 1_500_000, "walk_in", 55, "call_back", "hot", now + left * 0.6, calls=[
        (20, "call_back", "Wants 15 lakh for clinic equipment. Salary slips ready, asked for a call this evening.")])

    # 4 hot leads with no follow-up set
    add("Vikram Rathod", "+91 98XXX XX540", 2_500_000, "referral", 70, "interested", "hot", calls=[
        (28, "answered", "Needs 25 lakh for a machinery purchase this month. Asked which documents to send.")])
    add("Priya Menon", "+91 91XXX XX766", 600_000, "website", 90, "interested", "hot", calls=[
        (66, "no_answer", "Did not pick up."),
        (30, "answered", "Wants 6 lakh for a wedding in the family. Happy with the rate, ready to apply.")])
    add("Harpreet Gill", "+91 97XXX XX035", 1_800_000, "partner_dsa", 44, "interested", "hot", calls=[
        (19, "answered", "Expanding transport business. Has 2 years of ITR ready and wants to move fast.")])
    add("Ananya Bose", "+91 99XXX XX189", 300_000, "facebook_ad", 36, "interested", "hot", calls=[
        (6, "answered", "Needs 3 lakh for course fees. Asked how soon the money can be paid out.")])

    # 8 new leads, never contacted
    add("Suresh Patil", "+91 98XXX XX902", 500_000, "website", 52)
    add("Meera Joshi", "+91 94XXX XX476", 150_000, "facebook_ad", 40)
    add("Aditya Rao", "+91 90XXX XX318", 1_000_000, "referral", 31)
    add("Lakshmi Reddy", "+91 95XXX XX654", 75_000, "walk_in", 25)
    add("Nikhil Bansal", "+91 98XXX XX247", 2_000_000, "partner_dsa", 18)
    add("Pooja Chauhan", "+91 93XXX XX581", 250_000, "website", 9)
    add("Joseph Fernandes", "+91 97XXX XX830", 900_000, "referral", 4)
    add("Ritu Agarwal", "+91 99XXX XX165", 400_000, "facebook_ad", 1)

    # 5 warm leads
    add("Manoj Tiwari", "+91 98XXX XX711", 700_000, "website", 120, "interested", "warm", calls=[
        (75, "answered", "Interested but wants to compare rates with another lender first.")])
    add("Divya Krishnan", "+91 96XXX XX429", 550_000, "referral", 110, "interested", "warm", calls=[
        (90, "no_answer", "No answer."),
        (52, "answered", "Planning home repairs in a few months. Asked for EMI options.")])
    add("Sameer Khan", "+91 91XXX XX058", 1_100_000, "partner_dsa", 100, "contacted", "warm", calls=[
        (48, "answered", "Asked about processing fees. Will discuss with his business partner.")])
    add("Neha Saxena", "+91 95XXX XX337", 325_000, "facebook_ad", 85, "interested", "warm", calls=[
        (33, "answered", "Wants to know if the loan can be repaid early. Not in a hurry.")])
    add("Ganesh Pillai", "+91 94XXX XX692", 1_600_000, "walk_in", 130, "contacted", "warm", calls=[
        (101, "no_answer", "Rang out."), (77, "no_answer", "Line busy."),
        (45, "answered", "Considering a loan for a second shop. Still finalising the location.")])

    # 4 unanswered leads, 1 to 3 attempts. The last one was tried under 2 hours ago.
    add("Tanvi Shah", "+91 98XXX XX384", 280_000, "website", 34, "contacted", calls=[
        (5, "no_answer", "No answer.")])
    add("Rajesh Yadav", "+91 90XXX XX927", 650_000, "facebook_ad", 75, "contacted", calls=[
        (51, "no_answer", "Rang out."), (27, "no_answer", "Switched off.")])
    add("Bhavna Solanki", "+91 93XXX XX140", 1_300_000, "partner_dsa", 125, "contacted", calls=[
        (99, "no_answer", "No answer."), (74, "no_answer", "Line busy."), (49, "no_answer", "Rang out again.")])
    add("Karthik Subramanian", "+91 99XXX XX563", 480_000, "referral", 28, "contacted", calls=[
        (1, "no_answer", "No answer.")])

    # 3 cold leads
    add("Deepak Malhotra", "+91 97XXX XX208", 100_000, "facebook_ad", 160, "contacted", "cold", calls=[
        (122, "answered", "Was only checking rates. No plan to borrow right now.")])
    add("Shalini Dutta", "+91 96XXX XX875", 50_000, "website", 145, "contacted", "cold", calls=[
        (118, "no_answer", "No answer."),
        (94, "answered", "Says the interest rate is too high for her. May think about it next year.")])
    add("Yusuf Ansari", "+91 91XXX XX499", 850_000, "walk_in", 140, "contacted", "cold", calls=[
        (97, "answered", "Already has an offer from his bank. Sounded unlikely to switch.")])

    # Never to be called: 1 not interested, 1 opted out
    add("Gaurav Sinha", "+91 98XXX XX016", 375_000, "partner_dsa", 115, "not_interested", calls=[
        (71, "not_interested", "Took a loan elsewhere. Not interested.")])
    add("Leela Thomas", "+91 95XXX XX753", 950_000, "website", 105, "contacted", opted_out=True, calls=[
        (53, "answered", "Asked us to stop calling and remove her number.")])
    return leads


def main() -> None:
    with Session(get_engine()) as db, db.begin():  # one transaction: all or nothing
        db.execute(delete(CallLog))  # child rows first, because of the foreign key
        db.execute(delete(Lead))
        db.add_all(build_leads(datetime.now(UTC)))

    with Session(get_engine()) as db:  # read back what was really saved
        leads = db.query(Lead).all()
        print(f"Seeded {len(leads)} leads, {db.query(CallLog).count()} call logs")
        for status, count in sorted(Counter(lead.status for lead in leads).items()):
            print(f"  {status:<15}{count}")
        print(f"  opted_out flag set: {sum(lead.opted_out for lead in leads)}")


if __name__ == "__main__":
    main()
