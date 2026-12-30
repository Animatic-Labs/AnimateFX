"use strict";

const AnimateFXFrameHashes = new WeakMap();
const frameHash = blob => {
    let pending = AnimateFXFrameHashes.get(blob);
    if (!pending) {
        pending = blob.arrayBuffer().then(buffer => {
            let hash = 2166136261;
            for (const value of new Uint8Array(buffer)) {
                hash ^= value;
                hash = Math.imul(hash, 16777619);
            }
            return hash >>> 0;
        });
        AnimateFXFrameHashes.set(blob, pending);
    }
    return pending;
};

// toBlob snapshots the pixels at call time. Only this promise receives the result.
// No callback ever writes to the selected frame or back into the canvas.
const AnimateFXFrames = {
    encode(canvas) {
        return new Promise((resolve, reject) => {
            canvas.toBlob(blob => {
                if (blob?.size && blob.type === "image/png") resolve(blob);
                else reject(new Error("PNG encoding failed"));
            }, "image/png");
        });
    },

    async load(source) {
        const url = URL.createObjectURL(await source);
        try {
            return await new Promise((resolve, reject) => {
                const img = new Image();
                img.onload = () => resolve(img);
                img.onerror = () => reject(new Error("Не удалось открыть кадр"));
                img.src = url;
            });
        } finally {
            URL.revokeObjectURL(url);
        }
    },

    // Compare bytes only on equal sizes. Never infer server provenance from a draft ID.
    async match(blob, candidates) {
        const target = await frameHash(blob);
        for (const [other, index] of candidates) {
            if (other === blob) return index;
            if (other.size !== blob.size) continue;
            if (await frameHash(other) !== target) continue;
            const bytes = new Uint8Array(await blob.arrayBuffer());
            const data = new Uint8Array(await other.arrayBuffer());
            if (bytes.every((value, i) => value === data[i])) return index;
        }
        return null;
    }
};

// One cache per open project. Keys are immutable Blob objects or encoding
// promises, so edits never overwrite pixels still referenced by another frame.
class AnimateFXImageCache {
    #images = new Map();
    #small = new WeakMap();
    #pending = new Map();
    #tail = Promise.resolve();
    #bytes = 0;
    #closed = false;
    #thumbnail;
    #priority;
    static maxImages = 6;
    static maxBytes = 96 * 1024 * 1024;

    constructor(thumbnail, priority) {
        this.#thumbnail = thumbnail;
        this.#priority = priority;
    }

    remember(src, canvas) { this.#small.set(src, this.#thumbnail(canvas)); }
    thumbnail(src) { return this.#small.get(src); }

    get(src) {
        const bitmap = this.#images.get(src);
        if (bitmap) {
            this.#images.delete(src);
            this.#images.set(src, bitmap);
        }
        return bitmap;
    }

    #drop(src) {
        const bitmap = this.#images.get(src);
        this.#bytes -= bitmap.width * bitmap.height * 4;
        this.#images.delete(src);
        bitmap.close();
    }

    // Called synchronously by the PNG validator. Off-screen frames need
    // only a thumbnail. The validator closes a bitmap unless we take it.
    accept(bitmap, src, retain) {
        if (this.#closed) return false;
        if (!this.#small.has(src)) this.#small.set(src, this.#thumbnail(bitmap));
        if (!retain || this.#images.has(src)) return false;
        const bytes = bitmap.width * bitmap.height * 4;
        if (bytes > AnimateFXImageCache.maxBytes) return false;
        const priority = this.#priority();
        while (this.#images.size >= AnimateFXImageCache.maxImages ||
               this.#bytes + bytes > AnimateFXImageCache.maxBytes) {
            const keys = [...this.#images.keys()];
            const victim = keys.find(key => !priority.includes(key)) ??
                priority.slice().reverse().find(key => this.#images.has(key));
            this.#drop(victim);
        }
        this.#images.set(src, bitmap);
        this.#bytes += bytes;
        return true;
    }

    // Serialize cache misses, including preview lookahead. Recheck demand
    // after awaiting a pending stroke and after the browser finishes decoding.
    ensure(src, needed, retain = true) {
        if (this.#closed || !src || this.get(src) || (!retain && this.thumbnail(src))) return Promise.resolve();
        const active = this.#pending.get(src);
        if (active) return active.then(() => {
            if (needed() && !this.#closed && !this.get(src) && (retain || !this.thumbnail(src)))
                return this.ensure(src, needed, retain);
        });
        const task = this.#tail.then(async () => {
            if (this.#closed || !needed()) return;
            const blob = await src;
            if (this.#closed || !needed() || this.get(src)) return;
            const bitmap = await createImageBitmap(blob);
            let taken = false;
            try {
                if (!this.#closed && needed()) taken = this.accept(bitmap, src, retain);
            } finally {
                if (!taken) bitmap.close();
            }
        }).finally(() => this.#pending.delete(src));
        this.#pending.set(src, task);
        this.#tail = task.catch(() => {});
        return task;
    }

    close() {
        this.#closed = true;
        for (const src of this.#images.keys()) this.#drop(src);
        this.#small = new WeakMap();
        this.#pending.clear();
    }
}
