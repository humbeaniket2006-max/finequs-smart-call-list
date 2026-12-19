"""Security tests for auth, sessions and headers.

These run against the in-process app. For the deployed app, see docs/SECURITY_TEST_PLAN.md.
"""
import pytest
from fastapi import APIRouter
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient

from app.auth import MAX_FAILED_GLOBAL
from app.config import get_settings
from app.main import app, create_app
from tests.conftest import TEST_PIN

# Logout only clears the caller's own cookie, so it is safe without a session.
PUBLIC_API_ROUTES = {"/api/login", "/api/logout", "/api/health"}


def find_api_routes(routes, prefix=""):
    """Return (full path, route) for every /api route, including nested routers.

    This FastAPI version keeps an included router as one wrapper object in
    app.routes, so its routes are only found by walking into original_router.
    """
    found = []
    for route in routes:
        if hasattr(route, "original_router"):
            nested_prefix = prefix + route.include_context.prefix
            found += find_api_routes(route.original_router.routes, nested_prefix)
        elif isinstance(route, APIRoute) and (prefix + route.path).startswith("/api/"):
            found.append((prefix + route.path, route))
    return found


def find_unprotected(client, routes):
    """Call every non-public /api route without a session; list those that do not return 401."""
    bad = []
    for full_path, route in find_api_routes(routes):
        if full_path in PUBLIC_API_ROUTES:
            continue
        path = full_path
        for param in route.param_convertors:
            path = path.replace("{" + param + "}", "1")
        for method in route.methods - {"HEAD", "OPTIONS"}:
            status = client.request(method, path).status_code
            if status != 401:
                bad.append(f"{method} {full_path} returned {status}")
    return bad


def test_every_api_route_requires_session(client):
    """Auto-covers every /api route added later. A new route that forgets
    require_session will fail here."""
    paths = {path for path, _ in find_api_routes(app.routes)}
    assert "/api/me" in paths
    assert "/api/login" in paths, "Scan did not look inside included routers"
    assert {"/api/leads", "/api/leads/{lead_id}"} <= paths
    assert find_unprotected(client, app.routes) == []


def test_route_scan_catches_unprotected_router():
    """Proves the scan works: a throwaway app with an unprotected nested router must be flagged."""
    demo = APIRouter(prefix="/demo")

    @demo.get("")
    def unprotected():
        return []

    parent = APIRouter()
    parent.include_router(demo)
    test_app = create_app()
    test_app.include_router(parent, prefix="/api")

    bad = find_unprotected(TestClient(test_app), test_app.routes)
    assert bad == ["GET /api/demo returned 200"]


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


def test_rate_limit_ignores_spoofed_forwarded_for(client):
    """Changing the client-controlled left part must not reset the per-IP limit."""
    codes = [
        client.post(
            "/api/login", json={"pin": "0000"}, headers={"X-Forwarded-For": f"10.0.0.{i}, 203.0.113.9"}
        ).status_code
        for i in range(6)
    ]
    assert codes == [401] * 5 + [429]


def test_global_login_cap_across_ips(client):
    for i in range(MAX_FAILED_GLOBAL):
        r = client.post("/api/login", json={"pin": "0000"}, headers={"X-Forwarded-For": f"10.0.0.{i}"})
        assert r.status_code == 401
    r = client.post("/api/login", json={"pin": TEST_PIN}, headers={"X-Forwarded-For": "10.0.1.1"})
    assert r.status_code == 429


def test_session_cookie_flags(client):
    r = client.post("/api/login", json={"pin": TEST_PIN})
    cookie = r.headers["set-cookie"].lower()
    assert "httponly" in cookie
    assert "samesite=lax" in cookie
    assert "path=/" in cookie


def test_session_cookie_secure_in_production():
    prod_app = create_app()
    prod = get_settings().model_copy(update={"APP_ENV": "production"})
    prod_app.dependency_overrides[get_settings] = lambda: prod
    r = TestClient(prod_app).post("/api/login", json={"pin": TEST_PIN})
    assert r.status_code == 200
    assert "; secure" in r.headers["set-cookie"].lower()


def test_tampered_cookie_rejected(client):
    client.post("/api/login", json={"pin": TEST_PIN})
    token = client.cookies.get("fq_session")
    # Clear first: set() alone adds a second cookie and the valid one is still sent.
    client.cookies.clear()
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
    for path in (
        "/static/..%2Fapp%2Fconfig.py",
        "/static/..%2F.env",
        "/static/%2e%2e%2f.env.example",
        "/static/fonts/..%2F..%2F.env.example",
        "/static/fonts/%2e%2e",
    ):
        r = client.get(path)
        assert r.status_code in (303, 404)
        assert "APP_PIN" not in r.text


def assert_security_headers(r):
    assert r.headers["x-content-type-options"] == "nosniff"
    assert r.headers["x-frame-options"] == "DENY"
    assert "default-src 'self'" in r.headers["content-security-policy"]


@pytest.mark.parametrize("name", ["%00", "app.js%00.txt", "app.js%0A", "a" * 300])
def test_bad_static_names_return_404(client, name):
    r = client.get(f"/static/{name}")
    assert r.status_code == 404
    assert_security_headers(r)


@pytest.mark.parametrize(
    "body",
    [b'{"pin": NaN}', b'{"pin": "\\ud800"}', b'{"pin": "' + b"7" * 5_000_000 + b'"}'],
    ids=["nan", "lone-surrogate", "5mb"],
)
def test_malformed_pin_gets_small_generic_422(client, body):
    r = client.post("/api/login", content=body, headers={"Content-Type": "application/json"})
    assert r.status_code == 422
    assert r.json() == {"detail": "Invalid request"}  # exact match: the input is never echoed
    assert_security_headers(r)


def test_unhandled_error_is_generic_with_headers():
    broken_app = create_app()

    @broken_app.get("/boom")
    def boom():
        raise RuntimeError("internal detail")

    r = TestClient(broken_app).get("/boom")
    assert r.status_code == 500
    assert r.json() == {"detail": "Internal server error"}
    assert_security_headers(r)
