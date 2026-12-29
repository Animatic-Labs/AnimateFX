"use strict";

// Storage IDs belong to one draft. Server publication never trusts these records.
const AnimateFXDraftStore = (() => {
    const stores = ["projects", "frames", "images"];
    const unique = () => crypto.getRandomValues(new Uint32Array(4)).join("-");
    const range = id => IDBKeyRange.bound([id], [id, []], false, true);
    const validId = n => Number.isSafeInteger(n) && n > 0 && n < 2 ** 48;
    function check(ok) {
        if (!ok) throw new Error("Повреждённый или устаревший черновик");
    }

    function open(legacy = false) {
        return new Promise((resolve, reject) => {
            const req = indexedDB.open(legacy ? "cartoon-drafts" : "cartoon-drafts-v2", 1);
            let blocked = false;
            req.onupgradeneeded = () => {
                const db = req.result;
                const list = db.createObjectStore(legacy ? "list" : "projects", {keyPath:"id"});
                list.createIndex("scope", "scope");
                if (legacy) db.createObjectStore("data");
                else {
                    db.createObjectStore("frames");
                    db.createObjectStore("images");
                }
            };
            req.onsuccess = () => {
                const db = req.result;
                db.onversionchange = () => db.close();
                if (blocked) db.close();
                else resolve(db);
            };
            req.onerror = req.onblocked = () => {
                blocked = true;
                reject(new Error("IndexedDB"));
            };
        });
    }

    function read(req) {
        return new Promise((resolve, reject) => {
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
    }

    function list(db, scope, legacy = false) {
        const name = legacy ? "list" : "projects";
        return read(db.transaction(name).objectStore(name).index("scope").getAll(scope));
    }

    function identity(item) {
        return JSON.stringify([item.scope, item.id, item.version]);
    }

    function metadata(item, limits) {
        const {meta, count} = item;
        check(typeof item.id === "string" && item.id && typeof item.version === "string" && item.version);
        check(count <= limits.maxFrames && meta.fps <= limits.maxFps);
        PpaaaaaFormat.validateMetadata({...meta, title:meta.title === "" ? "Мульт" : meta.title,
            editor:AFX_EDITOR, format_version:PpaaaaaFormat.FORMAT_VERSION, frame_count:count}, AFX_EDITOR.version);
    }

    async function validateImage(blob, meta, accept) {
        await PpaaaaaFormat.validateFrame(blob, meta.width, meta.height, accept);
    }

    function validSource(source) {
        return source && [source.id, source.revision].every(value =>
            typeof value === "string" && value.length > 0 && value.length <= 256) &&
            validId(source.count) && source.count <= PpaaaaaFormat.LIMITS.count;
    }

    async function load(db, item, scope, limits, signal, legacy = false, cache) {
        check(item.scope === scope);
        metadata(item, limits);
        const bound = item.count + 1;
        const tx = db.transaction(legacy ? ["list","data"] : stores);
        const frames = tx.objectStore(legacy ? "data" : "frames");
        const keys = range(item.id);
        const [row, ids, values, imageIds, blobs] = await Promise.all([
            read(tx.objectStore(legacy ? "list" : "projects").get(item.id)),
            read(frames.getAllKeys(keys, bound)), read(frames.getAll(keys, bound)),
            ...(legacy ? [] : [read(tx.objectStore("images").getAllKeys(keys, bound)),
                read(tx.objectStore("images").getAll(keys, bound))])
        ]);
        signal.throwIfAborted();
        check(row?.scope === scope && row.version === item.version && row.count === values.length);
        metadata(row, limits);
        const {count, meta} = row;
        let records, index;
        if (legacy) {
            check(Number.isInteger(row.index) && row.index >= 0 && row.index < count);
            index = row.index;
            records = values.map((url, i) => {
                check(ids[i].length === 2 && ids[i][1] === i);
                return {frameId:i+1, imageId:i+1, src:PpaaaaaFormat.fromDataURL(url)};
            });
        } else {
            check(!row.source || validSource(row.source));
            check(Array.isArray(row.order) && row.order.length === count && new Set(row.order).size === count);
            const byId = new Map(values.map((frame,i) => {
                check(ids[i].length === 2 && ids[i][1] === frame.frameId && validId(frame.frameId));
                return [frame.frameId,frame];
            }));
            const images = new Map(blobs.map((blob,i) => {
                check(imageIds[i].length === 2 && validId(imageIds[i][1]) && blob instanceof Blob);
                return [imageIds[i][1],blob];
            }));
            index = row.order.indexOf(row.active);
            records = row.order.map((id,i) => {
                const f = byId.get(id);
                check(f && f.background === meta.frame_backgrounds[i]);
                if (f.imageId === null) {
                    check(validSource(row.source) && Number.isInteger(f.missing) &&
                        f.missing >= 0 && f.missing < row.source.count);
                    return {...f, src:null};
                }
                check(validId(f.imageId) && images.has(f.imageId));
                return {...f, src:images.get(f.imageId)};
            });
            check(records[index]?.src && row.complete === records.every(f => f.src !== null));
            check(new Set(records.filter(f => f.src).map(f => f.imageId)).size === images.size);
        }
        let total = 0;
        const seen = new Set();
        for (const {src} of records) {
            if (!src) continue;
            check((total += src.size) <= PpaaaaaFormat.LIMITS.total);
            if (!seen.has(src)) {
                signal.throwIfAborted();
                await validateImage(src, meta, bitmap => {
                    signal.throwIfAborted();
                    return cache?.accept(bitmap, src, src === records[index].src);
                });
                seen.add(src);
            }
        }
        signal.throwIfAborted();
        return {row, records, images:records.map(f => f.src), index, meta,
            source:legacy ? null : row.source};
    }

    // Only synchronously enqueue writes inside the IDB callback. A quota error
    // aborts all stores, and the caller advances its version only on complete.
    function change(db, id, update, signal) {
        return new Promise((resolve, reject) => {
            signal?.throwIfAborted();
            const tx = db.transaction(stores, "readwrite");
            const abort = () => { try { tx.abort(); } catch {} };
            signal?.addEventListener("abort", abort, {once:true});
            const projects = tx.objectStore("projects");
            const get = projects.get(id);
            let result;
            get.onsuccess = () => {
                try {
                    result = update(get.result, projects, tx.objectStore("frames"), tx.objectStore("images"));
                } catch { abort(); }
            };
            tx.onabort = tx.oncomplete = event => {
                signal?.removeEventListener("abort", abort);
                if (event.type === "complete") resolve(result);
                else reject(tx.error || new Error("Запись прервана"));
            };
        });
    }

    async function save(db, scope, next, previous, limits, migration, signal) {
        const {records, meta, index, source} = next;
        const count = records.length;
        const id = previous?.row.id ?? (migration ? identity(migration) : unique());
        check(records[index]?.src && (!source || validSource(source)));
        const row = {scope, id, version:unique(), count, meta, time:Date.now(),
            order:records.map(f => f.frameId), active:records[index].frameId,
            complete:records.every(f => f.src !== null),
            source:source ? {id:source.id, revision:source.revision, count:source.count} : null,
            legacy:migration ?? previous?.row.legacy, verified:!migration};
        metadata(row, limits);
        check(row.order.every(validId) && new Set(row.order).size === count);
        check(row.complete || validSource(source));
        const before = new Map(previous?.records.map(f => [f.frameId,f]));
        const oldImages = new Set(previous?.records.map(f => f.imageId));
        const images = new Map();
        let size = 0;
        for (const f of records) {
            if (f.src === null) {
                check(f.imageId === null && Number.isInteger(f.missing) && f.missing >= 0 && f.missing < source.count);
                continue;
            }
            check(validId(f.imageId));
            const blob = await f.src;
            check(blob instanceof Blob && blob.type === "image/png" && blob.size <= PpaaaaaFormat.LIMITS.frame &&
                (size += blob.size) <= PpaaaaaFormat.LIMITS.total);
            check(!images.has(f.imageId) || images.get(f.imageId) === blob);
            images.set(f.imageId, blob);
        }
        const result = await change(db, id, (current, projects, frames, data) => {
            if (migration && current) {
                check(current.scope === scope && identity(current.legacy) === id);
                return current;
            }
            if (current?.version !== previous?.row.version || (current && current.scope !== scope)) return null;
            records.forEach(({frameId,imageId,missing}, i) => {
                const background = meta.frame_backgrounds[i];
                const old = before.get(frameId);
                if (!old || old.imageId !== imageId || old.background !== background || old.missing !== missing)
                    frames.put({frameId,imageId,missing,background}, [id,frameId]);
                before.delete(frameId);
            });
            for (const frameId of before.keys()) frames.delete([id,frameId]);
            for (const [imageId,blob] of images) {
                if (!oldImages.delete(imageId)) data.put(blob, [id,imageId]);
            }
            for (const imageId of oldImages) if (imageId !== null) data.delete([id,imageId]);
            projects.put(row);
            return row;
        }, signal);
        if (!result) return save(db, scope, next, null, limits, null, signal);
        return result;
    }

    async function migrate(db, scope, old, limits, signal) {
        const {id,version} = old.row;
        const row = await save(db, scope, old, null, limits, {id,version,scope}, signal);
        const copy = await load(db, row, scope, limits, signal);
        if (!row.verified) {
            check(copy.index === old.index && JSON.stringify(copy.meta) === JSON.stringify(old.meta));
            for (const [i,src] of old.images.entries()) {
                signal.throwIfAborted();
                check(await AnimateFXFrames.match(src, [[copy.images[i],0]]) === 0);
            }
            await change(db, row.id, (current, projects) => {
                check(current?.version === row.version && current.scope === scope);
                projects.put({...current, verified:true});
            }, signal);
        }
        return copy;
    }

    function remove(db, scope, item) {
        return change(db, item.id, (row, projects, frames, images) => {
            check(row?.scope === scope && row.version === item.version);
            projects.delete(item.id);
            frames.delete(range(item.id));
            images.delete(range(item.id));
        });
    }
    return {open, list, identity, load, save, migrate, remove, validateImage};
})();

function createDrafts({newCache, automatic, restored, recovered, recoverMissing, field, context, snapshot, restoreState, busy, blocked, dirty, stopDrawing, drawing, limits}) {
    const status = field("draft-status");
    const saving = "Сохранение...";
    const picker = field("draft-picker");
    const {owner, project} = context ?? status.dataset;
    const scope = owner + "/" + project;
    const store = AnimateFXDraftStore;
    const retry = field("draft-retry");
    const fetchButton = field("draft-fetch");
    const warning = field("draft-warning");
    let previous, deferred, db, legacy, finished = false, recovering = false;
    let pending = Promise.resolve(), queued;
    let session, timer, offered = false, navigationSnapshot;

    function localError() {
        status.textContent = "Не удалось сохранить в браузере. Проверьте свободное место и не закрывайте вкладку.";
        retry.hidden = false;
    }

    function same(a, b) {
        return a && a.records.length === b.records.length &&
            a.records.every((f, i) => f.frameId === b.records[i].frameId && f.src === b.records[i].src) &&
            (a.meta.sound?.files ?? []).every((file,i)=>file===b.meta.sound?.files[i]) &&
            JSON.stringify(a.meta) === JSON.stringify(b.meta);
    }

    function confirmed(next) {
        retry.hidden = true;
        status.textContent = next.images.includes(null)
            ? "Правки сохранены. Для полного восстановления потребуется интернет."
            : "Сохранено в браузере";
    }

    function checkpoint(force = false) {
        if (!db || finished || drawing() || (!force && (blocked() || !dirty()))) return;
        const next = snapshot();
        const matches = saved => saved?.index === next.index && same(saved, next) &&
            JSON.stringify(saved.source) === JSON.stringify(next.source);
        if (matches(queued)) return;
        if (!queued && previous?.row && matches(previous)) {
            confirmed(next);
            return;
        }
        queued = next;
        const handle = db;
        if (status.textContent !== saving) status.textContent = saving;
        pending = pending.then(async () => {
            const row = await store.save(handle, scope, next, previous?.row ? previous : null, limits());
            previous = {...next,row};
            deferred = null;
            if (queued === next && !finished && !drawing() && same(next, snapshot())) confirmed(next);
        }).catch(localError).finally(() => {
            if (queued === next) queued = null;
        });
    }

    async function saveCurrent() {
        if (!db || finished || blocked()) throw Error("DRAFT_UNAVAILABLE");
        stopDrawing();
        const next = snapshot();
        checkpoint(true);
        await pending;
        const current = snapshot();
        const matches = saved => saved?.index === next.index && same(saved, next) &&
            JSON.stringify(saved.source) === JSON.stringify(next.source);
        if (!previous?.row?.complete || !matches(previous) || !matches(current))
            throw Error("DRAFT_UNAVAILABLE");
        navigationSnapshot = next;
        return {id:previous.row.id, version:previous.row.version};
    }

    async function recoverRegistration(signal) {
        const requested = context.recover;
        if (!requested || !db) return false;
        const origin = requested.owner + "/" + project;
        if (origin === scope) throw Error("DRAFT_UNAVAILABLE");
        const items = await store.list(db, origin);
        const item = items.find(row => row.verified && row.id === requested.id &&
            row.version === requested.version && row.complete);
        if (!item || dirty() || blocked()) throw Error("DRAFT_UNAVAILABLE");
        busy(true);
        let cache = newCache();
        try {
            const saved = await store.load(db, item, origin, limits(), signal, false, cache);
            const row = await store.save(db, scope, saved, null, limits(), null, signal);
            await restoreState(saved, signal, cache);
            cache = null;
            previous = {...snapshot(), row};
            confirmed(previous);
            recovered();
            return true;
        } finally {
            cache?.close();
            busy(false);
            if (!signal.aborted) restored();
        }
    }

    function partialNotice(next) {
        fetchButton.hidden = automatic() || !next.images.includes(null);
        warning.textContent = fetchButton.hidden ? "" :
            "Доступны только загруженные кадры. До восстановления пропусков просмотр, экспорт и публикация недоступны.";
    }

    async function recover() {
        if (recovering || fetchButton.hidden || blocked() || drawing()) return;
        const {signal} = session;
        recovering = fetchButton.disabled = true;
        try {
            await recoverMissing(signal);
            signal.throwIfAborted();
            partialNotice(snapshot());
        } catch (error) {
            if (!signal.aborted) warning.textContent = error.code === "SOURCE_CHANGED"
                ? "Ревизия исходника недоступна. Черновик сохранён отдельно. Откройте нужную версию или перенесите свои рисунки в новый проект, если это разрешено."
                : "Не удалось загрузить кадры. Проверьте связь и доступ к исходнику.";
        } finally {
            recovering = fetchButton.disabled = false;
            if (!signal.aborted) checkpoint();
        }
    }
    fetchButton.onclick = recover;
    retry.onclick = () => {
        if (blocked() || drawing()) return;
        if (db && deferred && same(previous, snapshot())) {
            restore({...deferred, old:true}, false);
        } else if (db) checkpoint(true);
        else {
            disconnect();
            connect();
        }
    };

    async function restore(item, backup) {
        const {signal} = session;
        busy(true);
        picker.inert = true;
        let cache = newCache();
        try {
            await pending;
            signal.throwIfAborted();
            let saved = await store.load(item.old ? legacy : db, item, scope, limits(), signal, item.old, cache);
            let detached = !!item.old;
            if (item.old && db && !backup) {
                try {
                    saved = await store.migrate(db, scope, saved, limits(), signal);
                    detached = false;
                } catch {
                    signal.throwIfAborted();
                    localError();
                }
            }
            await restoreState(saved, signal, cache);
            cache = null;
            deferred = detached && !backup ? item : null;
            previous = {...snapshot(), row:detached ? null : saved.row};
            retry.hidden = true;
            partialNotice(previous);
            if (detached && !backup) {
                status.textContent = "Копия не перенесена. Исходник сохранён. Проверьте свободное место.";
                retry.hidden = false;
            } else status.textContent = backup ? "Открыта резервная копия" : "Черновик восстановлен";
            picker.close();
        } catch {
            if (!signal.aborted) {
                alert("Не удалось открыть черновик. Он остался в браузере.");
                if (picker.open) await offer(signal).catch(localError);
            }
        } finally {
            cache?.close();
            picker.inert = false;
            busy(false);
            if (!signal.aborted) restored();
        }
    }

    async function offer(signal) {
        const [modern, old] = await Promise.all([
            db ? store.list(db, scope) : [], legacy ? store.list(legacy, scope, true) : []
        ]);
        if (signal.aborted || dirty() || blocked() || finished || previous) return;
        const items = modern.filter(row => row.verified === true).map(row => ({...row,old:false}));
        const migrated = new Set(items.filter(row => row.legacy).map(row => store.identity(row.legacy)));
        const backups = [];
        for (const row of old) {
            (migrated.has(store.identity(row)) ? backups : items).push({...row,old:true});
        }
        const list = field("draft-list");
        list.replaceChildren();
        const append = (parent, item, backup = false) => {
            const row = document.createElement("p");
            const open = document.createElement("button");
            open.className = "btn btn-primary me-2";
            open.textContent = (item.meta?.title || "Без названия") + " · кадров " + item.count +
                " · " + new Date(item.time).toLocaleString() +
                (item.old ? " · старая копия" : item.complete ? "" : " · нужен исходник");
            open.onclick = () => { if (!blocked()) restore(item, backup); };
            row.append(open);
            if (!item.old) {
                const discard = document.createElement("button");
                discard.className = "btn btn-outline-danger";
                discard.textContent = "Удалить";
                discard.onclick = async () => {
                    if (blocked() || !confirm("Удалить этот черновик из браузера?")) return;
                    try {
                        await store.remove(db, scope, item);
                        await offer(signal);
                    } catch { alert("Не удалось удалить черновик. Обновите список."); }
                };
                row.append(discard);
            }
            parent.append(row);
        };
        items.sort((a,b) => b.time - a.time).forEach(item => append(list, item));
        if (backups.length) {
            const details = document.createElement("details");
            const label = document.createElement("summary");
            label.textContent = "Показать резервные копии";
            details.append(label);
            backups.forEach(item => append(details, item, true));
            list.append(details);
        }
        if (!items.length && !backups.length) picker.close();
        else if (!picker.open) picker.showModal();
    }

    function flush() {
        stopDrawing();
        if (dirty()) checkpoint(true);
    }

    async function connect() {
        if (session && !session.signal.aborted) return;
        session = new AbortController();
        const {signal} = session;
        const listener = {signal};
        window.addEventListener("online", recover, listener);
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
            const [handle, old] = await Promise.all([store.open().catch(() => null), store.open(true).catch(() => null)]);
            if (signal.aborted) { handle?.close(); old?.close(); return; }
            db = handle;
            legacy = old;
            if (!db) localError();
            if (!legacy) warning.textContent = "Старые черновики временно недоступны.";
            if (db && deferred && same(previous, snapshot())) await restore(deferred, false);
            else if (dirty()) checkpoint();
            else if (!offered && !picker.open) {
                try {
                    if (!await recoverRegistration(signal)) await offer(signal);
                } catch {
                    if (!signal.aborted) {
                        localError();
                        warning.textContent = "Не удалось перенести черновик. Проверьте гостевые черновики в том же браузере.";
                        await offer(signal);
                    }
                }
            }
            offered = true;
        } catch { if (!signal.aborted) localError(); }
    }

    function closeAfterSave() {
        const handle = db;
        legacy?.close();
        legacy = null;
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
        if (finished && db && previous?.row && same(previous, snapshot())) {
            try { await store.remove(db, scope, previous.row); previous = null; }
            catch { status.textContent = "Не удалось удалить локальную копию"; }
        }
    }

    async function beforeImport(signal) {
        if (dirty()) checkpoint(true);
        await pending;
        signal?.throwIfAborted();
        fetchButton.hidden = retry.hidden = true;
        warning.textContent = status.textContent = "";
        previous = deferred = null;
        finished = false;
    }

    function resume() {
        if (!status.textContent || status.textContent === "Сохранено в браузере" ||
            status.textContent.startsWith("Правки сохранены.")) {
            status.textContent = saving;
        }
        if (!finished) return;
        finished = false;
        // A new edit during publication belongs to a fresh draft. Reset only
        // after the old transaction has finished updating its ID and version.
        pending = pending.then(() => {
            previous = null;
        });
    }
    return {checkpoint, snapshot, same, published, beforeImport, connect, disconnect, resume, saveCurrent,
        get savedForNavigation() {
            if (!navigationSnapshot || drawing()) return false;
            const next = snapshot();
            return same(navigationSnapshot, next) && navigationSnapshot.index === next.index &&
                JSON.stringify(navigationSnapshot.source) === JSON.stringify(next.source);
        },
        get complete() { return previous?.row?.complete === true; }};
}
