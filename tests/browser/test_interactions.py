"""Checks in a real browser, against a local server and a throwaway SQLite file.

Playwright is not one of the project's dependencies, so these are skipped without it. To run them:
    pip install playwright && playwright install chromium
"""
import json
import socket
import threading
import time
import uuid
from datetime import UTC, datetime

import pytest
import uvicorn
from sqlalchemy import create_engine, func, select
from sqlalchemy.orm import Session

from app.db import get_db
from app.main import app
from app.models import Base, CallLog
from scripts.seed import build_leads
from tests.conftest import TEST_PIN

sync_api = pytest.importorskip("playwright.sync_api")

# Adds up layout shifts. Runs before the page's own scripts.
COUNT_SHIFTS = """window.shift = 0; new PerformanceObserver((list) => {
  for (const entry of list.getEntries()) if (!entry.hadRecentInput) window.shift += entry.value;
}).observe({ type: "layout-shift", buffered: true });"""
NAME = "document.querySelector('#lead-name').textContent"


@pytest.fixture(scope="module")
def browser():
    with sync_api.sync_playwright() as playwright:
        chromium = playwright.chromium.launch()
        yield chromium
        chromium.close()


@pytest.fixture
def site(tmp_path):
    """The running app and its database."""
    engine = create_engine(f"sqlite:///{tmp_path / 'test.db'}")
    Base.metadata.create_all(engine)
    with Session(engine) as session:
        session.add_all(build_leads(datetime.now(UTC)))
        session.commit()

    def override_get_db():
        with Session(engine) as session:
            yield session

    app.dependency_overrides[get_db] = override_get_db
    listener = socket.create_server(("127.0.0.1", 0))  # port 0 picks a free one
    server = uvicorn.Server(uvicorn.Config(app, log_level="error"))
    thread = threading.Thread(target=server.run, kwargs={"sockets": [listener]})
    thread.start()
    while not server.started:
        time.sleep(0.02)
    yield f"http://127.0.0.1:{listener.getsockname()[1]}", engine
    server.should_exit = True
    thread.join()
    app.dependency_overrides.clear()
    engine.dispose()


@pytest.fixture
def open_page(browser, site):
    """Opens the app, logged in. Fails the test if the browser reported any error, CSP included."""
    contexts, errors = [], []

    def _open(path="/", ready="#history li", **options):
        context = browser.new_context(**{"viewport": {"width": 1366, "height": 768}, **options})
        contexts.append(context)
        context.request.post(f"{site[0]}/api/login", data={"pin": TEST_PIN})
        page = context.new_page()
        page.set_default_timeout(5000)
        page.on("console", lambda message: errors.append(message.text) if message.type == "error" else None)
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.add_init_script(COUNT_SHIFTS)
        page.goto(site[0] + path)
        page.wait_for_selector(ready)
        return page

    yield _open
    for context in contexts:
        context.close()
    assert errors == []


@pytest.fixture
def count_calls(site):
    def _count(outcome):
        with Session(site[1]) as session:
            return session.scalar(select(func.count()).select_from(CallLog).where(CallLog.outcome == outcome))

    return _count


def wait_for_next_lead(page, name):
    page.wait_for_function(f"(name) => {NAME} !== name", arg=name)


def hold_mouse(page, selector, ms):
    page.hover(selector)
    page.mouse.down()
    page.wait_for_timeout(ms)
    page.mouse.up()


# ---------- hold to confirm ----------

def test_not_interested_is_not_saved_without_a_full_hold(open_page, count_calls):
    page = open_page()
    before = count_calls("not_interested")
    page.keyboard.press("4")
    for button in ("#save-call", "#save-next"):
        assert page.inner_text(button) == "Hold to save as not interested"
        page.click(button)
        hold_mouse(page, button, 300)
        page.focus(button)
        page.keyboard.press("Enter")
        page.keyboard.press("Space")
    page.keyboard.press("Control+Enter")
    assert page.locator(".toast").last.inner_text() == "Hold the button to confirm Not interested"
    page.wait_for_timeout(800)  # longer than a hold, so a timer that was not stopped would show
    assert count_calls("not_interested") == before
    assert page.is_visible("#log-form")


@pytest.mark.parametrize("key", [None, "Enter", "Space"])
def test_not_interested_is_saved_once_by_a_full_hold(open_page, count_calls, key):
    page = open_page()
    before = count_calls("not_interested")
    name = page.inner_text("#lead-name")
    page.keyboard.press("4")
    if key:
        page.focus("#save-next")
        page.keyboard.down(key)
        page.wait_for_timeout(800)
        page.keyboard.up(key)
    else:
        hold_mouse(page, "#save-next", 800)
    wait_for_next_lead(page, name)
    assert count_calls("not_interested") == before + 1
    assert page.inner_text("#save-next") == "Save & next"


def test_letting_go_after_a_hold_does_not_save_the_next_lead(open_page, count_calls):
    page = open_page()
    first, second = page.evaluate("queueItems.slice(0, 2).map((item) => [item.id, item.name])")
    draft = {"outcome": "answered", "notes": "Not finished", "follow_up_at": "", "client_request_id": str(uuid.uuid4())}
    page.evaluate("([id, draft]) => localStorage.setItem(`draft:${id}`, draft)", [second[0], json.dumps(draft)])
    before = count_calls("answered")
    page.keyboard.press("4")
    page.hover("#save-next")
    page.mouse.down()
    wait_for_next_lead(page, first[1])  # the mouse is still down when the next lead opens
    page.mouse.up()
    page.wait_for_timeout(300)
    assert page.inner_text("#lead-name") == second[1]
    assert count_calls("answered") == before
    page.click("#save-next")  # a new press counts again
    wait_for_next_lead(page, second[1])
    assert count_calls("answered") == before + 1


def test_other_outcomes_are_saved_by_a_normal_click(open_page, count_calls):
    page = open_page()
    before = count_calls("no_answer")
    name = page.inner_text("#lead-name")
    page.keyboard.press("4")
    page.keyboard.press("Tab")  # leaves the notes, where a number would be typed
    page.keyboard.press("2")
    assert page.inner_text("#save-next") == "Save & next"
    page.click("#save-next")
    wait_for_next_lead(page, name)
    assert count_calls("no_answer") == before + 1


# ---------- search ----------

def test_slash_focuses_search(open_page):
    page = open_page()
    page.keyboard.press("/")
    assert page.evaluate("document.activeElement.id") == "search"
    assert page.input_value("#search") == ""
    page.focus("#notes")
    page.keyboard.press("/")
    assert page.input_value("#notes") == "/"
    assert page.evaluate("document.activeElement.id") == "notes"


def test_phone_search_opens_from_an_icon(open_page):
    page = open_page(ready=".queue-item", viewport={"width": 390, "height": 844})
    assert not page.is_visible("#search")
    icon = page.locator("#search-open").bounding_box()
    assert (icon["width"], icon["height"]) == (44, 44)
    page.click("#search-open")
    page.wait_for_function("() => document.querySelector('#search').offsetWidth === 366")  # 390 less the margins
    page.keyboard.type("ra")
    page.evaluate("document.activeElement.blur()")
    page.wait_for_timeout(250)
    assert page.is_visible("#search")  # it holds a search, so it stays
    page.fill("#search", "")
    page.evaluate("document.activeElement.blur()")
    page.wait_for_selector("#search", state="hidden")


# ---------- motion ----------

def test_highlight_slides_to_the_chosen_outcome(open_page):
    page = open_page()
    gap = """() => {
      const chosen = document.querySelector(".outcomes input:checked").parentElement.getBoundingClientRect();
      const glider = document.querySelector(".outcomes .glider").getBoundingClientRect();
      return Math.abs(chosen.left - glider.left) + Math.abs(chosen.width - glider.width);
    }"""
    for key in "1234":
        page.keyboard.press(key)
        if key != "1":
            assert page.evaluate(gap) > 20  # still on its way
        page.wait_for_timeout(300)
        assert page.evaluate(gap) < 2
        page.evaluate("document.activeElement.blur()")


@pytest.mark.parametrize(("width", "height"), [(1440, 900), (1366, 768), (390, 844)])
def test_loading_does_not_move_the_page(open_page, width, height):
    first = ".queue-item" if width < 900 else "#history li"  # a phone starts on the queue
    for path, ready in (("/", first), ("/#lead-5", "#history li"), ("/#leads", "#leads-body tr")):
        page = open_page(path, ready, viewport={"width": width, "height": height})
        page.wait_for_timeout(500)
        assert page.evaluate("window.shift") == 0, path
        assert page.locator(".skeleton-layer:visible").count() == 0, path


def test_saving_works_while_the_ai_is_asked(open_page):
    page = open_page()
    name = page.inner_text("#lead-name")
    page.keyboard.press("1")
    page.click("#save-call")
    page.wait_for_selector("#review-form")
    page.route("**/ai-suggest", lambda route: None)  # never answers
    width = page.locator("#get-ai").bounding_box()["width"]
    page.click("#get-ai")
    assert page.inner_text("#get-ai") == "Asking Gemini…"
    assert page.locator("#get-ai").bounding_box()["width"] == width
    page.fill("#final-summary", "Typed by hand")
    page.click("#save-next")
    wait_for_next_lead(page, name)


def test_reduced_motion_turns_off_every_transition(open_page):
    page = open_page(reduced_motion="reduce")
    moving = """() => [...document.querySelectorAll("*")].flatMap((node) => [null, "::before", "::after", "::backdrop"]
      .map((part) => getComputedStyle(node, part))
      .filter((style) => style.animationName !== "none" || style.transitionDuration !== "0s")
      .map(() => node.outerHTML.slice(0, 80)))"""
    running = "document.getAnimations().length"
    assert page.evaluate(moving) == []
    page.keyboard.press("?")
    assert page.evaluate(running) == 0
    page.keyboard.press("?")
    assert not page.is_visible("#help")  # gone at once, not fading
    page.keyboard.press("/")
    page.locator(".outcomes label").nth(0).click()
    page.fill("#notes", "She wants 3 lakh for a shop and asked for a call tomorrow")
    assert page.evaluate(running) == 0
    page.click("#save-call")
    page.wait_for_selector("#review-form")
    page.click("#get-ai")
    page.wait_for_selector("#ai-badge")
    assert page.evaluate(running) == 0
    assert page.evaluate(moving) == []
