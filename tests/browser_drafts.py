"""Two editor windows sharing an isolated offline browser profile."""
import os
from pathlib import Path

from playwright.sync_api import sync_playwright


ROOT = Path(__file__).resolve().parents[1]
SCRIPT = (ROOT / "tests/browser_drafts.js").read_text(encoding="utf-8")


def check(browser):
    context = browser.new_context(offline=True)
    pages = [context.new_page(), context.new_page()]
    errors = []
    for page in pages:
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.goto((ROOT / "web/index.html").as_uri())
        page.wait_for_function("editor.ready")
        page.evaluate(SCRIPT)
    first, other = pages
    first.evaluate("draftTests.prepare()")
    other.evaluate("draftTests.openCopy()")
    first.evaluate("draftTests.update(1)")
    other.evaluate("draftTests.update(2)")
    first.evaluate("draftTests.verifyBranches()")
    other.evaluate("draftTests.oldTab()")
    first.evaluate("draftTests.verifyLegacy()")
    first.evaluate("draftTests.interruptedStroke()")
    first.evaluate("draftTests.partial()")
    first.evaluate("draftTests.failures()")
    assert not errors, errors
    context.close()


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
