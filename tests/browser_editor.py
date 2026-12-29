"""Run with Python, Playwright and TEST_BROWSER, without Django."""
import os
import wave
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from io import BytesIO
from pathlib import Path
from threading import Thread

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
WEB = ROOT / "web"


class TestAssets(SimpleHTTPRequestHandler):
    def end_headers(self):
        # Repeated Shadow DOM mounts reuse the same static stylesheets.
        if self.path.endswith(".css"):
            self.send_header("Cache-Control", "private, max-age=300")
        super().end_headers()


def check_advanced_tools(page):
    toggle = page.locator("#advanced-toggle")
    tools = page.locator("#advanced-tools")
    frames = page.locator("#frames-strip")
    assert not tools.is_visible()
    assert toggle.get_attribute("aria-expanded") == "false"
    assert frames.is_visible()
    toggle.press("Enter")
    assert tools.is_visible()
    assert toggle.get_attribute("aria-expanded") == "true"
    for selector in ("#layer-tools", "#layer-list", "#modal-fps"):
        assert page.locator(selector).is_visible()
    page.locator("#modal-fps").fill("12")
    page.locator("#modal-fps").press("Tab")
    page.set_viewport_size({"width": 420, "height": 800})
    assert toggle.is_visible() and tools.is_visible()
    assert frames.is_visible()
    toggle.click()
    assert not tools.is_visible() and frames.is_visible()
    toggle.click()
    assert page.locator("#modal-fps").input_value() == "12"
    page.locator("#modal-fps").fill("10")
    page.locator("#modal-fps").press("Tab")
    toggle.click()
    assert not tools.is_visible()
    page.set_viewport_size({"width": 1280, "height": 720})


def check_layers(page):
    page.locator("#advanced-toggle").click()
    page.locator("#layer-add").click()
    page.wait_for_function(
        "editor.shadowRoot.querySelectorAll('.layer-row').length === 2"
    )
    page.wait_for_function(
        "!editor.shadowRoot.getElementById('layer-add').closest('[inert]')"
    )
    canvas = page.locator("#draw-canvas")
    canvas.scroll_into_view_if_needed()
    box = canvas.bounding_box()
    page.mouse.move(box["x"] + 50, box["y"] + 60)
    page.mouse.down()
    page.mouse.move(box["x"] + 140, box["y"] + 60, steps=4)
    page.mouse.up()
    page.locator("#duplicate-frame").click()
    assert page.evaluate("""async () => {
        const blob = await editor.exportFile({metadata:{title:"Слои"}});
        const {metadata:m} = await PpaaaaaFormat.importFile(blob);
        const [a,b] = m.layers.rows;
        return !!a[1] && a[0] === b[0] && a[1] === b[1];
    }""")
    page.locator("#eraser-tool").click()
    canvas.scroll_into_view_if_needed()
    box = canvas.bounding_box()
    page.mouse.move(box["x"] + 50, box["y"] + 60)
    page.mouse.down()
    page.mouse.move(box["x"] + 140, box["y"] + 60, steps=4)
    page.mouse.up()
    assert page.evaluate("""async () => {
        const blob = await editor.exportFile({metadata:{title:"Слои"}});
        const {metadata:m} = await PpaaaaaFormat.importFile(blob);
        const [a,b] = m.layers.rows;
        return a[0] === b[0] && a[1] !== b[1];
    }""")
    page.locator("#layer-copy").click()
    page.wait_for_function(
        "editor.shadowRoot.querySelectorAll('.layer-row').length === 3"
    )
    page.locator("#layer-undo").click()
    assert page.locator(".layer-row").count() == 2
    page.locator("#layer-redo").click()
    assert page.locator(".layer-row").count() == 3
    page.wait_for_timeout(300)
    page.locator("#layer-merge").click()
    page.wait_for_function(
        "editor.shadowRoot.querySelectorAll('.layer-row').length === 2"
    )
    page.wait_for_function(
        "!editor.shadowRoot.getElementById('layer-add').closest('[inert]')"
    )
    assert page.evaluate("""async () => {
        const blob = await editor.exportFile({metadata:{title:"Слои"}});
        const file = new File([blob],"test.ppaaaaa");
        const {metadata:m} = await PpaaaaaFormat.importFile(file);
        await editor.importFile(file,{discardChanges:true});
        return m.layers.stack.length === 2 && m.layers.rows[0][0] &&
            editor.shadowRoot.querySelectorAll(".layer-row").length === 2;
    }""")


def check_timeline(page):
    def layout():
        return page.evaluate("""() => {
            const root = editor.shadowRoot;
            const rect = s => root.querySelector(s).getBoundingClientRect();
            const right = rect(".col");
            return [rect(".editor-left").width, right.x, right.y];
        }""")

    before = layout()
    data = BytesIO()
    with wave.open(data, "wb") as stream:
        stream.setparams((1, 2, 8000, 0, "NONE", ""))
        stream.writeframes(bytes(480000))
    page.locator("#sound-file").set_input_files({
        "name": "long.wav",
        "mimeType": "audio/wav",
        "buffer": data.getvalue(),
    })
    page.locator("#lanes canvas").first.wait_for()
    assert layout() == before
    assert page.evaluate("""() => {
        const get = id => editor.shadowRoot.getElementById(id);
        const area = get("audio-scroll");
        const canvas = get("draw-canvas").getBoundingClientRect();
        const tools = editor.shadowRoot.querySelector(".toolbar");
        const rows = [get("frames-strip"), area, tools];
        return area.scrollWidth > area.clientWidth &&
            tools.offsetWidth === 700 && rows.every(el => {
                const rect = el.getBoundingClientRect();
                return Math.abs(rect.left - canvas.left) < 1 &&
                    Math.abs(rect.right - canvas.right) < 1;
            });
    }""")


def check(browser, url):
    page = browser.new_page(
        reduced_motion="reduce", viewport={"width": 1280, "height": 720},
    )
    errors, requests = [], []
    page.on("pageerror", lambda error: errors.append(str(error)))
    page.add_init_script("""{
        window.early = document.createElement("animate-fx");
        early.palette = ["#123456"];
        early.draftContext = {owner:"guest", project:"new"};
    }""")
    page.on("request", lambda request: requests.append(request.url))
    page.set_default_timeout(30000)
    page.context.set_offline(url.startswith("file:"))
    page.goto(url)
    page.wait_for_function("document.querySelector('animate-fx').ready")
    page.add_style_tag(content="button, img { display:none !important }")
    page.wait_for_function("""() => {
        const root = document.querySelector("animate-fx").shadowRoot;
        return root.styleSheets.length === 3;
    }""")
    assert page.locator("#save-btn svg").is_visible()
    check_advanced_tools(page)
    page.locator("#save-btn").click()
    assert page.locator("#saveModal").is_visible()
    page.locator("#modal-title").press("KeyF")
    assert not page.evaluate("!!document.fullscreenElement")
    page.keyboard.press("Escape")
    page.wait_for_function(
        "editor.shadowRoot.activeElement?.id === 'save-btn'"
    )
    page.locator("#save-btn").click()
    page.locator("#modal-title").fill("Test")
    page.locator("#file-extension").select_option(".gif")
    with page.expect_download() as download:
        page.locator("#export-file").click()
    assert download.value.suggested_filename == "Test.gif"
    assert page.evaluate("editor.dirty")
    canvas = page.locator("#draw-canvas")
    canvas.click()
    page.keyboard.press("f")
    page.wait_for_function("document.fullscreenElement === editor")
    assert not page.locator("#frames-strip").is_visible()
    page.locator("#advanced-toggle").click()
    assert page.locator("#advanced-tools").is_visible()
    assert page.locator("#frames-strip").is_visible()
    page.locator("#advanced-toggle").click()
    assert not page.locator("#advanced-tools").is_visible()
    assert page.locator("#frames-strip").is_visible()
    page.locator("#timeline-toggle").click()
    assert not page.locator("#frames-strip").is_visible()
    box = canvas.bounding_box()
    page.mouse.move(box["x"]+box["width"]/2, box["y"]+box["height"]/2)
    page.mouse.down()
    page.mouse.move(box["x"]+box["width"]/2+30, box["y"]+box["height"]/2)
    page.mouse.up()
    assert page.evaluate("""editor.shadowRoot.getElementById("draw-canvas")
        .getContext("2d").getImageData(1500,1000,1,1).data[3] > 0""")
    page.evaluate("document.exitFullscreen()")
    page.wait_for_function("!document.fullscreenElement")
    assert page.locator("#frames-strip").is_visible()
    assert not page.locator("#advanced-tools").is_visible()
    requests.clear()
    script = ROOT / "tests" / "browser_editor.js"
    page.evaluate(script.read_text(encoding="utf-8"))
    # Reload in the middle of a stroke. The new page must offer the old scope.
    page.evaluate("document.body.append(editor)")
    page.wait_for_function("editor.ready")
    box = canvas.bounding_box()
    page.mouse.move(box["x"]+40, box["y"]+40)
    page.mouse.down()
    page.mouse.move(box["x"]+120, box["y"]+80, steps=6)
    page.on("dialog", lambda dialog: dialog.accept())
    local_requests = requests[:]
    page.reload()
    page.mouse.up()
    page.locator("#draft-list .btn-primary").first.click()
    page.wait_for_function("editor.dirty")
    assert page.evaluate("""() => editor.shadowRoot
        .getElementById("draw-canvas").getContext("2d")
        .getImageData(0,0,3000,2000).data.some((v,i)=>i%4===3 && v)""")
    assert not errors, errors
    assert not [
        r for r in local_requests
        if r.startswith(("http:", "https:")) and not r.endswith("favicon.png")
    ], local_requests
    check_timeline(page)
    check_layers(page)
    assert not errors, errors
    page.close()
    print("OK", url)


if __name__ == "__main__":
    handler = partial(TestAssets, directory=str(WEB))
    with sync_playwright() as pw, ThreadingHTTPServer(
        ("127.0.0.1", 0), handler
    ) as server:
        Thread(target=server.serve_forever, daemon=True).start()
        channel = os.environ.get("TEST_BROWSER", "chrome")
        browser = (
            pw.firefox.launch() if channel == "firefox"
            else pw.chromium.launch(channel=channel)
        )
        print(channel, browser.version, flush=True)
        try:
            check(browser, (WEB / "index.html").as_uri())
            check(browser, f"http://127.0.0.1:{server.server_port}/index.html")
        finally:
            browser.close()
            server.shutdown()
