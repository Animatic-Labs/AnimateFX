"use strict";

// One loader per project. Jobs are keyed by immutable source positions, never
// by timeline positions. The editor checks frame identity before committing.
class AnimateFXFrameLoader {
    #source;
    #revision;
    #meta;
    #callbacks;
    #bytes = 0;
    #jobs = new Map();
    #queue = new Set();
    #running = new Map();
    #decoding = 0;
    #waiting = [];
    #paused = true;
    #terminal = false;
    #priority = [];
    #focus = null;

    constructor(source, callbacks) {
        this.#source = source;
        this.#revision = source.revision;
        const {width,height,frameCount} = source;
        this.#meta = {width,height,frameCount};
        this.#callbacks = callbacks;
    }

    get active() {
        return !this.#paused && (this.#running.size > 0 || this.#queue.size > 0);
    }
    get stopped() { return this.#terminal; }
    hasError(index) { return this.#jobs.get(index)?.state === "error"; }
    get errors() { return [...this.#jobs.values()].filter(job => job.state === "error"); }

    #check(signal) {
        signal.throwIfAborted();
        if (this.#revision !== this.#source.revision ||
            Object.keys(this.#meta).some(key => this.#source[key] !== this.#meta[key]))
            throw Object.assign(new Error(), {code:"SOURCE_CHANGED"});
    }

    checkSource(signal) { this.#check(signal); }

    async #decode(frame, signal, index) {
        if (this.#decoding >= 2) await new Promise(resolve => this.#waiting.push(resolve));
        this.#decoding++;
        try {
            this.#check(signal);
            await AnimateFXData.validate(frame, this.#meta, (bitmap, blob) => {
                this.#check(signal);
                return this.#callbacks.accept(bitmap, blob, index);
            });
            this.#check(signal);
        } finally {
            this.#decoding--;
            this.#waiting.shift()?.();
        }
    }

    async read(index, signal) {
        for (let attempt = 0; ; attempt++) {
            this.#check(signal);
            const child = new AbortController();
            const cancel = () => child.abort();
            signal.addEventListener("abort", cancel, {once:true});
            const timer = setTimeout(cancel, 15000);
            try {
                const frame = await AnimateFXData.waitFor(
                    this.#source.getFrame(index, child.signal), child.signal);
                await this.#decode(frame, child.signal, index);
                if (this.#bytes + frame.image.size > PpaaaaaFormat.LIMITS.total)
                    throw Object.assign(new Error(), {code:"LIMIT_EXCEEDED"});
                this.#bytes += frame.image.size;
                return {image:frame.image,background:frame.background};
            } catch (error) {
                this.#check(signal);
                if (["SOURCE_CHANGED","ACCESS_DENIED","LIMIT_EXCEEDED"].includes(error.code)) throw error;
                if (attempt || error.retryable === false)
                    throw Object.assign(new Error(), {code:"FRAME_LOAD_FAILED"});
            } finally {
                clearTimeout(timer);
                signal.removeEventListener("abort", cancel);
            }
            await AnimateFXData.waitFor(new Promise(resolve => setTimeout(resolve, 250)), signal);
        }
    }

    start(records) {
        this.#bytes = 0;
        for (const frame of records) {
            if (frame.image.src) {
                this.#bytes += frame.image.src.size || 0;
                continue;
            }
            const index = frame.image.missing;
            if (!this.#jobs.has(index)) this.#jobs.set(index, {index, frames:[], state:"unloaded"});
            this.#jobs.get(index).frames.push(frame);
        }
        for (const job of this.#jobs.values()) this.#enqueue(job);
        this.resume();
    }

    #enqueue(job) {
        job.state = "queued";
        this.#queue.add(job.index);
    }

    pause() {
        this.#paused = true;
        for (const [index, controller] of this.#running) {
            controller.abort();
            this.#enqueue(this.#jobs.get(index));
        }
        this.#running.clear();
    }

    resume() {
        if (this.#terminal) return;
        this.#paused = false;
        this.pump();
    }

    retry(index) {
        if (this.#terminal) return;
        const job = this.#jobs.get(index);
        if (job?.state === "error") this.#enqueue(job);
        this.prioritize(index, this.#priority);
    }

    prioritize(focus, indices) {
        this.#focus = focus;
        this.#priority = indices;
        if (this.#queue.has(focus) && this.#running.size === 4) {
            const last = [...this.#running.keys()].pop();
            this.#running.get(last).abort();
            this.#running.delete(last);
            this.#enqueue(this.#jobs.get(last));
        }
        this.pump();
    }

    pump() {
        if (this.#paused || this.#callbacks.drawing()) return;
        while (this.#running.size < 4 && this.#queue.size) {
            const index = [this.#focus, ...this.#priority].find(i => this.#queue.has(i))
                ?? this.#queue.values().next().value;
            this.#queue.delete(index);
            const job = this.#jobs.get(index);
            const controller = new AbortController();
            this.#running.set(index, controller);
            job.state = "loading";
            this.#run(job, controller);
        }
    }

    async #run(job, controller) {
        const {index} = job;
        const {signal} = controller;
        try {
            const frame = await this.read(index, signal);
            this.#check(signal);
            job.state = "ready";
            this.#jobs.delete(index);
            this.#running.delete(index);
            this.#callbacks.loaded(job, frame);
        } catch (error) {
            if (signal.aborted) return;
            this.#running.delete(index);
            job.state = "error";
            job.code = error.code || "FRAME_LOAD_FAILED";
            if (["SOURCE_CHANGED","ACCESS_DENIED","LIMIT_EXCEEDED"].includes(job.code)) {
                this.#terminal = true;
                this.pause();
            }
            this.#callbacks.failed(job, !this.#terminal);
        } finally {
            if (!signal.aborted) this.pump();
        }
    }
}
