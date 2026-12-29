async () => {
    const assert = (ok, message) => { if (!ok) throw new Error(message); };
    const rejects = async (promise, code) => {
        try { await promise; } catch (e) {
            assert(e.name === code || e.code === code, String(e) + " expected " + code);
            return;
        }
        throw new Error("Missing " + code);
    };
    const mount = async el => {
        const ready = new Promise(resolve => el.addEventListener("afx-ready", resolve, {once:true}));
        document.body.append(el);
        await ready;
        return el;
    };
    const first = editor;
    const second = await mount(early);
    const root = first.shadowRoot;
    const btn = id => root.getElementById(id);
    assert(!document.getElementById("draw-canvas") && root.mode === "open", "shadow");
    assert(first.apiVersion === "1.11" && first.formatVersion === "1.3", "version");
    btn("pa-open").click();
    btn("pa-new").click();
    const slider = btn("pa-slider");
    slider.value = 120;
    slider.dispatchEvent(new Event("input"));
    assert(slider.style.getPropertyValue("--thumb") === "#00ff00", "hue thumb");
    btn("pa-hex").value = "#ab12cd";
    btn("pa-hex").dispatchEvent(new Event("input"));
    assert(btn("pa-old").title.includes("#ab12cd"), "new color comparison");
    btn("pa-library").click();
    const swatches = () => btn("palette").querySelectorAll(".color-btn").length;
    const count = swatches();
    assert(btn("pa-new").previousElementSibling.dataset.color === "#ab12cd", "auto add");
    btn("pa-name").value = "<b>RGB</b>";
    btn("pa-save").click();
    assert(btn("pa-list").value === "<b>RGB</b>", "palette name as text");
    btn("pa-edit").click();
    btn("pa-new").previousElementSibling.click();
    btn("pa-hex").value = "#204060";
    btn("pa-hex").dispatchEvent(new Event("input"));
    btn("pa-mode").selectedIndex = 1;
    btn("pa-mode").dispatchEvent(new Event("change"));
    const redRange = btn("pa-rgb").querySelector("input");
    assert(redRange.style.getPropertyValue("--end") === "#ff4060", "RGB gradient");
    btn("pa-add").click();
    assert(btn("pa-new").previousElementSibling.dataset.color === "#204060", "replace");
    btn("pa-new").previousElementSibling.click();
    btn("pa-remove").click();
    assert(swatches() === count-1, "remove swatch");
    btn("pa-edit").click();
    btn("pa-library").click();
    btn("pa-merge").click();
    btn("pa-merge").click();
    assert(swatches() === count, "merge unique");
    const paletteFiles = new DataTransfer();
    const addPalette = (name, filename, colors, version = 1) => {
        paletteFiles.items.add(new File([JSON.stringify({name,colors,version})],filename));
    };
    addPalette("Lake","a.bennisla",["#FF2211","#ff2211"]);
    addPalette("Old","old.json",["#123456"]);
    addPalette("Invalid","bad.bennisla",["red"]);
    addPalette("Future","future.bennisla",["#123456"],2);
    addPalette("Sky","b.bennisla",["#654321"]);
    btn("pa-files").files = paletteFiles.files;
    await btn("pa-files").onchange({target:btn("pa-files")});
    assert(btn("pa-list").length === 3 && btn("pa-list").value === "Sky", "batch import");
    btn("pa-list").value = "Lake";
    btn("pa-list").dispatchEvent(new Event("change"));
    assert(btn("pa-preview").children.length === 1, "unique file colors");
    assert(btn("pa-preview").firstChild.dataset.color === "#ff2211", "normalize hex");
    btn("pa-close").click();
    const info = document.createElement("div");
    info.slot = "information";
    first.append(info);
    await Promise.resolve();
    const panel = root.querySelector(".info-panel");
    assert(btn("draft-status").compareDocumentPosition(root.querySelector('slot[name="information"]')) &
        Node.DOCUMENT_POSITION_FOLLOWING, "draft status above host information");
    const original = getComputedStyle(panel).backgroundColor;
    first.style.setProperty("--bs-tertiary-bg", "magenta");
    assert(getComputedStyle(panel).backgroundColor === original, "isolated panel");
    first.style.setProperty("--afx-panel-background", "#123456");
    assert(getComputedStyle(panel).backgroundColor === "rgb(18, 52, 86)", "panel theme");
    assert(btn("afx-credit").textContent === "Animate FX " + first.version &&
        btn("afx-credit").offsetHeight > 0, "embedded version");
    first.style.removeProperty("--afx-panel-background");
    first.style.removeProperty("--bs-tertiary-bg");
    info.remove();
    await Promise.resolve();
    assert(!btn("afx-credit").offsetHeight, "no duplicate standalone credit");
    assert(first.defaultBackground === "#ffffff", "white by default");
    second.defaultBackground = "#000000";
    assert(second.shadowRoot.querySelector(".ink-color").dataset.color === "#ffffff", "adaptive ink");
    first.defaultBackground = "#000000";
    assert(root.querySelector(".ink-color").dataset.color === "#000000", "preserve drawn frame");
    assert(second.shadowRoot.querySelector("#palette button").dataset.color === "#123456", "early");
    second.limits = {maxFrames:2};
    second.addFrame();
    assert(second.frameCount === 2 && first.frameCount === 1, "independent");
    await rejects(Promise.resolve().then(() => second.addFrame()), "LIMIT_EXCEEDED");
    second.remove();
    await mount(second);
    second.undo();
    assert(second.frameCount === 1, "reconnect keeps history");
    btn("draw-canvas").focus();
    btn("draw-canvas").dispatchEvent(new KeyboardEvent("keydown",{code:"KeyC", bubbles:true, composed:true}));
    first.addFrame();
    btn("bg-toggle").click();
    root.querySelector('#bg-palette [data-color="#000000"]').click();
    btn("bg-apply").click();
    btn("bg-toggle").click();
    btn("bg-color").value = "#123456";
    btn("bg-apply").click();
    assert(root.querySelector('.frame-thumb.current').style.backgroundColor === "rgb(18, 52, 86)", "thumbnail background");
    btn("bg-toggle").click();
    btn("bg-color").value = "#abcdef";
    btn("bg-cancel").click();
    assert(root.querySelector('.frame-thumb.current').style.backgroundColor === "rgb(18, 52, 86)", "cancel background");
    assert(first.frameCount === 2 && first.dirty, "insert");
    first.preview();
    first.stopPreview();
    const blob = await first.exportFile({metadata:{title:"Тест"}});
    assert(first.dirty, "export cannot clear dirty");
    const archive = await PpaaaaaFormat.importFile(blob);
    assert(archive.metadata.frame_backgrounds.join() === "#ffffff,#123456", "background");
    const file = new File([blob],"test.ppaaaaa");
    await rejects(first.importFile(file), "UNSAVED_CHANGES");
    await rejects(first.importFile(new File(["broken"],"bad"),{discardChanges:true}), "INVALID_FILE");
    assert(first.frameCount === 2, "atomic failure");
    btn("draw-canvas").focus();
    btn("draw-canvas").dispatchEvent(new KeyboardEvent("keydown",{code:"KeyV", bubbles:true, composed:true}));
    const pasted = await first.exportFile({metadata:{title:"Тест"}});
    assert((await PpaaaaaFormat.importFile(pasted)).metadata.frame_backgrounds[1] === "#ffffff", "paste");
    for (const ext of PpaaaaaFormat.EXTENSIONS) {
        await first.importFile(new File([blob],"test"+ext), {discardChanges:true});
        assert(!first.dirty && first.frameCount === 2, "import " + ext);
    }
    const source = {width:3000,height:2000,fps:12,frameCount:1,metadata:{title:"Source"},
        async getFrame() { return {image:archive.frames[0],background:"#ffffff"}; }};
    const foreign = document.createElement("animate-fx");
    foreign.draftContext = {owner:"test",project:"fork"};
    let negativePlans = 0;
    foreign.transport = {
        async begin() {return {batch:"new"};},
        async part({index}) {return {part:index};},
        async finish({frames,baseRevision}) {
            assert(!baseRevision && frames.every(index => index < 0),"no source rights");
            negativePlans++;
            return {verifiedFrames:frames.length,baseRevision:"untrusted"};
        }
    };
    await mount(foreign);
    await foreign.loadProject({...source,revision:"parent",editableOriginal:false});
    await foreign.publish();
    await foreign.publish();
    await foreign.loadProject({...source,revision:"own",editableOriginal:true});
    await foreign.importFile(file);
    await foreign.publish();
    await foreign.publish();
    assert(negativePlans === 4,"import and continuation stay independent");
    foreign.remove();
    const slow = rejects(first.loadProject({...source,getFrame:()=>new Promise(()=>{})}),"AbortError");
    await first.loadProject(source);
    await slow;
    assert(first.fps === 12 && first.frameCount === 1, "source");
    first.features = {exportFile:false};
    await rejects(first.exportFile(), "FEATURE_DISABLED");
    const pub = document.createElement("animate-fx");
    pub.draftContext = {owner:"123", project:"continue:9"};
    const waitFinish = async () => {
        for (let i = 0; i < 500 && !finish; i++) await new Promise(resolve => setTimeout(resolve,10));
        assert(finish, "finish timeout");
    };
    let attempts = 0, finishes = 0, finish;
    pub.transport = {
        async begin() {return {batch:"test"};},
        async part({index}) {
            if (++attempts === 1) throw Object.assign(new Error(),{retryable:true});
            return {part:index};
        },
        async finish({frames}) {
            finishes++;
            assert(frames.every(n=>n<0), "new frames");
            return new Promise(resolve => {finish = () => resolve({verifiedFrames:frames.length});});
        }
    };
    await mount(pub);
    await pub.loadProject(source);
    pub.addFrame();
    const done = pub.publish();
    await rejects(pub.publish(),"BUSY");
    await waitFinish();
    pub.addFrame();
    finish();
    await done;
    assert(pub.dirty && finishes === 1 && attempts === 3, "two different PNGs plus one retry");
    finish = null;
    const cancelled = rejects(pub.publish(),"AbortError");
    await waitFinish();
    pub.remove();
    await cancelled;
    assert(pub.dirty && !pub.ready && finishes === 2, "cancel publish");
    const recovered = document.createElement("animate-fx");
    recovered.draftContext = pub.draftContext;
    await mount(recovered);
    const picker = recovered.shadowRoot.getElementById("draft-picker");
    for (let i=0; i<200 && !picker.open; i++) await new Promise(resolve => setTimeout(resolve,10));
    assert(picker.open && picker.querySelectorAll(".btn-primary").length === 1, "interrupted draft");
    picker.querySelector(".btn-primary").click();
    for (let i=0; i<200 && !recovered.dirty; i++) await new Promise(resolve => setTimeout(resolve,10));
    assert(recovered.dirty && recovered.frameCount === 3, "recovered interrupted publication");
    recovered.remove();
    // Observe just this instance, leaving the real PNG encoder and DOM in place.
    function observeStartup(el) {
        const canvas = el.shadowRoot.getElementById("draw-canvas");
        const strip = el.shadowRoot.getElementById("frames-strip");
        const result = {png:0, builds:0};
        const encode = canvas.toBlob.bind(canvas);
        canvas.toBlob = (...args) => { result.png++; return encode(...args); };
        const observer = new MutationObserver(records => {
            for (const record of records) {
                for (const node of record.addedNodes) {
                    if (node.querySelector?.('.frame-thumb[data-index="0"]')) result.builds++;
                }
            }
        });
        observer.observe(strip.querySelector(".frame-track"), {childList:true});
        return result;
    }
    const empty = document.createElement("animate-fx");
    empty.draftContext = {owner:"test", project:"empty"};
    empty.defaultBackground = "#000000";
    const blank = observeStartup(empty);
    await mount(empty);
    const canvas = empty.shadowRoot.getElementById("draw-canvas");
    assert(blank.png === 1 && blank.builds === 1, "one blank project");
    assert(canvas.width === 3000 && canvas.height === 2000 && empty.fps === 10, "blank size and fps");
    assert(empty.shadowRoot.querySelector(".ink-color").dataset.color === "#ffffff", "black background");
    empty.remove();

    {
        const bucket = await mount(document.createElement("animate-fx"));
        const control = id => bucket.shadowRoot.getElementById(id);
        const area = control("draw-canvas");
        const ctx = area.getContext("2d");
        ctx.lineWidth = 20;
        ctx.strokeRect(300,300,800,800);
        ctx.fillStyle = "#ff000080";
        ctx.fillRect(600,310,1,780);
        control("ink-opacity").value = 50;
        control("fill-tolerance").value = 0;
        area.dispatchEvent(new KeyboardEvent("keydown",{code:"KeyG",bubbles:true}));
        const rect = area.getBoundingClientRect();
        area.dispatchEvent(new MouseEvent("mousedown",{
            clientX:rect.left + rect.width / 6, clientY:rect.top + rect.height / 4
        }));
        const alpha = x => ctx.getImageData(x,500,1,1).data[3];
        assert(alpha(500) === 128 && alpha(600) === 192, "fill opacity and edge");
        assert(!alpha(700) && !alpha(1500), "fill respects borders");
        bucket.remove();
    }

    const failed = document.createElement("animate-fx");
    failed.draftContext = {owner:"test", project:"failed"};
    failed.project = {...source, async getFrame() { throw new Error("offline"); }};
    let uploads = 0;
    failed.transport = {async begin() { uploads++; }, async part() {}, async finish() {}};
    const failedStart = observeStartup(failed);
    const failure = new Promise(resolve => failed.addEventListener("afx-error", resolve, {once:true}));
    await mount(failed);
    await failure;
    assert(!failed.loading && !failed.dirty && failed.frameCount === 0 &&
        failed.currentFrame === -1 && failed.fps === 0, "no placeholder on failure");
    assert(failed.shadowRoot.querySelector(".editor-left").inert, "failed source stays locked");
    await rejects(failed.publish(), "INVALID_SOURCE");
    await rejects(failed.exportFile(), "INVALID_SOURCE");
    await rejects(Promise.resolve().then(() => failed.addFrame()), "INVALID_SOURCE");
    assert(!uploads && !failedStart.png && !failedStart.builds, "no empty publication");
    await failed.loadProject(source);
    assert(!failed.shadowRoot.querySelector(".editor-left").inert && failed.frameCount === 1 &&
        failedStart.png === 0 && failedStart.builds === 1, "explicit recovery");
    failed.remove();

    const edit = document.createElement("animate-fx");
    const startup = observeStartup(edit);
    let reads = 0;
    edit.draftContext = {owner:"123", project:"9/0"};
    edit.project = {...source, editableOriginal:true, getFrame(...args) {
        reads++;
        return source.getFrame(...args);
    }};
    edit.transport = {
        async begin() {return {batch:"edit"};},
        async part() {throw new Error("Unchanged frame should not upload");},
        async finish({frames}) {
            assert(frames.length === 1 && frames[0] === 0, "reuse");
            return {verifiedFrames:1};
        }
    };
    const loaded = new Promise(resolve => edit.addEventListener("afx-change", resolve, {once:true}));
    await mount(edit);
    await loaded;
    await Promise.resolve();
    assert(startup.png === 0 && startup.builds === 1 && reads === 1, "single timeline without blank PNG");
    edit.undo();
    assert(!edit.dirty && edit.fps === 12, "no blank undo state");
    edit.remove();
    await mount(edit);
    assert(reads === 1 && !startup.png && edit.frameCount === 1, "reconnect keeps original");
    await edit.publish();
    assert(!edit.dirty && !edit.publishing, "published");
    edit.remove();
    await first.loadProject({...source, frameCount:2}, {discardChanges:true});
    const ids = () => [...root.querySelectorAll(".frame-thumb")].map(el => el.dataset.frameId);
    const [left, right] = ids();
    assert(left && right && left !== right, "distinct IDs for identical images");
    btn("draw-canvas").focus();
    btn("draw-canvas").dispatchEvent(new KeyboardEvent("keydown", {
        code:"ArrowRight", shiftKey:true, bubbles:true, composed:true
    }));
    assert(first.currentFrame === 1 && ids().join() === [right,left].join(), "move active frame");
    btn("delete-frame").click();
    assert(first.frameCount === 1 && ids()[0] === right, "delete moved frame");
    first.undo();
    assert(first.currentFrame === 1 && ids().join() === [right,left].join(), "restore moved frame");
    first.undo();
    assert(first.currentFrame === 0 && ids().join() === [left,right].join(), "restore order");
    // Hold actual PNG callbacks and release them in reverse order.
    const race = document.createElement("animate-fx");
    race.draftContext = {owner:"test", project:"encode"};
    let uploaded;
    race.transport = {
        async begin() {return {batch:"race"};},
        async part({image,index}) {uploaded = image; return {part:index};},
        async finish() {return {verifiedFrames:1};}
    };
    await mount(race);
    const surface = race.shadowRoot.getElementById("draw-canvas");
    const ctx = surface.getContext("2d");
    const realEncode = surface.toBlob.bind(surface);
    const held = [];
    surface.toBlob = callback => {
        const png = new Promise(resolve => realEncode(resolve));
        held.push(async () => callback(await png));
    };
    surface.toDataURL = () => { throw Error("full-size Base64"); };
    function stroke(x) {
        const rect = surface.getBoundingClientRect();
        for (const [type, dx] of [["mousedown",0],["mousemove",0.1],["mouseup",0.1]]) {
            surface.dispatchEvent(new MouseEvent(type, {
                clientX:rect.left + rect.width * (x + dx), clientY:rect.top + rect.height/2
            }));
        }
    }
    const pixels = async blob => {
        const bitmap = await createImageBitmap(blob);
        const sample = document.createElement("canvas");
        sample.width = 3;
        const out = sample.getContext("2d");
        [750,2250,1500].forEach((x,i) => out.drawImage(bitmap,x,1000,1,1,i,0,1,1));
        bitmap.close();
        return [...out.getImageData(0,0,3,1).data].join();
    };
    race.shadowRoot.getElementById("modal-title").value = "Race";
    stroke(0.20);
    const oldExport = race.exportFile();
    stroke(0.70);
    const both = [750,2250,1500].flatMap(x => [...ctx.getImageData(x,1000,1,1).data]);
    assert(both[3] && both[7] && !both[11], "two strokes and transparency");
    const newExport = race.exportFile();
    const publishing = race.publish();
    race.undo();
    race.addFrame();
    assert(held.length === 3 && race.currentFrame === 1, "navigation during encoding");
    await held[2]();
    await held[1]();
    await publishing;
    assert(race.dirty && await pixels(uploaded) === both.join(), "publication owns its revision");
    const readPixels = async file => pixels((await PpaaaaaFormat.importFile(await file)).frames[0]);
    assert(await readPixels(newExport) === both.join(), "latest stroke and alpha");
    await held[0]();
    both.fill(0,4,8);
    assert(await readPixels(oldExport) === both.join(), "earlier snapshot");
    assert(await readPixels(race.exportFile()) === both.join(), "undo during encoding");
    assert(!ctx.getImageData(750,1000,1,1).data[3], "late result leaves new frame blank");
    surface.toBlob = callback => callback(null);
    stroke(0.20);
    await rejects(race.exportFile(), "INVALID_FILE");
    await rejects(race.publish(), "PUBLISH_FAILED");
    assert(race.dirty, "failed encode keeps dirty flag");
    race.undo();
    await race.exportFile();
    const status = race.shadowRoot.getElementById("draft-status");
    for (let i=0; i<500 && status.textContent !== "Сохранено в браузере"; i++) {
        await new Promise(resolve => setTimeout(resolve,10));
    }
    assert(status.textContent === "Сохранено в браузере", "confirmed draft after undo");
    const db = await new Promise((resolve,reject) => {
        const request = indexedDB.open("cartoon-drafts-v2", 1);
        request.onsuccess = () => resolve(request.result);
        request.onerror = reject;
    });
    const saved = await new Promise((resolve,reject) => {
        const tx = db.transaction(["projects","images","frames"]);
        const request = tx.objectStore("projects").index("scope").get("test/encode");
        request.onsuccess = () => {
            const {id, order} = request.result;
            const frame = tx.objectStore("frames").get([id,order[0]]);
            frame.onsuccess = () => {
                const image = tx.objectStore("images").get([id,frame.result.imageId]);
                image.onsuccess = () => resolve(image.result);
            };
        };
        tx.onabort = reject;
    });
    db.close();
    assert(saved instanceof Blob && await pixels(saved) === both.join(),
        "Blob draft retains the restored first stroke and transparent pixels");
    surface.toBlob = realEncode;
    window.scrollTo(0, document.documentElement.scrollHeight);
    const height = status.offsetHeight;
    const scroll = window.scrollY;
    for (const x of [0.3, 0.4]) {
        stroke(x);
        assert(status.textContent === "Сохранение...", "saving after each stroke");
        assert(height > 0 && status.offsetHeight === height && window.scrollY === scroll,
            "stable draft status during drawing");
    }
    for (let i=0; i<500 && status.textContent === "Сохранение..."; i++) {
        await new Promise(resolve => setTimeout(resolve,10));
    }
    assert(status.textContent === "Сохранено в браузере" && status.offsetHeight === height &&
        window.scrollY === scroll, "stable draft status after saving");
    race.remove();
    second.remove();
    first.remove();
}
