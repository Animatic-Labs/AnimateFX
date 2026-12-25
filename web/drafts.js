"use strict";
function createDrafts({field, context, snapshot, restoreState, busy, blocked, dirty, stopDrawing, drawing, limits}) {
    const status = field("draft-status");
    const picker = field("draft-picker");
    const {owner, project} = context ?? status.dataset;
    const scope = owner + "/" + project;
    const unique = () => crypto.getRandomValues(new Uint32Array(4)).join("-");
    let id = unique(), version = null, previous, db, finished = false;
    const stores = ["list", "data"];

    function frameRange(key) {
        return IDBKeyRange.bound([key, 0], [key, 5000]);
    }

    function openDatabase() {
        return new Promise((resolve, reject) => {
            const request = indexedDB.open("cartoon-drafts", 1);
            request.onupgradeneeded = () => {
                const list = request.result.createObjectStore("list", {keyPath: "id"});
                list.createIndex("scope", "scope");
                request.result.createObjectStore("data");
            };
            request.onsuccess = () => resolve(request.result);
            request.onerror = request.onblocked = () => reject(new Error("IndexedDB"));
        });
    }

    function read(request) {
        return new Promise((resolve, reject) => {
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
        });
    }

    function localError() {
        status.textContent = "Не удалось сохранить в браузере. Не закрывайте вкладку до сохранения на сайте.";
    }

    function same(a, b) {
        return a && a.images.length === b.images.length &&
            a.images.every((src, i) => src === b.images[i]) &&
            JSON.stringify(a.meta) === JSON.stringify(b.meta);
    }

    let pending = Promise.resolve();
    function checkpoint(force = false) {
        if (finished || (!force && (blocked() || !dirty()))) return;
        const next = snapshot();
        if (!force && same(previous, next)) return;
        if (!db) return;
        const revision = unique();
        const expected = version;
        const before = previous;
        version = revision;
        previous = next;
        status.textContent = "Сохраняем в браузере…";
        try {
            const tx = db.transaction(stores, "readwrite");
            const list = tx.objectStore("list");
            const check = list.get(id);
            check.onsuccess = () => {
                // A second tab may have continued the same draft.
                const incremental = check.result && check.result.version === expected;
                if (check.result && !incremental) id = unique();
                const data = tx.objectStore("data");
                next.images.forEach((src, i) => {
                    if (!incremental || src !== before.images[i]) data.put(src, [id, i]);
                });
                if (incremental && next.images.length < check.result.count) {
                    data.delete(IDBKeyRange.bound([id, next.images.length], [id, 5000]));
                }
                list.put({id, scope, version: revision, time: Date.now(),
                    meta: next.meta, index: next.index, count: next.images.length});
            };
            pending = new Promise(resolve => {
                tx.addEventListener("complete", resolve);
                tx.addEventListener("abort", resolve);
            });
            tx.oncomplete = () => {
                if (version === revision && !finished) status.textContent = "Сохранено в браузере";
            };
            tx.onabort = localError;
        } catch {
            localError();
        }
    }

    function remove(item) {
        return new Promise((resolve, reject) => {
            const tx = db.transaction(stores, "readwrite");
            const list = tx.objectStore("list");
            const request = list.get(item.id);
            request.onsuccess = () => {
                if (request.result?.version !== item.version) return;
                list.delete(item.id);
                tx.objectStore("data").delete(frameRange(item.id));
            };
            tx.oncomplete = resolve;
            tx.onabort = reject;
        });
    }

    async function restore(item) {
        const {signal} = session;
        busy(true);
        try {
            const tx = db.transaction(stores);
            const [current, images] = await Promise.all([
                read(tx.objectStore("list").get(item.id)),
                read(tx.objectStore("data").getAll(frameRange(item.id)))
            ]);
            const {meta, index, count} = current;
            if (current.scope !== scope || count !== images.length || !Number.isInteger(index) ||
                index < 0 || index >= count || count > limits().maxFrames ||
                meta.fps > limits().maxFps) throw new Error();
            if (!images.length || images.length > 5000 ||
                !images.every(src => typeof src === "string" && src.startsWith("data:image/png;base64,")) ||
                !Number.isInteger(meta.width) || !Number.isInteger(meta.height) ||
                meta.width < 1 || meta.width > 3000 || meta.height < 1 || meta.height > 2000 ||
                meta.frame_backgrounds.length !== images.length) throw new Error();
            await restoreState(images, meta, index, signal);
            id = item.id;
            version = current.version;
            previous = snapshot();
            status.textContent = "Черновик восстановлен";
            picker.close();
        } catch {
            if (!signal.aborted) alert("Не удалось открыть черновик. Он остался в браузере.");
        } finally {
            busy(false);
        }
    }

    function offer(items) {
        const list = field("draft-list");
        for (const item of items.sort((a, b) => b.time - a.time)) {
            const row = document.createElement("p");
            const open = document.createElement("button");
            open.className = "btn btn-primary me-2";
            open.textContent = (item.meta.title || "Без названия") + " · кадров " + item.count +
                " · " + new Date(item.time).toLocaleString();
            open.onclick = () => { if (!blocked()) restore(item); };
            const discard = document.createElement("button");
            discard.className = "btn btn-outline-danger";
            discard.textContent = "Удалить";
            discard.onclick = async () => {
                if (blocked() || !confirm("Удалить этот черновик из браузера?")) return;
                try {
                    await remove(item);
                    row.remove();
                    if (!list.children.length) picker.close();
                } catch { alert("Не удалось удалить черновик"); }
            };
            row.append(open, discard);
            list.append(row);
        }
        if (items.length) picker.showModal();
    }

    let session, timer, offered = false;
    function flush() {
        stopDrawing();
        if (dirty()) checkpoint(true);
    }

    async function connect() {
        if (session && !session.signal.aborted) return;
        session = new AbortController();
        const {signal} = session;
        const listener = {signal};
        window.addEventListener("mouseup", stopDrawing, listener);
        window.addEventListener("blur", flush, listener);
        window.addEventListener("pagehide", event => {
            flush();
            if (event.persisted) {
                clearInterval(timer);
                db?.close();
                db = null;
            }
        }, listener);
        window.addEventListener("pageshow", event => {
            if (event.persisted) {
                session.abort();
                connect();
            }
        }, listener);
        window.addEventListener("beforeunload", flush, {signal, capture:true});
        document.addEventListener("visibilitychange", () => { if (document.hidden) flush(); }, listener);
        timer = setInterval(() => { if (!drawing()) checkpoint(); }, 500);
        try {
            const handle = await openDatabase();
            if (signal.aborted) { handle.close(); return; }
            db = handle;
            db.onversionchange = () => handle.close();
            const list = db.transaction("list").objectStore("list");
            const items = await read(list.index("scope").getAll(scope));
            if (signal.aborted) return;
            if (dirty()) checkpoint();
            else if (!offered && !version && !finished && !picker.open && !blocked()) {
                field("draft-list").replaceChildren();
                offer(items);
            }
            offered = true;
        } catch { if (!signal.aborted) localError(); }
    }

    function disconnect() {
        flush();
        session?.abort();
        clearInterval(timer);
        db?.close();
        db = null;
        if (picker.open) picker.close();
    }

    async function published() {
        finished = true;
        await pending;
        if (finished && db && version) {
            try { await remove({id, version}); }
            catch { status.textContent = "Не удалось удалить локальную копию"; }
        }
    }

    async function beforeImport(signal) {
        if (dirty()) checkpoint(true);
        await pending;
        signal?.throwIfAborted();
        id = unique();
        version = null;
        previous = null;
        finished = false;
    }

    function resume() {
        if (!finished) return;
        finished = false;
        id = unique();
        version = previous = null;
    }
    return {checkpoint, snapshot, same, published, beforeImport, connect, disconnect, resume};
}
