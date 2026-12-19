"""Security tests for auth, sessions and headers.

These run against the in-process app. For the deployed app, see docs/SECURITY_TEST_PLAN.md.
"""
from fastapi.routing import APIRoute

from app.main import app
from tests.conftest import TEST_PIN

PUBLIC_API_ROUTES = {"/api/login", "/api/health"}


def test_every_api_route_requires_session(client):
    """Auto-covers every /api route added later. A new route that forgets
    require_session will fail here."""
    checked = 0
    for route in app.routes:
        if not isinstance(route, APIRoute) or not route.path.startswith("/api/"):
            continue
        if route.path in PUBLIC_API_ROUTES:
            continue
        path = route.path
        for param in route.param_convertors:
            path = path.replace("{" + param + "}", "1")
        for method in route.methods - {"HEAD", "OPTIONS"}:
            r = client.request(method, path)
            assert r.status_code == 401, f"{method} {route.path} returned {r.status_code} without a session"
            checked += 1
    assert checked >= 1


def test_wrong_pin_rejected(client):
    r = client.post("/api/login", json={"pin": "0000"})
    assert r.status_code == 401
    assert "fq_session" not in r.cookies


def test_empty_and_oversized_pin_rejected(client):
    assert client.post("/api/login", json={"pin": ""}).status_code == 422
    assert client.post("/api/login", json={"pin": "1" * 500}).status_code == 422
    assert client.post("/api/login", json={}).status_code == 422


def test_login_rate_limited(client):
    for _ in range(5):
        assert client.post("/api/login", json={"pin": "0000"}).status_code == 401
    r = client.post("/api/login", json={"pin": TEST_PIN})
    assert r.status_code == 429, "Correct PIN must still be blocked while rate limited"


def test_session_cookie_flags(client):
    r = client.post("/api/login", json={"pin": TEST_PIN})
    cookie = r.headers["set-cookie"].lower()
    assert "httponly" in cookie
    assert "samesite=lax" in cookie
    assert "path=/" in cookie


def test_tampered_cookie_rejected(client):
    client.post("/api/login", json={"pin": TEST_PIN})
    token = client.cookies.get("fq_session")
    client.cookies.set("fq_session", token[:-3] + "abc")
    assert client.get("/api/me").status_code == 401


def test_forged_cookie_rejected(client):
    client.cookies.set("fq_session", "eyJvayI6dHJ1ZX0.fake.signature")
    assert client.get("/api/me").status_code == 401


def test_security_headers(client):
    r = client.get("/login")
    assert r.headers["x-content-type-options"] == "nosniff"
    assert r.headers["x-frame-options"] == "DENY"
    assert "frame-ancestors 'none'" in r.headers["content-security-policy"]


def test_api_responses_not_cached(authed):
    assert authed.get("/api/me").headers["cache-control"] == "no-store"


def test_openapi_docs_disabled(client):
    for path in ("/docs", "/redoc", "/openapi.json"):
        assert client.get(path).status_code == 404


def test_static_path_traversal_blocked(client):
    for path in ("/static/..%2Fapp%2Fconfig.py", "/static/..%2F.env", "/static/%2e%2e%2f.env.example"):
        r = client.get(path)
        assert r.status_code in (303, 404)
        assert "APP_PIN" not in r.text
