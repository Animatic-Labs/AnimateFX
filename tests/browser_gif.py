"""Compare offline browser GIF import and export with Pillow."""
import base64
import random
from io import BytesIO
from pathlib import Path

from PIL import Image, ImageDraw
from playwright.sync_api import sync_playwright


ROOT = Path(__file__).resolve().parents[1]


def animation():
    frames = []
    for i in range(4):
        frame = Image.new("RGBA", (36, 24))
        draw = ImageDraw.Draw(frame)
        draw.rectangle((4*i, 1, 4*i+8, 12), fill="red")
        draw.rectangle((6, 14, 14, 20), fill="blue")
        frames.append(frame)
    output = BytesIO()
    frames[0].save(
        output, "GIF", save_all=True, append_images=frames[1:],
        duration=[100, 200, 100, 300], disposal=[1, 1, 3, 2], loop=0,
    )
    return output.getvalue()


def round_trip(page, data):
    text = page.evaluate("""async input => {
        const gif = Uint8Array.from(atob(input), c => c.charCodeAt(0));
        const file = new File([gif], "Test.GIF");
        await editor.importFile(file, {discardChanges:true});
        const output = await editor.exportFile({format:"gif"});
        const reader = new FileReader();
        return new Promise(resolve => {
            reader.onload = () => resolve(reader.result.split(",")[1]);
            reader.readAsDataURL(output);
        });
    }""", base64.b64encode(data).decode())
    return Image.open(BytesIO(base64.b64decode(text)), formats=["GIF"])


def check(page):
    page.goto((ROOT / "web/index.html").as_uri())
    page.wait_for_function("editor.ready")
    data = animation()
    with Image.open(BytesIO(data)) as src, round_trip(page, data) as out:
        assert out.n_frames == 7
        assert page.evaluate("editor.fps") == 10
        for i, original in enumerate([0, 1, 1, 2, 3, 3, 3]):
            src.seek(original)
            out.seek(i)
            expected = Image.new("RGB", src.size, "white")
            rgba = src.convert("RGBA")
            expected.paste(rgba, mask=rgba)
            assert out.info["duration"] == 100
            assert expected.tobytes() == out.convert("RGB").tobytes()
    # No replacement on failure, even with a valid signature.
    page.evaluate("""async () => {
        try {
            await editor.importFile(new File(["GIF89a"],"bad.gif"));
            throw Error("accepted truncated GIF");
        } catch (error) {
            if (error.code !== "INVALID_FILE") throw error;
        }
    }""")
    assert page.evaluate("editor.frameCount") == 7
    # Exercise code-width changes, dictionary resets and interlacing.
    noise = Image.frombytes("L", (256, 256), random.Random(7).randbytes(65536))
    buf = BytesIO()
    noise.save(buf, "GIF", interlace=True)
    with round_trip(page, buf.getvalue()) as out:
        assert noise.tobytes() == out.convert("L").tobytes()


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel="chrome")
        try:
            check(browser.new_page(offline=True))
            print("OK GIF")
        finally:
            browser.close()
