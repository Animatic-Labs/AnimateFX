"use strict";

// Convert external data to a fully prepared snapshot before replacing any canvas.
const AnimateFXData = (() => {
    const fault = code => Object.assign(new Error(code), {code});

    function waitFor(task, signal) {
        signal.throwIfAborted();
        return new Promise((resolve, reject) => {
            const cancel = () => reject(signal.reason);
            signal.addEventListener("abort", cancel, {once:true});
            Promise.resolve(task).then(resolve, reject).finally(() => signal.removeEventListener("abort", cancel));
        });
    }

    async function validate(frame, meta, accept) {
        const image = frame?.image;
        if (!(image instanceof Blob) || image.type !== "image/png" ||
            !PpaaaaaFormat.isBackground(frame.background)) throw fault("FRAME_LOAD_FAILED");
        if (image.size > PpaaaaaFormat.LIMITS.frame) throw fault("LIMIT_EXCEEDED");
        const header = new DataView(await image.slice(0,24).arrayBuffer());
        if (image.size < 45 || header.getUint32(0) !== 0x89504e47 || header.getUint32(4) !== 0x0d0a1a0a ||
            header.getUint32(8) !== 13 || header.getUint32(12) !== 0x49484452 ||
            header.getUint32(16) !== meta.width || header.getUint32(20) !== meta.height)
            throw fault("FRAME_LOAD_FAILED");
        const bitmap = await createImageBitmap(image);
        let taken = false;
        try {
            if (bitmap.width !== meta.width || bitmap.height !== meta.height) throw fault("FRAME_LOAD_FAILED");
            taken = accept?.(bitmap, image) === true;
        } finally {
            if (!taken) bitmap.close();
        }
    }

    async function read(input, local, limits, signal, loader = null, accept) {
        const codec = PpaaaaaFormat;
        let meta, blobs;
        if (local) {
            if (!(input instanceof File)) throw fault("INVALID_FILE");
            if (input.size > codec.LIMITS.archive) throw fault("LIMIT_EXCEEDED");
            try {
                const archive = await waitFor(
                    codec.importFile(input, AFX_EDITOR.version, accept, {...limits,signal}), signal);
                meta = archive.metadata;
                blobs = archive.frames;
            } catch (error) {
                if (error.message.startsWith("Несовместимый формат")) throw fault("UNSUPPORTED_FORMAT");
                if (error.message.includes("лимит")) throw fault("LIMIT_EXCEEDED");
                throw error;
            }
        } else {
            if (typeof input?.getFrame !== "function") throw fault("INVALID_SOURCE");
            const {width, height, fps, frameCount} = input;
            const {title = "", description = "", tags = []} = input.metadata ?? {};
            if (![width,height,fps,frameCount].every(n => Number.isInteger(n) && n > 0) ||
                typeof title !== "string" || title.length > 100) throw fault("INVALID_SOURCE");
            if (width > codec.LIMITS.width || height > codec.LIMITS.height ||
                frameCount > limits.maxFrames || fps > limits.maxFps) throw fault("LIMIT_EXCEEDED");
            const layers = input.getLayers ? await input.getLayers(signal) : input.metadata?.layers;
            if (layers != null) {
                await codec.validateLayers(layers,{width,height,frame_count:frameCount});
            }
            meta = {layers,width,height,fps,frame_count:frameCount,title,description,tags:structuredClone(tags),
                frame_backgrounds:Array(frameCount).fill("#ffffff")};
            codec.validateMetadata({...meta, title:title.trim() || "Мульт",
                format_version:codec.FORMAT_VERSION, editor:AFX_EDITOR}, AFX_EDITOR.version);
        }
        if (meta.frame_count > limits.maxFrames || meta.fps > limits.maxFps) throw fault("LIMIT_EXCEEDED");
        if (!local && input.getSound) meta.sound = await input.getSound(signal);
        if (loader) {
            const first = await loader.read(0, signal);
            const images = Array(meta.frame_count).fill(null);
            images[0] = first.image;
            meta.frame_backgrounds[0] = first.background;
            return {meta, images};
        }
        const images = [];
        let size = 0;
        for (let index = 0; index < meta.frame_count; index++) {
            signal.throwIfAborted();
            let image = blobs?.[index];
            if (!local) {
                try {
                    const frame = await waitFor(input.getFrame(index, signal), signal);
                    await validate(frame, meta, (bitmap, blob) => accept?.(bitmap, blob, index));
                    image = frame.image;
                    if ((size += image.size) > codec.LIMITS.total) throw fault("LIMIT_EXCEEDED");
                    meta.frame_backgrounds[index] = frame.background;
                } catch (error) {
                    signal.throwIfAborted();
                    if (["LIMIT_EXCEEDED","SOURCE_CHANGED","ACCESS_DENIED"].includes(error?.code)) throw error;
                    throw fault("FRAME_LOAD_FAILED");
                }
            }
            images.push(image);
        }
        return {meta, images};
    }

    async function send(transport, meta, plan, signal, progress, baseRevision) {
        const {frame_backgrounds:frameBackgrounds, ...fields} = meta;
        const metadata = {...fields, frameBackgrounds};
        const {refs:frames, uploads} = plan;
        const frameCount = frames.length;
        signal.throwIfAborted();
        const {batch} = await waitFor(transport.begin({metadata, frameCount, signal}), signal);
        if (typeof batch !== "string" || !batch) throw fault("PUBLISH_FAILED");
        for (const [index, image] of uploads.entries()) {
            const onProgress = percent => {
                if (Number.isFinite(percent))
                    progress({index, total:uploads.length, percent:Math.max(0, Math.min(100, percent))});
            };
            for (let attempt = 0; ; attempt++) {
                signal.throwIfAborted();
                onProgress(0);
                try {
                    const reply = await waitFor(transport.part({batch,index,image,signal,onProgress}), signal);
                    if (reply?.part !== index) throw fault("PUBLISH_FAILED");
                    onProgress(100);
                    break;
                } catch (error) {
                    if (error?.retryable !== true || attempt >= 2) throw error;
                    let timer;
                    try {
                        await waitFor(new Promise(resolve => {
                            timer = setTimeout(resolve, 500 * (attempt+1));
                        }), signal);
                    } finally { clearTimeout(timer); }
                }
            }
        }
        signal.throwIfAborted();
        const request = {batch,frames,metadata,signal};
        if (baseRevision) request.baseRevision = baseRevision;
        const reply = await waitFor(transport.finish(request), signal);
        if (reply?.verifiedFrames !== frameCount) throw fault("PUBLISH_FAILED");
        const result = {verifiedFrames:frameCount};
        if (baseRevision && reply.baseRevision !== undefined) {
            const next = reply.baseRevision;
            if (typeof next !== "string" || !next.trim() || next.length > 256 || next === baseRevision)
                throw fault("PUBLISH_FAILED");
            result.baseRevision = next;
        }
        return result;
    }
    return Object.freeze({read, send, validate, waitFor});
})();

class AnimateFX extends HTMLElement {
    #config = {
        loadingMode:"complete", project:null, transport:null, draftContext:{owner:"local", project:"standalone"},
        appearance:{theme:"auto"}, palette:[], onionTint:null, defaultBackground:"#ffffff",
        limits:{maxFrames:5000, maxFps:30},
        features:{importFile:true, exportFile:true, publish:true, requestImport:false, requestExport:false}
    };
    #engine;
    #ready = false;
    #generation = 0;
    #started = false;

    constructor() {
        super();
        AnimateFXTemplate(this.attachShadow({mode:"open"}));
        for (const name of Object.keys(this.#config)) {
            if (!Object.hasOwn(this, name)) continue;
            const value = this[name];
            delete this[name];
            this[name] = value;
        }
    }

    #emit = (name, detail = {}) => {
        this.dispatchEvent(new CustomEvent("afx-" + name, {detail, bubbles:true, composed:true}));
    };

    async connectedCallback() {
        const generation = ++this.#generation;
        this.#engine ??= createAnimateEditor(this.shadowRoot, this, this.#config, this.#emit);
        await this.#engine.started;
        if (generation !== this.#generation || !this.isConnected) return;
        this.#ready = true;
        const project = this.#config.project;
        if (!this.#started && project) {
            this.#started = true;
            // The engine connects draft storage only after a successful load.
            this.#engine.initial(project).catch(() => {});
        } else this.#engine.connect();
        this.#emit("ready");
        this.#engine.announce();
    }

    disconnectedCallback() {
        ++this.#generation;
        this.#ready = false;
        if (!this.#engine?.frameCount) this.#started = false;
        this.#engine?.disconnect();
    }

    get ready() { return this.#ready; }
    get version() { return AFX_EDITOR.version; }
    get formatVersion() { return PpaaaaaFormat.FORMAT_VERSION; }
    get apiVersion() { return "1.11"; }
    get loadingMode() { return this.#config.loadingMode; }
    set loadingMode(v) { this.#set("loadingMode", v, ["complete","progressive"].includes(v), true); }
    get editable() { return this.ready && this.#engine.editable; }
    get loadedFrameCount() { return this.#engine?.loadedFrameCount ?? 0; }
    get projectComplete() { return this.#engine?.projectComplete ?? false; }
    get draftComplete() { return this.#engine?.draftComplete ?? false; }
    get dirty() { return this.#engine?.dirty ?? false; }
    get loading() { return this.#engine?.loading ?? false; }
    get publishing() { return this.#engine?.publishing ?? false; }
    get currentFrame() { return this.#engine?.currentFrame ?? -1; }
    get frameCount() { return this.#engine?.frameCount ?? 0; }
    get fps() { return this.#engine?.fps ?? 0; }

    #set(name, value, valid, initial = false) {
        if (!valid || (initial && this.#engine)) throw new TypeError(name);
        this.#config[name] = initial ? value : structuredClone(value);
        this.#engine?.configure();
    }

    get project() { return this.#config.project; }
    set project(v) { this.#set("project", v, v === null || typeof v?.getFrame === "function", true); }
    get transport() { return this.#config.transport; }
    set transport(v) {
        this.#set("transport", v, v === null || ["begin","part","finish"].every(k => typeof v?.[k] === "function"), true);
    }
    get draftContext() { return structuredClone(this.#config.draftContext); }
    set draftContext(v) {
        const recovery = v?.recover;
        this.#set("draftContext", {owner:v?.owner, project:v?.project,
            ...(recovery ? {recover:{owner:recovery.owner,id:recovery.id,version:recovery.version}} : {})},
            [v?.owner,v?.project].every(s => typeof s === "string" && s.trim()) &&
            (!recovery || [recovery.owner,recovery.id,recovery.version].every(s =>
                typeof s === "string" && s.trim() && s.length <= 512)), true);
    }
    get palette() { return this.#config.palette.slice(); }
    get defaultBackground() { return this.#config.defaultBackground; }
    set defaultBackground(v) {
        this.#set("defaultBackground", v, PpaaaaaFormat.isBackground(v));
    }
    set palette(v) {
        this.#set("palette", v, Array.isArray(v) && v.every(c => typeof c === "string" && /^#[\da-f]{6}$/i.test(c)));
    }
    get onionTint() { return this.#config.onionTint; }
    set onionTint(v) { this.#set("onionTint", v, v === null || (typeof v === "string" && /^#[\da-f]{6}$/i.test(v))); }
    get appearance() { return {...this.#config.appearance}; }
    set appearance(v) { this.#set("appearance", v, ["auto","light","dark"].includes(v?.theme)); }
    get features() { return {...this.#config.features, publish:!!this.transport && this.#config.features.publish}; }
    set features(v) {
        const flags = {importFile:true, exportFile:true, publish:true, requestImport:false, requestExport:false};
        this.#set("features", {...flags,...v}, v && typeof v === "object" && !Array.isArray(v) &&
            Object.entries(v).every(([k,b]) => Object.hasOwn(flags,k) && typeof b === "boolean"));
    }
    get limits() { return {...this.#config.limits}; }
    set limits(v) {
        const {maxFrames = 5000,maxFps = 30} = v ?? {};
        this.#set("limits", {maxFrames,maxFps}, v && typeof v === "object" && !Array.isArray(v) &&
            Number.isInteger(maxFrames) && maxFrames >= Math.max(1,this.frameCount) && maxFrames <= 5000 &&
            Number.isInteger(maxFps) && maxFps >= 1 && maxFps <= 30 && !this.loading);
    }

    #call(operation, ...args) {
        if (!this.ready) {
            this.#emit("error", {code:"NOT_READY", operation});
            throw Object.assign(new Error("NOT_READY"), {code:"NOT_READY"});
        }
        return this.#engine[operation](...args);
    }
    addFrame() { this.#call("addFrame"); }
    undo() { this.#call("undo"); }
    preview() { this.#call("preview"); }
    stopPreview() { this.#call("stopPreview"); }
    async loadProject(source, options) { return this.#call("loadProject", source, options); }
    async importFile(file, options) { return this.#call("importFile", file, options); }
    async exportFile(options) { return this.#call("exportFile", options); }
    async saveDraft() { return this.#call("saveDraft"); }
    async publish() { return this.#call("publish"); }
}

customElements.define("animate-fx", AnimateFX);
