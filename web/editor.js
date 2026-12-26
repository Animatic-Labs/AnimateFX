"use strict";
const AFX_EDITOR = Object.freeze({name: "Animate FX", version: "1.0.2"});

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

let frames = [];
let currentFrameIndex = -1;
let history = []; // история предыдущих кадров (макс. 3)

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

// Фон каждого кадра (#000000 / #ffffff), параллельно frames. Кадры
// прозрачные - фон только подкладывается под них (холст, миниатюры, а на
// сервере - сборка GIF).
const BLACK = '#000000';
const WHITE = '#ffffff';
let frameBgs = [];

// ========== Вспомогательные функции ==========

// Цвет "чернил", который виден на данном фоне
function contrastColor(bg) {
    return bg === BLACK ? WHITE : BLACK;
}

function currentBg() {
    return frameBgs[currentFrameIndex] || WHITE;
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

function loadImage(src) {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve(img);
        img.onerror = () => reject(new Error('Не удалось открыть кадр'));
        img.src = src;
    });
}

// Сохранить текущее состояние drawCanvas в frames
function saveCurrentFrame(changed = false) {
    // Switching or saving untouched frames must preserve the original PNG bytes.
    if (!changed && !drawing) return;
    if (currentFrameIndex >= 0 && currentFrameIndex < frames.length) {
        frames[currentFrameIndex] = drawCanvas.toDataURL();
    }
}

// ========== Миниатюры кадров ==========
// В полосе кадров - уменьшенные копии, а не сами кадры 3000x2000:
// браузер держит картинки распакованными (~24 МБ на кадр), и на длинном
// мульте полоса съедала гигабайты памяти - вкладка могла упасть вместе с
// нарисованным.
const THUMB_W = 120;
const THUMB_H = 80;
const thumbCache = new Map();  // кадр (dataURL) -> миниатюра (dataURL)
const thumbCanvas = document.createElement('canvas');
thumbCanvas.width = THUMB_W;
thumbCanvas.height = THUMB_H;
const thumbCtx = thumbCanvas.getContext('2d');
let thumbQueue = Promise.resolve();
let thumbGeneration = 0;

// Миниатюры делаются по одной, в очереди: распаковывать сотни
// полноразмерных кадров разом - тот же удар по памяти.
function thumbnailFor(frame) {
    if (thumbCache.has(frame)) return Promise.resolve(thumbCache.get(frame));
    const generation = thumbGeneration;
    thumbQueue = thumbQueue.then(async () => {
        if (generation !== thumbGeneration || thumbCache.has(frame)) return;
        const img = new Image();
        await new Promise(resolve => {
            img.onload = resolve;
            img.onerror = resolve;  // битый кадр не должен вешать очередь
            img.src = frame;
        });
        if (generation !== thumbGeneration || !img.naturalWidth) return;
        thumbCtx.clearRect(0, 0, THUMB_W, THUMB_H);
        thumbCtx.drawImage(img, 0, 0, THUMB_W, THUMB_H);
        thumbCache.set(frame, thumbCanvas.toDataURL());
    });
    return thumbQueue.then(() => thumbCache.get(frame));
}

function setThumb(img, frame) {
    img._frame = frame;  // к моменту готовности кадр в этом <img> мог смениться
    const cached = thumbCache.get(frame);
    if (cached) {
        img.src = cached;
        return;
    }
    img.removeAttribute('src');
    thumbnailFor(frame).then(thumb => {
        if (thumb && img._frame === frame) img.src = thumb;
    });
}

// Убрать из кэша миниатюры кадров, которых больше нет (каждый штрих
// создаёт новый кадр - без чистки кэш держал бы все старые версии)
function pruneThumbCache() {
    const alive = new Set(frames);
    for (const frame of thumbCache.keys()) {
        if (!alive.has(frame)) thumbCache.delete(frame);
    }
}

// Обновление миниатюры текущего кадра
function updateCurrentThumbnail() {
    // Reuse the decoded drawing layer instead of decoding a full PNG per stroke.
    const src = frames[currentFrameIndex];
    pruneThumbCache();
    if (src && !thumbCache.has(src)) {
        thumbCtx.clearRect(0, 0, THUMB_W, THUMB_H);
        thumbCtx.drawImage(drawCanvas, 0, 0, THUMB_W, THUMB_H);
        thumbCache.set(src, thumbCanvas.toDataURL());
    }
    const thumb = root.querySelector(`.frame-thumb[data-index="${currentFrameIndex}"]`);
    if (thumb) {
        setThumb(thumb, frames[currentFrameIndex]);
        thumb.style.background = currentBg();
    }
}

// Полное обновление списка миниатюр
function updateFramesUI() {
    pruneThumbCache();
    framesStrip.innerHTML = '';
    frames.forEach((frame, index) => {
        // Создаём контейнер для миниатюры и номера
        let container = document.createElement('div');
        container.style.position = 'relative';
        container.style.display = 'inline-block';
        container.style.margin = '2px';

        // Миниатюра
        let img = document.createElement('img');
        setThumb(img, frame);
        img.className = 'frame-thumb';
        img.style.background = frameBgs[index];
        img.dataset.index = index;
        if (index === currentFrameIndex) img.classList.add('current');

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
            if (currentFrameIndex !== index) {
                saveCurrentFrame();
                updateHistory(index);
                currentFrameIndex = index;
                await loadCurrentFrame();
                await drawOnionSkin();
                updateFramesUI();
            }
        });

        framesStrip.appendChild(container);
    });
}

// ========== Работа с историей ==========

// Обновление истории при выборе нового кадра
function updateHistory(newIndex) {
    const oldIndex = currentFrameIndex;
    if (oldIndex === newIndex || oldIndex === -1) return;

    history.unshift(oldIndex);
    // Убираем дубликаты
    history = history.filter((value, idx, self) => self.indexOf(value) === idx);
    // Ограничиваем длину 3
    if (history.length > 3) history = history.slice(0, 3);
}

// Коррекция истории после вставки кадра (все индексы >= startIdx увеличиваются на 1)
function adjustHistoryAfterInsert(startIdx) {
    history = history.map(idx => idx >= startIdx ? idx + 1 : idx);
}

// Коррекция истории после удаления кадра (индексы > deleteIdx уменьшаются на 1, равные удаляются)
function adjustHistoryAfterDelete(deleteIdx) {
    history = history.map(idx => {
        if (idx > deleteIdx) return idx - 1;
        if (idx === deleteIdx) return -1;
        return idx;
    }).filter(idx => idx !== -1);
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
    for (let i = 0; i < history.length; i++) {
        const idx = history[i];
        if (idx < 0 || idx >= frames.length) continue;
        const img = await loadImage(frames[idx]);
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
    if (currentFrameIndex < 0 || currentFrameIndex >= frames.length) return;
    const generation=++frameLoadGeneration;
    const src=frames[currentFrameIndex];
    const img = await loadImage(src);
    if(generation!==frameLoadGeneration || frames[currentFrameIndex]!==src) return;
    drawCtx.clearRect(0, 0, drawCanvas.width, drawCanvas.height);
    drawCtx.drawImage(img, 0, 0, drawCanvas.width, drawCanvas.height);
}

// ========== Инициализация ==========

async function initBlankProject() {
    drawCtx.clearRect(0, 0, drawCanvas.width, drawCanvas.height);
    frames.push(drawCanvas.toDataURL());
    frameBgs = [config.defaultBackground];
    currentFrameIndex = 0;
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
    if (fileBusy || !initialized || playing) return;
    drawing = true;
    pushState()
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
        saveCurrentFrame(true);
        markChanged();
        updateCurrentThumbnail();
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
    if (frames.length >= config.limits.maxFrames) {
        alert('Достигнут лимит кадров. Нельзя добавить новый кадр.');
        return;
    }
    pushState()
    markChanged();
    saveCurrentFrame();
    drawCtx.clearRect(0, 0, drawCanvas.width, drawCanvas.height);
    const emptyFrame = drawCanvas.toDataURL();
    const oldIdx = currentFrameIndex;
    const newBg = currentBg();  // новый кадр - на фоне текущего

    if (e.ctrlKey) {
        // Вставить перед текущим кадром (Ctrl)
        frames.splice(oldIdx, 0, emptyFrame);
        frameBgs.splice(oldIdx, 0, newBg);
        adjustHistoryAfterInsert(oldIdx); // сдвигаем индексы в истории
        // Добавляем старый кадр (теперь он на позиции oldIdx+1) в историю
        history.unshift(oldIdx + 1);
        // Убираем дубликаты и ограничиваем 3
        history = [...new Set(history)];
        if (history.length > 3) history = history.slice(0, 3);
        currentFrameIndex = oldIdx; // новый кадр становится текущим
    } else {
        // Вставить после текущего кадра
        frames.splice(oldIdx + 1, 0, emptyFrame);
        frameBgs.splice(oldIdx + 1, 0, newBg);
        adjustHistoryAfterInsert(oldIdx); // сдвигаем индексы в истории
        // Добавляем старый кадр (он остаётся на позиции oldIdx) в историю
        history.unshift(oldIdx);
        history = [...new Set(history)];
        if (history.length > 3) history = history.slice(0, 3);
        currentFrameIndex = oldIdx + 1; // переключаемся на новый кадр
    }

    await loadCurrentFrame();
    await drawOnionSkin();
    updateFramesUI();
});

deleteFrameBtn.addEventListener('click', async () => {
    if (playing || fileBusy || !initialized) return;
    pushState()
    if (frames.length <= 1) {
        alert('Нельзя удалить единственный кадр');
        return;
    }
    saveCurrentFrame();
    const oldIdx = currentFrameIndex;
    markChanged();
    frames.splice(oldIdx, 1);
    frameBgs.splice(oldIdx, 1);
    if (currentFrameIndex >= frames.length) {
        currentFrameIndex = frames.length - 1;
    }
    adjustHistoryAfterDelete(oldIdx);
    await loadCurrentFrame();
    await drawOnionSkin();
    updateFramesUI();
});

// ========== Предпросмотр ==========

async function drawPreviewFrame(index,generation) {
    const img = await loadImage(frames[index]);
    if (!playing || generation!==previewGeneration) return false;
    drawCtx.clearRect(0, 0, drawCanvas.width, drawCanvas.height);
    drawCtx.drawImage(img, 0, 0, drawCanvas.width, drawCanvas.height);
    // Скрываем шелуху, очистив bgCanvas и залив его фоном этого кадра
    bgCtx.clearRect(0, 0, bgCanvas.width, bgCanvas.height);
    bgCtx.fillStyle = frameBgs[index];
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
    if (frames.length < 1 || fileBusy || playing) return;
    fps = Math.min(config.limits.maxFps, Math.max(1, Number(field('modal-fps').value) || 10));
    playing = true;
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
            const next=(currentFrameIndex+1)%frames.length;
            if(await drawPreviewFrame(next,generation)) {
                currentFrameIndex=next; updateFramesUI();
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
    pushState();
    const oldBg = currentBg();
    recolorInk(contrastColor(oldBg), oldBg);
    markChanged();
    frameBgs[currentFrameIndex] = contrastColor(oldBg);
    saveCurrentFrame(true);
    updateCurrentThumbnail();
    await drawOnionSkin();
});

// ========== Сохранение ==========

saveBtn.addEventListener('click', async () => {
    if (!initialized || fileBusy) return;
    if (playing) { stopPreview(); await loadCurrentFrame(); }
    saveCurrentFrame();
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
    if (confirmSave) confirmSave.disabled = false;
    saveProgress.classList.add('d-none');
    saveError.textContent = text;
    saveError.classList.remove('d-none');
}

// A nonnegative reference selects a saved frame. -1, -2, ... select new PNGs.
function publicationPlan(images, original) {
    const known = new Map(original.map((src, index) => [src, index]));
    const uploads = [];
    const refs = images.map(src => {
        if (!known.has(src)) known.set(src, -uploads.push(src));
        return known.get(src);
    });
    return {refs, uploads};
}

let undoStack = [];
const MAX_UNDO = 20; // ограничим глубину

function pushState() {
    pristine = false;
    // Сохраняем копии frames и их фонов (массивы строк)
    const state = { frames: frames.slice(), bgs: frameBgs.slice(), index:currentFrameIndex };
    undoStack.push(state);
    if (undoStack.length > MAX_UNDO) {
        undoStack.shift();
    }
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
    if (fileBusy || !initialized || playing || drawing) return;
    if (e.composedPath().some(node => node.isContentEditable ||
        ["INPUT","TEXTAREA","SELECT","DIALOG"].includes(node.tagName))) return;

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
    if (undoStack.length === 0) return;
    const state = undoStack.pop(); // восстанавливаем предыдущее состояние
    markChanged();
    currentFrameIndex = state.index;
    history = [];
    frames = state.frames.slice();
    frameBgs = state.bgs.slice();
    if (currentFrameIndex >= frames.length) currentFrameIndex = frames.length - 1;
    loadCurrentFrame().then(() => {
        drawOnionSkin();
        updateCurrentThumbnail();
        updateFramesUI(); // обновляем миниатюры и подсветку текущего кадра
    });
}

// ========== Добавление горячих клавиш C (копировать) и V (вставить) ==========

// Переменная для скопированного кадра
let copiedFrame = null;

function copyFrame() {
    if (currentFrameIndex < 0 || currentFrameIndex >= frames.length) return;
    copiedFrame = { image: frames[currentFrameIndex], bg: currentBg() };
    // Можно добавить визуальный фидбек (например, всплывающее сообщение или изменение цвета кнопки)
    console.log('Кадр скопирован');
}

function pasteFrame() {
    if (copiedFrame === null) {
        alert('Сначала скопируйте кадр (клавиша C)');
        return;
    }
    if (currentFrameIndex < 0 || currentFrameIndex >= frames.length) return;
    // Сохраняем состояние для отмены
    pushState();

    // Заменяем текущий кадр скопированным (вместе с его фоном)
    markChanged();
    frames[currentFrameIndex] = copiedFrame.image;
    frameBgs[currentFrameIndex] = copiedFrame.bg;

    // Перезагружаем интерфейс
    loadCurrentFrame().then(() => {
        drawOnionSkin();
        updateCurrentThumbnail();
    });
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
    formChanged = true;
    revision++;
    drafts?.resume();
    queueMicrotask(() => emit("change", {
        dirty:formChanged, frameCount:frames.length, currentFrame:currentFrameIndex
    }));
}

let drafts;
for (const id of ["modal-title", "modal-description", "modal-fps", "modal-tags"]) {
    field(id).addEventListener("input", markChanged);
}

// Предупреждение перед уходом
function warn(e) {
    if (formChanged) {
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
        frame_backgrounds:frameBgs.slice()};
}
function busy(value, message='') {
    fileBusy = value;
    workspace.inert = value || !initialized;
    if (exportBtn) exportBtn.disabled = workspace.inert;
    if (confirmSave) confirmSave.disabled = workspace.inert;
    if (fileStatus) fileStatus.textContent = message;
}
function resizeCanvases(width,height) {
    for (const canvas of [drawCanvas,bgCanvas,cursorCanvas]) {
        canvas.width=width; canvas.height=height;
    }
    onionCanvas=null;
}
async function normalizedFrames(width,height, images = frames) {
    const canvas = document.createElement('canvas');
    canvas.width=width; canvas.height=height;
    const ctx=canvas.getContext('2d');
    const blobs=[];
    let size=0;
    for (const src of images) {
        const img=await loadImage(src);
        let blob;
        if (img.naturalWidth===width && img.naturalHeight===height) blob=PpaaaaaFormat.fromDataURL(src);
        else {
            ctx.clearRect(0,0,width,height); ctx.drawImage(img,0,0,width,height);
            blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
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
let loadController, publication, connected = false, originals = [];
const snapshot = () => ({images:frames.slice(), meta:metadata(), index:currentFrameIndex});
const fault = code => Object.assign(new Error(code), {code});
function report(operation, error, fallback) {
    if (error?.name === "AbortError") return error;
    const known = ["BUSY","FEATURE_DISABLED","UNSAVED_CHANGES","LIMIT_EXCEEDED",
        "INVALID_SOURCE","FRAME_LOAD_FAILED","SOURCE_CHANGED","UNSUPPORTED_FORMAT"];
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
        frames.length === 1 && currentBg() !== config.defaultBackground) {
        frameBgs[0] = config.defaultBackground;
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

async function restoreState(images, meta, index, signal) {
    const first = await loadImage(images[index]);
    signal.throwIfAborted();
    if (first.naturalWidth !== meta.width || first.naturalHeight !== meta.height) throw fault("INVALID_SOURCE");
    replaceState(images, meta, index, first);
    markChanged();
}

function replaceState(images, meta, index, image) {
    pristine = false;
    ++frameLoadGeneration;
    ++thumbGeneration;
    resizeCanvases(meta.width, meta.height);
    frames = images;
    frameBgs = meta.frame_backgrounds.slice();
    currentFrameIndex = index;
    history = [];
    undoStack = [];
    copiedFrame = lastMouseCoords = null;
    thumbCache.clear();
    setMetadata(meta);
    drawCtx.drawImage(image, 0, 0, meta.width, meta.height);
    drawOnionSkin();
    updateFramesUI();
}

async function openProject(input, options, local) {
    const operation = local ? "importFile" : "loadProject";
    let controller;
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
        const {meta, images} = await AnimateFXData.read(input, local, config.limits, signal);
        const first = await loadImage(images[0]);
        signal.throwIfAborted();
        if (initialized) {
            await drafts.beforeImport(signal);
            signal.throwIfAborted();
        }
        replaceState(images, meta, 0, first);
        originals = !local && input.editableOriginal === true ? images.slice() : [];
        initialized = true;
        formChanged = false;
        revision++;
        busy(false, "Мульт открыт");
        dialog.inert = false;
        loadController = null;
        // Also covers an explicit retry after a failed initial source.
        if (host.isConnected) connect();
        if (local) emit("import", {frameCount:images.length});
        emit("change", {dirty:false, frameCount:images.length, currentFrame:0});
    } catch (error) {
        if (controller?.signal.aborted) throw controller.signal.reason;
        throw report(operation, error, local ? "INVALID_FILE" : "INVALID_SOURCE");
    } finally {
        if (controller && controller === loadController) {
            loadController = null;
            busy(false, fileStatus.textContent);
            dialog.inert = !initialized;
        }
    }
}

function checkedSnapshot(overrides = {}) {
    if (fileBusy) throw fault("BUSY");
    if (!initialized) throw fault("INVALID_SOURCE");
    stopDrawing();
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
        controller = publication = new AbortController();
        const {signal} = controller;
        confirmSave.disabled = true;
        drafts.checkpoint(true);
        const frameCount = sent.images.length;
        emit("publish-start", {frameCount});
        const plan = publicationPlan(sent.images, originals);
        const result = await AnimateFXData.send(config.transport, sent.meta, plan, signal, detail => {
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
    connect, disconnect, configure, exportFile, publish,
    importFile:(file, options) => openProject(file, options, true),
    loadProject:(source, options) => openProject(source, options, false),
    get dirty() { return formChanged || drawing; },
    get loading() { return fileBusy; },
    get publishing() { return !!publication; },
    get currentFrame() { return currentFrameIndex; },
    get frameCount() { return frames.length; },
    get fps() { return initialized ? Number(field("modal-fps").value) : 0; },
    addFrame() {
        requireProject("addFrame");
        if (frames.length >= config.limits.maxFrames) throw report("addFrame", fault("LIMIT_EXCEEDED"));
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
        if (!playing) { stopDrawing(); startPreview(); }
    },
    stopPreview() { if (playing) stopPreview(); },
};

setMetadata({title:"", fps:Math.min(10,config.limits.maxFps), tags:[], description:""});
workspace.inert = true;
configure();
drafts = createDrafts({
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
