"""Smoke tests: does the app start and do the main paths respond?

Run after every change: pytest tests/smoke -q
Add one smoke test per new endpoint (leads list, log call, AI suggest, queue).
"""
from tests.conftest import TEST_PIN


def test_health(client):
    r = client.get("/api/health")
    assert r.status_code == 200
    assert r.json() == {"ok": True}


def test_login_page_loads(client):
    r = client.get("/login")
    assert r.status_code == 200
    assert "PIN" in r.text


def test_root_redirects_to_login_without_session(client):
    r = client.get("/")
    assert r.status_code == 303
    assert r.headers["location"] == "/login"


def test_login_then_index_loads(client):
    assert client.post("/api/login", json={"pin": TEST_PIN}).status_code == 200
    r = client.get("/")
    assert r.status_code == 200
    assert "Smart Call List" in r.text


def test_me_with_session(authed):
    r = authed.get("/api/me")
    assert r.status_code == 200
    assert r.json() == {"authenticated": True}


def test_logout_ends_session(authed):
    assert authed.post("/api/logout").status_code == 200
    authed.cookies.clear()
    assert authed.get("/api/me").status_code == 401


def test_static_assets_served(client):
    for name in ("style.css", "login.js", "app.js"):
        assert client.get(f"/static/{name}").status_code == 200
