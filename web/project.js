"use strict";

// IDs belong to one editor instance. Only positions and PNGs cross the API boundary.
class AnimateFXProject {
    #generation = 0;
    #nextFrame = 1;
    #nextImage = 1;
    #nextRevision = 1;
    #order = [];
    #frames = new Map();
    #active = null;
    #recent = [];
    #redo = [];
    layers = null;
    activeLayer = 0;
    #undo = [];
    #clipboard = null;
    #originals = new Map();
    #published = null;
    #reads = new Map();

    get length() { return this.#order.length; }
    indexOf(frameId) { return this.#order.indexOf(frameId); }
    get index() { return this.indexOf(this.#active); }
    get current() { return this.#frames.get(this.#active); }
    get canPaste() { return this.#clipboard !== null; }
    get onion() { return this.#recent.map(id => this.#frames.get(id)); }
    at(index) { return this.#frames.get(this.#order[index]); }
    ordered() { return this.#order.map(id => this.#frames.get(id)); }

    #image(src, originalIndex = null) {
        return Object.freeze({imageId:this.#nextImage++, src, originalIndex});
    }

    #frame(image, background) {
        return Object.freeze({frameId:this.#nextFrame++, image, background, originalIndex:image.originalIndex, revision:0});
    }

    reset(images, backgrounds, index, {editableOriginal = false, draft = false, saved, layers} = {}) {
        if (!images.length || images.length !== backgrounds.length ||
            !Number.isInteger(index) || index < 0 || index >= images.length) {
            throw new RangeError("Invalid project");
        }
        // Legacy drafts carry no trusted IDs. Only reuse exact PNGs from this source.
        this.#generation++;
        this.#published = null;
        if (!draft) this.#originals = new Map();
        if (editableOriginal) images.forEach((src, i) => { if (src) this.#originals.set(src, i); });
        const restored = new Map();
        const records = images.map((src, i) => {
            if (!saved && !src)
                return this.#frame(Object.freeze({imageId:null, src:null, missing:i, originalIndex:null}), backgrounds[i]);
            if (!saved) return this.#frame(this.#image(src, editableOriginal ? i : null), backgrounds[i]);
            const {frameId, imageId, missing} = saved[i];
            this.#nextFrame = Math.max(this.#nextFrame, frameId + 1);
            this.#nextImage = Math.max(this.#nextImage, imageId + 1);
            // Stored IDs never authorize server references. Recheck bytes on publication.
            if (src && !restored.has(imageId)) restored.set(imageId, Object.freeze({imageId,src,originalIndex:null}));
            const image = src ? restored.get(imageId) : Object.freeze({imageId:null,src:null,missing});
            return Object.freeze({frameId,image,background:backgrounds[i],revision:0});
        });
        if (layers) records.forEach((f,i) => {
            records[i] = Object.freeze({...f,cells:layers.rows[i]});
        });
        this.#restore(records, records[index].frameId, []);
        this.#undo = [];
        this.#redo = [];
        this.layers = layers?.stack ?? null;
        this.activeLayer = 0;
        this.#clipboard = null;
    }

    byId(id) { return this.#frames.get(id); }
    get loadedCount() { return this.#order.reduce((n,id) => n + (this.#frames.get(id).image.src !== null), 0); }
    get complete() { return this.ordered().every(frame => frame.image.src !== null); }

    fillMissing(frame, src, background, original = false) {
        if (frame.image.src !== null || this.#frames.get(frame.frameId) !== frame) return false;
        const index = original ? frame.image.missing : null;
        if (original) this.#originals.set(src, index);
        const loaded = Object.freeze({...frame,image:this.#image(src,index),background,originalIndex:index});
        this.#frames.set(frame.frameId, loaded);
        // Undoing a local stroke must not discard an independently recovered PNG.
        for (const state of [...this.#undo,...this.#redo]) {
            const index = state.records.indexOf(frame);
            if (index >= 0) state.records[index] = loaded;
        }
        return true;
    }

    #restore(records, active, recent) {
        this.#frames = new Map(records.map(frame => [frame.frameId, frame]));
        this.#order = records.map(frame => frame.frameId);
        this.#active = active;
        this.#recent = recent;
        this.#reads.clear();
    }

    #remember() {
        // Records and images are immutable, so undo retains references, not PNG copies.
        this.#redo = [];
        this.#undo.push(this.#state());
        if (this.#undo.length > 20) this.#undo.shift();
    }

    #state() {
        return {records:this.ordered(), active:this.#active, recent:this.#recent,
            layers:this.layers, activeLayer:this.activeLayer, clipboard:this.#clipboard};
    }

    setLayers(layers, active, rows, images) {
        this.#remember();
        this.layers = layers;
        this.activeLayer = active;
        this.#clipboard = null;
        this.ordered().forEach((frame,i) => {
            this.#reads.delete(frame.frameId);
            this.#frames.set(frame.frameId,Object.freeze({...frame,cells:rows[i],
                image:images ? this.#image(images[i]) : frame.image, revision:this.#nextRevision++}));
        });
    }

    undo(redo = false) {
        const previous = (redo ? this.#redo : this.#undo).pop();
        if (!previous) return false;
        (redo ? this.#undo : this.#redo).push(this.#state());
        if (previous.layers !== this.layers) this.#clipboard = previous.clipboard;
        this.layers = previous.layers;
        this.activeLayer = previous.activeLayer;
        this.#restore(previous.records, previous.active, previous.recent);
        return true;
    }

    select(frameId, remember = true) {
        if (!this.#frames.has(frameId) || frameId === this.#active) return false;
        if (remember) {
            this.#recent = [this.#active, ...this.#recent.filter(id => id !== frameId)].slice(0, 3);
        } else {
            this.#recent = this.#recent.filter(id => id !== frameId);
        }
        this.#active = frameId;
        return true;
    }

    duplicate() {
        this.#remember();
        const {image,background,cells} = this.current;
        const frame = Object.freeze({...this.#frame(image,background),cells});
        this.#frames.set(frame.frameId,frame);
        this.#order.splice(this.index+1,0,frame.frameId);
        this.select(frame.frameId);
    }

    insert(src, before = false) {
        this.#remember();
        const frame = this.#frame(this.#image(src), this.current.background);
        this.#frames.set(frame.frameId, frame);
        this.#order.splice(this.index + (before ? 0 : 1), 0, frame.frameId);
        this.select(frame.frameId);
    }

    remove() {
        if (this.length <= 1 || !this.ordered().some(f => f !== this.current && f.image.src)) return false;
        this.#remember();
        const index = this.index;
        this.#order.splice(index, 1);
        this.#frames.delete(this.#active);
        this.#reads.delete(this.#active);
        const remaining = this.#order.slice(index).concat(this.#order.slice(0,index).reverse());
        this.#active = remaining.find(id => this.#frames.get(id).image.src);
        this.#recent = this.#recent.filter(id => id !== this.#active);
        return true;
    }

    move(frameId, index) {
        const from = this.#order.indexOf(frameId);
        if (from < 0 || !Number.isInteger(index) || index < 0 || index >= this.length || index === from)
            return false;
        this.#remember();
        this.#order.splice(from, 1);
        this.#order.splice(index, 0, frameId);
        return true;
    }

    #change(image, background, cells) {
        this.#remember();
        this.#reads.delete(this.#active);
        this.#frames.set(this.#active, Object.freeze({
            ...this.current, image, background, cells, revision:this.#nextRevision++
        }));
    }

    draw(src, background = this.current.background, cells) {
        this.#change(this.#image(src), background, cells);
    }

    // Capture the exact immutable revision, including copies that share the PNG.
    watchEncoding(onError) {
        const generation = this.#generation;
        const {frameId, revision, image} = this.current;
        image.src.catch(() => {
            if (generation !== this.#generation) return;
            const frame = this.#frames.get(frameId);
            if ((frame?.revision === revision && frame.image === image) ||
                this.ordered().some(item => item.image === image)) onError();
        });
    }

    setBlankBackground(background) {
        // Initial theme configuration is not an edit or an undo step.
        this.#frames.set(this.#active, Object.freeze({...this.current, background}));
    }

    copy() { this.#clipboard = this.current; }

    paste() {
        if (!this.#clipboard) return false;
        this.#change(this.#clipboard.image, this.#clipboard.background,this.#clipboard.cells);
        return true;
    }

    // Decode state is transient. A reorder keeps a pending read valid, an edit,
    // undo or project replacement invalidates it even if the old ID returns.
    async decode(frameId, load) {
        const frame = this.#frames.get(frameId);
        if (!frame) return null;
        const read = {state:"loading"};
        this.#reads.set(frameId, read);
        try {
            const image = await load(frame.image.src);
            if (this.#reads.get(frameId) !== read) return null;
            read.state = "ready";
            return image;
        } catch (error) {
            if (this.#reads.get(frameId) !== read) return null;
            read.state = "error";
            throw error;
        }
    }

    decodeState(frameId) { return this.#reads.get(frameId)?.state ?? "idle"; }

    // A verified edit replaces the entire index space, including for undo
    // and clipboard entries that still carry positions from the old version.
    confirmPublication(records, blobs) {
        this.#published = new Map();
        this.#originals = new Map();
        records.forEach(({imageId}, index) => {
            this.#published.set(imageId, index);
            this.#originals.set(blobs[index], index);
        });
    }

    async encodedPlan(match, plan = this.publicationPlan()) {
        const {refs, uploads} = plan;
        const originals = this.#originals;
        const unique = new Map();
        const remap = [];
        for (const source of uploads) {
            const blob = await source;
            let index = await match(blob, originals) ?? await match(blob, unique);
            if (index === null) {
                index = -(unique.size + 1);
                unique.set(blob, index);
            }
            remap.push(index);
        }
        return {refs:refs.map(i => i < 0 ? remap[-i-1] : i), uploads:[...unique.keys()]};
    }

    publicationPlan() {
        const known = new Map();
        const uploads = [];
        const refs = this.ordered().map(({image}) => {
            if (this.#published?.has(image.imageId)) return this.#published.get(image.imageId);
            if (!this.#published && image.originalIndex !== null) return image.originalIndex;
            if (this.#originals.has(image.src)) return this.#originals.get(image.src);
            if (!known.has(image.src)) known.set(image.src, -uploads.push(image.src));
            return known.get(image.src);
        });
        return {refs, uploads};
    }
}

if (typeof module !== "undefined" && module.exports) module.exports = AnimateFXProject;
