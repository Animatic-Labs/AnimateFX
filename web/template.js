/* Only fixed, bundled markup goes into this template. */
const AnimateFXTemplate = (() => {
    const base = document.currentScript.src;
    const template = document.createElement("template");
    template.innerHTML = `<section class="afx" data-bs-theme="dark">
<header class="container mb-3"><h1 class="h4">Animate FX <small class="text-muted" id="afx-version"></small></h1></header>
<div class="container">
    <div class="row">

        <!-- Левая колонка: редактор (фиксированная ширина) -->
        <div class="col-auto">
            <div class="editor-left">
                <!-- Canvas -->
                <div class="canvas-container">
                    <div class="canvas-wrapper">
                        <canvas id="background-canvas" width="3000" height="2000"></canvas>
                        <canvas id="draw-canvas" tabindex="0" aria-label="Холст" width="3000" height="2000"></canvas>
                        <canvas id="cursor-canvas" width="3000" height="2000"></canvas>
                    </div>
                </div>

                <!-- Панель инструментов -->
                <div class="toolbar">
                    <!-- Добавить кадр -->
                    <div class="tool-group">
                        <button type="button" class="tool-btn" id="add-frame" title="Добавить кадр">
                            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 3H20Q21 3 21 4V20Q21 21 20 21H4Q3 21 3 20V4Q3 3 4 3ZM7 12H17M12 7V17"/></svg>
                        </button>
                        <button type="button" class="tool-btn" id="delete-frame" title="Удалить кадр">
                            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6H21M9 6V3H15V6M5 6L7 21H17L19 6M10 10V17M14 10V17"/></svg>
                        </button>
                    </div>

                    <!-- Предпросмотр и сохранение -->
                    <div class="tool-group">
                        <button type="button" class="tool-btn" id="preview-btn" aria-pressed="false" title="Предпросмотр">
                            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 3L21 12L6 21Z"/></svg>
                        </button>
                        <button type="button" class="tool-btn" id="save-btn" title="Сохранить">
                            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3H17L21 7V21H3ZM7 3V10H16V3M7 21V14H17V21"/></svg>
                        </button>
                    </div>

                    <div class="tool-group">
                        <button type="button" class="tool-btn" id="import-file" title="Открыть файл .ppaaaaa, .gif или .webm" aria-label="Открыть файл .ppaaaaa, .gif или .webm"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 19V5H10L12 7H20V11M3 19L6 11H22L19 19Z"/></svg></button>
                        <input type="file" id="cartoon-file" accept=".ppaaaaa,.gif,.webm" hidden>
                    </div>

                    <!-- Инструменты рисования -->
                    <div class="tool-group">
                        <button type="button" class="tool-btn" id="pencil-tool" title="Карандаш">
                            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 21L4 16L17 3L21 7L8 20ZM14 6L18 10M4 16L8 20"/></svg>
                        </button>
                        <button type="button" class="tool-btn" id="eraser-tool" title="Ластик">
                            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 20L3 15L15 3L21 9L10 20H8ZM8 10L14 16M10 20H22"/></svg>
                        </button>
                        <div class="bucket">
                            <button type="button" class="tool-btn" id="fill-tool" title="Заливка (G)" aria-label="Заливка (G)">
                                <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" aria-hidden="true"><path d="M3 12L12 3L20 11L11 20Z M3 12H19 M5 2L12 9"/><path fill="currentColor" d="M20 15Q16 21 20 21Q24 21 20 15Z"/></svg>
                            </button>
                            <label>Допуск <output id="fill-value">16</output>
                                <input id="fill-tolerance" type="range" min="0" max="255" value="16">
                            </label>
                        </div>
                        <button type="button" class="tool-btn" id="bg-toggle" title="Цвет фона кадра" aria-label="Цвет фона кадра">
                            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect id="bg-swatch" x="3" y="3" width="18" height="18" rx="4" fill="#ffffff"/></svg>
                        </button>
                    </div>

                    <!-- Размер кисти -->
                    <div class="tool-group">
                        <button type="button" class="tool-btn size-btn" data-size="10" title="Размер 10px">
                            <div class="brush-dot"></div>
                        </button>
                        <button type="button" class="tool-btn size-btn active" data-size="20" title="Размер 20px">
                            <div class="brush-dot"></div>
                        </button>
                        <button type="button" class="tool-btn size-btn" data-size="25" title="Размер 25px">
                            <div class="brush-dot"></div>
                        </button>
                        <button type="button" class="tool-btn size-btn" data-size="45" title="Размер 45px">
                            <div class="brush-dot"></div>
                        </button>
                        <button type="button" class="tool-btn size-btn" data-size="85" title="Размер 85px">
                            <div class="brush-dot"></div>
                        </button>
                    </div>

                    <button id="pa-open" class="tool-btn" type="button" aria-haspopup="dialog" title="Палитра" aria-label="Палитра">
                        <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                            <path fill="none" stroke="currentColor" stroke-width="1.8" d="M12 2a10 10 0 1 0 0 20c3 0 3-2 2-4s0-3 2-3h2c7 0 4-13-6-13Z"/>
                            <circle cx="6.5" cy="12" r="1.5"/><circle cx="9" cy="7.5" r="1.5"/><circle cx="14" cy="6.7" r="1.5"/><circle cx="18" cy="10" r="1.5"/>
                        </svg>
                    </button>
                    <button id="pa-colors" class="tool-btn" type="button" aria-label="Поменять цвета местами (X)"><i></i><i></i></button>
                    <button type="button" class="tool-btn" id="advanced-toggle" aria-expanded="false" aria-controls="advanced-tools" title="Дополнительные инструменты">
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" aria-hidden="true"><path d="M3 5H8M12 5H21M3 12H14M18 12H21M3 19H6M10 19H21"/><circle cx="10" cy="5" r="2"/><circle cx="16" cy="12" r="2"/><circle cx="8" cy="19" r="2"/></svg>
                    </button>
                    <button type="button" class="tool-btn" id="timeline-toggle" aria-expanded="false" aria-controls="timeline" title="Кадры и звук" aria-label="Кадры и звук">
                        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true">
                            <rect x="2" y="3" width="20" height="18" rx="2"/><path d="M7 3v18M17 3v18M2 9h5m10 0h5M2 15h5m10 0h5M7 12h10"/>
                        </svg>
                    </button>
                    <button type="button" id="view-scale" title="Сбросить вид (Ctrl+0)">100%</button>
                    <button type="button" class="tool-btn ms-auto" id="afx-fullscreen" hidden>
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                             stroke-width="2" aria-hidden="true"><path d="M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6"/></svg>
                    </button>
                </div>

                <section id="timeline">
                <div id="advanced-tools" hidden>
                <div id="layer-tools" class="sound-tools">
                    <button type="button" id="layer-add">+ Слой</button>
                    <button type="button" id="layer-copy">Дублировать слой</button>
                    <button type="button" id="layer-merge">Объединить с нижним</button>
                    <button type="button" id="layer-delete">Удалить слой</button>
                    <button type="button" id="duplicate-frame">Дублировать кадр</button>
                    <button type="button" id="layer-undo">Отменить</button>
                    <button type="button" id="layer-redo">Повторить</button>
                </div>
                <div id="layer-list" aria-label="Слои"></div>
                <div class="sound-tools">
                    <label>FPS <input type="number" id="modal-fps" value="10" min="1" max="30"></label>
                    <output id="timecode"></output>
                    <button id="add-sound" type="button">+ Звук</button>
                    <input type="file" id="sound-file" hidden accept=".mp3,.wav,.ogg,.m4a,.webm">
                    <button id="record" type="button">Микрофон</button>
                    <select id="sound-mode" aria-label="Повтор звука">
                        <option value="loop">Вместе с мультом</option>
                        <option value="music">Независимо</option>
                        <option value="once">Один раз</option>
                    </select>
                    <button type="button" id="sound-undo" title="Отменить монтаж звука">↶</button>
                    <button type="button" id="sound-redo" title="Повторить монтаж звука">↷</button>
                </div>
                </div>
                <div class="frames-strip" id="frames-strip" tabindex="0" role="listbox"
                     aria-label="Кадры" aria-orientation="horizontal">
                    <div class="frame-track" role="presentation"></div>
                </div>
                <div id="audio-scroll"><div id="lanes"></div></div>
                <div id="clip-tools" class="sound-tools"></div>
                </section>
                <p id="file-status" role="status" class="small"></p>
            </div>
        </div>

        <!-- Правая колонка: информация -->
        <div class="col">
            <div class="info-panel">
                <p id="draft-status" role="status"></p>
                <p id="draft-warning" role="status"></p>
                <button type="button" class="btn btn-secondary" id="draft-retry" hidden>Повторить сохранение</button>
                <button type="button" class="btn btn-secondary" id="draft-fetch" hidden>Загрузить недостающие кадры</button>
                <slot name="information"></slot>
                <p id="load-status" role="status" hidden></p>
                <div id="frame-errors"></div>
                <dialog id="draft-picker" class="bg-dark text-white rounded border-secondary">
                    <h5>Восстановить мульт?</h5>
                    <p>Новые черновики доступны только в новом редакторе. Старые копии сохранятся для отката.</p>
                    <div id="draft-list"></div>
                    <form method="dialog"><button class="btn btn-secondary">Продолжить без восстановления</button></form>
                </dialog>

                <section class="shortcuts">
                    <strong>Горячие клавиши</strong>
                    <strong>Рисование</strong>
                    <div><kbd>B</kbd> / <kbd>E</kbd> - карандаш / ластик</div>
                    <div><kbd>G</kbd> - заливка</div>
                    <div><kbd>=</kbd> / <kbd>-</kbd> - толще / тоньше</div>
                    <div><kbd>X</kbd> - поменять цвета местами</div>
                    <div><kbd>P</kbd> / <kbd>Esc</kbd> - пипетка / выход из неё</div>
                    <div><kbd>Z</kbd> / <kbd>Y</kbd> - отменить / повторить</div>
                    <strong>Кадры</strong>
                    <div><kbd>C</kbd> / <kbd>V</kbd> - копировать / вставить</div>
                    <div><kbd>Влево</kbd> / <kbd>Вправо</kbd> - выбрать соседний</div>
                    <div><kbd>Home</kbd> / <kbd>End</kbd> - первый / последний</div>
                    <div><kbd>Shift</kbd>+<kbd>Влево</kbd> / <kbd>Вправо</kbd> - переместить</div>
                    <div><kbd>Ctrl</kbd>+<kbd>Добавить кадр</kbd> - вставить перед текущим</div>
                    <strong>Слои</strong>
                    <div><kbd>Shift</kbd>+<kbd>A</kbd> - добавить выше</div>
                    <div><kbd>Ctrl</kbd>+<kbd>Shift</kbd>+<kbd>A</kbd> - добавить ниже</div>
                    <div><kbd>Shift</kbd>+<kbd>Delete</kbd> - удалить слой</div>
                    <strong>Холст</strong>
                    <div><kbd>F</kbd> - полноэкранный режим</div>
                    <div>В полноэкранном режиме</div>
                    <div><kbd>Ctrl</kbd>+<kbd>+</kbd> / <kbd>-</kbd> - изменить масштаб</div>
                    <div><kbd>Ctrl</kbd>+<kbd>колёсико</kbd> - изменить масштаб</div>
                    <div><kbd>Ctrl</kbd>+<kbd>0</kbd> - сбросить вид</div>
                    <div><kbd>Пробел</kbd>+<kbd>ЛКМ</kbd> - тянуть холст</div>
                </section>
            </div>
            <small class="afx-credit" id="afx-credit"></small>
        </div>
    </div>
</div>

<!-- Модальное окно сохранения (тёмная тема) -->

<dialog id="bg-dialog" aria-labelledby="bg-title">
  <div class="pa-row"><strong id="bg-title">Цвет фона кадра</strong><button id="bg-cancel" type="button">Отмена</button></div>
  <div id="bg-palette" class="pa-grid"></div>
  <div class="pa-row"><label for="bg-color">Другой цвет</label><input id="bg-color" type="color"><button id="bg-apply" type="button">Применить</button></div>
</dialog>
<dialog id="pa" aria-label="Палитра">
  <div class="pa-row"><strong>Палитра</strong><button id="pa-close">Готово</button></div>
  <div class="pa-row"><button id="pa-line">Основной</button><button id="pa-swap" title="Поменять цвета местами">⇄</button><button id="pa-fill">Второй</button></div>
  <label class="pa-row">Непрозрачность <input id="ink-opacity" type="range" min="1" max="100" value="100"><output id="ink-value">100%</output></label>
  <div class="pa-row"><button class="color-btn ink-color" data-color="#000000"></button><button id="pa-mix">Подобрать цвет</button><button id="pa-pick">Пипетка (P)</button></div>
  <section id="pa-picker" hidden>
    <select id="pa-mode" aria-label="Способ выбора"><option>Тон, насыщенность, яркость</option><option>RGB</option><option>Цветовой круг</option></select>
    <div id="pa-plane"><canvas id="pa-map" width="180" height="180"></canvas><i></i></div>
    <input id="pa-slider" type="range" min="0" max="360">
    <div id="pa-rgb"></div>
    <div class="pa-row"><button id="pa-old" aria-label="Вернуть исходный цвет"></button><input id="pa-hex" maxlength="7" aria-label="HEX"><button id="pa-add">+ В палитру</button></div>
    <div class="pa-row" id="pa-actions" hidden><button id="pa-remove">Удалить цвет</button><button id="pa-cancel">Отмена</button></div>
    <label><input id="pa-auto" type="checkbox" checked> Добавлять цвет при закрытии</label>
  </section>
  <div id="palette" class="pa-grid"></div>
  <div class="pa-row"><button id="pa-edit">Изменить</button><button id="pa-clear" hidden>Очистить</button><button id="pa-reset">Стандартная</button><button id="pa-library">Мои палитры</button></div>
  <section id="pa-saved" hidden>
    <div class="pa-row"><input id="pa-name" placeholder="Название" maxlength="48" aria-label="Название палитры"><button id="pa-save">Сохранить</button></div>
    <select id="pa-list" aria-label="Сохранённые палитры"></select>
    <div id="pa-preview" class="pa-grid"></div>
    <div class="pa-row"><button id="pa-load">Загрузить</button><button id="pa-merge">Объединить</button><button id="pa-delete">Удалить</button></div>
    <div class="pa-row">
      <button id="pa-download">Скачать .bennisla</button>
      <button id="pa-import">Импортировать</button>
      <input id="pa-files" type="file" accept=".bennisla" multiple hidden>
    </div>
    <dialog id="pa-conflict" aria-labelledby="pa-question">
      <form method="dialog">
        <p id="pa-question"></p>
        <div class="pa-row"><input id="pa-rename" maxlength="48" aria-label="Новое название" placeholder="Новое название"></div>
        <div class="pa-row">
          <button value="rename">Переименовать</button>
          <button value="replace">Заменить</button>
          <button value="skip" autofocus>Пропустить</button>
        </div>
      </form>
    </dialog>
  </section>
  <output id="pa-note"></output>
</dialog>
<dialog id="saveModal" aria-labelledby="saveModalLabel">
    <div class="modal-dialog">
        <div class="modal-content bg-dark text-white">
            <div class="modal-header border-secondary">
                <h5 class="modal-title text-white" id="saveModalLabel">Сохранение мульта</h5>
                <button type="button" class="btn-close btn-close-white" data-close aria-label="Закрыть"></button>
            </div>
            <div class="modal-body">
                <label for="modal-title" class="form-label text-white-50">Название</label>
                <input type="text" class="form-control bg-dark text-white border-secondary" id="modal-title" placeholder="Введите название" maxlength="100" autofocus>



                <label for="modal-tags" class="form-label text-white-50 mt-2">Теги (ключевые слова, через запятую)</label>
                <input type="text" class="form-control bg-dark text-white border-secondary" id="modal-tags" placeholder="например: смешной, котики">

                <label for="modal-description" class="form-label text-white-50 mt-2">Описание</label>
                <textarea class="form-control bg-dark text-white border-secondary" id="modal-description" rows="3" maxlength="1000" placeholder="Краткое описание мульта"></textarea>

                <label for="file-extension" class="form-label text-white-50 mt-2">Формат скачивания</label>
                <select id="file-extension" class="form-select bg-dark text-white border-secondary">
                </select>
                <small id="gif-hint" hidden>GIF сохраняет кадры вместе с фоном и может изменить цвета.
                    Для дальнейшего редактирования сохраните также .ppaaaaa.</small>

                <small id="webm-hint" hidden>WebM сохраняет видео со звуком, но без слоёв.
                    Для дальнейшего редактирования сохраните также .ppaaaaa.</small>

                <!-- Фоновое сохранение (editor.js, sendCartoon): ход загрузки и ошибки -->
                <div id="save-progress" class="text-white-50 small mt-3 d-none" role="status"></div>
                <div id="save-error" class="alert alert-danger mt-3 mb-0 d-none" role="alert"></div>
                <slot name="publication-options"></slot>
            </div>
            <div class="modal-footer border-secondary">
                <button type="button" class="btn btn-secondary" data-close>Отмена</button>

                <button type="button" class="btn btn-primary" id="confirm-save" hidden>Опубликовать</button>
                <button type="button" class="btn btn-outline-light" id="export-file">Скачать файл</button>

            </div>
        </div>
    </div>
</dialog>
</section>`;
    return root => {
        for (const path of ["vendor/bootstrap.min.css", "vendor/bootstrap-icons.min.css", "editor.css"]) {
            const link = document.createElement("link");
            link.rel = "stylesheet";
            link.href = new URL(path, base).href;
            root.append(link);
        }
        root.append(template.content.cloneNode(true));
        for (const button of root.querySelectorAll("button[title]"))
            button.setAttribute("aria-label", button.title);
    };
})();
