import type { Point2D } from '../model/types';

export interface FloorCenterBounds {
  centerX: number;
  centerZ: number;
}

export const UNCALIBRATED_METERS_PER_UNIT = 0.01;

/**
 * Возвращает коэффициент перевода 2D-единиц сцены в метры 3D-сцены
 * (совпадает с sceneBuilder.ts).
 */
export function resolveMetersPerUnit(calibration: { metersPerUnit: number } | null): number {
  return calibration?.metersPerUnit ?? UNCALIBRATED_METERS_PER_UNIT;
}

/**
 * Преобразует точку в 2D-координатах этажа в мировые координаты (X, Z) 3D-сцены (в метрах).
 */
export function floor2DToWorld3D(
  pt: Point2D,
  bounds: FloorCenterBounds,
  mPerUnit: number,
): { x: number; z: number } {
  return {
    x: pt.x * mPerUnit - bounds.centerX,
    z: pt.y * mPerUnit - bounds.centerZ,
  };
}

/**
 * Обратное преобразование: из мировых координат (X, Z) 3D-сцены (в метрах)
 * в канонические 2D-координаты этажа (единицы сцены).
 */
export function world3DToFloor2D(
  worldX: number,
  worldZ: number,
  bounds: FloorCenterBounds,
  mPerUnit: number,
): Point2D {
  const safeM = mPerUnit > 0 && Number.isFinite(mPerUnit) ? mPerUnit : UNCALIBRATED_METERS_PER_UNIT;
  return {
    x: (worldX + bounds.centerX) / safeM,
    y: (worldZ + bounds.centerZ) / safeM,
  };
}

/**
 * Привязывает точку на полу 3D-сцены (в метрах) к шагу сетки, если привязка включена.
 */
export function snapWorld3DPoint(
  worldX: number,
  worldZ: number,
  snapEnabled: boolean,
  stepMeters = 0.25,
): { x: number; z: number } {
  if (!snapEnabled || stepMeters <= 0) {
    return { x: worldX, z: worldZ };
  }
  return {
    x: Math.round(worldX / stepMeters) * stepMeters,
    z: Math.round(worldZ / stepMeters) * stepMeters,
  };
}

/**
 * Преобразует параметры события wheel (тачпад / колесо) в смещение панорамирования в пикселях.
 * При ctrlKey === true (жест pinch-to-zoom на тачпаде) возвращает null,
 * чтобы масштабирование оставалось строго через кнопки.
 */
export function computeWheelPanDelta(e: {
  deltaX: number;
  deltaY: number;
  deltaMode: number;
  ctrlKey: boolean;
}): { dx: number; dy: number } | null {
  if (e.ctrlKey) return null;
  const modeScale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 120 : 1;
  const dx = e.deltaX * modeScale;
  const dy = e.deltaY * modeScale;
  if (dx === 0 && dy === 0) return null;
  return { dx, dy };
}
