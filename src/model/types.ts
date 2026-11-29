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
  | 'bench';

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

export interface RecognitionProposal {
  segments: DetectedWallSegment[];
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
