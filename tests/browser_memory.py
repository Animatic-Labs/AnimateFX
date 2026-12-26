"""Compare PNG storage in standalone Chrome. No Django or network required."""
from pathlib import Path

from playwright.sync_api import sync_playwright


PAGE = Path(__file__).resolve().parents[1] / "web" / "index.html"
LOAD = """async () => {
    const canvas = document.createElement("canvas");
    canvas.width = 800;
    canvas.height = 600;
    const ctx = canvas.getContext("2d");
    const pixels = ctx.createImageData(800, 600);
    let seed = 5, size = 0;
    await editor.loadProject({
        width:800, height:600, frameCount:12, fps:10, metadata:{title:"test"},
        async getFrame() {
            for (let k = 0; k < pixels.data.length; k++) {
                if (k % 4 === 3) pixels.data[k] = 255;
                else {
                    seed = (Math.imul(seed, 1664525) + 1013904223) | 0;
                    pixels.data[k] = seed >>> 24;
                }
            }
            ctx.putImageData(pixels, 0, 0);
            const image = await new Promise(resolve => canvas.toBlob(resolve));
            size += image.size;
            return {image, background:"#ffffff"};
        }
    });
    return size;
}"""


def measure(browser):
    page = browser.new_page()
    page.context.set_offline(True)
    page.goto(PAGE.as_uri())
    page.wait_for_function("editor.ready")
    session = page.context.new_cdp_session(page)
    size = page.evaluate(LOAD)
    page.wait_for_function(
        "editor.frameCount === 12 && editor.projectComplete && "
        "editor.shadowRoot.querySelector('.frame-thumb.current') && "
        "[...editor.shadowRoot.querySelectorAll('.frame-thumb')]"
        ".every(img => img.complete && img.naturalWidth)"
    )
    page.wait_for_timeout(500)
    session.send("HeapProfiler.collectGarbage")
    print("PNG bytes", size, session.send("Runtime.getHeapUsage"))
    page.close()


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome")
        print(browser.version)
        for _ in range(3):
            measure(browser)
        browser.close()
