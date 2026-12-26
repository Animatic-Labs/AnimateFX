async () => {
    const store = AnimateFXDraftStore;
    const db = await store.open(), old = await store.open(true);
    const assert = (ok, message) => { if (!ok) throw Error(message); };
    const wait = async (test, message) => {
        for (let i=0; i<300; i++) {
            if (await test()) return;
            await new Promise(resolve => setTimeout(resolve,30));
        }
        throw Error(message);
    };
    const fails = async promise => {
        try { await promise; } catch { return; }
        throw Error("Unexpected success");
    };
    const signal = new AbortController().signal;
    const limits = {maxFrames:5000,maxFps:30};
    const scope = "artist/sketch";
    const meta = {width:90,height:60,fps:10,title:"Old",description:"",tags:[],frame_backgrounds:["#ffffff"]};
    const canvas = document.createElement("canvas");
    canvas.width = meta.width;
    canvas.height = meta.height;
    canvas.getContext("2d").fillRect(5,5,20,20);
    const png = await new Promise(resolve => canvas.toBlob(resolve));
    const url = await PpaaaaaFormat.toDataURL(png);
    function legacy(version, data=url, id="old", area=scope) {
        return new Promise((resolve,reject) => {
            const tx = old.transaction(["list","data"],"readwrite");
            tx.objectStore("list").put({id,scope:area,version,time:1,meta,index:0,count:1});
            tx.objectStore("data").put(data,[id,0]);
            tx.oncomplete = resolve;
            tx.onabort = reject;
        });
    }
    const rows = () => store.list(db,scope);
    const read = row => store.load(db,row,row.scope,limits,signal);
    let el;
    const root = () => el.shadowRoot;
    const field = name => root().getElementById(name);
    const options = () => field("draft-list").querySelectorAll(":scope > p > button.btn-primary");
    async function mount(project="sketch", source=null, owner="artist") {
        el?.remove();
        el = document.createElement("animate-fx");
        el.draftContext = {owner,project};
        if (source) el.project = source;
        document.body.append(el);
        await wait(() => field("draft-picker").open,"picker for " + project);
    }
    async function choose(button=options()[0]) {
        button.click();
        await wait(() => el.dirty && !el.loading,"restore");
    }
    function rename(title) {
        field("modal-title").value = title;
        field("modal-title").dispatchEvent(new Event("input"));
        window.dispatchEvent(new Event("blur"));
    }
    async function saved() {
        await wait(() => field("draft-status").textContent === "Сохранено в браузере","save");
    }
    window.draftTests = {
        async prepare() {
            await legacy("v1");
            await legacy("v1",url,"another","someone/sketch");
            await mount();
            assert(options().length === 1 && !(await rows()).length,"scope and no auto-migration");
            await choose();
            const [copy] = await rows();
            assert(copy.verified && copy.legacy.version === "v1","readback verified");
            const saved = await read(copy);
            assert(await PpaaaaaFormat.toDataURL(saved.images[0]) === url,"same bytes");
            await fails(store.load(db,copy,"someone/sketch",limits,signal));
            await mount("sketch",null,"someone");
            assert(options().length === 1 && options()[0].textContent.includes("старая"),"owner switched");
            await mount();
            assert(options().length === 1 && field("draft-list").querySelector("details"),"backup");
            await choose();
        },
        async openCopy() {
            await mount();
            await choose();
        },
        async update(n) {
            const puts = [];
            const put = IDBObjectStore.prototype.put;
            IDBObjectStore.prototype.put = function(...args) {
                puts.push(this.name);
                return put.apply(this,args);
            };
            try {
                rename("window " + n);
                await saved();
                if (n === 1) assert(puts.join() === "projects","metadata only");
            } finally { IDBObjectStore.prototype.put = put; }
        },
        async verifyBranches() {
            const titles = (await rows()).map(item => item.meta.title).sort();
            assert(titles.join() === "window 1,window 2","two windows keep both branches");
            const [original] = await store.list(old,scope,true);
            const loaded = await store.load(old,original,scope,limits,signal,true);
            assert(original.version === "v1" && await PpaaaaaFormat.toDataURL(loaded.images[0]) === url,
                "old database still readable");
        },
        async oldTab() { await legacy("v2"); },
        async verifyLegacy() {
            await mount();
            assert(options().length === 3,"old tab's update is visible");
            await choose([...options()].find(button => button.textContent.includes("старая")));
            await mount();
            assert(options().length === 3,"one copy per old version");
            await choose(field("draft-list").querySelector("details .btn-primary"));
            el.remove();
            assert((await rows()).length === 3,"backup does not fork without edits");
        },
        async interruptedStroke() {
            const area = "artist/stroke";
            await store.save(db,area,{meta,index:0,records:[{frameId:1,imageId:1,src:png}]},null,limits);
            await mount("stroke");
            await choose();
            const surface = field("draw-canvas");
            const rect = surface.getBoundingClientRect();
            const row = async () => (await store.list(db,area))[0];
            for (const [step,y] of [["blur",0.5],["pagehide",0.7],["disconnect",0.9]]) {
                const before = await row();
                for (const [type,x] of [["mousedown",0.25],["mousemove",0.75]]) {
                    surface.dispatchEvent(new MouseEvent(type,{
                        clientX:rect.left+rect.width*x,clientY:rect.top+rect.height*y
                    }));
                }
                // No mouseup. Exercise the same flush used on tab changes and teardown.
                if (step === "disconnect") el.remove();
                else window.dispatchEvent(new Event(step));
                await wait(async () => (await row()).version !== before.version,step);
                const stored = await read(await row());
                const bitmap = await createImageBitmap(stored.images[0]);
                const ctx = canvas.getContext("2d");
                ctx.clearRect(0,0,90,60);
                ctx.drawImage(bitmap,0,0);
                bitmap.close();
                assert(ctx.getImageData(45,60*y,1,1).data[3], "stroke retained " + step);
                await fails(store.remove(db,area,before));
            }
        },
        async partial() {
            const area = "artist/partial";
            const source = {id:"partial",revision:"r1",count:2};
            const data = {source,meta:{...meta,frame_backgrounds:["#ffffff","#000000"]},index:0,
                records:[{frameId:2,imageId:3,src:png},{frameId:1,imageId:null,missing:1,src:null}]};
            await store.save(db,area,data,null,limits);
            await mount("partial");
            await choose();
            assert(field("draft-warning").textContent && root().querySelector("[aria-disabled=true]"),"offline gap");
            assert(field("preview-btn").disabled && field("export-file").disabled &&
                field("confirm-save").disabled,"partial actions disabled");
            await fails(el.exportFile());
            el.addFrame();
            await wait(async () => (await store.list(db,area))[0].count === 3,"offline insertion");
            let calls = [];
            const current = {width:90,height:60,frameCount:2,fps:10,revision:"r2",
                async getFrame(i) { calls.push(i); return {image:png,background:"#000000"}; }};
            await mount("partial",current);
            await choose();
            calls = [];
            field("draft-fetch").click();
            await wait(() => field("draft-warning").textContent.includes("Ревизия"),"mismatch");
            assert(!calls.length,"no mixed revisions");
            await mount("partial",{...current,revision:"r1"});
            await choose();
            calls = [];
            field("draft-fetch").click();
            await wait(() => field("draft-fetch").hidden,"source restored");
            await saved();
            assert(calls.join() === "1" && el.frameCount === 3,"only missing source index");
            assert(!field("preview-btn").disabled && !field("export-file").disabled,"complete actions");
            await el.exportFile();
            await mount("partial");
            await choose();
            await el.exportFile();
            el.remove();
        },
        async failures() {
            await legacy("bad","data:image/png;base64,AAAA","bad","artist/bad");
            const [bad] = await store.list(old,"artist/bad",true);
            await fails(store.load(old,bad,bad.scope,limits,signal,true));
            await legacy("quota",url,"quota","artist/quota");
            await mount("quota");
            const put = IDBObjectStore.prototype.put;
            IDBObjectStore.prototype.put = function(...args) {
                if (this.name === "images") throw new DOMException("full","QuotaExceededError");
                return put.apply(this,args);
            };
            try {
                await choose();
                assert(!field("draft-retry").hidden,"retry offered");
                assert(!(await store.list(db,"artist/quota")).length,"quota rolls back");
                assert((await store.list(old,"artist/quota",true)).length === 1,"old version kept");
            } finally { IDBObjectStore.prototype.put = put; }
            field("draft-retry").click();
            await wait(async () => (await store.list(db,"artist/quota"))[0]?.verified,"retry");
            await wait(() => !el.loading && field("draft-retry").hidden,"retry complete");
            const [item] = await rows();
            const stable = await read(item);
            const controller = new AbortController();
            IDBObjectStore.prototype.put = function(...args) {
                const result = put.apply(this,args);
                if (this.name === "projects") controller.abort();
                return result;
            };
            try {
                await fails(store.save(db,scope,stable,stable,limits,null,controller.signal));
            } finally { IDBObjectStore.prototype.put = put; }
            await read(item);
            el.remove();
            db.close();
            old.close();
        }
    };
}
