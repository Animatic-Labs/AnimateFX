"""Exercise offline WebM export/import in both working components."""
import base64
import os
import tempfile
from pathlib import Path

from playwright.sync_api import sync_playwright


ROOT = Path(__file__).resolve().parents[1]


def check(browser):
    page = browser.new_page(offline=True, accept_downloads=True)
    page.goto((ROOT / "web/index.html").as_uri())
    page.wait_for_function("editor.ready")
    assert page.locator("#video-export").count() == 0
    assert not page.locator("#advanced-tools").is_visible()
    page.evaluate("""async () => {
        const canvas = document.createElement("canvas");
        canvas.width = 32; canvas.height = 24;
        const ctx = canvas.getContext("2d");
        const frames = [];
        for (const color of ["red", "blue"]) {
            ctx.fillStyle = color; ctx.fillRect(0,0,32,24);
            frames.push(await new Promise(r=>canvas.toBlob(r,"image/png")));
        }
        const source = {width:32,height:24,fps:10,frameCount:2,
            metadata:{title:"WebM test"}, async getFrame(i) {
                return {image:frames[i],background:"#ffffff"};
            }};
        await editor.loadProject(source,{discardChanges:true});
        const file = await editor.exportFile({format:"webm"});
        if(file.type !== "video/webm") throw Error("type");
        const input = new File([file],"x.WEBM");
        const result = await PpaaaaaFormat.importFile(input);
        if(result.metadata.fps !== 10 || result.frames.length !== 2)
            throw Error(JSON.stringify(result.metadata));
        for (let i=0;i<2;i++) {
            const bmp = await createImageBitmap(result.frames[i]);
            ctx.drawImage(bmp,0,0); bmp.close();
            const p = ctx.getImageData(1,1,1,1).data;
            if(p[i*2]<220 || p[2-i*2]>35) throw Error("frame " + i + ": " + p);
        }
        await editor.importFile(input,{discardChanges:true});
        if(editor.frameCount!==2) throw Error("editor import");
        try {
            await editor.importFile(new File(["broken"],"bad.webm"));
            throw Error("accepted broken WebM");
        } catch(e) { if(e.code!=="INVALID_FILE") throw e; }
        if(editor.frameCount!==2) throw Error("atomic import");
        try {
            await PpaaaaaFormat.importFile(input,undefined,undefined,
                {maxFrames:1});
            throw Error("accepted over limit");
        } catch(e) { if(!e.message.includes("лимит")) throw e; }
        const abort = new AbortController(); abort.abort();
        try {
            await PpaaaaaFormat.importFile(input,undefined,undefined,
                {signal:abort.signal});
            throw Error("accepted aborted import");
        } catch(e) { if(e.name!=="AbortError") throw e; }
        const encoder = window.VideoEncoder;
        try {
            window.VideoEncoder = undefined;
            const fallback = await editor.exportFile({format:"webm"});
            const imported = await PpaaaaaFormat.importFile(
                new File([fallback],"recorded.webm"));
            if (!imported.frames.length) throw Error("fallback frames");
        } finally { window.VideoEncoder = encoder; }
    }""")
    page.locator("#save-btn").click()
    page.locator("#modal-title").fill("WebM test")
    page.locator("#file-extension").select_option(".webm")
    with page.expect_download() as download:
        page.locator("#export-file").click()
    assert download.value.suggested_filename == "WebM test.webm"
    with tempfile.TemporaryDirectory() as work:
        target = Path(work) / "test.webm"
        download.value.save_as(target)
        player = browser.new_page(offline=True, reduced_motion="reduce")
        player.goto((ROOT.parent / "Panetix/web/index.html").as_uri())
        player.locator("input[type=file]").set_input_files(target)
        player.wait_for_function("player.frameCount === 2")
        assert player.evaluate("player.fps") == 10
        player.close()
    audio_video = page.evaluate("""async () => {
        const canvas = document.createElement("canvas");
        canvas.width = 32; canvas.height = 24;
        const image = await new Promise(r=>canvas.toBlob(r,"image/png"));
        const samples = 8820;
        const wav = new ArrayBuffer(44 + samples*2);
        const data = new DataView(wav);
        const str = (at,s)=>[...s].forEach(
            (c,i)=>data.setUint8(at+i,c.charCodeAt(0)));
        str(0,"RIFF"); data.setUint32(4,wav.byteLength-8,true);
        str(8,"WAVEfmt "); data.setUint32(16,16,true);
        data.setUint16(20,1,true); data.setUint16(22,1,true);
        data.setUint32(24,44100,true); data.setUint32(28,88200,true);
        data.setUint16(32,2,true); data.setUint16(34,16,true);
        str(36,"data"); data.setUint32(40,samples*2,true);
        const sound = {mode:"loop",files:[new Blob([wav])],clips:[{
            file:0,track:0,at:0,start:0,length:.2,volume:1,muted:false,
            fadeIn:0,fadeOut:0}]};
        await editor.loadProject({width:32,height:24,fps:10,frameCount:2,
            metadata:{title:"Sound"},async getFrame(){
                return {image,background:"#ffffff"};
            },async getSound(){return sound;}},{discardChanges:true});
        const blob = await editor.exportFile({format:"webm"});
        const input = new File([blob],"sound.webm");
        const imported = await PpaaaaaFormat.importFile(input);
        if(imported.metadata.sound?.files[0].type !== "audio/wav")
            throw Error("sound missing");
        await editor.importFile(input,{discardChanges:true});
        const project = await editor.exportFile();
        const archive = await PpaaaaaFormat.importFile(project);
        if(!archive.metadata.sound) throw Error("sound missing from project");
        return await new Promise(resolve=>{
            const reader = new FileReader();
            reader.onload = ()=>resolve(reader.result.split(",")[1]);
            reader.readAsDataURL(blob);
        });
    }""")
    player = browser.new_page(offline=True, reduced_motion="reduce")
    player.goto((ROOT.parent / "Panetix/web/index.html").as_uri())
    player.locator("input[type=file]").set_input_files({
        "name": "sound.webm",
        "mimeType": "video/webm",
        "buffer": base64.b64decode(audio_video),
    })
    player.locator("#sound-controls").wait_for(state="visible")
    assert player.evaluate("player.frameCount") == 2
    player.close()
    page.close()


if __name__ == "__main__":
    with sync_playwright() as pw:
        browser = pw.chromium.launch(
            channel=os.environ.get("TEST_BROWSER", "chrome")
        )
        try:
            check(browser)
            print("OK WebM")
        finally:
            browser.close()
