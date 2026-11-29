# AGENTS.md — Инструкции для ИИ-агентов по разработке RoomForge

Этот файл описывает архитектуру, инварианты, границы модулей и правила безопасной доработки **RoomForge**. Перед внесением изменений обязательно изучите разделы ниже, чтобы не нарушить единый источник истины между 2D, 3D, валидацией и форматом сохранения.

---

## 1. Обзор архитектуры и карта модулей

Проект построен как строго типизированное клиентское SPA на **React 19 + TypeScript + Vite + Tailwind CSS v4** без облачных API, серверных баз данных и секретных ключей. Вся обработка PDF, распознавание и хранение выполняются локально в браузере.

| Директория / файл | Ответственность | Чистота / зависимости |
|---|---|---|
| `src/model/types.ts` | Каноническая схема данных `RoomForgeProject` v1, типы инструментов, выделения, помещений и распознавания | Чистый TS, без React/DOM |
| `src/model/catalog.ts` | Каталог мебели и торгового оборудования на русском языке (`FURNITURE_CATALOG`) | Чистый TS |
| `src/model/defaults.ts` | Размеры по умолчанию, фабрики проектов (`createBlankProject`, `createPdfProject`, `createDemoMallProject`) | Чистый TS |
| `src/model/useProjectStore.ts` | Единое состояние проекта, Undo/Redo, все валидируемые мутации геометрии | React hooks -> вызывает `src/geometry/*` |
| `src/geometry/math.ts` | 2D-математика, калибровка, пересчёт `scene <-> meters`, привязки, пересечения отрезков | **Чистый TS, покрыт unit-тестами** |
| `src/geometry/validation.ts` | Инварианты стен, проёмов, мебели, повторной калибровки (возвращает ошибки на русском) | **Чистый TS, покрыт unit-тестами** |
| `src/geometry/rooms.ts` | Поиск замкнутых помещений по планарному графу (DCEL) и расчёт площади (Shoelace) | **Чистый TS, покрыт unit-тестами** |
| `src/storage/serializer.ts` | Сериализация и строгая валидация `.roomforge.json`, лимит 30 МБ, санитизация имён | **Чистый TS, покрыт unit-тестами** |
| `src/pdf/pdfImporter.ts` | Локальный импорт PDF через `pdfjs-dist` с локальным worker, выбор страницы, растеризация | Браузер + PDF.js |
| `src/recognition/wallDetector.ts` | Реальный алгоритм анализа растра: Оцу -> шумоподавление -> полосы -> слияние -> обратное масштабирование | **Чистый TS, покрыт unit-тестами** |
| `src/recognition/recognitionWorker.ts` | Web Worker, запускающий `detectWallsFromImageData` вне основного потока | Worker |
| `src/recognition/recognitionService.ts` | Подготовка уменьшенной копии (`<= 960 px`), таймаут, отмена и fallback | Браузер |
| `src/three/furnitureMesh.ts` | Процедурные композитные 3D-модели (`THREE.Group` из 3–12 деталей) для каждого типа мебели | Three.js |
| `src/three/sceneBuilder.ts` | Сборка 3D-этажа из `FloorData`: стены с **реальными вырезами** (`Shape` + `Path` holes + `ExtrudeGeometry`), рамы, пол | Three.js |
| `src/components/Editor2D.tsx` | Интерактивный 2D-редактор на HiDPI HTML5 Canvas | React + Canvas 2D |
| `src/components/Viewer3D.tsx` | Синхронизированный 3D-просмотрщик на Three.js (`isSoftwareGl`, on-demand `requestRender`, `exportPngDataUrl`) | React + Three.js |
| `src/components/ToolbarSidebar.tsx` | Левая панель инструментов, настройки PDF-подложки, кнопка распознавания и каталог | React |
| `src/components/PropertiesPanel.tsx` | Правая панель свойств выделенного элемента и сводка помещений/площадей | React |
| `src/components/StartScreen.tsx` | Стартовый экран («Новый проект», «Загрузить PDF», «Открыть проект», демо) | React |
| `src/components/PdfImportModal.tsx` | Модальное окно выбора страницы многостраничного PDF с миниатюрами | React |
| `src/components/ConfirmDialog.tsx` | Модальное окно подтверждения опасных действий и повторной калибровки | React |
| `scripts/generate-demo-pdf.ts` | Генератор собственного 2-страничного демо-PDF и демо-проекта в `public/demo/` | Node / tsx |

---

## 2. Неприкосновенные архитектурные инварианты

1. **Единый источник истины**: 2D (`Editor2D.tsx`) и 3D (`Viewer3D.tsx`) читают один объект `project.floor`. Никогда не заводите отдельное «3D-состояние стен/мебели».
2. **Никаких обходных мутаций в UI**: компоненты не имеют права напрямую менять `walls`, `openings`, `objects` или `calibration`. Все изменения обязаны идти через методы `useProjectStore.ts`, которые вызывают `src/geometry/validation.ts`.
3. **Система координат и калибровка**:
   - `wall.start`, `wall.end`, `object.position` хранятся в 2D-единицах сцены (`X` вправо, `Y` вниз).
   - Пустой проект: `calibration = { metersPerUnit: 1 }`.
   - PDF-проект: `calibration = null` до калибровки; единицы сцены = пиксели подложки `0..widthPx`, `0..heightPx`.
   - Физические размеры (`thicknessMeters`, `heightMeters`, `widthMeters`, `depthMeters`, `sillHeightMeters`) **всегда в метрах**.
   - **Повторная калибровка**: обновляет `calibration.metersPerUnit`, оставляя координаты стен и объектов привязанными к плану, а габариты мебели — в метрах. Обязательно требует подтверждения пользователя (`ConfirmDialog`) и валидации проёмов (`validateRecalibrationOpenings`).
   - **Соответствие 2D -> 3D**: `(x, y)` в 2D переходит в `(x * mPerUnit - centerX, 0, y * mPerUnit - centerZ)` в 3D; поворот объекта `rotationRadians` в 2D (по часовой стрелке) переходит в `rotation.y = -rotationRadians` в 3D.
4. **Реальные 3D-проёмы**: двери и окна не должны рисоваться накладными прямоугольниками поверх сплошной стены. В `sceneBuilder.ts` двери вырезаются в нижнем контуре `THREE.Shape`, а окна — как `THREE.Path` в `shape.holes`.
5. **Локальность и приватность**: не подключать внешние облачные API, ключи, телеметрию или загрузку PDF на сервер. Worker PDF.js подключается локально через `pdfjs-dist/build/pdf.worker.min.mjs?url`.
6. **Производительность 3D и Software WebGL**: `Viewer3D.tsx` использует on-demand рендеринг (`requestRender`) и `afterDraw` при программном WebGL (SwiftShader/llvmpipe). Не включать бесконечный `requestAnimationFrame`-цикл и не вешать `backdrop-blur` поверх WebGL-холста. При экспорте PNG обязательно выполнять синхронный `renderer.render(scene, camera)` прямо перед `toDataURL('image/png')`.
7. **Честность UI**: не добавлять фиктивные кнопки, фейковые проценты точности распознавания или «имитацию» распознавания дверей/окон.

---

## 3. Типовые сценарии расширения для других агентов

### Как добавить новый предмет в каталог мебели / оборудования
1. Добавьте новый ключ в union-тип `FurnitureKind` в `src/model/types.ts`.
2. Добавьте метаданные (русское название, категорию, габариты в метрах, цвета для 2D) в массив `FURNITURE_CATALOG` в `src/model/catalog.ts`.
3. Добавьте композитную 3D-сборку (3–12 примитивов, опора на `y = 0`) в `switch (obj.kind)` внутри `src/three/furnitureMesh.ts`.
4. Запустите `npm test`, `npm run lint` и `npm run build`.

### Как улучшить алгоритм распознавания стен
1. Основная чистая логика находится в `src/recognition/wallDetector.ts` (работает с `Uint8ClampedArray` RGBA без привязки к DOM).
2. Любые новые этапы (например, распознавание диагональных стен через преобразование Хафа / LSD или адаптивный порог Сауволы) добавляйте в `wallDetector.ts`, сохраняя обратный пересчёт координат через `originalWidthPx / width` и `originalHeightPx / height`.
3. Обновите/добавьте unit-тесты в `src/recognition/wallDetector.test.ts` и задокументируйте изменения в `README.md`.

### Как обновить формат файла проекта (v2 и далее)
1. Не ломайте чтение `version: 1` в `src/storage/serializer.ts`.
2. Добавьте функцию миграции `migrateV1ToV2` внутри `validateAndParseProject`, сохранив строгую проверку типов, границ чисел и лимита размера.
3. Покройте миграцию тестами в `src/storage/serializer.test.ts`.

---

## 4. Команды проверки (обязательно запускать после изменений)

```bash
# 1. Unit-тесты геометрии, сериализации и распознавания (node:test + tsx)
npm test

# 2. Проверка типов TypeScript
npm run lint

# 3. Production-сборка Vite
npm run build

# 4. Перегенерация демонстрационного PDF и примера проекта (при необходимости)
npx tsx scripts/generate-demo-pdf.ts
```

### Быстрые параметры URL для автоматической проверки в браузере
- `http://localhost:3000/` — стартовый экран.
- `http://localhost:3000/?autostart=1` — сразу открывает рабочую область с демонстрационным этажом торгового центра (2D + 3D).
- `http://localhost:3000/?autostart=blank` — сразу открывает пустой метрический проект.
