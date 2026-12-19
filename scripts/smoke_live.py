"""Smoke test a running instance (local or the owner's own deployment).

Usage:
  BASE_URL=http://127.0.0.1:8000 APP_PIN=xxxx python scripts/smoke_live.py

Only point this at your own app. It sends a handful of requests, no load.
"""
import os
import sys

import httpx

BASE = os.environ.get("BASE_URL", "http://127.0.0.1:8000").rstrip("/")
PIN = os.environ.get("APP_PIN")

results: list[tuple[str, bool, str]] = []


def check(name: str, ok: bool, detail: str = "") -> None:
    results.append((name, ok, detail))
    print(f"{'PASS' if ok else 'FAIL'}  {name}  {detail}")


def main() -> int:
    if not PIN:
        print("Set APP_PIN in the environment.")
        return 2

    # Render free tier cold starts can take ~50s.
    with httpx.Client(base_url=BASE, timeout=90, follow_redirects=False) as c:
        r = c.get("/api/health")
        check("health", r.status_code == 200, str(r.status_code))

        r = c.get("/")
        check("root redirects without session", r.status_code in (302, 303, 307), str(r.status_code))

        r = c.get("/api/me")
        check("api blocked without session", r.status_code == 401, str(r.status_code))

        r = c.post("/api/login", json={"pin": PIN})
        check("login", r.status_code == 200, str(r.status_code))
        cookie = r.headers.get("set-cookie", "").lower()
        check("cookie httponly", "httponly" in cookie)
        if BASE.startswith("https://"):
            check("cookie secure", "secure" in cookie)

        r = c.get("/api/me")
        check("api works with session", r.status_code == 200, str(r.status_code))

        r = c.get("/")
        check("index loads", r.status_code == 200 and "Smart Call List" in r.text, str(r.status_code))

        # Feature checks: these report SKIP until the endpoints exist.
        r = c.get("/api/leads")
        if r.status_code == 404:
            leads = []
            print("SKIP  leads (endpoint not built yet)")
        else:
            leads = r.json() if r.status_code == 200 else []
            check("leads >= 30", len(leads) >= 30, f"{len(leads)} leads")

        r = c.get("/api/queue")
        if r.status_code == 404:
            print("SKIP  queue (endpoint not built yet)")
        elif r.status_code == 200:
            body = r.json()
            items, excluded = body["queue"], body["excluded"]
            # Queue items have no opted_out field, so take those ids from the leads list.
            opted_out = {lead["id"] for lead in leads if lead["opted_out"]}
            bad = [i for i in items if i["status"] == "not_interested" or i["id"] in opted_out]
            check("queue excludes not_interested/opted_out", not bad, f"{len(bad)} bad")
            check("queue items have reasons", all(i.get("reason") for i in items))
            both = {i["id"] for i in items} & {i["id"] for i in excluded}
            check("no lead is both queued and excluded", not both, f"{len(both)} in both")

        c.post("/api/logout")

    failed = [n for n, ok, _ in results if not ok]
    print(f"\n{len(results) - len(failed)}/{len(results)} passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
