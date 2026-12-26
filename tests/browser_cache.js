async () => {
    const assert = (ok,label) => { if (!ok) throw Error(label); };
    const wait = async (test,label) => {
        for (let i=0; i<500; i++) {
            if (test()) return;
            await new Promise(resolve => setTimeout(resolve,20));
        }
        throw Error(label);
    };
    const native = window.createImageBitmap;
    const live = new Set();
    const urls = new Set();
    const {createObjectURL, revokeObjectURL} = URL;
    URL.createObjectURL = blob => {
        const url = createObjectURL(blob);
        urls.add(url);
        return url;
    };
    URL.revokeObjectURL = url => {
        urls.delete(url);
        revokeObjectURL(url);
    };
    let reads = 0;
    window.createImageBitmap = async (...args) => {
        const bitmap = await native(...args);
        reads++;
        live.add(bitmap);
        const close = bitmap.close.bind(bitmap);
        bitmap.close = () => {
            assert(live.delete(bitmap),"double close");
            close();
        };
        return bitmap;
    };
    const canvas = document.createElement("canvas");
    canvas.width = 120;
    canvas.height = 80;
    const ctx = canvas.getContext("2d");
    const frames = [];
    for (let i=0; i<12; i++) {
        ctx.fillStyle = i % 2 ? "blue" : "red";
        ctx.fillRect(0,0,120,80);
        frames.push(await new Promise(resolve => canvas.toBlob(resolve)));
    }
    const source = {width:120,height:80,fps:10,frameCount:frames.length,
        metadata:{title:"cache"},revision:"r1",
        getFrame:i => ({image:frames[i],background:"#ffffff"})};
    const thumb = (el,i) => el.shadowRoot.querySelector('[data-index="'+i+'"]');
    const ready = el => el.projectComplete && el.editable &&
        [...el.shadowRoot.querySelectorAll(".frame-thumb")].every(img => img.complete && img.naturalWidth);
    const open = async mode => {
        const el = document.createElement("animate-fx");
        el.project = source;
        el.loadingMode = mode;
        const before = reads;
        document.body.append(el);
        await wait(() => ready(el),"ready " + mode);
        assert(reads - before === frames.length,"one decode per source frame");
        return el;
    };
    const a = await open("complete");
    const b = await open("progressive");
    assert(live.size === 2,"independent first images");
    for (let i=1; i<frames.length; i++) {
        thumb(a,i).click();
        await wait(() => a.currentFrame === i && a.editable,"select " + i);
        const pixels = a.shadowRoot.getElementById("draw-canvas").getContext("2d");
        assert(pixels.getImageData(1,1,1,1).data[i%2 ? 2 : 0] === 255,"frame colour");
        assert(live.size <= 7,"isolated count limit");
    }
    const before = reads;
    thumb(a,10).click();
    await wait(() => a.currentFrame === 10 && a.editable,"cached return");
    assert(reads === before,"cache hit");
    const archive = await a.exportFile({metadata:{title:"cache"}});
    const beforeImport = reads;
    await a.importFile(new File([archive],"cache.ppaaaaa"));
    await wait(() => ready(a),"import");
    assert(reads - beforeImport === frames.length,"reuse validated archive frames");
    assert(live.size === 2,"release on import");
    const previous = thumb(a,0).src;
    const surface = a.shadowRoot.getElementById("draw-canvas");
    const rect = surface.getBoundingClientRect();
    for (const [type,x] of [["mousedown",0.25],["mousemove",0.75],["mouseup",0.75]]) {
        surface.dispatchEvent(new MouseEvent(type,{
            clientX:rect.left+rect.width*x,clientY:rect.top+rect.height*0.5
        }));
    }
    await wait(() => ready(a) && thumb(a,0).src !== previous,"new thumbnail");
    ctx.drawImage(thumb(a,0),0,0);
    const pixel = target => [...target.getImageData(60,40,1,1).data].join();
    assert(pixel(ctx) === pixel(surface.getContext("2d")) && pixel(ctx) !== "255,0,0,255","edited pixels");
    a.undo();
    await wait(() => ready(a) && thumb(a,0).src === previous,"undo thumbnail");
    a.remove();
    await wait(() => live.size === 1,"second still alive");
    for (let i=0; i<3; i++) {
        document.body.append(a);
        await wait(() => ready(a),"reconnect");
        await a.loadProject(source,{discardChanges:true});
        await wait(() => ready(a),"replace");
        assert(live.size === 2,"replacement released previous bitmaps");
        a.remove();
        await wait(() => live.size === 1,"release");
    }
    b.remove();
    await wait(() => !live.size,"all released");
    assert(!urls.size,"no leaked object URLs");
    URL.createObjectURL = createObjectURL;
    URL.revokeObjectURL = revokeObjectURL;
    window.createImageBitmap = native;
}
