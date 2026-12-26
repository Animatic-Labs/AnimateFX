"""Exercise progressive startup offline with deterministic sources."""
import os
from pathlib import Path

from playwright.sync_api import sync_playwright


ROOT = Path(__file__).resolve().parents[1]


def check(browser):
    page = browser.new_page(offline=True)
    errors = []
    page.on("pageerror", lambda exc: errors.append(str(exc)))
    page.goto((ROOT / "web/index.html").as_uri())
    page.wait_for_function("editor.ready")
    scripts = ("browser_progressive.js", "browser_cache.js",
               "browser_timeline.js")
    for name in scripts:
        script = ROOT / "tests" / name
        result = page.evaluate(script.read_text(encoding="utf-8"))
        if result:
            print(name, result)
    assert not errors, errors
    page.close()


if __name__ == "__main__":
    with sync_playwright() as pw:
        channel = os.environ.get("TEST_BROWSER", "chrome")
        if channel == "firefox":
            browser = pw.firefox.launch()
        else:
            browser = pw.chromium.launch(channel=channel)
        try:
            check(browser)
            print("OK", channel, browser.version)
        finally:
            browser.close()
