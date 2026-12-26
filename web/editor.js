"use strict";
const AFX_EDITOR = Object.freeze({name: "Animate FX", version: "1.0.3"});

// One closure per component.
function createAnimateEditor(root, host, config, emit = () => {}) {
const field = id => root.getElementById(id);
const afxVersion = field("afx-version");
if (afxVersion) {
    afxVersion.textContent = AFX_EDITOR.version;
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
let colorBtns = root.querySelectorAll('.color-btn');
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
    return bg === BLACK ? WHITE : BLACK;
}

function currentBg() {
    return project.current?.background ?? WHITE;
}

function selectColor(color) {
    colorBtns.forEach(b => b.classList.toggle('active', b.dataset.color === color));
    currentColor = color;
}

// Показать фон текущего кадра: подложка холста (CSS-переменная в
// editor.css) и кнопка "чернил" в палитре - контрастный к фону цвет. Если
// кисть рисовала чернилами прошлого фона, она переходит на новые.
function applyBackground() {
    const bg = currentBg();
    const ink = contrastColor(bg);
    const oldInk = inkBtn.dataset.color;
    workspace.style.setProperty('--canvas-bg', bg);
    inkBtn.dataset.color = ink;
    inkBtn.style.background = ink;
    inkBtn.title = ink === WHITE ? 'Белый' : 'Чёрный';
    inkBtn.setAttribute("aria-label", inkBtn.title);
    selectColor(currentColor === oldInk || currentColor === bg ? ink : currentColor);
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
function saveCurrentFrame(background = currentBg()) {
    project.draw(AnimateFXFrames.encode(drawCanvas), background);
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
const thumbCache = new Map();  // imageId -> миниатюра (dataURL)
const thumbCanvas = document.createElement('canvas');
thumbCanvas.width = THUMB_W;
thumbCanvas.height = THUMB_H;
const thumbCtx = thumbCanvas.getContext('2d');
let thumbQueue = Promise.resolve();
let alive = new Set();
let thumbGeneration = 0;

// Миниатюры делаются по одной, в очереди: распаковывать сотни
// полноразмерных кадров разом - тот же удар по памяти.
function makeThumbnail(img) {
    thumbCtx.clearRect(0, 0, THUMB_W, THUMB_H);
    thumbCtx.drawImage(img, 0, 0, THUMB_W, THUMB_H);
    return thumbCanvas.toDataURL();
}

function thumbnailFor({imageId, src}) {
    if (thumbCache.has(imageId)) return Promise.resolve(thumbCache.get(imageId));
    const generation = thumbGeneration;
    thumbQueue = thumbQueue.then(async () => {
        if (generation !== thumbGeneration || !alive.has(imageId) || thumbCache.has(imageId)) return;
        const img = await loadImage(src).catch(() => null);
        if (generation !== thumbGeneration || !alive.has(imageId) || !img) return;
        thumbCache.set(imageId, makeThumbnail(img));
    });
    return thumbQueue.then(() => thumbCache.get(imageId));
}

function setThumb(img, image) {
    img.dataset.imageId = image.imageId;
    const cached = thumbCache.get(image.imageId);
    if (cached) {
        img.src = cached;
        return;
    }
    img.removeAttribute("src");
    thumbnailFor(image).then(thumb => {
        if (thumb && img.dataset.imageId === String(image.imageId)) img.src = thumb;
    });
}

function pruneThumbCache() {
    alive = new Set(project.ordered().map(frame => frame.image.imageId));
    for (const id of thumbCache.keys()) {
        if (!alive.has(id)) thumbCache.delete(id);
    }
}

function updateCurrentThumbnail() {
    const {image, frameId} = project.current;
    pruneThumbCache();
    if (!thumbCache.has(image.imageId)) {
        thumbCtx.clearRect(0, 0, THUMB_W, THUMB_H);
        thumbCtx.drawImage(drawCanvas, 0, 0, THUMB_W, THUMB_H);
        thumbCache.set(image.imageId, thumbCanvas.toDataURL());
    }
    const thumb = root.querySelector(`.frame-thumb[data-frame-id="${frameId}"]`);
    if (thumb) {
        setThumb(thumb, image);
        thumb.style.background = currentBg();
    }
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
    const start = Math.floor(framesStrip.scrollLeft / 59);
    const end = Math.min(project.length, start + Math.ceil(framesStrip.clientWidth/59) + 1);
    for (let i=start; i<end; i++) add(project.at(i));
    add(project.at(current-1));
    add(project.at(current+1));
    loader.prioritize(project.byId(wanted)?.image.missing, priorities);
}
framesStrip.addEventListener("scroll", prioritize);

function selectPending(id) {
    thumbNodes.get(wanted)?.removeAttribute("aria-busy");
    wanted = id;
    if (id !== null) thumbNodes.get(id)?.setAttribute("aria-busy", "true");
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

function createLoader(input) {
    const queue = new AnimateFXFrameLoader(input, {
        drawing:() => drawing,
        thumbnail:makeThumbnail,
        loaded(job, {image,background,thumbnail}) {
            if (queue !== loader || !connected) return;
            for (const frame of job.frames) {
                if (!project.fillMissing(frame, image, background, sourceOriginal)) continue;
                const current = project.byId(frame.frameId);
                const thumb = thumbNodes.get(frame.frameId);
                if (thumb) {
                    alive.add(current.image.imageId);
                    thumbCache.set(current.image.imageId, thumbnail);
                    thumb.removeAttribute("aria-disabled");
                    thumb.alt = thumb.title = "";
                    thumb.parentElement.style.border = "";
                    thumb.style.background = background;
                    setThumb(thumb, current.image);
                }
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
                frameError(frame.frameId, Number(thumb?.dataset.index ?? job.index), job.code,
                    retryable ? () => queue.retry(job.index) : null);
            }
            if (!retryable || job.frames.some(f => f.frameId === wanted)) selectPending(null);
            emit("error", {operation:"getFrame",code:job.code});
        }
    });
    return queue;
}

// Полное обновление списка миниатюр
function updateFramesUI() {
    pruneThumbCache();
    thumbNodes.clear();
    framesStrip.innerHTML = '';
    project.ordered().forEach((frame, index) => {
        // Создаём контейнер для миниатюры и номера
        let container = document.createElement('div');
        container.style.position = 'relative';
        container.style.display = 'inline-block';
        container.style.margin = '2px';

        // Миниатюра
        let img = document.createElement('img');
        if (frame.image.src) setThumb(img, frame.image);
        else {
            img.alt = "Нет кадра";
            img.title = "Для восстановления кадра нужен исходник";
            img.setAttribute("aria-disabled", "true");
            container.style.border = "2px dashed orange";
        }
        thumbNodes.set(frame.frameId, img);
        img.dataset.frameId = frame.frameId;
        img.className = 'frame-thumb';
        img.style.background = frame.background;
        img.dataset.index = index;
        if (frame === project.current) img.classList.add('current');

        // Номер кадра
        let number = document.createElement('span');
        number.textContent = index; // нумерация с 0
        number.style.position = 'absolute';
        number.style.top = '0';
        number.style.right = '0';
        number.style.backgroundColor = '#ff0000'; // красный
        number.style.color = 'white';
        number.style.fontSize = '10px';
        number.style.padding = '2px 4px';
        number.style.borderRadius = '2px';
        number.style.fontWeight = 'bold';
        number.style.zIndex = '1';
        number.style.lineHeight = '1';
        number.style.minWidth = '16px';
        number.style.textAlign = 'center';

        container.appendChild(img);
        container.appendChild(number);

        // Обработчик клика на контейнер
        container.addEventListener('click', async () => {
            if (playing || fileBusy || !initialized) return;
            stopDrawing();
            const target = project.byId(frame.frameId);
            if (!target?.image.src) {
                if (loader && !loader.stopped) {
                    selectPending(frame.frameId);
                    if (loader.errors.some(job => job.index === target.image.missing)) selectPending(null);
                }
                return;
            }
            selectPending(null);
            if (project.select(frame.frameId)) await showCurrent();
        });

        framesStrip.appendChild(container);
    });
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
        const img = await loadImage(frame.image.src).catch(() => null);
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
        img = await project.decode(frame.frameId, loadImage);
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
    await drawOnionSkin();
    updateFramesUI();
    initialized = true;
    workspace.inert = false;
}

// ========== Рисование (только на drawCanvas) ==========

function getCanvasCoords(e) {
    const rect = drawCanvas.getBoundingClientRect();
    const left = drawCanvas.clientLeft || 0, top = drawCanvas.clientTop || 0;
    const scaleX = drawCanvas.width / (rect.width - 2 * left);
    const scaleY = drawCanvas.height / (rect.height - 2 * top);
    const mouseX = (e.clientX - rect.left - left) * scaleX;
    const mouseY = (e.clientY - rect.top - top) * scaleY;
    return { x: mouseX, y: mouseY };
}

function startDrawing(e) {
    drawCanvas.focus({preventScroll:true});
    if (!editable()) return;
    drawing = true;
    cursorCtx.clearRect(0, 0, cursorCanvas.width, cursorCanvas.height);
    const coords = getCanvasCoords(e);
    if (currentTool === 'eraser') {
        drawCtx.globalCompositeOperation = 'destination-out';
    } else {
        drawCtx.globalCompositeOperation = 'source-over';
        drawCtx.strokeStyle = currentColor;
    }
    drawCtx.lineWidth = brushSize;
    drawCtx.lineCap = 'round';
    drawCtx.beginPath();
    drawCtx.moveTo(coords.x, coords.y);
}

function draw(e) {
    if (!drawing) return;
    const coords = getCanvasCoords(e);
    drawCtx.lineTo(coords.x, coords.y);
    drawCtx.stroke();
    drawCtx.beginPath();
    drawCtx.moveTo(coords.x, coords.y);
}

function stopDrawing() {
    if (drawing) {
        drawing = false;
        drawCtx.closePath();
        drawCtx.globalCompositeOperation = 'source-over';
        saveCurrentFrame();
        loader?.pump();
        if (lastMouseCoords) {
            drawCursor(lastMouseCoords.x, lastMouseCoords.y);
        }
    }
}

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
    const img = await loadImage(frame.image.src);
    if (!playing || generation!==previewGeneration) return false;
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
    fps = Math.min(config.limits.maxFps, Math.max(1, Number(field('modal-fps').value) || 10));
    playing = true;
    prioritize();
    previewBtn.querySelector("path").setAttribute("d","M8 4V20M16 4V20");
    previewBtn.setAttribute("aria-label","Пауза");
    previewBtn.setAttribute("aria-pressed","true");
    previewBtn.title = 'Пауза';
    const generation=++previewGeneration;
    let pending=false;
    playInterval = setInterval(async () => {
        if(pending) return;
        pending=true;
        try {
            const next=(project.index+1)%project.length;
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
                thumbNodes.get(project.current.frameId)?.classList.remove("current");
                project.select(project.at(next).frameId, false);
                thumbNodes.get(project.current.frameId)?.classList.add("current");
                prioritize();
            }
        } catch(error) { stopPreview(); alert(error.message); }
        finally {pending=false;}
    }, 1000 / fps);
}

function stopPreview() {
    playing = false;
    previewGeneration++;
    previewBtn.querySelector("path").setAttribute("d","M6 3L21 12L6 21Z");
    previewBtn.setAttribute("aria-label","Предпросмотр");
    previewBtn.setAttribute("aria-pressed","false");
    previewBtn.title = 'Предпросмотр';
    clearInterval(playInterval);
    playInterval = null;
    // Возвращаем обычный режим: загружаем текущий кадр и шелуху
    loadCurrentFrame();
    drawOnionSkin();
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

function updateToolUI() {
    // Убираем active у обеих кнопок
    pencilTool.classList.remove('active');
    eraserTool.classList.remove('active');
    // Добавляем active к выбранному инструменту
    if (currentTool === 'pencil') {
        pencilTool.classList.add('active');
    } else {
        eraserTool.classList.add('active');
    }
}

sizeBtns.forEach(btn => {
    btn.addEventListener('click', () => {
        sizeBtns.forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        brushSize = parseInt(btn.dataset.size);
    });
});

colorBtns.forEach(btn => {
    btn.addEventListener('click', () => selectColor(btn.dataset.color));
});

// Переключение фона текущего кадра чёрный <-> белый. Остальные кадры не
// меняются; чернила кадра перекрашиваются вместе с фоном (чёрное на белом
// становится белым на чёрном).
bgToggleBtn.addEventListener('click', async () => {
    if (playing || fileBusy || !initialized) return;
    if (!editable()) return;
    stopDrawing();
    const oldBg = currentBg();
    recolorInk(contrastColor(oldBg), oldBg);
    saveCurrentFrame(contrastColor(oldBg));
    await drawOnionSkin();
});

// ========== Сохранение ==========

saveBtn.addEventListener('click', async () => {
    if (!initialized || fileBusy) return;
    if (playing) { stopPreview(); await loadCurrentFrame(); }
    stopDrawing();
    // прошлая ошибка сохранения не должна висеть при новой попытке
    saveError.classList.add("d-none");
    saveProgress.classList.add("d-none");
    dialog.showModal();
});

confirmSave.addEventListener("click", () => {
    if (fileBusy || !initialized || publication) return;
    saveError.classList.add("d-none");
    api.publish().then(() => dialog.close()).catch(error => {
        if (error.name !== "AbortError")
            failSave("Не удалось опубликовать мульт. Проверьте данные и соединение.");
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

root.addEventListener("keydown", (e) => {
    if (!editable() || drawing) return;
    if (e.composedPath().some(node => node.isContentEditable ||
        ["INPUT","TEXTAREA","SELECT","DIALOG"].includes(node.tagName))) return;

    if (e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey &&
        (e.code === "ArrowLeft" || e.code === "ArrowRight")) {
        e.preventDefault();
        const to = project.index + (e.code === "ArrowLeft" ? -1 : 1);
        if (project.move(project.current.frameId, to)) {
            markChanged();
            updateFramesUI();
            framesStrip.querySelector(".current")?.scrollIntoView({block:"nearest", inline:"nearest"});
        }
        return;
    }

    // Клавиша F (полноэкранный режим)
    if (e.code === 'KeyF' && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        toggleFullscreen();
    }

    // Клавиша Z (отмена)
    if (e.code === 'KeyZ' && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        undo();
    }

    // Клавиша C (копировать)
    if (e.code === 'KeyC' && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        copyFrame();
    }

    // Клавиша V (вставить)
    if (e.code === 'KeyV' && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        pasteFrame();
    }

    // Клавиша B (карандаш)
    if (e.code === 'KeyB' && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        if (currentTool !== 'pencil') {
            currentTool = 'pencil';
            updateToolUI();
        }
    }

    // Клавиша E (ластик)
    if (e.code === 'KeyE' && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        if (currentTool !== 'eraser') {
            currentTool = 'eraser';
            updateToolUI();
        }
    }

    // Клавиша = (увеличить размер)
    if (e.code === 'Equal' && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        changeBrushSize(1);
    }

    // Клавиша - (уменьшить размер)
    if (e.code === 'Minus' && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        changeBrushSize(-1);
    }
});

function undo() {
    stopDrawing();
    if (wanted !== null) selectPending(null);
    if (!project.undo()) return;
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
    if (x === undefined || y === undefined) return;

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

let drafts;
for (const id of ["modal-title", "modal-description", "modal-fps", "modal-tags"]) {
    field(id).addEventListener("input", markChanged);
}

// Предупреждение перед уходом
function warn(e) {
    if (formChanged || drawing) {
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
    fileInput.accept = PpaaaaaFormat.EXTENSIONS.join(",");
    const picker = field("file-extension");
    if (picker) {
        picker.textContent = "";
        for (const extension of PpaaaaaFormat.EXTENSIONS) {
            const option = document.createElement("option");
            option.value = option.textContent = extension;
            picker.appendChild(option);
        }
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
    return {title:field('modal-title').value.trim(), description:field('modal-description').value.trim(),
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
importBtn?.addEventListener('click',()=>fileInput.click());
fileInput?.addEventListener('change',async()=>{
    const file=fileInput.files[0]; fileInput.value='';
    if(!file || fileBusy || !initialized) return;
    if(playing) { stopPreview(); await loadCurrentFrame(); }
    if (formChanged && !confirm("Заменить текущий мульт?")) return;
    return api.importFile(file, {discardChanges:true}).catch(() => {});
});
exportBtn.addEventListener("click", async () => {
    if (fileBusy || publication || !initialized) return;
    try {
        const extension = field("file-extension").value;
        const title = metadata().title;
        const archive = await api.exportFile();
        PpaaaaaFormat.download(archive, title, extension);
        dialog.close();
    } catch { failSave("Проверьте название, FPS и размер мульта."); }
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
    if (fileStatus) fileStatus.textContent = {
        UNSUPPORTED_FORMAT:"Версия формата файла не поддерживается.",
        LIMIT_EXCEEDED:"Превышено ограничение проекта.",
        UNSAVED_CHANGES:"Сначала сохраните текущий мульт.",
        SOURCE_CHANGED:"Исходный мульт изменился.",
        INVALID_FILE:"Ошибка открытия файла.",
        PUBLISH_FAILED:"Не удалось подтвердить публикацию."
    }[code] || "Не удалось выполнить операцию.";
    return fault(code);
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
    const palette = field("palette");
    palette.replaceChildren();
    palette.hidden = !config.palette.length;
    for (const color of config.palette) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "color-btn";
        button.title = button.dataset.color = button.style.background = color;
        button.setAttribute("aria-label", color);
        button.addEventListener("click", () => selectColor(color));
        palette.append(button);
    }
    colorBtns = root.querySelectorAll(".color-btn");
    if (![...colorBtns].some(btn => btn.dataset.color === currentColor)) currentColor = inkBtn.dataset.color;
    selectColor(currentColor);
    importBtn.hidden = !config.features.importFile;
    exportBtn.hidden = field("file-extension").hidden =
        root.querySelector('label[for="file-extension"]').hidden = !config.features.exportFile;
    confirmSave.hidden = !config.features.publish || !config.transport;
    field("modal-fps").max = config.limits.maxFps;
    if (initialized && !playing) drawOnionSkin();
}

async function restoreState({images,meta,index,records,source}, signal) {
    const first = await loadImage(images[index]);
    signal.throwIfAborted();
    if (first.naturalWidth !== meta.width || first.naturalHeight !== meta.height) throw fault("INVALID_SOURCE");
    draftSource = source;
    const resume = source && initialSource && config.loadingMode === "progressive" &&
        source.id === config.draftContext.project && source.revision === initialSource.revision &&
        source.count === initialSource.frameCount && meta.width === initialSource.width &&
        meta.height === initialSource.height && images.includes(null) && !loader?.stopped;
    replaceState(images, meta, index, first, {draft:true, saved:records});
    if (resume) {
        loader = createLoader(initialSource);
        loader.start(project.ordered());
    }
    markChanged();
}

function replaceState(images, meta, index, image, options) {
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
    project.reset(images, meta.frame_backgrounds, index, options);
    displayedImage = project.current.image;
    lastMouseCoords = null;
    thumbCache.clear();
    setMetadata(meta);
    drawCtx.drawImage(image, 0, 0, meta.width, meta.height);
    drawOnionSkin();
    updateFramesUI();
}

async function openProject(input, options, local, initial = false) {
    const operation = local ? "importFile" : "loadProject";
    let controller, queue;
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
        if (initial && resumable && config.loadingMode === "progressive") queue = createLoader(input);
        const {meta, images} = await AnimateFXData.read(input, local, config.limits, signal, queue);
        const first = await loadImage(images[0]);
        signal.throwIfAborted();
        if (initialized) {
            await drafts.beforeImport(signal);
            signal.throwIfAborted();
        }
        queue?.checkSource(signal);
        initialSource = resumable ? input : null;
        draftSource = initialSource ? {id:config.draftContext.project, revision:input.revision, count:images.length} : null;
        replaceState(images, meta, 0, first, {editableOriginal:!local && input.editableOriginal === true});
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
        const {meta,images} = checkedSnapshot(options?.metadata);
        const blobs = await normalizedFrames(meta.width, meta.height, images);
        const archive = await PpaaaaaFormat.exportFile(meta, blobs, AFX_EDITOR);
        emit("export", {frameCount:images.length});
        return archive;
    } catch (error) { throw report("exportFile", error, "INVALID_FILE"); }
}

async function publish() {
    let controller;
    try {
        if (publication) throw fault("BUSY");
        if (!config.features.publish || !config.transport) throw fault("FEATURE_DISABLED");
        const sent = checkedSnapshot();
        const state = revision;
        const plan = project.encodedPlan(AnimateFXFrames.match);
        controller = publication = new AbortController();
        const {signal} = controller;
        confirmSave.disabled = true;
        drafts.checkpoint(true);
        const frameCount = sent.images.length;
        emit("publish-start", {frameCount});
        const result = await AnimateFXData.send(config.transport, sent.meta, await plan, signal, detail => {
            if (publication !== controller || signal.aborted) return;
            setSaveProgress("PNG " + (detail.index + 1) + " / " + detail.total + " · " + detail.percent + "%");
            emit("publish-progress", detail);
        });
        signal.throwIfAborted();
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
    loader?.resume();
    if (refreshOnConnect) {
        updateFramesUI();
        refreshOnConnect = false;
    }
    window.addEventListener("beforeunload", warn);
    window.addEventListener("pagehide", api.stopPreview);
    drafts.connect();
}

function disconnect() {
    refreshOnConnect = initialized;
    connected = false;
    loader?.pause();
    window.removeEventListener("beforeunload", warn);
    window.removeEventListener("pagehide", api.stopPreview);
    loadController?.abort();
    publication?.abort();
    if (playing) stopPreview();
    ++thumbGeneration;
    thumbCache.clear();
    drafts.disconnect();
    if (dialog.open) dialog.close();
}

function requireProject(operation) {
    if (fileBusy) throw report(operation, fault("BUSY"));
    if (!initialized) throw report(operation, fault("INVALID_SOURCE"));
}

const api = {
    connect, disconnect, configure, exportFile, publish, announce,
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
        if (!["#000000","#ffffff"].includes(background)) throw fault("FRAME_LOAD_FAILED");
        await AnimateFXDraftStore.validateImage(image, meta);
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
    recoverMissing, automatic:() => !!loader, restored:announce,
    field, context:config.draftContext, snapshot, restoreState, busy, stopDrawing,
    dirty:() => formChanged, blocked:() => fileBusy || !!publication,
    drawing:() => drawing, limits:() => config.limits
});
updateSizeButtons();
updateToolUI();
// The first successful load owns the canvas, timeline and draft session.
api.started = config.project ? Promise.resolve() : initBlankProject();
return api;
}
