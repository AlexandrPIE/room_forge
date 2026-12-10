/**
 * Каноническая модель данных проекта RoomForge (версия 1).
 *
 * Система координат:
 * - Все вершины стен (`wall.start`, `wall.end`) и центры объектов (`object.position`)
 *   хранятся в единых 2D-единицах сцены (X — вправо, Y — вниз).
 * - Для пустого проекта (`background === null`): `calibration = { metersPerUnit: 1 }`
 *   (1 единица сцены = 1 метр).
 * - Для проекта с PDF-подложкой (`background !== null`): единицы сцены равны пикселям
 *   растеризованной страницы (`0..widthPx`, `0..heightPx`). До калибровки `calibration === null`.
 * - Физические габариты (толщина и высота стен, ширина/высота/подоконник проёмов,
 *   ширина/глубина/высота мебели) всегда хранятся в метрах.
 */

export interface Point2D {
  x: number;
  y: number;
}

export interface FloorBackground {
  /** Data URL растеризованной страницы PNG/JPEG */
  imageDataUrl: string;
  /** Номер выбранной страницы исходного PDF (1-based) */
  sourcePage: number;
  /** Ширина подложки в пикселях (определяет систему координат сцены) */
  widthPx: number;
  /** Высота подложки в пикселях */
  heightPx: number;
}

export interface FloorCalibration {
  /** Масштаб: сколько метров приходится на 1 единицу координат сцены */
  metersPerUnit: number;
  /** Необязательные опорные точки последней калибровки для визуализации */
  referencePoints?: [Point2D, Point2D];
  /** Введённое пользователем известное расстояние между опорными точками (м) */
  referenceDistanceMeters?: number;
}

export interface Wall {
  id: string;
  start: Point2D;
  end: Point2D;
  /** Толщина стены в метрах (> 0) */
  thicknessMeters: number;
  /** Высота стены в метрах (> 0) */
  heightMeters: number;
}

export type OpeningType = 'door' | 'window';

export interface Opening {
  id: string;
  wallId: string;
  type: OpeningType;
  /** Положение центра проёма вдоль стены в диапазоне (0, 1) */
  positionRatio: number;
  /** Ширина проёма в метрах */
  widthMeters: number;
  /** Высота проёма в метрах */
  heightMeters: number;
  /** Высота нижнего края проёма над полом (0 для двери) */
  sillHeightMeters: number;
}

export type FurnitureKind =
  | 'table'
  | 'chair'
  | 'sofa'
  | 'shelf'
  | 'showcase'
  | 'checkout'
  | 'rack'
  | 'bench'
  // Торговое оборудование, добавленное в 1.0.0
  | 'gondola'
  | 'fridge'
  | 'freezer'
  | 'clothes-rail'
  | 'mannequin'
  | 'podium'
  | 'pallet-rack'
  | 'self-checkout'
  | 'security-gate'
  | 'fitting-room'
  // Предметы планировки квартиры: гостиная, спальня, кухня, санузел (1.0.0)
  | 'armchair'
  | 'coffee-table'
  | 'tv-stand'
  | 'bookcase'
  | 'desk'
  | 'bed-double'
  | 'bed-single'
  | 'wardrobe'
  | 'nightstand'
  | 'dresser'
  | 'kitchen-counter'
  | 'kitchen-sink'
  | 'stove'
  | 'home-fridge'
  | 'bathtub'
  | 'shower'
  | 'toilet'
  | 'washbasin'
  | 'washing-machine';

export interface FloorObject {
  id: string;
  kind: FurnitureKind;
  /** Положение центра объекта в единицах сцены */
  position: Point2D;
  /** Поворот по часовой стрелке в 2D-плоскости (радианы) */
  rotationRadians: number;
  /** Ширина (ось X объекта) в метрах */
  widthMeters: number;
  /** Глубина (ось Y объекта в 2D / Z в 3D) в метрах */
  depthMeters: number;
  /** Высота (ось Y в 3D) в метрах */
  heightMeters: number;
}

export interface FloorData {
  background: FloorBackground | null;
  calibration: FloorCalibration | null;
  walls: Wall[];
  openings: Opening[];
  objects: FloorObject[];
}

export interface RoomForgeProject {
  format: 'roomforge';
  version: 1;
  name: string;
  floor: FloorData;
}

export type ToolMode =
  | 'select'
  | 'wall'
  | 'door'
  | 'window'
  | 'object'
  | 'wall-edit'
  | 'measure'
  | 'calibrate'
  | 'pan';

export type ViewMode = '2d' | 'split' | '3d';

export type SelectionTarget =
  | { type: 'wall'; id: string }
  | { type: 'opening'; id: string }
  | { type: 'object'; id: string }
  | null;

export interface RoomPolygon {
  id: string;
  /** Вершины замкнутого контура по осевым линиям стен (в единицах сцены) */
  vertices: Point2D[];
  /** Точка внутри многоугольника для подписи площади (в единицах сцены) */
  labelPoint: Point2D;
  /** Площадь в квадратных единицах сцены */
  areaSceneSq: number;
  /** Приблизительная площадь в м² (null, если план не калиброван) */
  areaMetersSq: number | null;
}

export interface RoomDetectionResult {
  rooms: RoomPolygon[];
  /** Предупреждения при геометрически неоднозначных/пересекающихся контурах */
  warnings: string[];
}

export type RecognitionMode = 'strict' | 'balanced' | 'detailed';

export interface DetectedWallSegment {
  id: string;
  start: Point2D;
  end: Point2D;
  /** Ориентировочная толщина в пикселях подложки */
  estimatedThicknessPx: number;
}

/**
 * Признак, по которому распознан проём (показывается пользователю вместо «процентов уверенности»):
 * - `door-arc` — рядом с разрывом стены найдена дуга открывания двери;
 * - `window-lines` — в разрыве стены найдены тонкие параллельные линии остекления;
 * - `gap` — разрыв стены правдоподобной ширины без дополнительных признаков (считается дверью).
 */
export type OpeningEvidence = 'door-arc' | 'window-lines' | 'gap';

export interface DetectedOpening {
  id: string;
  /** Идентификатор распознанного сегмента стены (`DetectedWallSegment.id`) */
  segmentId: string;
  type: OpeningType;
  /** Положение центра проёма вдоль сегмента в диапазоне (0, 1) от `start` к `end` */
  positionRatio: number;
  /** Ширина проёма в пикселях подложки */
  widthPx: number;
  evidence: OpeningEvidence;
}

export interface RecognitionProposal {
  segments: DetectedWallSegment[];
  /** Найденные в стенах проёмы (двери и окна); привязаны к `segments` по `segmentId` */
  openings?: DetectedOpening[];
  /** Угол выравнивания перекошенного скана в градусах (0, если поворот не потребовался) */
  deskewDegrees?: number;
  processedWidth: number;
  processedHeight: number;
  rawSegmentCount: number;
  /** Сколько ложных/второстепенных линий отсеяно фильтром */
  filteredOutCount?: number;
  mode?: RecognitionMode;
  durationMs: number;
  message?: string;
}

export interface ValidationResult {
  valid: boolean;
  error?: string;
}

export interface WallMutationResult {
  valid: boolean;
  error?: string;
  wall?: Wall;
}

// --- Автокалибровка по текстовому слою PDF ---

/** Текстовый фрагмент страницы PDF в пикселях подложки (X вправо, Y вниз) */
export interface PdfTextItem {
  /** Текст фрагмента как есть (может быть частью надписи: «10.00» и «m» отдельно) */
  text: string;
  /** Левая граница рамки текста, px подложки */
  x: number;
  /** Верхняя граница рамки текста, px подложки */
  y: number;
  /** Ширина осевой рамки по X, px подложки (для обычного текста — длина строки) */
  width: number;
  /** Высота осевой рамки по Y, px подложки (для обычного текста — кегль; для вертикального — длина строки) */
  height: number;
  /**
   * Направление строки, градусы по часовой стрелке от оси X подложки:
   * 0 — обычный текст, 90 / −90 (270) — вертикальные подписи размеров.
   * Для повёрнутого текста `x, y, width, height` — осевая рамка (bounding box) на подложке.
   */
  angleDeg: number;
}

/** Всё, что нужно чистому модулю автокалибровки о выбранной странице PDF */
export interface PdfCalibrationContext {
  pageNumber: number;
  /** Размер страницы в пунктах PDF (1 pt = 1/72 дюйма = 0.352777… мм) */
  pageWidthPt: number;
  pageHeightPt: number;
  /** Размер подложки в пикселях (совпадает с `FloorBackground.widthPx/heightPx`) */
  widthPx: number;
  heightPx: number;
  /** Пикселей подложки на один пункт PDF */
  pxPerPt: number;
  textItems: PdfTextItem[];
}

/** Растр подложки для поиска линий рядом с подписями (RGBA, размер = подложка) */
export interface CalibrationRaster {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
}

/**
 * Признак, по которому найден масштаб:
 * - `scale-notation` — надпись масштаба «М 1:100», «Масштаб 1:50», «Scale 1:200» (по размеру листа в пунктах);
 * - `scale-bar` — подпись с явной единицей («10.00 m», «5 м») над/под отрезком (линейка или размерная линия);
 * - `dimension-label` — размерное число без единицы («6000» — мм) рядом с размерной линией.
 */
export type AutoCalibrationMethod = 'scale-notation' | 'scale-bar' | 'dimension-label';

export interface AutoCalibrationCandidate {
  method: AutoCalibrationMethod;
  /** Метров на 1 пиксель подложки */
  metersPerUnit: number;
  /** Исходный текст подписи («М 1:100», «6000», «10.00 m») */
  sourceText: string;
  /** Понятное пользователю описание признака, например «надпись «М 1:100»» или «подпись «6.00 m» и отрезок 240 px» */
  descriptionRu: string;
  /** Концы измеренного отрезка (только для `scale-bar` / `dimension-label`), px подложки */
  referencePoints?: [Point2D, Point2D];
  /** Длина отрезка по подписи, м */
  referenceDistanceMeters?: number;
}

export interface AutoCalibrationResult {
  /** Итоговый масштаб — среднее (геом.) лучшего согласованного кластера; null, если кандидатов нет */
  best: AutoCalibrationCandidate | null;
  /** Все найденные кандидаты (для пояснения пользователю) */
  candidates: AutoCalibrationCandidate[];
  /** Сколько кандидатов согласуются с итоговым масштабом в пределах ±3 % */
  supportCount: number;
  /** Есть ли другой кластер с такой же поддержкой (противоречие источников) */
  conflicting: boolean;
  /**
   * Масштаб достаточно подтверждён, чтобы применить его автоматически при импорте PDF.
   * Не процент уверенности, а логическое правило (см. `autoCalibration.ts`).
   */
  confident: boolean;
  /** Краткое русское пояснение результата для уведомления */
  summaryRu: string;
}
