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
    let queued;
    function checkpoint(force = false) {
        if (!db || finished || (!force && (blocked() || !dirty()))) return;
        const next = snapshot();
        if (same(queued, next)) return;
        if (!queued && same(previous, next)) {
            status.textContent = "Сохранено в браузере";
            return;
        }
        queued = next;
        const handle = db;
        status.textContent = "Сохраняем в браузере…";
        // Serialize preparation too. An older encode must never commit after a newer one.
        pending = pending.then(() => save(handle, next)).catch(localError).finally(() => {
            if (queued === next) queued = null;
        });
    }

    async function save(handle, next, full = false) {
        const before = full ? null : previous;
        const expected = version;
        const key = full ? unique() : id;
        const revision = unique();
        // Keep v1 readable by old editors. Never await FileReader inside a live transaction.
        const strings = new Map();
        for (const [i, source] of next.images.entries()) {
            if (source !== before?.images[i]) {
                strings.set(i, await PpaaaaaFormat.toDataURL(await source));
            }
        }
        const conflict = await new Promise((resolve, reject) => {
            const tx = handle.transaction(stores, "readwrite");
            const list = tx.objectStore("list");
            const check = list.get(key);
            let retry = false;
            check.onsuccess = () => {
                if ((check.result?.version ?? null) !== (full ? null : expected)) {
                    retry = true;
                    return;
                }
                try {
                    const data = tx.objectStore("data");
                    for (const [i, src] of strings) data.put(src, [key, i]);
                    if (check.result && next.images.length < check.result.count) {
                        data.delete(IDBKeyRange.bound([key, next.images.length], [key, 5000]));
                    }
                    list.put({id:key, scope, version:revision, time:Date.now(),
                        meta:next.meta, index:next.index, count:next.images.length});
                } catch {
                    tx.abort();
                }
            };
            tx.oncomplete = () => resolve(retry);
            tx.onabort = reject;
        });
        if (conflict) return save(handle, next, true);
        id = key;
        version = revision;
        previous = next;
        if (queued === next && !finished && !drawing() && same(next, snapshot())) {
            status.textContent = "Сохранено в браузере";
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
            await pending;
            signal.throwIfAborted();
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
                closeAfterSave();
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

    function closeAfterSave() {
        const handle = db;
        if (handle) pending.then(() => handle.close());
    }

    function disconnect() {
        flush();
        session?.abort();
        clearInterval(timer);
        closeAfterSave();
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
        if (status.textContent === "Сохранено в браузере") status.textContent = "";
        if (!finished) return;
        finished = false;
        // A new edit during publication belongs to a fresh draft. Reset only
        // after the old transaction has finished updating its ID and version.
        pending = pending.then(() => {
            id = unique();
            version = previous = null;
        });
    }
    return {checkpoint, snapshot, same, published, beforeImport, connect, disconnect, resume};
}
