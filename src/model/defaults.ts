import type { FloorBackground, FloorCalibration, RoomForgeProject } from './types';

export const DEFAULT_WALL_HEIGHT_METERS = 3.0;
export const DEFAULT_WALL_THICKNESS_METERS = 0.15;

export const DEFAULT_DOOR_WIDTH_METERS = 0.9;
export const DEFAULT_DOOR_HEIGHT_METERS = 2.1;
export const DEFAULT_DOOR_SILL_METERS = 0;

export const DEFAULT_WINDOW_WIDTH_METERS = 1.2;
export const DEFAULT_WINDOW_HEIGHT_METERS = 1.2;
export const DEFAULT_WINDOW_SILL_METERS = 0.9;

/** Предельный размер загружаемого PDF в байтах (25 МБ) */
export const MAX_PDF_FILE_SIZE_BYTES = 25 * 1024 * 1024;
/** Предельный размер файла проекта .roomforge.json в байтах (30 МБ) */
export const MAX_PROJECT_FILE_SIZE_BYTES = 30 * 1024 * 1024;

let idCounter = 1;

export function createEntityId(prefix: 'wall' | 'door' | 'window' | 'object' | 'seg'): string {
  const rand = Math.random().toString(36).slice(2, 6);
  return `${prefix}-${Date.now().toString(36)}-${(idCounter++).toString(36)}-${rand}`;
}

/**
 * Создаёт пустой проект с метрической системой координат (1 ед. = 1 м).
 */
export function createBlankProject(name = 'Новый проект'): RoomForgeProject {
  return {
    format: 'roomforge',
    version: 1,
    name: name.trim() || 'Новый проект',
    floor: {
      background: null,
      calibration: {
        metersPerUnit: 1,
      },
      walls: [],
      openings: [],
      objects: [],
    },
  };
}

/**
 * Создаёт проект на основе растеризованной страницы PDF.
 * Калибровка отсутствует до явного задания масштаба пользователем.
 */
export function createPdfProject(
  name: string,
  background: FloorBackground,
  calibration: FloorCalibration | null = null,
): RoomForgeProject {
  return {
    format: 'roomforge',
    version: 1,
    name: name.trim() || 'План по PDF',
    floor: {
      background,
      calibration,
      walls: [],
      openings: [],
      objects: [],
    },
  };
}

/**
 * Встроенный демонстрационный проект: секция этажа торгового центра
 * (торговый зал, бутик, складская зона и галерея) в метрической системе координат.
 */
export function createDemoMallProject(): RoomForgeProject {
  return {
    format: 'roomforge',
    version: 1,
    name: 'Секция торгового центра (демо)',
    floor: {
      background: null,
      calibration: {
        metersPerUnit: 1,
      },
      walls: [
        // Внешний контур 14 x 9 м
        { id: 'wall-north', start: { x: 0, y: 0 }, end: { x: 14, y: 0 }, thicknessMeters: 0.25, heightMeters: 3.4 },
        { id: 'wall-east', start: { x: 14, y: 0 }, end: { x: 14, y: 9 }, thicknessMeters: 0.25, heightMeters: 3.4 },
        { id: 'wall-south', start: { x: 14, y: 9 }, end: { x: 0, y: 9 }, thicknessMeters: 0.25, heightMeters: 3.4 },
        { id: 'wall-west', start: { x: 0, y: 9 }, end: { x: 0, y: 0 }, thicknessMeters: 0.25, heightMeters: 3.4 },
        // Внутренняя перегородка: разделение основного зала и правого бутика (x = 8.5)
        { id: 'wall-mid-v', start: { x: 8.5, y: 0 }, end: { x: 8.5, y: 6.2 }, thicknessMeters: 0.15, heightMeters: 3.4 },
        // Перегородка галереи (y = 6.2)
        { id: 'wall-corridor', start: { x: 0, y: 6.2 }, end: { x: 14, y: 6.2 }, thicknessMeters: 0.15, heightMeters: 3.4 },
        // Подсобное помещение в левом верхнем углу (4.5 x 3.0)
        { id: 'wall-storage-v', start: { x: 4.5, y: 0 }, end: { x: 4.5, y: 3.0 }, thicknessMeters: 0.15, heightMeters: 3.4 },
        { id: 'wall-storage-h', start: { x: 0, y: 3.0 }, end: { x: 4.5, y: 3.0 }, thicknessMeters: 0.15, heightMeters: 3.4 },
      ],
      openings: [
        // Главный вход в секцию (южная стена)
        { id: 'door-main', wallId: 'wall-south', type: 'door', positionRatio: 0.5, widthMeters: 1.8, heightMeters: 2.3, sillHeightMeters: 0 },
        // Вход в торговый зал из галереи
        { id: 'door-hall', wallId: 'wall-corridor', type: 'door', positionRatio: 0.32, widthMeters: 1.5, heightMeters: 2.2, sillHeightMeters: 0 },
        // Вход в правый бутик из галереи
        { id: 'door-boutique', wallId: 'wall-corridor', type: 'door', positionRatio: 0.8, widthMeters: 1.2, heightMeters: 2.2, sillHeightMeters: 0 },
        // Дверь в подсобное помещение
        { id: 'door-storage', wallId: 'wall-storage-h', type: 'door', positionRatio: 0.65, widthMeters: 0.9, heightMeters: 2.1, sillHeightMeters: 0 },
        // Витринные окна на северном фасаде
        { id: 'win-north-1', wallId: 'wall-north', type: 'window', positionRatio: 0.48, widthMeters: 2.4, heightMeters: 1.8, sillHeightMeters: 0.7 },
        { id: 'win-north-2', wallId: 'wall-north', type: 'window', positionRatio: 0.8, widthMeters: 2.4, heightMeters: 1.8, sillHeightMeters: 0.7 },
        // Витринное окно на восточном фасаде
        { id: 'win-east-1', wallId: 'wall-east', type: 'window', positionRatio: 0.35, widthMeters: 2.0, heightMeters: 1.6, sillHeightMeters: 0.8 },
      ],
      objects: [
        // Торговый зал
        { id: 'obj-checkout-1', kind: 'checkout', position: { x: 2.2, y: 4.8 }, rotationRadians: 0, widthMeters: 1.8, depthMeters: 0.8, heightMeters: 1.05 },
        { id: 'obj-rack-1', kind: 'rack', position: { x: 6.4, y: 2.1 }, rotationRadians: 0, widthMeters: 1.6, depthMeters: 1.1, heightMeters: 1.35 },
        { id: 'obj-rack-2', kind: 'rack', position: { x: 6.4, y: 4.4 }, rotationRadians: 0, widthMeters: 1.6, depthMeters: 1.1, heightMeters: 1.35 },
        // Правый бутик
        { id: 'obj-showcase-1', kind: 'showcase', position: { x: 11.2, y: 1.6 }, rotationRadians: 0, widthMeters: 2.0, depthMeters: 0.65, heightMeters: 1.15 },
        { id: 'obj-shelf-1', kind: 'shelf', position: { x: 13.45, y: 2.8 }, rotationRadians: Math.PI / 2, widthMeters: 1.6, depthMeters: 0.45, heightMeters: 2.0 },
        { id: 'obj-shelf-2', kind: 'shelf', position: { x: 9.0, y: 3.1 }, rotationRadians: Math.PI / 2, widthMeters: 1.6, depthMeters: 0.45, heightMeters: 2.0 },
        { id: 'obj-table-1', kind: 'table', position: { x: 11.2, y: 4.1 }, rotationRadians: 0, widthMeters: 1.4, depthMeters: 0.8, heightMeters: 0.75 },
        { id: 'obj-chair-1', kind: 'chair', position: { x: 11.2, y: 4.95 }, rotationRadians: Math.PI, widthMeters: 0.5, depthMeters: 0.5, heightMeters: 0.85 },
        // Подсобное помещение
        { id: 'obj-shelf-3', kind: 'shelf', position: { x: 1.4, y: 0.6 }, rotationRadians: 0, widthMeters: 1.8, depthMeters: 0.5, heightMeters: 2.1 },
        { id: 'obj-shelf-4', kind: 'shelf', position: { x: 3.4, y: 0.6 }, rotationRadians: 0, widthMeters: 1.4, depthMeters: 0.5, heightMeters: 2.1 },
        // Галерея (зона отдыха)
        { id: 'obj-sofa-1', kind: 'sofa', position: { x: 2.5, y: 7.7 }, rotationRadians: 0, widthMeters: 2.1, depthMeters: 0.9, heightMeters: 0.82 },
        { id: 'obj-bench-1', kind: 'bench', position: { x: 11.2, y: 7.7 }, rotationRadians: 0, widthMeters: 1.8, depthMeters: 0.55, heightMeters: 0.45 },
      ],
    },
  };
}
