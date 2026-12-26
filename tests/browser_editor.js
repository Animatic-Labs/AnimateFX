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
    assert(first.apiVersion === "1.1" && first.formatVersion === "1.0", "version");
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
    assert(first.frameCount === 2 && first.dirty, "insert");
    first.preview();
    first.stopPreview();
    const blob = await first.exportFile({metadata:{title:"Тест"}});
    assert(first.dirty, "export cannot clear dirty");
    const archive = await PpaaaaaFormat.importFile(blob);
    assert(archive.metadata.frame_backgrounds.join() === "#ffffff,#000000", "toggle");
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
    const edit = document.createElement("animate-fx");
    edit.draftContext = {owner:"123", project:"9/0"};
    edit.project = {...source, editableOriginal:true};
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
    await edit.publish();
    assert(!edit.dirty && !edit.publishing, "published");
    edit.remove();
    second.remove();
    first.remove();
}
