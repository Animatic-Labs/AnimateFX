async () => {
    const assert = (ok, label) => { if (!ok) throw Error(label); };
    const wait = async (test, label) => {
        for (let i=0; i<1500; i++) {
            if (await test()) return;
            await new Promise(resolve => setTimeout(resolve,20));
        }
        throw Error(label);
    };
    const blank = document.createElement("canvas");
    blank.width = 120;
    blank.height = 80;
    const image = await new Promise(resolve => blank.toBlob(resolve));
    const frame = {image,background:"#ffffff"};
    const base = {width:120,height:80,fps:10,revision:"r1",frameCount:1000,metadata:{title:"Long"}};
    const log = [];
    let el, reads = [], high = 0, pending = new Map(), uploads = 0;
    let release = false;
    function delayed(index, signal) {
        reads.push(index);
        if (!index || (release && index !== 999)) return frame;
        return new Promise((resolve,reject) => {
            assert(!pending.has(index),"duplicate read");
            pending.set(index, () => {pending.delete(index); resolve(frame);});
            high = Math.max(high,pending.size);
            signal.addEventListener("abort", () => {
                pending.delete(index);
                reject(signal.reason);
            }, {once:true});
        });
    }
    function mount(project, key, mode="progressive") {
        el?.remove();
        log.length = 0;
        el = document.createElement("animate-fx");
        el.project = project;
        el.draftContext = {owner:"test",project:key};
        el.transport = {
            async begin() {uploads++;}, async part() {}, async finish() {}
        };
        el.loadingMode = mode;
        for (const name of ["ready","project-ready","load-progress","frame-error","load-complete"])
            el.addEventListener("afx-"+name, event => log.push({name,...event.detail}));
        document.body.append(el);
    }
    const field = id => el.shadowRoot.getElementById(id);
    const thumb = i => el.shadowRoot.querySelector('[data-index="'+i+'"]');
    const pixel = () => field("draw-canvas").getContext("2d").getImageData(60,40,1,1).data[3];
    function stroke() {
        const c = field("draw-canvas");
        const rect = c.getBoundingClientRect();
        for (const [type,x] of [["mousedown",0.3],["mousemove",0.7],["mouseup",0.7]]) {
            c.dispatchEvent(new MouseEvent(type,{
                clientX:rect.left+rect.width*x,clientY:rect.top+rect.height*0.5
            }));
        }
    }
    const source = {...base,getFrame:delayed};
    mount(source,"long");
    await wait(() => el.editable,"first frame");
    assert(el.loading && el.loadedFrameCount === 1 && el.frameCount === 1000 && !el.dirty,"early");
    assert(log.slice(0,3).map(e => e.name).join() === "ready,project-ready,load-progress","order");
    assert(!reads.includes(999) && pending.size === 4,"bounded prefetch");
    stroke();
    assert(pixel() && el.dirty,"stroke");
    const denied = await Promise.allSettled([el.exportFile(),el.publish()]);
    assert(!uploads && denied.every(r => r.reason?.code === "FRAME_LOAD_FAILED"),"partial guard");
    await wait(() => field("draft-status").textContent.includes("интернет"),"partial save");
    assert(!el.draftComplete,"partial marker");
    const strip = field("frames-strip");
    strip.scrollLeft = 899 * 59;
    await wait(() => thumb(899),"window 900");
    thumb(899).click();
    assert(!el.editable && reads.length < 12 && pending.has(899),"priority jump");
    pending.get(899)();
    await wait(() => el.currentFrame === 899 && el.editable,"jump ready");
    assert(!pixel(),"no stroke on frame 900");
    strip.scrollLeft = 0;
    await wait(() => thumb(0),"window 1");
    thumb(0).click();
    await wait(() => el.editable && pixel(),"return");
    el.remove();
    assert(!pending.size && !el.loading,"abort disconnect");
    document.body.append(el);
    await wait(() => el.editable && pending.size === 4,"resume queue");
    assert(log.filter(e => e.name === "project-ready").length === 1,"no second initialization");
    await wait(() => field("draft-status").textContent.includes("интернет"),"resumed draft");
    mount(source,"long");
    await wait(() => field("draft-picker").open,"draft offered");
    field("draft-list").querySelector("button").click();
    await wait(() => el.dirty && el.editable && pixel(),"restored stroke before final frame");
    assert(!el.projectComplete && !reads.includes(999) && high <= 4,"no full loading");

    release = true;
    for (const [index,finish] of pending) if (index !== 999) finish();
    await wait(() => el.loadedFrameCount === 999 && pending.has(999),"last pending");
    assert(pixel() && !el.projectComplete && !el.draftComplete,"saved edit retained");
    pending.get(999)();
    await wait(() => el.projectComplete && el.draftComplete,"complete draft");
    assert(pixel() && el.loadedFrameCount === 1000 && high <= 4,"completed");
    assert(log.filter(e => e.name === "load-complete").length === 1,"complete once");
    release = false;
    let count = 0;
    mount({...base,frameCount:3,async getFrame(i) {
        if (i===1 && ++count < 3) throw Error("offline");
        return frame;
    }},"retry");
    await wait(() => log.some(e => e.name === "frame-error") && !el.loading,"retry exhausted");
    assert(el.editable && !el.projectComplete && !el.dirty && count===2,"late failure");
    field("frame-errors").querySelector("button").click();
    await wait(() => el.projectComplete && !el.loading,"manual retry");
    assert(!el.dirty && log.at(-1).name === "load-complete","retry complete");

    for (const code of ["SOURCE_CHANGED","ACCESS_DENIED"]) {
        mount({...base, async getFrame(i,signal) {
            if (i === 1) throw Object.assign(Error(), {code});
            return delayed(i,signal);
        }},code);
        await wait(() => log.some(e => e.code === code),"terminal error");
        assert(el.editable && !el.loading && !el.projectComplete && !pending.size,"terminal stop");
        assert(!field("frame-errors").querySelector("button"),"no retry after access loss");
    }
    mount({...base,frameCount:1,getFrame:() => frame},"single");
    await wait(() => el.projectComplete,"single");
    assert(log.map(e=>e.name).join() === "ready,project-ready,load-progress,load-complete","single events");
    mount({...base,frameCount:1,getFrame:() => ({image:new Blob(["x"]),background:"#ffffff"})},"bad");
    await wait(() => log.some(e=>e.name==="frame-error"),"first failure");
    stroke();
    assert(!el.editable && !el.dirty && !el.frameCount && !el.projectComplete,"first locked");
    mount({...base,frameCount:2,getFrame:delayed},"full","complete");
    await wait(() => pending.has(1),"full mode");
    assert(!el.editable && !el.frameCount,"full guard");
    pending.get(1)();
    await wait(() => el.editable && el.projectComplete,"full completion");
    el.remove();
}
