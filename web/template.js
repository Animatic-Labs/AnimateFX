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
                        <button type="button" class="tool-btn" id="import-file" title="Открыть файл .ppaaaaa или .gif" aria-label="Открыть файл .ppaaaaa или .gif"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 19V5H10L12 7H20V11M3 19L6 11H22L19 19Z"/></svg></button>
                        <input type="file" id="cartoon-file" accept=".ppaaaaa,.gif" hidden>
                    </div>

                    <!-- Инструменты рисования -->
                    <div class="tool-group">
                        <button type="button" class="tool-btn" id="pencil-tool" title="Карандаш">
                            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 21L4 16L17 3L21 7L8 20ZM14 6L18 10M4 16L8 20"/></svg>
                        </button>
                        <button type="button" class="tool-btn" id="eraser-tool" title="Ластик">
                            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M8 20L3 15L15 3L21 9L10 20H8ZM8 10L14 16M10 20H22"/></svg>
                        </button>
                        <button type="button" class="tool-btn" id="bg-toggle" title="Фон холста: чёрный / белый">
                            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 2A10 10 0 1 1 12 22A10 10 0 1 1 12 2ZM12 2V22M9 5V19M6 8V16"/></svg>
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

                    <!-- Цвет -->
                    <div class="tool-group">
                        <!-- "Чернила": контрастный к фону кадра цвет - белый на
                             чёрном, чёрный на белом; editor.js меняет его вместе с фоном -->
                        <button type="button" class="color-btn ink-color active" data-color="#000000" style="background: #000000;" title="Чёрный"></button>
                        <button type="button" class="color-btn red" data-color="#ff0000" title="Красный"></button>
                    </div>

                    <div id="palette" class="tool-group" hidden></div>
                    <button type="button" class="tool-btn ms-auto" id="afx-fullscreen" hidden>
                        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                             stroke-width="2" aria-hidden="true"><path d="M3 9V3h6m6 0h6v6m0 6v6h-6m-6 0H3v-6"/></svg>
                    </button>
                </div>

                <button type="button" id="timeline-toggle" aria-expanded="false" aria-controls="timeline">Кадры и звук</button>
                <section id="timeline">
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
                    <button type="button" id="video-export">WebM</button>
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
                <slot name="information"></slot>
                <p id="load-status" role="status" hidden></p>
                <div id="frame-errors"></div>
                <p id="draft-status" role="status"></p>
                <p id="draft-warning" role="status"></p>
                <button type="button" class="btn btn-secondary" id="draft-retry" hidden>Повторить сохранение</button>
                <button type="button" class="btn btn-secondary" id="draft-fetch" hidden>Загрузить недостающие кадры</button>
                <dialog id="draft-picker" class="bg-dark text-white rounded border-secondary">
                    <h5>Восстановить мульт?</h5>
                    <p>Новые черновики доступны только в новом редакторе. Старые копии сохранятся для отката.</p>
                    <div id="draft-list"></div>
                    <form method="dialog"><button class="btn btn-secondary">Продолжить без восстановления</button></form>
                </dialog>

                <p><strong>Горячие клавиши</strong><br>
                    C - копировать кадр<br>
                    V - вставить кадр<br>
                    Влево / вправо - выбрать кадр<br>
                    Home / End - первый и последний кадр<br>
                    Shift + влево / вправо - переместить кадр<br>
                    Z - отмена предыдущего действия<br>
                    Равно - увеличить размер карандаша<br>
                    Минус - уменьшить размер карандаша<br>
                    B - карандаш<br>
                    E - ластик<br>
                    F - переключение в полноэкранный режим
                </p>
            </div>
            <small class="afx-credit" id="afx-credit"></small>
        </div>
    </div>
</div>

<!-- Модальное окно сохранения (тёмная тема) -->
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

                <!-- Фоновое сохранение (editor.js, sendCartoon): ход загрузки и ошибки -->
                <div id="save-progress" class="text-white-50 small mt-3 d-none" role="status"></div>
                <div id="save-error" class="alert alert-danger mt-3 mb-0 d-none" role="alert"></div>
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
