"""Secret-leak checks: nothing sensitive in browser code, responses or Git."""
import re
import subprocess
from pathlib import Path

from tests.conftest import TEST_PIN

ROOT = Path(__file__).resolve().parents[2]
SECRET_PATTERNS = [
    re.compile(r"AIza[0-9A-Za-z_\-]{20,}"),  # Google API key
    re.compile(r"postgres(ql)?(\+psycopg)?://"),  # no DB URLs in browser code at all
    re.compile(r"(?i)(APP_PIN|SESSION_SECRET|GEMINI_API_KEY)\s*[=:]\s*['\"]?[A-Za-z0-9]{4,}"),
]


def test_static_files_have_no_secrets():
    for f in (ROOT / "static").rglob("*"):
        if f.is_dir():
            continue
        text = f.read_text(encoding="latin-1")  # reads any byte, so images are scanned too
        for pat in SECRET_PATTERNS:
            assert not pat.search(text), f"Possible secret in {f.name}"
        # The one allowed mention is the label shown while the server asks.
        assert "GEMINI" not in text.upper().replace("ASKING GEMINI", ""), f"{f.name} references Gemini; AI calls must go through the server"


def test_responses_do_not_leak_secrets(authed):
    for path in ("/", "/login", "/api/me", "/api/health", "/static/app.js"):
        body = authed.get(path).text
        assert "test-gemini-key-do-not-leak" not in body, f"Gemini key leaked in {path}"
        assert TEST_PIN not in body, f"PIN leaked in {path}"
        assert "test-secret-" not in body, f"Session secret leaked in {path}"


def test_env_is_gitignored():
    ignore = (ROOT / ".gitignore").read_text()
    assert ".env" in ignore.splitlines()


def test_no_env_file_tracked_in_git():
    try:
        out = subprocess.run(["git", "ls-files"], cwd=ROOT, capture_output=True, text=True, check=True).stdout
    except (FileNotFoundError, subprocess.CalledProcessError):
        return  # not a git repo yet
    tracked = out.splitlines()
    assert ".env" not in tracked
    assert not any(t.endswith(".env") for t in tracked)
