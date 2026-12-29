"use strict";
const AFX_EDITOR = Object.freeze({name: "Animate FX", version: "1.3.0"});

// One closure per component.
function createAnimateEditor(root, host, config, emit = () => {}) {
const field = id => root.getElementById(id);
const afxVersion = field("afx-version");
if (afxVersion) {
    afxVersion.textContent = AFX_EDITOR.version;
    field("afx-credit").textContent = AFX_EDITOR.name + " " + AFX_EDITOR.version;
}

let drawCanvas = field('draw-canvas');
let drawCtx = drawCanvas.getContext('2d');
let bgCanvas = field('background-canvas');
let bgCtx = bgCanvas.getContext('2d');

let drawing = false;
// Theme changes must never recolour an imported, restored or edited frame.
let pristine = true;

const project = new AnimateFXProject();
let displayedImage = null;

let currentTool = 'pencil';
let currentColor = '#000000';
let brushSize = 20; // начальный размер кисти
let playing = false;
let playInterval = null;
let previewGeneration = 0;
let fps = 10;
let fileBusy = false;
let initialized = false;

// Элементы управления
const addFrameBtn = field('add-frame');
const deleteFrameBtn = field('delete-frame');
const previewBtn = field('preview-btn');
const saveBtn = field('save-btn');
const pencilTool = field('pencil-tool');
const eraserTool = field('eraser-tool');
const sizeBtns = root.querySelectorAll('.size-btn');
const framesStrip = field('frames-strip');
const dialog = field("saveModal");
for (const close of dialog.querySelectorAll("[data-close]"))
    close.addEventListener("click", () => dialog.close());
dialog.addEventListener("close", () => saveBtn.focus());
const confirmSave = field('confirm-save');
const modalTitleInput = field('modal-title');
const bgToggleBtn = field('bg-toggle');
const inkBtn = root.querySelector('.color-btn.ink-color');

const BLACK = '#000000';
const WHITE = '#ffffff';


// ========== Вспомогательные функции ==========

// Цвет "чернил", который виден на данном фоне
function contrastColor(bg) {
    const luminance = channels(bg).map(c => c / 255).map(c =>
        c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
    return luminance[0]*0.2126 + luminance[1]*0.7152 + luminance[2]*0.0722 > 0.179
        ? BLACK : WHITE;
}

function currentBg() {
    return project.current?.background ?? WHITE;
}



// Показать фон текущего кадра: подложка холста (CSS-переменная в
// editor.css) и кнопка "чернил" в палитре - контрастный к фону цвет. Если
// кисть рисовала чернилами прошлого фона, она переходит на новые.
function applyBackground() {
    const bg = currentBg();
    const ink = contrastColor(bg);
    const oldInk = inkBtn.dataset.color;
    workspace.style.setProperty('--canvas-bg', bg);
    field('bg-swatch').style.fill = bg;
    inkBtn.dataset.color = ink;
    inkBtn.style.background = ink;
    inkBtn.title = "Контрастные чернила для фона кадра · " + (ink === WHITE ? "белые" : "чёрные");
    inkBtn.setAttribute("aria-label", inkBtn.title);
    if (ink !== oldInk && (currentColor === oldInk || currentColor === bg)) currentColor = ink;
    refreshColors();
}

// Перекрасить чернила текущего кадра (from -> to, чёрное <-> белое) при
// смене его фона, чтобы рисунок остался виден. Цветные штрихи не трогаем;
// сглаженные края чернил - тот же RGB с меньшей альфой, их тоже красим.
function recolorInk(from, to) {
    const fromV = from === BLACK ? 0 : 255;
    const toV = to === BLACK ? 0 : 255;
    const image = drawCtx.getImageData(0, 0, drawCanvas.width, drawCanvas.height);
    const d = image.data;
    for (let i = 0; i < d.length; i += 4) {
        if (d[i + 3] !== 0 &&
            Math.abs(d[i] - fromV) <= 8 &&
            Math.abs(d[i + 1] - fromV) <= 8 &&
            Math.abs(d[i + 2] - fromV) <= 8) {
            d[i] = d[i + 1] = d[i + 2] = toV;
        }
    }
    drawCtx.putImageData(image, 0, 0);
}

const loadImage = AnimateFXFrames.load;

function encodingError() {
    report("encode", fault("FRAME_LOAD_FAILED"));
    if (fileStatus) fileStatus.textContent = "Не удалось сохранить рисунок. Отмените правку клавишей Z или повторите штрих.";
}

// Commit one stroke or background change as one undoable edit.
const layerList = field("layer-list");
const defaultLayer = name => ({name,visible:true,locked:false,opacity:100,blend:"source-over"});
const stack = () => project.layers ?? [defaultLayer("Слой 1")];
const cells = frame => frame.cells ?? Array(stack().length).fill(null);
let surfaces = [], dragLayer = null;
const ink = () => project.layers ? surfaces[project.activeLayer].getContext("2d") : drawCtx;

function surface() {
    const canvas = document.createElement("canvas");
    canvas.width = drawCanvas.width;
    canvas.height = drawCanvas.height;
    return canvas;
}

async function cellImage(url) {
    if (!url) return null;
    const image = new Image();
    image.src = url;
    await image.decode();
    return image;
}

function composite(ctx,layers,images) {
    ctx.save();
    ctx.clearRect(0,0,ctx.canvas.width,ctx.canvas.height);
    layers.forEach((layer,i) => {
        if (!layer.visible || !images[i]) return;
        ctx.globalAlpha = layer.opacity / 100;
        ctx.globalCompositeOperation = layer.blend;
        ctx.drawImage(images[i],0,0);
    });
    ctx.restore();
}

async function prepareLayers(frame,generation) {
    const images = await Promise.all(cells(frame).map(cellImage));
    if (generation !== frameLoadGeneration || playing || frame !== project.current) return false;
    const active = surface();
    const index = project.activeLayer;
    if (images[index]) active.getContext("2d").drawImage(images[index],0,0);
    images[index] = active;
    surfaces = images;
    composite(drawCtx,stack(),images);
    displayedImage = frame.image;
    return true;
}

async function layerAction(action,index=project.activeLayer,value) {
    if (!editable() || !project.complete) {
        renderLayers();
        return;
    }
    stopDrawing();
    const layers = stack().slice();
    const current = layers[index];
    if (["add","before","copy"].includes(action) && layers.length >= 16) return;
    if (action === "delete" && (layers.length === 1 || current.locked)) return;
    if (action === "merge" && (!index || current.locked || layers[index-1].locked ||
        !current.visible || !layers[index-1].visible)) return;
    if (action === "select") {
        project.activeLayer = index;
        displayedImage = null;
        return showCurrent();
    }
    busy(true,"Обновление слоёв…");
    try {
        let active = index;
        const old = layers.slice();
        const order = layers.map((_,i)=>i);
        if (action === "set") layers[index] = {...current,...value};
        if (action === "move") {
            layers.splice(value,0,...layers.splice(index,1));
            order.splice(value,0,...order.splice(index,1));
            active = value;
        }
        if (["copy","before","add"].includes(action)) {
            active = index + Number(action !== "before");
            layers.splice(active,0,action === "copy"
                ? {...current,name:current.name.slice(0,50)+" (копия)"}
                : defaultLayer("Слой "+(layers.length+1)));
            order.splice(active,0,action === "copy" ? index : -1);
        }
        if (action === "delete" || action === "merge") {
            layers.splice(index,1);
            order.splice(index,1);
            active = Math.max(0,index-1);
            if (action === "merge") layers[active] = defaultLayer(layers[active].name);
        }
        let bytes = 0;
        const rows = [], images = [], output = surface();
        const ctx = output.getContext("2d");
        const redraw = !["add","before"].includes(action) &&
            (action !== "set" || !("name" in value || "locked" in value));
        for (const frame of project.ordered()) {
            const prior = project.layers ? cells(frame) : [await PpaaaaaFormat.toDataURL(await frame.image.src)];
            const row = order.map(i=>prior[i] ?? null);
            if (action === "merge" && (prior[index] || prior[index-1])) {
                composite(ctx,old.slice(index-1,index+1),
                    await Promise.all(prior.slice(index-1,index+1).map(cellImage)));
                row[active] = output.toDataURL();
            }
            bytes += row.reduce((sum,url)=>sum+(url?.length ?? 0),0);
            if (bytes > PpaaaaaFormat.LIMITS.frame) {
                busy(false,"Слои занимают больше 32 МиБ");
                return;
            }
            rows.push(row);
            if (redraw) {
                composite(ctx,layers,await Promise.all(row.map(cellImage)));
                images.push(Promise.resolve(await AnimateFXFrames.encode(output)));
            }
        }
        project.setLayers(layers,active,rows,redraw ? images : null);
        displayedImage = null;
        markChanged();
        await showCurrent();
        busy(false);
    } catch (error) {
        busy(false,"Не удалось обновить слои");
        encodingError();
    }
}

function renderLayers() {
    const layers = stack(), active = project.activeLayer, layer = layers[active];
    field("layer-delete").disabled = layers.length === 1 || layer.locked;
    field("layer-merge").disabled = !active || layer.locked || layers[active-1].locked ||
        !layer.visible || !layers[active-1].visible;
    field("layer-copy").disabled = field("layer-add").disabled = layers.length >= 16;
    const scrollTop = layerList.scrollTop;
    layerList.replaceChildren();
    layers.forEach((item,i) => {
        const row = document.createElement("div");
        row.className = "layer-row"+(active === i ? " active" : "");
        row.innerHTML = '<button type="button" draggable="true" title="Выбрать или перетащить слой">⠿ '+(i+1)+'</button>'+
            '<input type="text" maxlength="60" aria-label="Название слоя">'+
            '<label><input type="checkbox">Виден</label><label><input type="checkbox">Замок</label>'+
            '<input type="range" min="0" max="100" aria-label="Непрозрачность"><output></output>'+
            '<select aria-label="Наложение"></select>';
        const [handle,name,visible,locked,opacity,output,blend] = row.querySelectorAll("button,input,output,select");
        name.value = item.name;
        visible.checked = item.visible;
        locked.checked = item.locked;
        opacity.value = item.opacity;
        opacity.oninput = () => output.textContent = opacity.value+"%";
        opacity.oninput();
        ["Обычный","Умножение","Экран","Перекрытие","Затемнение","Осветление","Разница","Добавление"]
            .forEach((label,j)=>blend.add(new Option(label,PpaaaaaFormat.blends[j])));
        blend.value = item.blend;
        const set = patch => layerAction("set",i,patch);
        name.onchange = () => set({name:name.value.trim() || item.name});
        visible.onchange = () => set({visible:visible.checked});
        locked.onchange = () => set({locked:locked.checked});
        opacity.onchange = () => set({opacity:Number(opacity.value)});
        blend.onchange = () => set({blend:blend.value});
        row.onclick = e => {
            if (e.target === row || e.target === handle) layerAction("select",i);
        };
        handle.ondragstart = e => { dragLayer = i; e.dataTransfer.setData("text/plain",String(i)); };
        handle.ondragend = () => { dragLayer = null; };
        row.ondragover = e => e.preventDefault();
        row.ondrop = e => {
            e.preventDefault();
            if (dragLayer !== null && dragLayer !== i) layerAction("move",dragLayer,i);
            dragLayer = null;
        };
        layerList.prepend(row);
        if (i === active) handle.setAttribute("aria-pressed","true");
    });
    layerList.scrollTop = scrollTop;
    const selected = layerList.querySelector(".active");
    const top = selected.offsetTop - layerList.offsetTop;
    if (top < layerList.scrollTop) layerList.scrollTop = top;
    else if (top + selected.offsetHeight > layerList.scrollTop + layerList.clientHeight)
        layerList.scrollTop = top + selected.offsetHeight - layerList.clientHeight;
}
for (const action of ["add","copy","delete","merge"]) field("layer-"+action).onclick = () => layerAction(action);
field("layer-undo").onclick = () => undo();
field("layer-redo").onclick = () => undo(true);

function saveCurrentFrame(background = currentBg()) {
    let row;
    if (project.layers) {
        row = cells(project.current).slice();
        row[project.activeLayer] = ink().canvas.toDataURL();
        composite(drawCtx,stack(),surfaces);
    }
    project.draw(AnimateFXFrames.encode(drawCanvas), background,row);
    project.watchEncoding(encodingError);
    displayedImage = project.current.image;
    markChanged();
    updateCurrentThumbnail();
}

// ========== Миниатюры кадров ==========
// В полосе кадров - уменьшенные копии, а не сами кадры 3000x2000:
// браузер держит картинки распакованными (~24 МБ на кадр), и на длинном
// мульте полоса съедала гигабайты памяти - вкладка могла упасть вместе с
// нарисованным.
const THUMB_W = 120;
const THUMB_H = 80;
const thumbCanvas = document.createElement('canvas');
thumbCanvas.width = THUMB_W;
thumbCanvas.height = THUMB_H;
const thumbCtx = thumbCanvas.getContext('2d');
let thumbGeneration = 0;
let cache = newCache();

function prioritySources() {
    if (!project.length) return [];
    const frames = [project.current];
    if (playing) {
        for (let i=1; i<=2; i++) frames.push(project.at((project.index+i)%project.length));
    }
    frames.push(...project.onion);
    return frames.map(frame => frame.image.src);
}

function newCache() {
    return new AnimateFXImageCache(makeThumbnail, prioritySources);
}

function makeThumbnail(img) {
    thumbCtx.clearRect(0, 0, THUMB_W, THUMB_H);
    thumbCtx.drawImage(img, 0, 0, THUMB_W, THUMB_H);
    // toBlob snapshots the small canvas immediately. Only the 120x80 copy
    // is encoded for the timeline, outside the input handler.
    return AnimateFXFrames.encode(thumbCanvas).then(PpaaaaaFormat.toDataURL).catch(() => null);
}

let thumbQueue = Promise.resolve();
function setThumb(img, image) {
    const {src, imageId} = image;
    img.dataset.imageId = imageId;
    const binding = bindings.get(img);
    const needed = () => binding.generation === thumbGeneration && bindings.get(img) === binding &&
        project.byId(binding.frame.frameId)?.revision === binding.frame.revision && root.contains(img) &&
        img.dataset.imageId === String(imageId);
    img.removeAttribute("src");
    const apply = url => {
        if (url && needed()) img.src = url;
    };
    const small = cache.thumbnail(src);
    if (small) {
        small.then(apply);
        return;
    }
    thumbQueue = thumbQueue.then(async () => {
        if (!needed()) return;
        await cache.ensure(src, needed, false);
        if (needed()) apply(await cache.thumbnail(src));
    }).catch(() => {});
}

function updateCurrentThumbnail() {
    const {image, frameId} = project.current;
    cache.remember(image.src, drawCanvas);
    const thumb = thumbNodes.get(frameId);
    if (thumb) bindSlot(thumb.parentElement, project.index, true);
}

// The last displayed frame stays selected while a requested frame is missing.
// Never let a stroke intended for the pending selection reach that canvas.
let loader = null, wanted = null, announced = false, completed = false;
let lastProgress = "", sourceOriginal = false;
const loadStatus = field("load-status");
const loadErrors = field("frame-errors");
const thumbNodes = new Map();

function editable() {
    return initialized && !fileBusy && !playing && wanted === null &&
        displayedImage === project.current.image;
}

function progress() {
    if (!initialized || !announced) return;
    const loaded = project.loadedCount, total = project.length;
    const complete = loaded === total;
    const key = loaded + "/" + total;
    if (lastProgress !== key) {
        lastProgress = key;
        emit("load-progress", {loaded,total});
    }
    loadStatus.hidden = complete;
    if (!complete) loadStatus.textContent = "Загружено кадров " + key +
        (wanted !== null ? ". Ожидание выбранного кадра." : "");
    previewBtn.disabled = fileBusy || (!complete && !loader);
    exportBtn.disabled = fileBusy || !complete;
    confirmSave.disabled = fileBusy || !complete || !!publication;
    if (complete && !completed) {
        completed = true;
        emit("load-complete", {loaded,total});
        if (loader && formChanged) drafts.checkpoint();
    }
}

function announce() {
    if (!initialized || announced || !connected) return;
    announced = true;
    emit("project-ready", {frameCount:project.length});
    progress();
}

function prioritize() {
    if (!loader || completed) return;
    const priorities = [];
    function add(frame) {
        if (frame?.image.src === null) priorities.push(frame.image.missing);
    }
    project.onion.forEach(add);
    const current = project.index;
    if (playing) {
        for (let i=1; i<=3; i++) add(project.at((current+i)%project.length));
    }
    const start = Math.floor(framesStrip.scrollLeft / STEP);
    const end = Math.min(project.length, start + Math.ceil(framesStrip.clientWidth/STEP) + 1);
    for (let i=start; i<end; i++) add(project.at(i));
    add(project.at(current-1));
    add(project.at(current+1));
    loader.prioritize(project.byId(wanted)?.image.missing, priorities);
}

function selectPending(id) {
    thumbNodes.get(wanted)?.removeAttribute("aria-busy");
    wanted = id;
    if (id !== null) thumbNodes.get(id)?.setAttribute("aria-busy", "true");
    if (initialized) syncTimelineFocus();
    drawCanvas.inert = deleteFrameBtn.disabled = bgToggleBtn.disabled = id !== null;
    prioritize();
    progress();
}

function frameError(id, index, code, retry) {
    const row = document.createElement("p");
    const title = code === "SOURCE_CHANGED" ? "Исходный мульт изменился. Обновите страницу." :
        code === "ACCESS_DENIED" ? "Доступ к исходнику закрыт." :
        code === "LIMIT_EXCEEDED" ? "Превышено ограничение размера мульта." :
        "Не удалось загрузить кадр " + index + ".";
    row.textContent = title;
    if (retry) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "btn btn-secondary btn-sm ms-2";
        button.textContent = "Повторить";
        button.onclick = () => {
            if (fileBusy || loader?.stopped) return;
            row.remove();
            retry();
        };
        row.append(button);
    }
    loadErrors.append(row);
    emit("frame-error", {frameId:id, index, code, retryable:!!retry});
}

function createLoader(input, staging = null) {
    const queue = new AnimateFXFrameLoader(input, {
        drawing:() => drawing,
        accept(bitmap, blob, index) {
            if (index === 0 && staging) return staging.accept(bitmap, blob, true);
            const selected = project.byId(wanted)?.image.missing === index;
            const next = playing && project.at((project.index+1)%project.length)?.image.missing === index;
            return cache.accept(bitmap, blob, selected || next);
        },
        loaded(job, {image,background}) {
            if (queue !== loader || !connected) return;
            for (const frame of job.frames) {
                if (!project.fillMissing(frame, image, background, sourceOriginal)) continue;
                const thumb = thumbNodes.get(frame.frameId);
                if (thumb) bindSlot(thumb.parentElement, Number(thumb.dataset.index));
                if (wanted === frame.frameId) {
                    project.select(wanted);
                    selectPending(null);
                    showCurrent();
                }
            }
            progress();
        },
        failed(job, retryable) {
            if (queue !== loader || !connected) return;
            if (!retryable) loadErrors.replaceChildren();
            if (playing) stopPreview();
            for (const frame of job.frames) {
                const thumb = thumbNodes.get(frame.frameId);
                if (thumb) thumb.alt = "Ошибка";
                frameError(frame.frameId, project.indexOf(frame.frameId), job.code,
                    retryable ? () => queue.retry(job.index) : null);
            }
            if (!retryable || job.frames.some(f => f.frameId === wanted)) selectPending(null);
            emit("error", {operation:"getFrame",code:job.code});
        }
    });
    return queue;
}

// 50px image, 2px margins and a 5px gap. Keep a constant pool at either end.
const STEP = 59, BUFFER = 4;
const track = framesStrip.querySelector(".frame-track");
const bindings = new WeakMap();
let previousWidth = 0;
const resizeTimeline = new ResizeObserver(() => {
    if (!connected) return;
    const index = wanted === null ? project.index : project.indexOf(wanted);
    const left = index * STEP - framesStrip.scrollLeft;
    const visible = left >= 0 && left < previousWidth;
    renderWindow(visible ? index : null);
    if (initialized) drawSound();
});

function createSlot() {
    const slot = document.createElement("div");
    slot.className = "frame-slot";
    slot.setAttribute("role", "option");
    slot.append(document.createElement("span"));
    return slot;
}

function bindSlot(slot, index, fresh = false) {
    const frame = project.at(index);
    const layers = stack();
    while (slot.childElementCount > layers.length + 1) slot.firstElementChild.remove();
    while (slot.childElementCount <= layers.length) {
        const node = document.createElement("img");
        node.className = "frame-thumb";
        node.draggable = false;
        slot.prepend(node);
    }
    const selected = frame === project.current;
    const failed = !frame.image.src && !!loader?.hasError(frame.image.missing);
    const row = project.layers && cells(frame);
    layers.forEach((layer, i) => {
        const node = slot.children[layers.length - i - 1];
        if (node.dataset.index !== String(index) || node.dataset.layer !== String(i)) {
            node.title = layer.name + " · Кадр " + index;
            node.dataset.layer = i;
            node.dataset.index = index;
        }
        node.classList.toggle("current", selected && i === project.activeLayer);
        node.style.backgroundColor = frame.background;
        const previous = bindings.get(node);
        if (previous?.frame === frame && previous.layer === i &&
            previous.generation === thumbGeneration && previous.failed === failed) return;
        const binding = {frame, generation:thumbGeneration, layer:i, failed};
        bindings.set(node, binding);
        node.dataset.frameId = frame.frameId;
        node.title = layer.name + " · Кадр " + index;
        if (row && previous?.frame.cells?.[i] === row[i] && node.hasAttribute("src") &&
            previous.layer === i && previous.generation === thumbGeneration) return;
        node.removeAttribute("src");
        node.removeAttribute("data-image-id");
        node.removeAttribute("aria-disabled");
        node.alt = "";
        if (!frame.image.src) {
            node.setAttribute("aria-disabled", "true");
            node.alt = failed ? "Ошибка" : "Нет кадра";
        } else if (!row) {
            setThumb(node, frame.image);
        } else if (fresh && i === project.activeLayer) {
            makeThumbnail(ink().canvas).then(url => {
                if (url && bindings.get(node) === binding) node.src = url;
            });
        } else if (row[i]) {
            thumbQueue = thumbQueue.then(async () => {
                const valid = () => bindings.get(node) === binding &&
                    binding.generation === thumbGeneration && root.contains(node);
                if (!valid()) return;
                const image = await cellImage(row[i]);
                if (!valid()) return;
                const url = await makeThumbnail(image);
                if (url && valid()) node.src = url;
            }).catch(() => {
                if (bindings.get(node) === binding) node.alt = "Ошибка";
            });
        }
    });
    const img = slot.firstElementChild;
    if (slot.id !== "afx-frame-" + index) {
        slot.id = "afx-frame-" + index;
        slot.style.left = (index * STEP + 2) + "px";
        slot.lastElementChild.textContent = index;
        slot.setAttribute("aria-label", "Кадр " + index);
        slot.setAttribute("aria-posinset", index + 1);
    }
    if (slot.getAttribute("aria-setsize") !== String(project.length))
        slot.setAttribute("aria-setsize", project.length);
    if (slot.getAttribute("aria-selected") !== String(selected)) {
        slot.setAttribute("aria-selected", selected);
    }
    if (img.hasAttribute("aria-busy") !== (frame.frameId === wanted)) {
        if (frame.frameId === wanted) img.setAttribute("aria-busy","true");
        else img.removeAttribute("aria-busy");
    }
    thumbNodes.set(frame.frameId, img);
}

function renderWindow(reveal = null) {
    const count = project.length;
    if (!count) return;
    const width = Math.max(1, framesStrip.clientWidth);
    previousWidth = width;
    const extent = (count * STEP - 5) + "px";
    track.style.height = stack().length * 41 + "px";
    if (track.style.width !== extent) track.style.width = extent;
    if (reveal !== null) {
        const left = reveal * STEP;
        if (left < framesStrip.scrollLeft) framesStrip.scrollLeft = left;
        else if (left + STEP - 5 > framesStrip.scrollLeft + width)
            framesStrip.scrollLeft = left + STEP - 5 - width;
    }
    const size = Math.min(count, Math.ceil(width / STEP) + 1 + 2 * BUFFER);
    const start = Math.max(0, Math.min(count - size,
        Math.floor(framesStrip.scrollLeft / STEP) - BUFFER));
    const keep = new Map(), free = [];
    for (const slot of track.children) {
        const index = Number(slot.firstElementChild.dataset.index);
        if (index >= start && index < start + size) keep.set(index, slot);
        else free.push(slot);
    }
    for (const slot of free) slot.remove();
    thumbNodes.clear();
    let cursor = track.firstElementChild;
    for (let i=start; i<start+size; i++) {
        const slot = keep.get(i) ?? free.pop() ?? createSlot();
        bindSlot(slot, i);
        if (cursor !== slot) track.insertBefore(slot, cursor);
        cursor = slot.nextElementSibling;
    }
    syncTimelineFocus();
    prioritize();
}

function syncTimelineFocus() {
    const active = thumbNodes.get(wanted ?? project.current.frameId);
    const id = active?.parentElement.id;
    if (!id) framesStrip.removeAttribute("aria-activedescendant");
    else if (framesStrip.getAttribute("aria-activedescendant") !== id)
        framesStrip.setAttribute("aria-activedescendant", id);
}

function updateFramesUI() {
    renderLayers();
    renderWindow(project.index);
    const top = (stack().length - 1 - project.activeLayer) * 41;
    if (framesStrip.clientHeight) {
        if (top < framesStrip.scrollTop) framesStrip.scrollTop = top;
        else if (top + 46 > framesStrip.scrollTop + framesStrip.clientHeight)
            framesStrip.scrollTop = top + 46 - framesStrip.clientHeight;
    }
    if (lanes.dataset.count!==String(project.length)) drawSound();
    else updateTime();
}

function chooseFrame(index, layer = project.activeLayer) {
    if (playing || fileBusy || !initialized) return;
    stopDrawing();
    if (sound.clips.length && sound.mode !== "music" && project.at(index)) {
        if (!speaker.buffer) speaker.prepare(sound,buffers,project.length/rate());
        speaker.play(index/rate(),undefined,true).catch(()=>{});
    }
    const target = project.at(index);
    if (!target) return;
    if (!target.image.src) {
        if (loader && !loader.stopped && !loader.hasError(target.image.missing)) {
            selectPending(target.frameId);
            renderWindow(index);
        }
        return;
    }
    selectPending(null);
    const changed = project.activeLayer !== layer;
    if (changed) {
        project.activeLayer = layer;
        displayedImage = null;
    }
    if (project.select(target.frameId) || changed) showCurrent();
    else renderWindow(index);
}

framesStrip.addEventListener("scroll", () => renderWindow());
track.addEventListener("click", event => {
    const slot = event.target.closest(".frame-slot");
    if (!slot) return;
    framesStrip.focus({preventScroll:true});
    chooseFrame(Number(slot.firstElementChild.dataset.index),
        Number(event.target.dataset.layer ?? project.activeLayer));
});
function navigateFrames(event) {
    if (event.shiftKey || event.ctrlKey || event.altKey || event.metaKey || drawing) return;
    const index = wanted === null ? project.index : project.indexOf(wanted);
    const targets = {Home:0, End:project.length-1, ArrowLeft:index-1, ArrowRight:index+1};
    const target = targets[event.key] ?? targets[event.code];
    if (!Number.isInteger(target)) return;
    event.preventDefault();
    chooseFrame(Math.max(0, Math.min(project.length-1, target)));
}

// ========== Работа с фоновыми слоями (луковая шелуха) ==========

// Штрихи прошлых кадров смешиваются с заданным цветом просвета. Так шелуху легко
// отличить от текущего кадра, и она видна даже там, где чернила совпадают
// с фоном кадра (чёрное на чёрном, белое на белом).
const DEFAULT_TINT = "#81d9ff";
const ONION_TINT_STRENGTH = 0.6;
let onionCanvas = null;

function tintedOnionFrame(img) {
    if (!onionCanvas) {
        onionCanvas = document.createElement('canvas');
        onionCanvas.width = bgCanvas.width;
        onionCanvas.height = bgCanvas.height;
    }
    const ctx = onionCanvas.getContext('2d');
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1.0;
    ctx.clearRect(0, 0, onionCanvas.width, onionCanvas.height);
    ctx.drawImage(img, 0, 0, onionCanvas.width, onionCanvas.height);
    // source-atop окрашивает только уже нарисованные штрихи
    ctx.globalCompositeOperation = 'source-atop';
    ctx.globalAlpha = ONION_TINT_STRENGTH;
    ctx.fillStyle = config.onionTint ?? DEFAULT_TINT;
    ctx.fillRect(0, 0, onionCanvas.width, onionCanvas.height);
    ctx.globalCompositeOperation = 'source-over';
    ctx.globalAlpha = 1.0;
    return onionCanvas;
}

let onionGeneration = 0;
async function drawOnionSkin() {
    const generation = ++onionGeneration;
    bgCtx.globalAlpha = 1;
    // вызывается после любой смены текущего кадра - заодно показываем его фон
    applyBackground();
    bgCtx.clearRect(0, 0, bgCanvas.width, bgCanvas.height);
    bgCtx.fillStyle = currentBg();
    bgCtx.fillRect(0, 0, bgCanvas.width, bgCanvas.height);

    // Рисуем кадры из истории с нужной прозрачностью
    for (const [i, frame] of project.onion.entries()) {
        if (generation !== onionGeneration) return;
        let img;
        if (project.layers) {
            if (!stack()[project.activeLayer].visible) break;
            img = await cellImage(cells(frame)[project.activeLayer]);
        } else {
            await cache.ensure(frame.image.src, () => generation === onionGeneration).catch(() => {});
            img = cache.get(frame.image.src);
        }
        if (!img) continue;
        if (generation !== onionGeneration) return;
        if (i === 0) bgCtx.globalAlpha = 0.5;      // слой 0 (50%)
        else if (i === 1) bgCtx.globalAlpha = 0.25; // слой -1 (25%)
        else if (i === 2) bgCtx.globalAlpha = 0.125; // слой -2 (12.5%)
        bgCtx.drawImage(tintedOnionFrame(img), 0, 0, bgCanvas.width, bgCanvas.height);
    }
    bgCtx.globalAlpha = 1.0;
}

// ========== Загрузка текущего кадра в drawCanvas ==========

let frameLoadGeneration=0;
async function loadCurrentFrame() {
    const frame = project.current;
    if (!frame) return false;
    const generation = ++frameLoadGeneration;
    if (displayedImage === frame.image) return true;
    let img;
    try {
        if (project.layers) return await prepareLayers(frame,generation);
        surfaces = [];
        const valid = await project.decode(frame.frameId, async src => {
            await cache.ensure(src, () => generation === frameLoadGeneration);
            return true;
        });
        if (valid) img = cache.get(frame.image.src);
    } catch {
        if (generation === frameLoadGeneration) encodingError();
        return false;
    }
    if (!img || generation !== frameLoadGeneration || project.current !== frame || playing) return false;
    drawCtx.clearRect(0, 0, drawCanvas.width, drawCanvas.height);
    drawCtx.drawImage(img, 0, 0, drawCanvas.width, drawCanvas.height);
    displayedImage = frame.image;
    return true;
}

async function showCurrent() {
    prioritize();
    updateFramesUI();
    if (await loadCurrentFrame()) await drawOnionSkin();
}

// ========== Инициализация ==========

async function initBlankProject() {
    drawCtx.clearRect(0, 0, drawCanvas.width, drawCanvas.height);
    project.reset([AnimateFXFrames.encode(drawCanvas)], [config.defaultBackground], 0);
    project.watchEncoding(encodingError);
    displayedImage = project.current.image;
    cache.remember(displayedImage.src, drawCanvas);
    await drawOnionSkin();
    renderSound();
    updateFramesUI();
    initialized = true;
    workspace.inert = false;
}

// ========== Рисование (только на drawCanvas) ==========

const wrapper = drawCanvas.parentElement;
const viewport = wrapper.parentElement;
const scaleButton = field("view-scale");
const fullView = () => document.fullscreenElement === host;
const touches = new Map();
let view = new DOMMatrix();
let spaceHeld = false, pan = null, pinching = false;
const zoom = () => Math.hypot(view.a, view.b);

function paintView() {
    wrapper.style.transform = view.isIdentity ? "" : view.toString();
    scaleButton.textContent = Math.round(100 * zoom()) + "%";
    cursorCtx.clearRect(0, 0, cursorCanvas.width, cursorCanvas.height);
}

function resetView() {
    view = new DOMMatrix();
    pan = null;
    spaceHeld = false;
    touches.clear();
    pinching = false;
    paintView();
}
scaleButton.onclick = resetView;

function relativePoint(e) {
    const rect = viewport.getBoundingClientRect();
    return new DOMPoint(e.clientX - rect.left - rect.width / 2,
        e.clientY - rect.top - rect.height / 2);
}

function changeView(scale, from = new DOMPoint(), to = from, degrees = 0) {
    const factor = Math.min(16, Math.max(1, scale)) / zoom();
    view = new DOMMatrix().translate(to.x, to.y).rotate(degrees).scale(factor)
        .translate(-from.x, -from.y).multiply(view);
    paintView();
}

function getCanvasCoords(e) {
    if (fullView()) {
        const point = relativePoint(e).matrixTransform(view.inverse());
        return {
            x: (point.x / drawCanvas.clientWidth + 0.5) * drawCanvas.width,
            y: (point.y / drawCanvas.clientHeight + 0.5) * drawCanvas.height
        };
    }
    const rect = drawCanvas.getBoundingClientRect();
    const left = drawCanvas.clientLeft || 0, top = drawCanvas.clientTop || 0;
    return {
        x: (e.clientX - rect.left - left) * drawCanvas.width / (rect.width - 2 * left),
        y: (e.clientY - rect.top - top) * drawCanvas.height / (rect.height - 2 * top)
    };
}

viewport.addEventListener("wheel", e => {
    if (!fullView() || !e.ctrlKey || !e.deltaY) return;
    e.preventDefault();
    if (!drawing) changeView(zoom() - Math.sign(e.deltaY) / 10, relativePoint(e));
}, {passive:false});

function pairGeometry() {
    const [a,b] = touches.values();
    return {
        center:new DOMPoint((a.x+b.x)/2, (a.y+b.y)/2),
        distance:Math.hypot(b.x-a.x, b.y-a.y),
        angle:Math.atan2(b.y-a.y, b.x-a.x)
    };
}

viewport.addEventListener("pointerdown", e => {
    if (!fullView()) return;
    if (e.pointerType === "touch") {
        touches.set(e.pointerId, relativePoint(e));
        if (touches.size > 1 || pinching) {
            stopDrawing();
            pinching = true;
        } else if (e.target === drawCanvas) return;
    } else if (e.pointerType === "mouse" &&
        (e.button === 1 || (spaceHeld && e.button === 0))) {
        stopDrawing();
        pan = {id:e.pointerId, point:relativePoint(e)};
    } else return;
    e.preventDefault();
    e.stopPropagation();
    viewport.setPointerCapture(e.pointerId);
}, true);

viewport.addEventListener("pointermove", e => {
    if (pan?.id === e.pointerId) {
        const next = relativePoint(e);
        changeView(zoom(), pan.point, next);
        pan.point = next;
        e.stopPropagation();
    } else if (touches.has(e.pointerId)) {
        const before = touches.size === 2 && pairGeometry();
        touches.set(e.pointerId, relativePoint(e));
        if (pinching) e.stopPropagation();
        if (!before) return;
        const after = pairGeometry();
        if (before.distance > 1 && after.distance > 1)
            changeView(zoom() * after.distance / before.distance,
                before.center, after.center, (after.angle-before.angle)*180/Math.PI);
    }
}, true);

function endPointer(e) {
    if (pan?.id === e.pointerId) pan = null;
    if (touches.delete(e.pointerId) && !touches.size) pinching = false;
}
for (const type of ["pointerup","pointercancel","lostpointercapture"])
    viewport.addEventListener(type, endPointer, true);

function releaseSpace(e) {
    if (e.type === "blur" || e.code === "Space") spaceHeld = false;
}

const fillTool = field("fill-tool");
const tolerance = field("fill-tolerance");
const opacity = field("ink-opacity");
tolerance.oninput = () => field("fill-value").value = tolerance.value;
opacity.oninput = () => field("ink-value").value = opacity.value + "%";

function fillRegion(image, x, y, rgba, limit) {
    const {width, height, data} = image;
    if (x < 0 || y < 0 || x >= width || y >= height) return false;
    const seed = y * width + x;
    const [r,g,b,a] = data.subarray(seed * 4, seed * 4 + 4);
    const seen = new Uint8Array(width * height);
    const queue = new Uint32Array(width * height);
    let count = 0, changed = false;

    function visit(pixel) {
        if (seen[pixel]) return;
        seen[pixel] = 1;
        const i = pixel * 4;
        const alpha = data[i + 3];
        // Compare premultiplied colours so transparent RGB does not block a fill.
        if (Math.abs(alpha - a) <= limit &&
            Math.abs(data[i] * alpha - r * a) <= limit * 255 &&
            Math.abs(data[i+1] * alpha - g * a) <= limit * 255 &&
            Math.abs(data[i+2] * alpha - b * a) <= limit * 255) {
            queue[count++] = pixel;
            for (let c = 0; c < 4; c++) {
                if (data[i+c] !== rgba[c]) changed = true;
                data[i+c] = rgba[c];
            }
        } else if (!a && alpha < 255) {
            // Paint behind a translucent contour without crossing it.
            const under = rgba[3] * (1 - alpha / 255);
            for (let c = 0; c < 3; c++) {
                data[i+c] = (data[i+c] * alpha + rgba[c] * under) / (alpha + under);
            }
            data[i+3] = alpha + under;
        }
    }

    visit(seed);
    for (let head = 0; head < count; head++) {
        const p = queue[head];
        const column = p % width;
        if (column) visit(p - 1);
        if (column + 1 < width) visit(p + 1);
        if (p >= width) visit(p - width);
        if (p + width < seen.length) visit(p + width);
    }
    return changed;
}

function startDrawing(e) {
    if (e.button !== 0) return;
    drawCanvas.focus({preventScroll:true});
    if (!editable()) return;
    if (sampling) return sampleCanvas(e);
    const layer = stack()[project.activeLayer];
    if (layer.locked || !layer.visible) return;
    cursorCtx.clearRect(0, 0, cursorCanvas.width, cursorCanvas.height);
    const coords = getCanvasCoords(e);
    if (currentTool === "fill") {
        const ctx = ink();
        const {width, height} = ctx.canvas;
        const image = ctx.getImageData(0, 0, width, height);
        const color = [...channels(currentColor), Math.round(255 * opacity.value / 100)];
        if (fillRegion(image, Math.floor(coords.x), Math.floor(coords.y),
            color, Number(tolerance.value))) {
            ctx.putImageData(image, 0, 0);
            saveCurrentFrame();
            loader?.pump();
        }
        return;
    }
    drawing = true;
    if (currentTool === 'eraser') {
        ink().globalCompositeOperation = 'destination-out';
    } else {
        ink().globalCompositeOperation = 'source-over';
        ink().strokeStyle = currentColor;
        ink().globalAlpha = opacity.value / 100;
    }
    ink().lineWidth = brushSize;
    ink().lineCap = 'round';
    ink().beginPath();
    ink().moveTo(coords.x, coords.y);
}

function draw(e) {
    if (!drawing) return;
    const coords = getCanvasCoords(e);
    ink().lineTo(coords.x, coords.y);
    ink().stroke();
    if (project.layers) composite(drawCtx,stack(),surfaces);
    ink().beginPath();
    ink().moveTo(coords.x, coords.y);
}

function stopDrawing() {
    if (drawing) {
        drawing = false;
        ink().closePath();
        ink().globalAlpha = 1;
        ink().globalCompositeOperation = 'source-over';
        saveCurrentFrame();
        loader?.pump();
        if (lastMouseCoords) {
            drawCursor(lastMouseCoords.x, lastMouseCoords.y);
        }
    }
}

drawCanvas.oncontextmenu = e => e.preventDefault();
drawCanvas.addEventListener("pointerdown", e => {
    if (e.pointerType === "mouse" || !e.isPrimary) return;
    e.preventDefault();
    drawCanvas.setPointerCapture(e.pointerId);
    startDrawing(e);
});
drawCanvas.addEventListener("pointermove", e => {
    if (e.pointerType !== "mouse" && e.isPrimary) draw(e);
});
drawCanvas.addEventListener("lostpointercapture", e => {
    if (e.pointerType !== "mouse" && e.isPrimary) stopDrawing();
});
drawCanvas.addEventListener('mousedown', startDrawing);
drawCanvas.addEventListener('mousemove', (e) => {
    const coords = getCanvasCoords(e);
    lastMouseCoords = coords;
    if (drawing) {
        draw(e);
        // Во время рисования курсор не отображаем
        cursorCtx.clearRect(0, 0, cursorCanvas.width, cursorCanvas.height);
    } else {
        drawCursor(coords.x, coords.y);
    }
});
drawCanvas.addEventListener('mouseup', stopDrawing);
drawCanvas.addEventListener('mouseout', () => {
    cursorCtx.clearRect(0, 0, cursorCanvas.width, cursorCanvas.height);
    lastMouseCoords = null;
});

// ========== Управление кадрами ==========

field("duplicate-frame").onclick = () => {
    if (!editable() || project.length >= config.limits.maxFrames) return;
    stopDrawing();
    project.duplicate();
    markChanged();
    showCurrent();
};

addFrameBtn.addEventListener('click', async (e) => {
    if (playing || fileBusy || !initialized) return;
    if (project.length >= config.limits.maxFrames) {
        alert('Достигнут лимит кадров. Нельзя добавить новый кадр.');
        return;
    }
    stopDrawing();
    if (wanted !== null) selectPending(null);
    ++frameLoadGeneration;
    drawCtx.clearRect(0, 0, drawCanvas.width, drawCanvas.height);
    project.insert(AnimateFXFrames.encode(drawCanvas), e.ctrlKey);
    if (project.layers) {
        surfaces = cells(project.current);
        surfaces[project.activeLayer] = surface();
    }
    cache.remember(project.current.image.src, drawCanvas);
    project.watchEncoding(encodingError);
    displayedImage = project.current.image;
    markChanged();
    updateFramesUI();
    await drawOnionSkin();
});

deleteFrameBtn.addEventListener("click", async () => {
    if (playing || fileBusy || !initialized) return;
    stopDrawing();
    if (wanted !== null) return;
    if (!project.remove()) {
        alert("Нельзя удалить единственный доступный кадр");
        return;
    }
    markChanged();
    await showCurrent();
});

// ========== Предпросмотр ==========

async function drawPreviewFrame(index,generation) {
    const frame = project.at(index);
    const current = () => playing && generation === previewGeneration;
    await cache.ensure(frame.image.src, current);
    const img = cache.get(frame.image.src);
    if (!img || !current()) return false;
    drawCtx.clearRect(0, 0, drawCanvas.width, drawCanvas.height);
    drawCtx.drawImage(img, 0, 0, drawCanvas.width, drawCanvas.height);
    // Скрываем шелуху, очистив bgCanvas и залив его фоном этого кадра
    bgCtx.clearRect(0, 0, bgCanvas.width, bgCanvas.height);
    bgCtx.fillStyle = frame.background;
    displayedImage = frame.image;
    bgCtx.fillRect(0, 0, bgCanvas.width, bgCanvas.height);
    return true;
}

previewBtn.addEventListener('click', () => {
    if (playing) {
        stopPreview();
    } else {
        startPreview();
    }
});

function startPreview() {
    if (project.length < 1 || fileBusy || playing || (!project.complete && !loader)) return;
    if (wanted !== null) selectPending(null);
    stopDrawing();
    fps = rate();
    speaker.pause();
    const offset=speaker.offset;
    speaker.prepare(sound,buffers,project.length/fps);
    if (sound.mode==="music") speaker.offset=offset;
    speaker.play(position()).catch(error=>alert(error.message));
    playing = true;
    prioritize();
    previewBtn.querySelector("path").setAttribute("d","M8 4V20M16 4V20");
    previewBtn.setAttribute("aria-label","Пауза");
    previewBtn.setAttribute("aria-pressed","true");
    previewBtn.title = 'Пауза';
    const generation=++previewGeneration;
    function prefetch() {
        for (const src of prioritySources().slice(1,3)) {
            const needed = () => playing && generation === previewGeneration &&
                prioritySources().slice(1,3).includes(src);
            cache.ensure(src, needed).catch(() => {});
        }
    }
    prefetch();
    let pending=false;
    playInterval = setInterval(async () => {
        if(pending) return;
        pending=true;
        try {
            const next=(project.index+1)%project.length;
            if (!next && sound.mode==="once") return stopPreview();
            if (!project.at(next).image.src) {
                if (loader?.stopped || loader?.errors.some(job => job.index === project.at(next).image.missing)) {
                    stopPreview();
                    return;
                }
                loadStatus.textContent = "Предпросмотр ожидает кадр " + next + ".";
                loader?.prioritize(project.at(next).image.missing, []);
                return;
            }
            if(await drawPreviewFrame(next,generation)) {
                speaker.sync(next/fps);
                project.select(project.at(next).frameId, false);
                updateFramesUI();
                prefetch();
            }
        } catch(error) { stopPreview(); alert(error.message); }
        finally {pending=false;}
    }, 1000 / fps);
}

function stopPreview() {
    speaker.pause();
    playing = false;
    previewGeneration++;
    previewBtn.querySelector("path").setAttribute("d","M6 3L21 12L6 21Z");
    previewBtn.setAttribute("aria-label","Предпросмотр");
    previewBtn.setAttribute("aria-pressed","false");
    previewBtn.title = 'Предпросмотр';
    clearInterval(playInterval);
    playInterval = null;
    // Возвращаем обычный режим: загружаем текущий кадр и шелуху
    if (project.layers) displayedImage = null;
    showCurrent();
}

// ========== Инструменты и цвета ==========

pencilTool.addEventListener('click', () => {
    currentTool = 'pencil';
    updateToolUI();
});

eraserTool.addEventListener('click', () => {
    currentTool = 'eraser';
    updateToolUI();
});

fillTool.onclick = () => {
    if (sampling) toggleSample();
    currentTool = "fill";
    updateToolUI();
};

function updateToolUI() {
    pencilTool.classList.toggle("active", currentTool === "pencil");
    eraserTool.classList.toggle("active", currentTool === "eraser");
    fillTool.classList.toggle("active", currentTool === "fill");
    drawCanvas.style.cursor = sampling || currentTool === "fill" ? "crosshair" : "";
    if (lastMouseCoords) drawCursor(lastMouseCoords.x, lastMouseCoords.y);
}

sizeBtns.forEach(btn => {
    btn.addEventListener('click', () => {
        sizeBtns.forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        brushSize = parseInt(btn.dataset.size);
    });
});

const pa = name => field("pa-" + name);
const paletteDialog = field("pa");
const paletteKey = "animatefx.palettes.v1";
const standard = "000000 333333 666666 999999 cccccc ffffff ff0000 ff7800 ffda00 bafa00 00eb58 00ffc8 ff8080 ffb785 fff08a dfff80 80ff98 80ffd9 00ffff 0099ff 002aff 9900ff ff00cd ff006a 80ffff 80caff 8095ff cc80ff ff80e6 ff80b5".split(" ").map(x => "#" + x);
const unique = colors => [...new Set(colors.map(c => c.toLowerCase()))];
const validHex = value => typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value);
let defaults = [], colors = [], library = [];
let secondColor = "#ff0000", secondary = false, editing = false, sampling = false;
let replacement = null, draftColor;
const paletteColor = () => replacement !== null ? draftColor : secondary ? secondColor : currentColor;
const note = message => pa("note").textContent = message;

function paintButton(button, color) {
    button.style.background = color;
    const [r,g,b] = channels(color);
    button.style.color = r*299 + g*587 + b*114 > 145000 ? "#111" : "#fff";
}

function refreshColors() {
    paintButton(pa("line"), currentColor);
    paintButton(pa("fill"), secondColor);
    pa("line").setAttribute("aria-pressed", !secondary);
    pa("fill").setAttribute("aria-pressed", secondary);
    const pair = pa("colors");
    pair.firstElementChild.style.background = secondColor;
    pair.lastElementChild.style.background = currentColor;
    pair.title = "Поменять цвета местами (X) · " + currentColor + " / " + secondColor;
    pair.setAttribute("aria-label", pair.title);
    for (const btn of root.querySelectorAll(".color-btn")) {
        const c = btn.dataset.color;
        btn.classList.toggle("active", c === paletteColor());
        if (btn !== inkBtn) {
            btn.textContent = (c === currentColor ? "1" : "") + (c === secondColor ? "2" : "");
        }
    }
}

function choose(color, fill = secondary, reset = true) {
    if (replacement !== null) {
        draftColor = color;
        if (reset) {
            syncHSV(color);
            renderMixer();
        }
        return;
    }
    secondary = fill;
    if (fill) secondColor = color;
    else currentColor = color;
    refreshColors();
    if (reset && !pa("picker").hidden) startMixer();
}

function grid(container, values, onSelect = null) {
    container.replaceChildren();
    for (const c of values) {
        const btn = document.createElement("button");
        btn.className = "color-btn";
        btn.title = btn.dataset.color = c;
        btn.setAttribute("aria-label", c);
        paintButton(btn, c);
        if (container === field("palette")) enableReorder(btn);
        btn.onclick = () => {
            if (onSelect) onSelect(c);
            else if (editing && container === field("palette")) startMixer(c);
            else choose(c);
        };
        btn.oncontextmenu = e => {
            e.preventDefault();
            if (onSelect) onSelect(c);
            else if (!editing) choose(c, true);
        };
        container.append(btn);
    }
}

function enableReorder(btn) {
    let drag;
    btn.onpointerdown = e => {
        if (!editing || e.button !== 0 || !e.isPrimary) return;
        btn.setPointerCapture(e.pointerId);
        drag = {x:e.clientX, y:e.clientY, id:e.pointerId};
    };
    btn.onpointermove = e => {
        if (drag?.id !== e.pointerId || Math.hypot(e.clientX-drag.x, e.clientY-drag.y) < 5) return;
        drag.over?.classList.remove("drop-target");
        const grid = field("palette");
        const rect = grid.getBoundingClientRect();
        if (e.clientY < rect.top+12) grid.scrollTop -= 12;
        if (e.clientY > rect.bottom-12) grid.scrollTop += 12;
        drag.over = root.elementFromPoint(e.clientX,e.clientY)?.closest("#palette .color-btn");
        drag.over?.classList.add("drop-target");
    };
    btn.onlostpointercapture = () => {
        drag?.over?.classList.remove("drop-target");
        drag = null;
    };
    btn.onpointerup = e => {
        if (drag?.id !== e.pointerId || !drag.over || drag.over === btn) return;
        const to = colors.indexOf(drag.over.dataset.color);
        const from = colors.indexOf(btn.dataset.color);
        if (to < 0 || from < 0) return;
        colors.splice(to,0,...colors.splice(from,1));
        renderPalette();
    };
}

const newSwatch = document.createElement("button");
newSwatch.id = "pa-new";
newSwatch.title = "Добавить цвет";
newSwatch.setAttribute("aria-label", newSwatch.title);
newSwatch.textContent = "+";
newSwatch.onclick = () => {
    startMixer();
    pa("picker").scrollIntoView({block:"nearest"});
};
function renderPalette() {
    grid(field("palette"), colors);
    field("palette").append(newSwatch);
    refreshColors();
}

function configurePalette() {
    const next = unique([...config.palette, ...standard]);
    if (next.join() === defaults.join()) return;
    defaults = next;
    colors = defaults.slice();
    renderPalette();
}

function editColors(active) {
    editing = active;
    field("palette").classList.toggle("editing", active);
    if (active) pa("saved").hidden = true;
    pa("clear").hidden = !active;
    pa("edit").textContent = active ? "Завершить" : "Изменить";
    note(active ? "Нажмите на цвет для правки или перетащите его на другое место." : "");
    refreshColors();
}

function addColors(values) {
    const next = unique([...colors, ...values]);
    if (next.length === colors.length) return;
    if (next.length > 512) return note("В палитре помещается до 512 цветов.");
    colors = next;
    renderPalette();
}

pa("open").onclick = () => {
    if (sampling) toggleSample();
    paletteDialog.showModal();
};
pa("close").onclick = () => paletteDialog.close();
paletteDialog.onclose = () => {
    finishMixer();
    editColors(false);
    pa("saved").hidden = true;
};
inkBtn.onclick = () => choose(inkBtn.dataset.color);
for (const fill of [false,true]) {
    pa(fill ? "fill" : "line").onclick = () => {
        const same = secondary === fill;
        secondary = fill;
        refreshColors();
        if (same || !pa("picker").hidden) startMixer();
    };
}
function swapColors() {
    finishMixer();
    secondary = false;
    [currentColor, secondColor] = [secondColor, currentColor];
    refreshColors();
}
pa("colors").onclick = pa("swap").onclick = swapColors;
pa("edit").onclick = () => {
    finishMixer();
    editColors(!editing);
};
pa("clear").onclick = () => {
    if (confirm("Очистить текущую палитру?")) {
        finishMixer();
        colors = [];
        renderPalette();
    }
};
pa("reset").onclick = () => {
    if (confirm("Заменить текущие цвета стандартными?")) {
        finishMixer();
        colors = defaults.slice();
        editColors(false);
        renderPalette();
    }
};

function previewPalette() {
    const item = library[pa("list").selectedIndex];
    grid(pa("preview"), item?.colors ?? []);
    for (const id of ["load","merge","delete","list","download"]) pa(id).disabled = !item;
    refreshColors();
}

function showLibrary(index = 0) {
    pa("list").replaceChildren(...library.map(item => new Option(item.name)));
    pa("list").selectedIndex = Math.min(index, library.length - 1);
    previewPalette();
}

function readLibrary() {
    const data = JSON.parse(localStorage.getItem(paletteKey) ?? "[]");
    if (!Array.isArray(data) || data.length > 100 || !data.every(item =>
        typeof item?.name === "string" && item.name.length <= 48 &&
        Array.isArray(item.colors) && item.colors.length <= 512 && item.colors.every(validHex))) {
        throw new Error("Invalid palette data");
    }
    return data.map(({name,colors}) => ({name, colors:unique(colors)}));
}

function storeLibrary(next, index) {
    try {
        if (JSON.stringify(readLibrary()) !== JSON.stringify(library)) {
            note("Палитры изменились. Откройте список заново.");
            return;
        }
        localStorage.setItem(paletteKey, JSON.stringify(next));
    } catch {
        note("Не удалось записать палитры. Проверьте доступ и место в браузере.");
        return;
    }
    library = next;
    showLibrary(index);
    note("Изменения сохранены в этом браузере.");
    return true;
}

pa("library").onclick = () => {
    finishMixer();
    editColors(false);
    pa("saved").hidden = !pa("saved").hidden;
    if (pa("saved").hidden) return;
    try {
        library = readLibrary();
        pa("save").disabled = false;
    } catch {
        library = [];
        pa("save").disabled = true;
        note("Хранилище недоступно или данные повреждены.");
    }
    pa("import").disabled = pa("save").disabled;
    showLibrary();
};
pa("list").onchange = previewPalette;
pa("save").onclick = () => {
    const name = pa("name").value.trim();
    if (!validPaletteName(name) || !colors.length) return note("Введите название и добавьте цвета.");
    const next = library.slice();
    let index = next.findIndex(item => item.name === name);
    if (index >= 0 && !confirm("Заменить сохранённую палитру?")) return;
    if (index < 0) index = next.length;
    if (index >= 100 || colors.length > 512) return note("Лимит - 100 палитр по 512 цветов.");
    next[index] = {name, colors:colors.slice()};
    storeLibrary(next, index);
};
pa("delete").onclick = () => {
    const i = pa("list").selectedIndex;
    if (confirm("Удалить сохранённую палитру?")) storeLibrary(library.filter((_,j) => j !== i), i);
};
pa("merge").onclick = () => addColors(library[pa("list").selectedIndex].colors);
pa("load").onclick = () => {
    if (!confirm("Заменить текущую палитру?")) return;
    colors = library[pa("list").selectedIndex].colors.slice();
    renderPalette();
};
function validPaletteName(name) {
    return typeof name === "string" && name.length > 0 && name.length <= 48 &&
        name === name.trim() && !/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(name);
}

function paletteFilename(name) {
    const base = name.replace(/[<>:"/\\|?*]/g, "_").replace(/[. ]+$/, "") || "palette";
    const reserved = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(base);
    return (reserved ? "_" : "") + base + ".bennisla";
}

pa("download").onclick = () => {
    const item = library[pa("list").selectedIndex];
    if (!item) return;
    if (!validPaletteName(item.name) || !item.colors.length) {
        return note("Сохраните непустую палитру с корректным названием.");
    }
    const data = {version:1, name:item.name, colors:item.colors};
    const link = document.createElement("a");
    const file = new Blob([JSON.stringify(data,null,2)], {type:"application/octet-stream"});
    link.href = URL.createObjectURL(file);
    link.download = paletteFilename(item.name);
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
};

async function readPaletteFile(file) {
    if (!/\.bennisla$/i.test(file.name)) throw new Error("Нужен файл .bennisla");
    if (file.size > 65536) throw new Error("Размер больше 64 КиБ");
    let data;
    try {
        const bytes = await file.arrayBuffer();
        data = JSON.parse(new TextDecoder("utf-8", {fatal:true}).decode(bytes));
    } catch {
        throw new Error("Не удалось прочитать JSON в UTF-8");
    }
    if (data?.version !== 1) throw new Error("Неизвестная версия палитры");
    if (!validPaletteName(data.name)) throw new Error("Некорректное название");
    if (!Array.isArray(data.colors) || !data.colors.length || data.colors.length > 512 ||
        !data.colors.every(validHex)) throw new Error("Ожидается от 1 до 512 цветов #RRGGBB");
    return {name:data.name, colors:unique(data.colors)};
}

function resolvePaletteName(item, next) {
    const dialog = pa("conflict");
    const input = pa("rename");
    pa("question").textContent = "Палитра “" + item.name + "” уже есть. Как поступить?";
    input.value = "";
    input.setCustomValidity("");
    dialog.querySelector("form").onsubmit = e => {
        if (e.submitter?.value !== "rename") return;
        const name = input.value.trim();
        if (validPaletteName(name) && !next.some(p => p.name === name)) return;
        e.preventDefault();
        input.setCustomValidity("Введите свободное название длиной до 48 знаков.");
        input.reportValidity();
        input.setCustomValidity("");
    };
    dialog.returnValue = "skip";
    return new Promise(resolve => {
        dialog.onclose = () => {
            dialog.onclose = null;
            if (dialog.returnValue === "rename") resolve(input.value.trim());
            else resolve(dialog.returnValue === "replace" ? item.name : null);
        };
        dialog.showModal();
    });
}

pa("import").onclick = () => pa("files").click();
pa("files").onchange = async e => {
    const files = Array.from(e.target.files);
    e.target.value = "";
    if (!files.length || pa("import").disabled) return;
    if (files.length > 100) return note("Выберите до 100 файлов за раз.");
    const initialLibrary = library;
    const next = library.slice(), errors = [];
    let imported = 0, skipped = 0, index = -1;
    const controls = pa("saved").querySelectorAll(":scope > .pa-row, :scope > select");
    controls.forEach(row => row.inert = true);
    pa("import").disabled = true;
    try {
        for (const file of files) {
            let item;
            try {
                item = await readPaletteFile(file);
            } catch (error) {
                errors.push(file.name + " - " + error.message);
                continue;
            }
            if (!paletteDialog.open || pa("saved").hidden || library !== initialLibrary) return;
            if (next.some(p => p.name === item.name)) {
                item.name = await resolvePaletteName(item, next);
                if (!item.name) {
                    skipped++;
                    continue;
                }
            }
            let at = next.findIndex(p => p.name === item.name);
            if (at < 0) at = next.length;
            if (at >= 100) {
                errors.push(file.name + " - нет места в библиотеке");
                continue;
            }
            next[at] = item;
            index = at;
            imported++;
        }
        if (!paletteDialog.open || pa("saved").hidden || library !== initialLibrary) return;
        if (imported && !storeLibrary(next, index)) return;
        note(["Импортировано файлов - " + imported + ". Пропущено - " + skipped + ".", ...errors].join("\n"));
    } finally {
        controls.forEach(row => row.inert = false);
        pa("import").disabled = pa("save").disabled;
    }
};

function channels(hex) {
    return hex.slice(1).match(/../g).map(x => parseInt(x,16));
}
const toHex = rgb => "#" + rgb.map(c => Math.round(c).toString(16).padStart(2,"0")).join("");
const clampUnit = n => Math.max(0, Math.min(1,n));
function hsvRgb(h,s,v) {
    return [5,3,1].map(n => {
        const k = (n + h / 60) % 6;
        return 255 * v * (1 - s * clampUnit(Math.min(k,4-k)));
    });
}

const mapCanvas = pa("map"), slider = pa("slider"), mode = pa("mode");
let hue = 0, saturation = 0, value = 0, originalColor;
function syncHSV(hex) {
    const [r,g,b] = channels(hex);
    const top = Math.max(r,g,b), diff = top - Math.min(r,g,b);
    value = top / 255;
    saturation = top ? diff / top : 0;
    if (diff) hue = (360 + 60 * (top === r ? (g-b)/diff :
        top === g ? 2+(b-r)/diff : 4+(r-g)/diff)) % 360;
}

const rgbFields = ["R","G","B"].map(label => {
    const row = document.createElement("label");
    row.textContent = label;
    const pair = ["range","number"].map(type => {
        const input = document.createElement("input");
        input.type = type;
        input.min = 0;
        input.max = 255;
        input.setAttribute("aria-label", label);
        row.append(input);
        input.oninput = () => {
            if (!Number.isInteger(input.valueAsNumber) || !input.validity.valid) return;
            const rgb = channels(paletteColor());
            rgb["RGB".indexOf(label)] = input.valueAsNumber;
            setRGB(toHex(rgb));
        };
        input.onchange = () => renderMixer();
        return input;
    });
    pa("rgb").append(row);
    return pair;
});

function setRGB(hex) {
    choose(hex, secondary, false);
    syncHSV(hex);
    renderMixer();
}

function finishMixer() {
    if (pa("picker").hidden) return;
    if (replacement === null && pa("auto").checked && originalColor !== paletteColor()) addColors([paletteColor()]);
    replacement = null;
    pa("picker").hidden = true;
}

function startMixer(swatch = null) {
    replacement = swatch;
    draftColor = swatch;
    editColors(swatch !== null);
    pa("actions").hidden = swatch === null;
    pa("auto").parentElement.hidden = swatch !== null;
    pa("add").textContent = swatch === null ? "+ В палитру" : "Заменить";
    pa("saved").hidden = true;
    pa("picker").hidden = false;
    if (swatch !== null) pa("picker").scrollIntoView({block:"nearest"});
    originalColor = paletteColor();
    syncHSV(originalColor);
    renderMixer();
}

function colorTrack(input, stops, thumb) {
    input.style.setProperty("--start", stops[0]);
    input.style.setProperty("--end", stops.at(-1));
    input.style.setProperty("--ramp", "linear-gradient(90deg," + stops.join(",") + ")");
    input.style.setProperty("--thumb", thumb);
}

function renderMixer() {
    const hex = paletteColor(), rgb = channels(hex);
    pa("hex").value = hex;
    const comparison = pa("old");
    comparison.style.background = "linear-gradient(to bottom," + hex + " 50%," + originalColor + " 50%)";
    comparison.title = "Новый " + hex + " · вернуть исходный " + originalColor;
    comparison.setAttribute("aria-label", comparison.title);
    paintButton(pa("add"), hex);
    const wheel = mode.selectedIndex === 2;
    const numeric = mode.selectedIndex === 1;
    pa("plane").hidden = slider.hidden = numeric;
    pa("rgb").hidden = !numeric;
    if (numeric) {
        rgbFields.forEach((pair,i) => {
            pair.forEach(input => input.value = rgb[i]);
            const ends = [0,255].map(n => toHex(rgb.map((v,j) => i === j ? n : v)));
            colorTrack(pair[0], ends, hex);
        });
        return;
    }
    slider.setAttribute("aria-label", wheel ? "Яркость" : "Тон");
    slider.max = wheel ? 255 : 360;
    slider.value = wheel ? value * 255 : hue;
    if (wheel) colorTrack(slider, ["#000000",toHex(hsvRgb(hue,saturation,1))], hex);
    else colorTrack(slider, ["red","yellow","lime","cyan","blue","magenta","red"],
        toHex(hsvRgb(slider.valueAsNumber,1,1)));
    const angle = hue * Math.PI / 180;
    const marker = pa("plane").lastElementChild;
    marker.style.left = (wheel ? 50+50*saturation*Math.cos(angle) : 100*saturation) + "%";
    marker.style.top = (wheel ? 50+50*saturation*Math.sin(angle) : 100*(1-value)) + "%";
    const gradient = wheel ? "wheel" + value : "square" + hue;
    if (mapCanvas.dataset.gradient === gradient) return;
    mapCanvas.dataset.gradient = gradient;
    const ctx = mapCanvas.getContext("2d");
    const image = ctx.createImageData(180,180);
    for (let y=0;y<180;y++) for (let x=0;x<180;x++) {
        const a = x/89.5-1, b = y/89.5-1;
        const radius = Math.hypot(a,b);
        if (wheel && radius > 1) continue;
        const pixel = wheel ? hsvRgb((360+Math.atan2(b,a)*180/Math.PI)%360,radius,value) :
            hsvRgb(hue,x/179,1-y/179);
        image.data.set(pixel,4*(180*y+x));
        image.data[4*(180*y+x)+3] = 255;
    }
    ctx.putImageData(image,0,0);
}

function commitHSV() {
    choose(toHex(hsvRgb(hue,saturation,value)),secondary,false);
    renderMixer();
}
mapCanvas.onpointerdown = e => {
    mapCanvas.setPointerCapture(e.pointerId);
    sampleMap(e);
};
mapCanvas.onpointermove = e => {
    if (mapCanvas.hasPointerCapture(e.pointerId)) sampleMap(e);
};
function sampleMap(e) {
    const rect = mapCanvas.getBoundingClientRect();
    const x = clampUnit((e.clientX-rect.left)/rect.width);
    const y = clampUnit((e.clientY-rect.top)/rect.height);
    if (mode.selectedIndex === 2) {
        hue = (360+Math.atan2(y-.5,x-.5)*180/Math.PI)%360;
        saturation = clampUnit(2*Math.hypot(x-.5,y-.5));
    } else {
        saturation = x;
        value = 1-y;
    }
    commitHSV();
}
slider.oninput = () => {
    if (mode.selectedIndex === 2) value = slider.valueAsNumber/255;
    else hue = slider.valueAsNumber;
    commitHSV();
};
mode.onchange = renderMixer;
pa("hex").oninput = e => {
    const hex = e.target.value.toLowerCase();
    if (validHex(hex)) setRGB(hex);
};
pa("hex").onchange = renderMixer;
pa("old").onclick = () => setRGB(originalColor);
pa("cancel").onclick = finishMixer;
pa("remove").onclick = () => {
    colors = colors.filter(c => c !== replacement);
    finishMixer();
    renderPalette();
};
pa("add").onclick = () => {
    if (replacement === null) {
        if (colors.includes(paletteColor())) return note("Такой цвет уже есть в палитре.");
        if (colors.length >= 512) return note("В палитре помещается до 512 цветов.");
        addColors([paletteColor()]);
        note("Цвет добавлен.");
        newSwatch.scrollIntoView({block:"nearest"});
        return;
    }
    if (draftColor !== replacement && colors.includes(draftColor)) return note("Такой цвет уже есть в палитре.");
    colors = colors.map(c => c === replacement ? draftColor : c);
    if (currentColor === replacement) currentColor = draftColor;
    if (secondColor === replacement) secondColor = draftColor;
    finishMixer();
    renderPalette();
};
pa("mix").onclick = () => {
    if (pa("picker").hidden) startMixer();
    else finishMixer();
};

function toggleSample() {
    sampling = !sampling;
    pa("open").classList.toggle("sampling", sampling);
    pa("open").title = sampling ? "Пипетка (Esc - отмена)" : "Палитра";
    updateToolUI();
    paletteDialog.close();
    drawCanvas.focus();
}
pa("pick").onclick = toggleSample;
function sampleCanvas(e) {
    const {x,y} = getCanvasCoords(e);
    const pixel = drawCtx.getImageData(Math.floor(x),Math.floor(y),1,1).data;
    const alpha = pixel[3]/255;
    const rgb = channels(currentBg()).map((bg,i) => bg*(1-alpha)+pixel[i]*alpha);
    choose(toHex(rgb), false);
    toggleSample();
}


// Use the drawing palette without altering the selected brush colours.
const bgDialog = field("bg-dialog");
const bgColor = field("bg-color");
function selectBackground(color) {
    bgColor.value = color;
    for (const button of field("bg-palette").children)
        button.setAttribute("aria-pressed", button.dataset.color === color);
}
bgColor.addEventListener("input", () => selectBackground(bgColor.value));
bgToggleBtn.addEventListener("click", () => {
    if (!editable()) return;
    stopDrawing();
    grid(field("bg-palette"), unique([BLACK, WHITE, ...colors]), selectBackground);
    selectBackground(currentBg());
    bgDialog.showModal();
});
field("bg-cancel").onclick = () => bgDialog.close();
field("bg-apply").onclick = async () => {
    const next = bgColor.value;
    bgDialog.close();
    if (!editable() || next === currentBg()) return;
    const oldBg = currentBg();
    if (!project.layers && [BLACK, WHITE].includes(oldBg) && [BLACK, WHITE].includes(next))
        recolorInk(contrastColor(oldBg), contrastColor(next));
    saveCurrentFrame(next);
    await drawOnionSkin();
};

// ========== Сохранение ==========

saveBtn.addEventListener('click', async () => {
    if (!initialized || fileBusy) return;
    if (playing) { stopPreview(); await loadCurrentFrame(); }
    stopDrawing();
    // прошлая ошибка сохранения не должна висеть при новой попытке
    clearFieldErrors();
    saveError.classList.add("d-none");
    saveProgress.classList.add("d-none");
    dialog.showModal();
});

const publicationFields = [modalTitleInput, field("modal-tags"), field("modal-description")];
let showingFieldErrors = false;

function clearFieldErrors() {
    showingFieldErrors = false;
    for (const input of publicationFields) {
        input.removeAttribute("aria-invalid");
        input.removeAttribute("aria-describedby");
    }
}

function validatePublicationFields(focus) {
    clearFieldErrors();
    const [title, tags, description] = publicationFields;
    const messages = [];
    function invalid(input, message) {
        input.setAttribute("aria-invalid", "true");
        input.setAttribute("aria-describedby", "save-error");
        messages.push(message);
    }
    if (!title.value.trim()) invalid(title, "Введите название мульта");
    if (title.value.trim().length > title.maxLength)
        invalid(title, "Сократите название до 100 символов");
    const values = readTags();
    if (values.length > 20) invalid(tags, "Оставьте не больше 20 тегов");
    if (values.some(tag => tag.length > 30))
        invalid(tags, "Сократите каждый тег до 30 символов");
    if (values.some(tag => !tag.trim())) invalid(tags, "Удалите пустые теги");
    if (description.value.trim().length > description.maxLength)
        invalid(description, "Сократите описание до 1000 символов");
    saveError.classList.add("d-none");
    if (!messages.length) return true;
    showingFieldErrors = true;
    failSave(messages.join("\n"));
    if (focus) publicationFields.find(input => input.hasAttribute("aria-invalid")).focus();
    return false;
}

for (const input of publicationFields) input.addEventListener("input", () => {
    if (showingFieldErrors) validatePublicationFields(false);
});

confirmSave.addEventListener("click", () => {
    if (fileBusy || !initialized || publication) return;
    if (!validatePublicationFields(true)) return;
    api.publish().then(() => dialog.close()).catch(error => {
        if (error.name !== "AbortError")
            failSave(error.publicMessage || ({
                SOURCE_CHANGED: "Исходный мульт изменился. Сравните правки с новой версией в другой вкладке.",
                LIMIT_EXCEEDED: "Превышен лимит размера мульта или количества кадров.",
                FRAME_LOAD_FAILED: "Не удалось подготовить кадры. Проверьте, все ли кадры загружены.",
                ACCESS_DENIED: "Нет прав на публикацию мульта.",
                FEATURE_DISABLED: "Публикация недоступна в этом редакторе.",
                BUSY: "Дождитесь окончания текущей операции."
            }[error.code] || "Не удалось опубликовать мульт. Проверьте статус записи и черновика перед повтором."));
    });
});

const saveProgress = field('save-progress');
const saveError = field('save-error');


function setSaveProgress(text) {
    saveProgress.textContent = text;
    saveProgress.classList.remove('d-none');
}

function failSave(text) {
    if (confirmSave) confirmSave.disabled = !project.complete;
    saveProgress.classList.add('d-none');
    saveError.textContent = text;
    saveError.classList.remove('d-none');
}

// ========== Полноэкранный режим ==========

const information = root.querySelector('slot[name="information"]');
const updateLayout = () => root.querySelector(".afx")
    .classList.toggle("embedded", information.assignedElements().length > 0);
information.addEventListener("slotchange", updateLayout);
updateLayout();
const fullscreenButton = field("afx-fullscreen");
fullscreenButton.addEventListener("click", toggleFullscreen);
const timelineToggle = field("timeline-toggle");
const advancedToggle = field("advanced-toggle");
const advancedTools = field("advanced-tools");
function showAdvancedTools(expanded) {
    advancedTools.hidden = !expanded;
    advancedToggle.setAttribute("aria-expanded", String(expanded));
    if (expanded) renderLayers();
}
advancedToggle.onclick = () => {
    const expanded = advancedTools.hidden;
    if (expanded && fullView()) {
        timelineToggle.setAttribute("aria-expanded", "true");
    }
    showAdvancedTools(expanded);
    if (expanded && fullView()) {
        renderWindow(project.index);
        drawSound();
    }
};
timelineToggle.onclick = () => {
    const expanded = timelineToggle.getAttribute("aria-expanded") !== "true";
    timelineToggle.setAttribute("aria-expanded", String(expanded));
    if (!expanded) showAdvancedTools(false);
    renderWindow(project.index);
    drawSound();
};
function updateFullscreen() {
    resetView();
    timelineToggle.setAttribute("aria-expanded", "false");
    if (fullView()) showAdvancedTools(false);
    if (initialized) drawSound();
    const active = document.fullscreenElement === host;
    fullscreenButton.hidden = !document.fullscreenEnabled;
    fullscreenButton.title = active ? "Выйти из полноэкранного режима (F)" : "На весь экран (F)";
    fullscreenButton.setAttribute("aria-label", fullscreenButton.title);
    fullscreenButton.setAttribute("aria-pressed", String(active));
}

function pageShortcut(e) {
    // Events from this shadow tree have already reached the local handler.
    if (e.composedPath().includes(root) || document.querySelectorAll("animate-fx").length !== 1 ||
        document.querySelector("dialog[open], [role=dialog][aria-modal=true]") ||
        (document.fullscreenElement && document.fullscreenElement !== host)) return;
    handleShortcut(e);
}

async function toggleFullscreen() {
    try {
        if (document.fullscreenElement === host)
            await document.exitFullscreen();
        else await host.requestFullscreen();
    } catch {
        if (fileStatus) fileStatus.textContent = "Полноэкранный режим недоступен";
        emit("error", {code:"FULLSCREEN_FAILED", operation:"fullscreen"});
    }
}

root.addEventListener("keydown", handleShortcut);
function handleShortcut(e) {
    if (fullView() && !e.defaultPrevented && !e.altKey && !e.metaKey &&
        !root.querySelector("dialog[open]") &&
        !e.target.closest?.("input,textarea,select,[contenteditable]")) {
        if (e.ctrlKey) {
            const step = {Equal:1, NumpadAdd:1, Minus:-1, NumpadSubtract:-1,
                Digit0:0, Numpad0:0}[e.code];
            if (Number.isInteger(step)) {
                e.preventDefault();
                if (!drawing) {
                    if (step) changeView(zoom() + step / 10);
                    else resetView();
                }
                return;
            }
        } else if (e.code === "Space") {
            e.preventDefault();
            spaceHeld = true;
            return;
        }
    }
    if (e.defaultPrevented || e.isComposing || (e.ctrlKey && !(e.shiftKey && e.code === 'KeyA')) || e.metaKey || e.altKey ||
        drawing || host.inert || !host.getClientRects().length ||
        root.querySelector("dialog[open]")) return;
    if (e.composedPath().some(node => node.isContentEditable ||
        node.matches?.("input,textarea,select,dialog,[role=textbox],[role=combobox]"))) return;

    if (e.shiftKey && ["KeyA","Delete"].includes(e.code)) {
        e.preventDefault();
        layerAction(e.code === "Delete" ? "delete" : e.ctrlKey ? "before" : "add");
        return;
    }
    if (e.code === "KeyY") { e.preventDefault(); undo(true); return; }
    if (!e.shiftKey) navigateFrames(e);
    if (e.defaultPrevented || !editable()) return;
    if (e.shiftKey &&
        (e.code === "ArrowLeft" || e.code === "ArrowRight")) {
        e.preventDefault();
        const to = project.index + (e.code === "ArrowLeft" ? -1 : 1);
        if (project.move(project.current.frameId, to)) {
            markChanged();
            updateFramesUI();
        }
        return;
    }

    if (e.code === "KeyX" && !e.shiftKey && !e.repeat) {
        e.preventDefault();
        swapColors();
        return;
    }
    if (!e.repeat && (e.code === "KeyP" || (sampling && e.code === "Escape"))) {
        e.preventDefault();
        toggleSample();
        return;
    }

    // Клавиша F (полноэкранный режим)
    if (e.code === "KeyF" && !e.shiftKey && !e.repeat) {
        e.preventDefault();
        toggleFullscreen();
    }

    // Клавиша Z (отмена)
    if (e.code === 'KeyZ') {
        e.preventDefault();
        undo();
    }

    // Клавиша C (копировать)
    if (e.code === 'KeyC') {
        e.preventDefault();
        copyFrame();
    }

    // Клавиша V (вставить)
    if (e.code === 'KeyV') {
        e.preventDefault();
        pasteFrame();
    }

    if (e.code === "KeyG") {
        e.preventDefault();
        fillTool.click();
        return;
    }

    // Клавиша B (карандаш)
    if (e.code === 'KeyB') {
        e.preventDefault();
        if (currentTool !== 'pencil') {
            currentTool = 'pencil';
            updateToolUI();
        }
    }

    // Клавиша E (ластик)
    if (e.code === 'KeyE') {
        e.preventDefault();
        if (currentTool !== 'eraser') {
            currentTool = 'eraser';
            updateToolUI();
        }
    }

    // Клавиша = (увеличить размер)
    if (e.code === 'Equal') {
        e.preventDefault();
        changeBrushSize(1);
    }

    // Клавиша - (уменьшить размер)
    if (e.code === 'Minus') {
        e.preventDefault();
        changeBrushSize(-1);
    }
}

function undo(redo=false) {
    if (playing || fileBusy) return;
    stopDrawing();
    if (wanted !== null) selectPending(null);
    if (!project.undo(redo)) return;
    displayedImage = null;
    markChanged();
    showCurrent();
}

function copyFrame() {
    project.copy();
}

function pasteFrame() {
    if (!project.paste()) {
        alert("Сначала скопируйте кадр (клавиша C)");
        return;
    }
    markChanged();
    showCurrent();
}

// ========== Добавление горячих клавиш + и - для изменения размера кисти ==========

// Функция обновления активности кнопок размера
function updateSizeButtons() {
    sizeBtns.forEach(btn => {
        const size = parseInt(btn.dataset.size);
        btn.classList.toggle('active', size === brushSize);
    });
}

// Функция изменения размера кисти
function changeBrushSize(direction) {
    let newSize;
    if (direction > 0) {
        newSize = Math.ceil(brushSize * 1.2);
    } else {
        newSize = Math.floor(brushSize * 0.8);
    }
    // Ограничения
    newSize = Math.min(500, Math.max(1, newSize));
    if (newSize === brushSize) return;
    brushSize = newSize;
    if (lastMouseCoords) {
        drawCursor(lastMouseCoords.x, lastMouseCoords.y);
    }
    updateSizeButtons();
}

// ========== Добавление предпросмотра размера кисти в виде круга под курсором ==========

let cursorCanvas = field('cursor-canvas');
let cursorCtx = cursorCanvas.getContext('2d');
let lastMouseCoords = null; // последние координаты мыши для восстановления курсора

function drawCursor(x, y) {
    cursorCtx.clearRect(0, 0, cursorCanvas.width, cursorCanvas.height);
    if (currentTool === "fill" || x === undefined || y === undefined) return;

    const radius = brushSize / 2;

    if (brushSize <= 62) {
        cursorCtx.beginPath();
        cursorCtx.arc(x, y, radius, 0, 2 * Math.PI);
        cursorCtx.fillStyle = '#e0e0e0';
        cursorCtx.fill();
    } else {
        const strokeWidth = 4;
        cursorCtx.beginPath();
        cursorCtx.arc(x, y, radius - strokeWidth / 2, 0, 2 * Math.PI);
        cursorCtx.strokeStyle = '#e0e0e0';
        cursorCtx.lineWidth = strokeWidth;
        cursorCtx.stroke();
    }
}

// ========== Добавление предупреждения при уходе со страницы редактора ==========

// Предупреждение при уходе со страницы
let formChanged = false;

let revision = 0;
function markChanged() {
    pristine = false;
    formChanged = true;
    revision++;
    drafts?.resume();
    progress();
    prioritize();
    queueMicrotask(() => emit("change", {
        dirty:formChanged, frameCount:project.length, currentFrame:project.index
    }));
}

const speaker = new PpaaaaaFormat.SoundPlayer();
const emptySound = () => ({mode:"loop",files:[],clips:[]});
let sound = emptySound(), buffers = [], selected = -1, recording, mic, session = 0;
const past = [], future = [];
const rate = () => Math.min(config.limits.maxFps,Math.max(1,Math.round(+field("modal-fps").value || 10)));
const lanes = field("lanes"), scroll = field("audio-scroll");
const position = () => project.index / rate();
function updateTime() {
    field("timecode").textContent = position().toFixed(2) + " / " + (project.length/rate()).toFixed(2) + " с";
    const cursor = lanes.querySelector("i");
    if (cursor) cursor.style.left = project.index*STEP+"px";
}
function drawSound() {
    lanes.dataset.count=String(project.length);
    const scale = rate()*STEP;
    const {clips} = sound;
    const width = Math.max(project.length*STEP,...clips.map(c => (c.at+c.length)*scale));
    lanes.style.width = Math.ceil(width)+"px";
    lanes.style.height = 18 + Math.max(0,...clips.map(c=>c.track+1))*39+"px";
    lanes.replaceChildren();
    const left = scroll.scrollLeft, right = left + scroll.clientWidth + 100;
    for (let i=Math.floor(left/scale); i*scale<Math.min(right,width); i++) {
        const label = document.createElement("span");
        label.textContent = i+" с";
        label.style.left = i*scale+"px";
        lanes.append(label);
    }
    clips.forEach((c,i) => {
        const x = c.at*scale, start = Math.max(left,x), end = Math.min(right,x+c.length*scale);
        if (start >= end) return;
        const canvas = document.createElement("canvas");
        canvas.width = Math.ceil(end-start);
        canvas.height = 36;
        canvas.style.left = start+"px";
        canvas.style.top = (18+c.track*39)+"px";
        canvas.style.opacity = c.muted ? ".45" : "1";
        canvas.classList.toggle("active",i===selected);
        const ctx = canvas.getContext("2d"), buffer = buffers[c.file], data = buffer.getChannelData(0);
        ctx.fillStyle = "#b5fbe3";
        for (let j=0;j<canvas.width;j++) {
            const from = Math.floor((c.start+(start-x+j)/scale)*buffer.sampleRate);
            let peak = 0;
            for (let k=from;k<Math.min(data.length,from+buffer.sampleRate/scale);k+=3)
                peak = Math.max(peak,Math.abs(data[k]));
            ctx.fillRect(j,17-peak*16,1,1+peak*32);
        }
        canvas.onpointerdown = e => {
            if (fileBusy || recording) return;
            canvas.setPointerCapture(e.pointerId);
            selected=i;
            canvas.onpointermove = move => canvas.style.transform =
                "translateX("+Math.max(-x,move.clientX-e.clientX)+"px)";
            canvas.onpointerup = up => {
                if (sound.clips[i] !== c) return;
                const at = Math.max(0,c.at+(up.clientX-e.clientX)/scale);
                if (at !== c.at) modify({...c,at});
                else renderSound();
            };
            canvas.onpointercancel = renderSound;
        };
        lanes.append(canvas);
    });
    lanes.append(document.createElement("i"));
    updateTime();
}
function renderSound() {
    field("sound-mode").value = sound.mode;
    field("sound-undo").disabled = !past.length;
    field("sound-redo").disabled = !future.length;
    drawSound();
    const tools = field("clip-tools"), c = sound.clips[selected];
    tools.replaceChildren();
    if (!c) return;
    for (const [key,label] of Object.entries({track:"Дорожка",at:"Начало, с",start:"Отступ, с",
        length:"Длина, с",volume:"Громкость, %",fadeIn:"Появление, с",fadeOut:"Затухание, с"})) {
        const wrap = document.createElement("label"), input = document.createElement("input");
        wrap.textContent = label+" ";
        input.type = "number";
        input.step = ["track","volume"].includes(key) ? 1 : .01;
        input.min = key==="track" ? 1 : 0;
        input.value = key==="track" ? c.track+1 : key==="volume" ? Math.round(c.volume*100) : +c[key].toFixed(4);
        input.onchange = () => {
            const v = input.valueAsNumber;
            const next = {...c,[key]:key==="track" ? v-1 : key==="volume" ? v/100 : v};
            if (key==="start") next.length = c.start+c.length-v;
            modify(next);
        };
        wrap.append(input);
        tools.append(wrap);
    }
    function button(label,action) {
        const b = document.createElement("button");
        b.type="button"; b.textContent=label; b.onclick=action; tools.append(b);
    }
    button(c.muted ? "Включить" : "Заглушить",()=>modify({...c,muted:!c.muted}));
    button("Разрезать",()=>{
        const t = position()-c.at;
        if (t<=0 || t>=c.length) return alert("Выберите кадр внутри фрагмента");
        modify({...c,length:t,fadeIn:Math.min(t,c.fadeIn),fadeOut:0},
            {...c,at:c.at+t,start:c.start+t,length:c.length-t,fadeIn:0,fadeOut:Math.min(c.length-t,c.fadeOut)});
    });
    button("Удалить",()=>modify());
}
function modify(...items) {
    const clips = sound.clips.slice();
    clips.splice(selected,1,...items);
    const used = [...new Set(clips.map(c=>c.file))];
    commitSound({...sound,files:used.map(i=>sound.files[i]),clips:clips.map(c=>({...c,file:used.indexOf(c.file)}))},
        used.map(i=>buffers[i]));
}
function commitSound(next, decoded=buffers, stack=past, clear=true) {
    try {
        if (fileBusy || recording) return;
        PpaaaaaFormat.checkSound(next);
        if (next.clips.some(c=>c.start+c.length>decoded[c.file].duration+.001))
            throw Error("Фрагмент выходит за границы записи");
        if (playing) stopPreview();
        speaker.prepare(null);
        stack.push({sound,buffers});
        if (stack.length>20) stack.shift();
        if (clear) future.length=0;
        sound=next; buffers=decoded;
        selected=Math.min(selected,sound.clips.length-1);
        markChanged();
    } catch (error) { alert(error.message); }
    finally { renderSound(); }
}
function historyStep(from,to) {
    if (!from.length || fileBusy || recording) return;
    const state=from.pop();
    commitSound(state.sound,state.buffers,to,false);
}
field("sound-undo").onclick=()=>historyStep(past,future);
field("sound-redo").onclick=()=>historyStep(future,past);
field("sound-mode").onchange=e=>commitSound({...sound,mode:e.target.value});
field("modal-fps").addEventListener("change",()=>{
    if (playing) stopPreview();
    speaker.prepare(null);
    field("modal-fps").value=rate();
    drawSound();
});
framesStrip.addEventListener("scroll",()=>{scroll.scrollLeft=framesStrip.scrollLeft;});
scroll.onscroll=()=>{
    if (scroll.scrollLeft<=framesStrip.scrollWidth-framesStrip.clientWidth)
        framesStrip.scrollLeft=scroll.scrollLeft;
    drawSound();
};
field("add-sound").onclick=()=>field("sound-file").click();
field("sound-file").onchange=e=>{
    const file=e.target.files[0];
    e.target.value="";
    if (file) addSound(file,position());
};
async function addSound(file,at) {
    const previous=sound;
    try {
        const files=[...sound.files,file];
        PpaaaaaFormat.checkSound({...sound,files});
        const [buffer]=await PpaaaaaFormat.decodeSound({...emptySound(),files:[file]});
        if (previous!==sound || !connected) return;
        if (buffers.reduce((n,b)=>n+b.duration,buffer.duration)>900) throw Error("Лимит звука - 15 минут");
        const track=Math.min(15,Math.max(-1,...sound.clips.map(c=>c.track))+1);
        selected=sound.clips.length;
        commitSound({...sound,files,clips:[...sound.clips,{track,file:files.length-1,at,start:0,
            length:buffer.duration,volume:1,muted:false,fadeIn:0,fadeOut:0}]},[...buffers,buffer]);
        scroll.scrollTop=scroll.scrollHeight;
    } catch (error) { alert("Не удалось добавить звук. "+error.message); }
}
// Finite WebM with one VP8 track and an optional Opus track. Timestamps are
// derived from frame/sample indices, independent of browser timer throttling.
async function encodeWebM(canvas,frames,meta,audio,duration) {
    const bytes=(...values)=>new Uint8Array(values);
    const uint=n=>{
        const values=[n&255];
        while ((n=Math.floor(n/256))) values.unshift(n&255);
        return new Uint8Array(values);
    };
    const float=n=>{
        const data=new DataView(new ArrayBuffer(8));
        data.setFloat64(0,n);
        return data.buffer;
    };
    function element(id,...parts) {
        const payload=new Blob(parts);
        if (payload.size>=0xfffffff) throw Error("Слишком большой WebM");
        return new Blob([uint(id),uint(0x10000000+payload.size),payload]);
    }
    const header=element(0x1a45dfa3,element(0x4282,"webm"),element(0x4287,uint(4)),
        element(0x4285,uint(2)));
    const info=element(0x1549a966,element(0x2ad7b1,uint(1000000)),
        element(0x4489,float(duration*1000)),element(0x4d80,"Animate FX"),element(0x5741,"Animate FX"));
    const {width,height}=canvas;
    const tracks=[element(0xae,element(0xd7,uint(1)),element(0x73c5,uint(1)),
        element(0x83,uint(1)),element(0x86,"V_VP8"),
        element(0x23e383,uint(Math.round(1e9/meta.fps))),
        element(0xe0,element(0xb0,uint(width)),element(0xba,uint(height))))];
    const packets=[];
    let size=0, failure, opus, privateData;
    const error=e=>{failure=e;};
    const output=track=>(chunk,config)=>{
        if (failure) return;
        if ((size+=chunk.byteLength)>PpaaaaaFormat.LIMITS.archive) {
            failure=Error("Превышен лимит WebM");
            return;
        }
        if (track===2 && config?.decoderConfig?.description) privateData=config.decoderConfig.description;
        const data=new Uint8Array(chunk.byteLength);
        chunk.copyTo(data);
        packets.push({track,data,time:Math.max(0,Math.round(chunk.timestamp/1000)),key:chunk.type==="key"});
    };
    const video=new VideoEncoder({output:output(1),error});
    try {
        video.configure({codec:"vp8",width,height,framerate:meta.fps,bitrate:4000000,
            hardwareAcceleration:"prefer-software",latencyMode:"realtime"});
        const ctx=canvas.getContext("2d");
        const count=Math.ceil(duration*meta.fps);
        for (let i=0;i<count;i++) {
            if (failure) throw failure;
            if (!connected) throw Error("Редактор закрыт");
            const j=i%frames.length;
            const bitmap=await createImageBitmap(frames[j]);
            ctx.fillStyle=meta.frame_backgrounds[j];
            ctx.fillRect(0,0,meta.width,meta.height);
            ctx.drawImage(bitmap,0,0);
            bitmap.close();
            const frame=new VideoFrame(canvas,{timestamp:Math.round(i*1e6/meta.fps)});
            try { video.encode(frame,{keyFrame:i%(meta.fps*2)===0}); }
            finally { frame.close(); }
            if (video.encodeQueueSize>=4) await video.flush();
        }
        await video.flush();
        if (audio) {
            opus=new AudioEncoder({output:output(2),error});
            opus.configure({codec:"opus",numberOfChannels:2,sampleRate:48000,bitrate:128000});
            const channels=[audio.getChannelData(0),audio.getChannelData(1)];
            const samples=Math.ceil(duration*48000);
            for (let i=0;i<samples;i+=960) {
                if (failure) throw failure;
                if (!connected) throw Error("Редактор закрыт");
                const n=Math.min(960,samples-i), data=new Float32Array(2*n);
                for (let j=0;j<n;j++) {
                    const pos=(i+j)*audio.sampleRate/48000;
                    if (pos>=audio.length && meta.sound.mode!=="music") break;
                    const k=Math.floor(pos)%audio.length, f=pos-Math.floor(pos);
                    for (let c=0;c<2;c++) {
                        const src=channels[c];
                        data[c*n+j]=src[k]*(1-f)+src[(k+1)%src.length]*f;
                    }
                }
                const part=new AudioData({format:"f32-planar",numberOfChannels:2,numberOfFrames:n,
                    sampleRate:48000,timestamp:Math.round(i*1e6/48000),data});
                try { opus.encode(part); } finally { part.close(); }
                if (opus.encodeQueueSize>=100) await opus.flush();
            }
            await opus.flush();
            const head=privateData ?? bytes(79,112,117,115,72,101,97,100,1,2,56,1,128,187,0,0,0,0,0);
            tracks.push(element(0xae,element(0xd7,uint(2)),element(0x73c5,uint(2)),
                element(0x83,uint(2)),element(0x86,"A_OPUS"),element(0x63a2,head),
                element(0x56aa,uint(6500000)),element(0x56bb,uint(80000000)),
                element(0xe1,element(0xb5,float(48000)),element(0x9f,uint(2)))));
        }
    } finally {
        if (video.state!=="closed") video.close();
        if (opus && opus.state!=="closed") opus.close();
    }
    if (failure) throw failure;
    const clusters=[];
    let start=-1, blocks=[];
    for (const {track,time,key,data} of packets.sort((a,b)=>a.time-b.time)) {
        if (start<0 || time-start>=10000 || (track===1 && key && time>start)) {
            if (blocks.length) clusters.push(element(0x1f43b675,...blocks));
            start=time;
            blocks=[element(0xe7,uint(start))];
        }
        const t=time-start;
        blocks.push(element(0xa3,bytes(128+track,t>>8,t&255,key?128:0),data));
    }
    if (blocks.length) clusters.push(element(0x1f43b675,...blocks));
    const file=new Blob([header,element(0x18538067,info,element(0x1654ae6b,...tracks),...clusters)],
        {type:"video/webm"});
    if (file.size>PpaaaaaFormat.LIMITS.archive) throw Error("Превышен лимит WebM");
    return file;
}

async function exportWebM(meta,frames,audioBuffers) {
    const player=new PpaaaaaFormat.SoundPlayer();
    let stream, recorder, canvas;
    try {
        const {width,height,fps}=meta;
        canvas=document.createElement("canvas");
        const scale=Math.min(1,1920/width,1080/height);
        canvas.width=Math.max(2,Math.round(width*scale/2)*2);
        canvas.height=Math.max(2,Math.round(height*scale/2)*2);
        const ctx=canvas.getContext("2d");
        ctx.scale(canvas.width/width,canvas.height/height);

        const seconds=frames.length/fps;
        player.prepare(meta.sound,audioBuffers,seconds);
        const audio=await player.buffer;
        const duration=player.mode==="music" && audio ? Math.max(seconds,audio.duration) : seconds;
        if (window.VideoEncoder && (!audio || window.AudioEncoder)) {
            return await encodeWebM(canvas,frames,meta,audio,duration);
        }
        canvas.style.cssText="position:fixed;left:-10000px;top:0;pointer-events:none";
        document.body.append(canvas);
        stream=canvas.captureStream(0);
        let output;
        if (audio) {
            player.ctx=new AudioContext();
            await player.ctx.resume();
            output=player.ctx.createMediaStreamDestination();
            stream.addTrack(output.stream.getAudioTracks()[0]);
        }
        recorder=new MediaRecorder(stream,{mimeType:audio ? "video/webm;codecs=vp8,opus" : "video/webm;codecs=vp8"});
        const chunks=[];
        let size=0;
        recorder.ondataavailable=event=>{
            chunks.push(event.data);
            size+=event.data.size;
        };
        let failure;
        recorder.onerror=e=>{failure=e.error;};
        const done=new Promise(resolve=>recorder.onstop=resolve);
        let started;
        for (let i=0;i<Math.ceil(duration*fps);i++) {
            if (!connected || size>PpaaaaaFormat.LIMITS.archive) throw Error("Экспорт прерван");
            const index=i%frames.length;
            const bitmap=await createImageBitmap(frames[index]);
            ctx.fillStyle=meta.frame_backgrounds[index];
            ctx.fillRect(0,0,width,height);
            ctx.drawImage(bitmap,0,0);
            bitmap.close();
            if (!i) {
                await new Promise((resolve,reject)=>{
                    const timer=setTimeout(()=>reject(Error("Не удалось начать запись WebM")),15000);
                    recorder.onstart=()=>{clearTimeout(timer); resolve();};
                    recorder.onerror=e=>{clearTimeout(timer); failure=e.error; reject(failure);};
                    try { recorder.start(500); }
                    catch (error) { clearTimeout(timer); reject(error); }
                });
                await player.play(0,output);
                started=performance.now();
                // Trigger a paint after recording starts, even for one frame.
                ctx.drawImage(canvas,0,0,width,height);
            }
            stream.getVideoTracks()[0].requestFrame?.();
            await new Promise(resolve=>setTimeout(resolve,started+(i+1)*1000/fps-performance.now()));
        }
        // Record the final time boundary without adding half a second to short clips.
        ctx.drawImage(canvas,0,0,width,height);
        stream.getVideoTracks()[0].requestFrame?.();
        await new Promise(resolve=>setTimeout(resolve,50));
        recorder.stop();
        await done;
        if (failure) throw failure;
        if (!size || size>PpaaaaaFormat.LIMITS.archive) throw Error("Проверьте размер видео");
        return new Blob(chunks,{type:"video/webm"});
    } finally {
        if (recorder && recorder.state!=="inactive") recorder.stop();
        stream?.getTracks().forEach(t=>t.stop());
        canvas?.remove();
        player.close();
    }
}

const recordButton=field("record");
function releaseMic() {
    mic?.getTracks().forEach(t=>t.stop());
    mic=null;
    recording=null;
    recordButton.textContent="Микрофон";
}
function cancelRecording() {
    session++;
    if (recording?.state==="recording") recording.stop();
    releaseMic();
}
recordButton.onclick=async()=>{
    if (recording?.state==="recording") return recording.stop();
    if (recording) return cancelRecording();
    if (fileBusy) return;
    const token=++session;
    recording={};
    try {
        if (playing) stopPreview();
        const stream=await navigator.mediaDevices.getUserMedia({audio:true});
        if (token!==session) return stream.getTracks().forEach(t=>t.stop());
        mic=stream;
        const recorder=recording=new MediaRecorder(stream), chunks=[];
        let size=0;
        for (let n=3;n;n--) {
            recordButton.textContent="Отмена ("+n+")";
            await new Promise(resolve=>setTimeout(resolve,1000));
            if (token!==session) return;
        }
        const at=position();
        recorder.ondataavailable=e=>{
            chunks.push(e.data);
            if ((size+=e.data.size)>64*1024*1024 && recorder.state==="recording") recorder.stop();
        };
        recorder.onstop=()=>{
            if (token!==session) return;
            releaseMic();
            if (playing) stopPreview();
            addSound(new Blob(chunks,{type:recorder.mimeType}),at);
        };
        recorder.start(1000);
        setTimeout(()=>{if (recorder.state==="recording") recorder.stop();},900000);
        recordButton.textContent="Остановить запись";
        startPreview();
    } catch (error) {
        if (token===session) { cancelRecording(); alert("Микрофон недоступен. "+error.message); }
    }
};

let drafts;
for (const id of ["modal-title", "modal-description", "modal-fps", "modal-tags"]) {
    field(id).addEventListener("input", markChanged);
}

// Предупреждение перед уходом
function warn(e) {
    if ((formChanged || drawing) && !drafts.savedForNavigation) {
        e.preventDefault();
        e.returnValue = 'Вы уверены, что хотите выйти? Весь текущий прогресс будет удалён.';
        return e.returnValue;
    }
}

// ========== Локальный формат ==========
const fileInput = field('cartoon-file');
const exportBtn = field('export-file');
const importBtn = field('import-file');
const fileStatus = field('file-status');
const workspace = root.querySelector('.editor-left');

if (fileInput) {
    fileInput.accept = PpaaaaaFormat.FILE_TYPES.join(",");
    const picker = field("file-extension");
    if (picker) {
        picker.textContent = "";
        for (const extension of PpaaaaaFormat.FILE_TYPES) {
            const option = document.createElement("option");
            option.value = option.textContent = extension;
            picker.appendChild(option);
        }
        picker.addEventListener("change", () => {
            field("gif-hint").hidden = picker.value !== ".gif";
            field("webm-hint").hidden = picker.value !== ".webm";
        });
    }
}
let originalTags = [];
function readTags() {
    const value=field('modal-tags').value;
    return value===originalTags.join(', ') ? originalTags.slice() : value.split(',').map(s=>s.trim()).filter(Boolean);
}
function setMetadata(m) {
    originalTags=Array.isArray(m.tags) ? m.tags.filter(t=>typeof t==='string') : [];
    field('modal-title').value = m.title;
    field('modal-fps').value = m.fps;
    field('modal-tags').value = originalTags.join(', ');
    field('modal-description').value = m.description;
}
function metadata() {
    return {...(project.layers ? {layers:{stack:project.layers,rows:project.ordered().map(cells)}} : {}),
        ...(sound.clips.length ? {sound} : {}),title:field('modal-title').value.trim(), description:field('modal-description').value.trim(),
        tags:readTags(),
        fps:Number(field('modal-fps').value), width:drawCanvas.width,height:drawCanvas.height,
        frame_backgrounds:project.ordered().map(frame => frame.background)};
}
function busy(value, message='') {
    fileBusy = value;
    workspace.inert = value || !initialized;
    const unavailable = workspace.inert || !project.complete;
    previewBtn.disabled = workspace.inert || (!loader && !project.complete);
    exportBtn.disabled = unavailable;
    confirmSave.disabled = unavailable || !!publication;
    if (fileStatus) fileStatus.textContent = message;
}
function resizeCanvases(width,height) {
    for (const canvas of [drawCanvas,bgCanvas,cursorCanvas]) {
        canvas.width=width; canvas.height=height;
    }
    onionCanvas=null;
}
async function normalizedFrames(width,height, images) {
    const canvas = document.createElement('canvas');
    canvas.width=width; canvas.height=height;
    const ctx=canvas.getContext('2d');
    const blobs=[];
    let size=0;
    for (const src of images) {
        const img=await loadImage(src);
        let blob;
        if (img.naturalWidth===width && img.naturalHeight===height) blob=await src;
        else {
            ctx.clearRect(0,0,width,height); ctx.drawImage(img,0,0,width,height);
            blob=await AnimateFXFrames.encode(canvas);
        }
        if (!blob || (size+=blob.size)>PpaaaaaFormat.LIMITS.total) throw new Error('Мульт слишком большой');
        blobs.push(blob);
    }
    return blobs;
}
importBtn?.addEventListener("click", () => {
    if (config.features.requestImport) emit("file-request", {operation:"importFile"});
    else if (config.features.importFile) fileInput.click();
});
fileInput?.addEventListener('change',async()=>{
    const file=fileInput.files[0]; fileInput.value='';
    if(!file || fileBusy || !initialized) return;
    if(playing) { stopPreview(); await loadCurrentFrame(); }
    if (formChanged && !confirm("Заменить текущий мульт?")) return;
    return api.importFile(file, {discardChanges:true}).catch(() => {});
});
exportBtn.addEventListener("click", async () => {
    if (fileBusy || publication || !initialized || exportBtn.disabled) return;
    if (config.features.requestExport) {
        emit("file-request", {operation:"exportFile"});
        return;
    }
    if (!validatePublicationFields(true)) return;
    exportBtn.disabled = true;
    try {
        const extension = field("file-extension").value;
        const title = metadata().title;
        const archive = await api.exportFile({format:extension.slice(1)});
        PpaaaaaFormat.download(archive, title, extension);
        pa("conflict").close();
        paletteDialog.close();
        dialog.close();
    } catch (error) {
        failSave(error.code === "LIMIT_EXCEEDED"
            ? "Мульт слишком большой для выбранного формата. Скачайте проект .ppaaaaa."
            : "Проверьте название, FPS и размер мульта.");
    } finally {
        exportBtn.disabled = fileBusy || !project.complete;
    }
});

// Editable state stays private to this instance. Snapshots contain immutable PNG strings.
let loadController, publication, connected = false;
let draftSource = null;
let initialSource = null;
const snapshot = () => {
    const records = project.ordered().map(({frameId,image,background}) => ({
        frameId, imageId:image.imageId, src:image.src, missing:image.missing, background
    }));
    return {records, images:records.map(f => f.src), meta:metadata(), index:project.index, source:draftSource};
};
const fault = code => Object.assign(new Error(code), {code});
function report(operation, error, fallback) {
    if (error?.name === "AbortError") return error;
    const known = ["BUSY","FEATURE_DISABLED","UNSAVED_CHANGES","LIMIT_EXCEEDED",
        "INVALID_SOURCE","FRAME_LOAD_FAILED","SOURCE_CHANGED","ACCESS_DENIED","UNSUPPORTED_FORMAT"];
    const code = known.includes(error?.code) ? error.code : fallback;
    emit("error", {code, operation});
    const result = fault(code);
    if (operation === "publish" && typeof error?.publicMessage === "string" &&
        error.publicMessage.length <= 240 && error.publicMessage.trim())
        result.publicMessage = error.publicMessage.trim();
    if (fileStatus) fileStatus.textContent = result.publicMessage || ({
        UNSUPPORTED_FORMAT:"Версия формата файла не поддерживается.",
        LIMIT_EXCEEDED:"Превышено ограничение проекта.",
        UNSAVED_CHANGES:"Сначала сохраните текущий мульт.",
        SOURCE_CHANGED:"Исходный мульт изменился.",
        INVALID_FILE:"Ошибка открытия файла.",
        PUBLISH_FAILED:"Не удалось подтвердить публикацию."
    }[code] || "Не удалось выполнить операцию.");
    return result;
}

function configure() {
    if (initialized && pristine && !drawing && !fileBusy && !publication &&
        project.length === 1 && currentBg() !== config.defaultBackground) {
        project.setBlankBackground(config.defaultBackground);
        updateFramesUI();
    }
    const theme = config.appearance.theme;
    root.querySelector(".afx").dataset.bsTheme = theme === "auto"
        ? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light") : theme;
    configurePalette();
    importBtn.hidden = !config.features.importFile && !config.features.requestImport;
    exportBtn.hidden = field("file-extension").hidden =
        root.querySelector('label[for="file-extension"]').hidden = !config.features.exportFile && !config.features.requestExport;
    confirmSave.hidden = !config.features.publish || !config.transport;
    field("modal-fps").max = config.limits.maxFps;
    if (initialized && !playing) drawOnionSkin();
}

async function restoreState({images,meta,index,records,source}, signal, prepared) {
    await prepared.ensure(images[index], () => !signal.aborted);
    if (meta.layers) await PpaaaaaFormat.validateLayers(meta.layers,{...meta,frame_count:images.length});
    const first = prepared.get(images[index]);
    signal.throwIfAborted();
    if (!first || first.width !== meta.width || first.height !== meta.height) throw fault("INVALID_SOURCE");
    draftSource = source;
    const resume = source && initialSource && config.loadingMode === "progressive" &&
        source.id === config.draftContext.project && source.revision === initialSource.revision &&
        source.count === initialSource.frameCount && meta.width === initialSource.width &&
        meta.height === initialSource.height && images.includes(null) && !loader?.stopped;
    const trusted = sourceOriginal && source && initialSource &&
        source.id === config.draftContext.project && source.revision === initialSource.revision &&
        source.count === initialSource.frameCount;
    const decoded = meta.sound ? await PpaaaaaFormat.decodeSound(meta.sound,signal) : [];
    replaceState(images, meta, index, prepared, {draft:true, saved:records,decoded});
    sourceOriginal = !!trusted;
    if (resume) {
        loader = createLoader(initialSource);
        loader.start(project.ordered());
    }
    markChanged();
}

function replaceState(images, meta, index, prepared, options) {
    const image = prepared.get(images[index]);
    if (!image) throw fault("FRAME_LOAD_FAILED");
    cache.close();
    cache = prepared;
    loader?.pause();
    loader = null;
    sourceOriginal = false;
    announced = completed = false;
    lastProgress = "";
    loadErrors.replaceChildren();
    selectPending(null);
    pristine = false;
    ++frameLoadGeneration;
    ++thumbGeneration;
    resizeCanvases(meta.width, meta.height);
    project.reset(images, meta.frame_backgrounds, index, {...options,layers:meta.layers});
    displayedImage = project.current.image;
    lastMouseCoords = null;
    setMetadata(meta);
    cancelRecording();
    speaker.prepare(null);
    sound=meta.sound ?? emptySound();
    buffers=options.decoded ?? [];
    past.length=future.length=0;
    selected=sound.clips.length-1;
    renderSound();
    drawCtx.drawImage(image, 0, 0, meta.width, meta.height);
    if (project.layers) {
        displayedImage = null;
        loadCurrentFrame();
    }
    drawOnionSkin();
    updateFramesUI();
}

async function openProject(input, options, local, initial = false) {
    const operation = local ? "importFile" : "loadProject";
    let controller, queue, prepared;
    try {
        if (publication || (fileBusy && !loadController)) throw fault("BUSY");
        if (local && !config.features.importFile) throw fault("FEATURE_DISABLED");
        stopDrawing();
        if (formChanged && !options?.discardChanges) throw fault("UNSAVED_CHANGES");
        if (playing) stopPreview();
        loadController?.abort();
        controller = loadController = new AbortController();
        const {signal} = controller;
        busy(true, "Проверка мульта…");
        dialog.inert = true;
        loader?.pause();
        const resumable = !local && typeof input?.revision === "string" && input.revision.trim() &&
            input.revision.length <= 256 && config.draftContext.project.length <= 256;
        prepared = newCache();
        if (initial && resumable && config.loadingMode === "progressive") queue = createLoader(input, prepared);
        const accept = (bitmap, blob, index) => {
            signal.throwIfAborted();
            return prepared.accept(bitmap, blob, index === 0);
        };
        const {meta, images} = await AnimateFXData.read(input, local, config.limits, signal, queue, accept);
        const decoded = meta.sound ? await PpaaaaaFormat.decodeSound(meta.sound,signal) : [];
        await prepared.ensure(images[0], () => !signal.aborted);
        signal.throwIfAborted();
        if (initialized) {
            await drafts.beforeImport(signal);
            signal.throwIfAborted();
        }
        queue?.checkSource(signal);
        initialSource = resumable ? input : null;
        draftSource = initialSource ? {id:config.draftContext.project, revision:input.revision, count:images.length} : null;
        replaceState(images, meta, 0, prepared, {decoded,editableOriginal:!local && input.editableOriginal === true});
        initialized = true;
        loader = queue ?? null;
        sourceOriginal = !local && input.editableOriginal === true;
        formChanged = false;
        revision++;
        busy(false, "Мульт открыт");
        dialog.inert = false;
        loadController = null;
        // Also covers an explicit retry after a failed initial source.
        if (host.isConnected) connect();
        if (loader) loader.start(project.ordered());
        announce();
        if (local) emit("import", {frameCount:images.length});
        emit("change", {dirty:false, frameCount:images.length, currentFrame:0});
    } catch (error) {
        if (controller?.signal.aborted) throw controller.signal.reason;
        if (queue) {
            loadErrors.replaceChildren();
            const code = error?.code || "FRAME_LOAD_FAILED";
            frameError(null, 0, code, code === "FRAME_LOAD_FAILED" ?
                () => api.initial(input).catch(() => {}) : null);
        }
        throw report(operation, error, local ? "INVALID_FILE" : "INVALID_SOURCE");
    } finally {
        if (prepared && prepared !== cache) prepared.close();
        if (controller && controller === loadController) {
            loadController = null;
            busy(false, fileStatus.textContent);
            dialog.inert = !initialized;
            if (connected) loader?.resume();
        }
    }
}

function checkedSnapshot(overrides = {}) {
    if (fileBusy) throw fault("BUSY");
    if (!initialized) throw fault("INVALID_SOURCE");
    stopDrawing();
    if (!project.complete) throw fault("FRAME_LOAD_FAILED");
    const sent = snapshot();
    for (const key of ["title","description","tags"]) {
        if (Object.hasOwn(overrides, key)) sent.meta[key] = structuredClone(overrides[key]);
    }
    if (sent.meta.fps > config.limits.maxFps || sent.images.length > config.limits.maxFrames)
        throw fault("LIMIT_EXCEEDED");
    PpaaaaaFormat.validateMetadata({...sent.meta, format_version:PpaaaaaFormat.FORMAT_VERSION,
        editor:AFX_EDITOR, frame_count:sent.images.length}, AFX_EDITOR.version);
    return sent;
}

async function exportFile(options) {
    try {
        if (!config.features.exportFile) throw fault("FEATURE_DISABLED");
        if (!["ppaaaaa","gif","webm"].includes(options?.format ?? "ppaaaaa")) throw fault("UNSUPPORTED_FORMAT");
        const {meta,images} = checkedSnapshot(options?.metadata);
        const audioBuffers = buffers.slice();
        const blobs = await normalizedFrames(meta.width, meta.height, images);
        const archive = options?.format === "webm"
            ? await exportWebM(meta, blobs, audioBuffers)
            : options?.format === "gif"
            ? await PpaaaaaFormat.exportGif(meta, blobs)
            : await PpaaaaaFormat.exportFile(meta, blobs, AFX_EDITOR);
        emit("export", {frameCount:images.length});
        return archive;
    } catch (error) {
        throw report("exportFile", error, error.message?.includes("лимит") ? "LIMIT_EXCEEDED" : "INVALID_FILE");
    }
}

async function publish() {
    let controller;
    try {
        if (publication) throw fault("BUSY");
        if (!config.features.publish || !config.transport) throw fault("FEATURE_DISABLED");
        const sent = checkedSnapshot();
        const state = revision;
        const plan = project.publicationPlan();
        const baseRevision = sourceOriginal ? sent.source?.revision : undefined;
        controller = publication = new AbortController();
        const {signal} = controller;
        confirmSave.disabled = true;
        drafts.checkpoint(true);
        const frameCount = sent.images.length;
        emit("publish-start", {frameCount});
        if (sent.meta.layers && new Blob([JSON.stringify(sent.meta.layers)]).size > PpaaaaaFormat.LIMITS.frame)
            throw fault("LIMIT_EXCEEDED");
        const blobs = await AnimateFXData.waitFor(Promise.all(sent.images), signal);
        let total = 0;
        for (const blob of blobs) {
            if (!(blob instanceof Blob) || !blob.size || blob.type !== "image/png")
                throw fault("FRAME_LOAD_FAILED");
            if (blob.size > PpaaaaaFormat.LIMITS.frame || (total += blob.size) > PpaaaaaFormat.LIMITS.total)
                throw fault("LIMIT_EXCEEDED");
        }
        const encoded = await AnimateFXData.waitFor(project.encodedPlan(AnimateFXFrames.match, plan), signal);
        const result = await AnimateFXData.send(config.transport, sent.meta, encoded, signal, detail => {
            if (publication !== controller || signal.aborted) return;
            setSaveProgress("Кадр " + (detail.index + 1) + " / " + detail.total + " · " + detail.percent + "%");
            emit("publish-progress", detail);
        }, baseRevision);
        signal.throwIfAborted();
        // Only the frozen snapshot was written. Edits made while waiting
        // still point at their own immutable images, including through undo.
        if (sourceOriginal && result.baseRevision) {
            project.confirmPublication(sent.records, blobs);
            draftSource = {...sent.source, revision:result.baseRevision, count:frameCount};
        } else {
            // Even a legacy draft may have matched bytes of the previous
            // original. Never reuse that lookup table after a successful save.
            project.confirmPublication([], []);
            if (sourceOriginal) draftSource = null;
            sourceOriginal = false;
        }
        initialSource = null;
        if (state === revision && drafts.same(sent, snapshot()) && !drawing) {
            await drafts.published();
            signal.throwIfAborted();
            if (state === revision && !drawing) formChanged = false;
        }
        if (formChanged || drawing) {
            stopDrawing();
            drafts.resume();
            drafts.checkpoint(true);
        }
        publication = null;
        confirmSave.disabled = false;
        saveProgress.classList.add("d-none");
        emit("publish-complete", {...result, dirty:formChanged});
        return result;
    } catch (error) {
        if (controller?.signal.aborted) throw controller.signal.reason;
        if (controller) {
            stopDrawing();
            drafts.checkpoint(true);
        }
        throw report("publish", error, "PUBLISH_FAILED");
    } finally {
        if (controller && publication === controller) {
            publication = null;
            confirmSave.disabled = false;
            saveProgress.classList.add("d-none");
        }
    }
}

let refreshOnConnect = false;
function connect() {
    if (connected || !initialized) return;
    connected = true;
    updateFullscreen();
    document.addEventListener("fullscreenchange", updateFullscreen);
    document.addEventListener("keydown", pageShortcut);
    window.addEventListener("keyup", releaseSpace);
    window.addEventListener("blur", releaseSpace);
    resizeTimeline.observe(framesStrip);
    loader?.resume();
    if (refreshOnConnect) {
        loadCurrentFrame().then(ok => { if (ok && connected) drawOnionSkin(); });
        updateFramesUI();
        refreshOnConnect = false;
    }
    window.addEventListener("beforeunload", warn);
    window.addEventListener("pagehide", api.stopPreview);
    drafts.connect();
}

function disconnect() {
    cancelRecording();
    speaker.close();
    refreshOnConnect = initialized;
    connected = false;
    document.removeEventListener("fullscreenchange", updateFullscreen);
    document.removeEventListener("keydown", pageShortcut);
    window.removeEventListener("keyup", releaseSpace);
    window.removeEventListener("blur", releaseSpace);
    resizeTimeline.disconnect();
    loader?.pause();
    window.removeEventListener("beforeunload", warn);
    window.removeEventListener("pagehide", api.stopPreview);
    loadController?.abort();
    publication?.abort();
    if (playing) stopPreview();
    ++thumbGeneration;
    ++frameLoadGeneration;
    ++onionGeneration;
    onionCanvas = null;
    cache.close();
    cache = newCache();
    drafts.disconnect();
    if (dialog.open) dialog.close();
    if (bgDialog.open) bgDialog.close();
}

function requireProject(operation) {
    if (fileBusy) throw report(operation, fault("BUSY"));
    if (!initialized) throw report(operation, fault("INVALID_SOURCE"));
}

const api = {
    connect, disconnect, configure, exportFile, publish, announce,
    async saveDraft() {
        requireProject("saveDraft");
        return drafts.saveCurrent();
    },
    initial:input => openProject(input, {}, false, true),
    importFile:(file, options) => openProject(file, options, true),
    loadProject:(source, options) => openProject(source, options, false),
    get dirty() { return formChanged || drawing; },
    get loading() { return fileBusy || !!loader?.active; },
    get editable() { return editable(); },
    get loadedFrameCount() { return project.loadedCount; },
    get projectComplete() { return initialized && project.complete; },
    get draftComplete() { return drafts.complete; },
    get publishing() { return !!publication; },
    get currentFrame() { return project.index; },
    get frameCount() { return project.length; },
    get fps() { return initialized ? Number(field("modal-fps").value) : 0; },
    addFrame() {
        requireProject("addFrame");
        if (project.length >= config.limits.maxFrames) throw report("addFrame", fault("LIMIT_EXCEEDED"));
        if (playing) throw report("addFrame", fault("BUSY"));
        stopDrawing();
        addFrameBtn.click();
    },
    undo() {
        requireProject("undo");
        if (playing) throw report("undo", fault("BUSY"));
        stopDrawing();
        undo();
    },
    preview() {
        requireProject("preview");
        if (!project.complete && !loader) throw report("preview", fault("FRAME_LOAD_FAILED"));
        if (!playing) { stopDrawing(); startPreview(); }
    },
    stopPreview() { if (playing) stopPreview(); },
};

setMetadata({title:"", fps:Math.min(10,config.limits.maxFps), tags:[], description:""});
workspace.inert = true;
configure();
async function recoverMissing(signal) {
    const source = initialSource;
    const origin = draftSource;
    const matches = () => origin && source && source === initialSource && origin === draftSource &&
        origin.id === config.draftContext.project && source.revision === origin.revision &&
        source.frameCount === origin.count && source.width === drawCanvas.width && source.height === drawCanvas.height;
    const meta = metadata();
    for (const frame of project.ordered()) {
        if (frame.image.src !== null) continue;
        signal.throwIfAborted();
        if (!matches()) throw fault("SOURCE_CHANGED");
        const {image,background} = await source.getFrame(frame.image.missing, signal);
        if (!PpaaaaaFormat.isBackground(background)) throw fault("FRAME_LOAD_FAILED");
        await AnimateFXDraftStore.validateImage(image, meta, bitmap => {
            signal.throwIfAborted();
            if (!matches()) throw fault("SOURCE_CHANGED");
            return cache.accept(bitmap, image, false);
        });
        signal.throwIfAborted();
        if (!matches()) throw fault("SOURCE_CHANGED");
        if (project.fillMissing(frame, image, background)) {
            updateFramesUI();
            markChanged();
            if (project.complete && !fileBusy) busy(false);
        }
    }
}

drafts = createDrafts({
    newCache,
    recoverMissing, automatic:() => !!loader, restored:announce,
    field, context:config.draftContext, snapshot, restoreState, busy, stopDrawing,
    recovered:() => emit("draft-recovered"),
    dirty:() => formChanged, blocked:() => fileBusy || !!publication,
    drawing:() => drawing, limits:() => config.limits
});
updateSizeButtons();
updateToolUI();
// The first successful load owns the canvas, timeline and draft session.
api.started = config.project ? Promise.resolve() : initBlankProject();
return api;
}
