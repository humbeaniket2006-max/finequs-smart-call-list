"""Static checks on the page. Behaviour is checked in a real browser by tests/browser."""
import re
import struct
from pathlib import Path

import pytest

STATIC = Path(__file__).resolve().parents[2] / "static"


@pytest.mark.parametrize("path", ["/", "/login"])
def test_every_referenced_static_file_is_served(authed, path):
    files = re.findall(r'(?:src|href)="([^"]+)"', authed.get(path).text)
    assert files
    for file in files:
        assert file.startswith("/static/"), "The CSP only allows our own files"
        assert authed.get(file).status_code == 200, file


def test_favicon_is_served_without_login(client):
    r = client.get("/favicon.ico")
    assert r.status_code == 200
    assert r.headers["content-type"] == "image/svg+xml"
    assert client.get("/static/favicon.svg").text == r.text


def test_apple_touch_icon_is_a_180px_png(client):
    r = client.get("/static/apple-touch-icon.png")
    assert r.status_code == 200
    assert r.headers["content-type"] == "image/png"
    assert r.content[:8] == b"\x89PNG\r\n\x1a\n"
    assert struct.unpack(">II", r.content[16:24]) == (180, 180)  # width and height in the PNG header


def test_font_is_self_hosted(client):
    css = (STATIC / "style.css").read_text(encoding="utf-8")
    urls = re.findall(r'url\("([^"]+)"\)', css)
    assert "/static/fonts/inter-latin.woff2" in urls
    for url in urls:
        r = client.get(url)
        assert r.status_code == 200, url
        assert r.content[:4] == b"wOF2"


def test_every_icon_exists():
    """A wrong icon name would only show as an empty space."""
    names = set(re.findall(r'<symbol id="([^"]+)"', (STATIC / "icons.svg").read_text(encoding="utf-8")))
    for file in [*STATIC.glob("*.html"), *STATIC.glob("*.js")]:
        code = file.read_text(encoding="utf-8")
        used = set(re.findall(r'icons\.svg#([a-z]+)"', code)) | set(re.findall(r'\bicon\("([a-z]+)"\)', code))
        assert used <= names, file.name


def test_pages_follow_the_csp():
    """Inline scripts, styles and handlers would be blocked by the browser without any error in tests."""
    for page in STATIC.glob("*.html"):
        html = page.read_text(encoding="utf-8")
        assert not re.search(r"<style|\sstyle=|\son\w+=|<script(?![^>]*\ssrc=)", html), page.name


def test_scripts_never_build_html_from_text():
    for script in STATIC.glob("*.js"):
        code = script.read_text(encoding="utf-8")
        assert not re.search(r"innerHTML|outerHTML|insertAdjacentHTML|document\.write|\beval\(", code), script.name


def test_all_motion_can_be_turned_off():
    """CSS motion has one off switch, and animate() in app.js is the only way for a script to move things."""
    css = (STATIC / "style.css").read_text(encoding="utf-8")
    rule = css.split("@media (prefers-reduced-motion: reduce) {")[1]
    assert "*, *::before, *::after, *::backdrop { animation: none !important; transition: none !important; }" in rule
    scripts = "".join(file.read_text(encoding="utf-8") for file in STATIC.glob("*.js"))
    assert scripts.count(".animate(") == 1


def test_every_input_has_a_label():
    html = (STATIC / "index.html").read_text(encoding="utf-8")
    for tag in re.findall(r"<(?:input|select|textarea)\b[^>]*>", html):
        if 'type="radio"' not in tag:  # radios sit inside their label
            input_id = re.search(r'id="([^"]+)"', tag)[1]
            assert f'for="{input_id}"' in html, tag
