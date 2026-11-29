import type { FloorCalibration, Point2D, Wall } from '../model/types';

export const EPSILON = 1e-6;

export function distance2D(a: Point2D, b: Point2D): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

export function wallLengthScene(wall: Pick<Wall, 'start' | 'end'>): number {
  return distance2D(wall.start, wall.end);
}

export function wallAngleRadians(wall: Pick<Wall, 'start' | 'end'>): number {
  return Math.atan2(wall.end.y - wall.start.y, wall.end.x - wall.start.x);
}

/**
 * Перевод длины из единиц сцены в метры. Возвращает null, если проект не калиброван.
 */
export function sceneToMeters(
  sceneUnits: number,
  calibration: FloorCalibration | null,
): number | null {
  if (!calibration || !Number.isFinite(calibration.metersPerUnit) || calibration.metersPerUnit <= 0) {
    return null;
  }
  return sceneUnits * calibration.metersPerUnit;
}

/**
 * Перевод длины из метров в единицы сцены.
 * Если калибровка не задана, использует запасной коэффициент (только для визуального предпросмотра).
 */
export function metersToScene(
  meters: number,
  calibration: FloorCalibration | null,
  fallbackMetersPerUnit = 0.01,
): number {
  const mPerUnit =
    calibration && calibration.metersPerUnit > 0
      ? calibration.metersPerUnit
      : fallbackMetersPerUnit;
  return meters / mPerUnit;
}

export function wallLengthMeters(
  wall: Pick<Wall, 'start' | 'end'>,
  calibration: FloorCalibration | null,
): number | null {
  return sceneToMeters(wallLengthScene(wall), calibration);
}

/**
 * Вычисляет калибровку (метры на единицу координат сцены) по двум точкам и известному расстоянию в метрах.
 */
export function computeCalibration(
  pointA: Point2D,
  pointB: Point2D,
  distanceMeters: number,
): { ok: true; calibration: FloorCalibration } | { ok: false; error: string } {
  if (!Number.isFinite(distanceMeters) || distanceMeters <= 0) {
    return {
      ok: false,
      error: 'Укажите положительное расстояние в метрах (например, 4.5).',
    };
  }
  if (distanceMeters > 10000) {
    return {
      ok: false,
      error: 'Указанное расстояние слишком велико (максимум 10 000 м).',
    };
  }
  const distScene = distance2D(pointA, pointB);
  if (!Number.isFinite(distScene) || distScene < 1e-4) {
    return {
      ok: false,
      error: 'Выбранные точки совпадают. Укажите две различные точки на плане.',
    };
  }
  return {
    ok: true,
    calibration: {
      metersPerUnit: distanceMeters / distScene,
      referencePoints: [
        { x: pointA.x, y: pointA.y },
        { x: pointB.x, y: pointB.y },
      ],
      referenceDistanceMeters: distanceMeters,
    },
  };
}

/**
 * Проекция точки на отрезок [start, end].
 * Возвращает t в диапазоне [0, 1], ближайшую точку и расстояние до отрезка.
 */
export function projectPointOnSegment(
  point: Point2D,
  start: Point2D,
  end: Point2D,
): { t: number; closest: Point2D; distance: number } {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < EPSILON) {
    return { t: 0, closest: { x: start.x, y: start.y }, distance: distance2D(point, start) };
  }
  const rawT = ((point.x - start.x) * dx + (point.y - start.y) * dy) / lenSq;
  const t = Math.max(0, Math.min(1, rawT));
  const closest = {
    x: start.x + dx * t,
    y: start.y + dy * t,
  };
  return {
    t,
    closest,
    distance: distance2D(point, closest),
  };
}

/**
 * Точка пересечения двух отрезков (если пересекаются строго или в конечных точках).
 */
export function segmentIntersection(
  a1: Point2D,
  a2: Point2D,
  b1: Point2D,
  b2: Point2D,
  eps = 1e-6,
): { point: Point2D; tA: number; tB: number } | null {
  const rX = a2.x - a1.x;
  const rY = a2.y - a1.y;
  const sX = b2.x - b1.x;
  const sY = b2.y - b1.y;
  const denom = rX * sY - rY * sX;
  if (Math.abs(denom) < eps) {
    return null; // параллельны или коллинеарны
  }
  const qpX = b1.x - a1.x;
  const qpY = b1.y - a1.y;
  const tA = (qpX * sY - qpY * sX) / denom;
  const tB = (qpX * rY - qpY * rX) / denom;
  if (tA >= -eps && tA <= 1 + eps && tB >= -eps && tB <= 1 + eps) {
    const clampedTA = Math.max(0, Math.min(1, tA));
    const clampedTB = Math.max(0, Math.min(1, tB));
    return {
      point: {
        x: a1.x + rX * clampedTA,
        y: a1.y + rY * clampedTA,
      },
      tA: clampedTA,
      tB: clampedTB,
    };
  }
  return null;
}

/**
 * Возвращает точку конца стены при изменении её длины (фиксирует `start` и направление).
 */
export function resizeWallFromStart(
  wall: Wall,
  newLengthMeters: number,
  calibration: FloorCalibration,
): Point2D {
  const currentLen = wallLengthScene(wall);
  const newLenScene = newLengthMeters / calibration.metersPerUnit;
  if (currentLen < EPSILON) {
    return { x: wall.start.x + newLenScene, y: wall.start.y };
  }
  const ux = (wall.end.x - wall.start.x) / currentLen;
  const uy = (wall.end.y - wall.start.y) / currentLen;
  return {
    x: wall.start.x + ux * newLenScene,
    y: wall.start.y + uy * newLenScene,
  };
}

/**
 * Поиск привязки к ближайшей конечной точке существующих стен.
 */
export function findEndpointSnap(
  point: Point2D,
  walls: Wall[],
  thresholdScene: number,
  excludeWallId?: string,
): { snapped: Point2D; didSnap: boolean } {
  let bestDist = thresholdScene;
  let bestPoint: Point2D | null = null;
  for (const wall of walls) {
    if (wall.id === excludeWallId) continue;
    for (const candidate of [wall.start, wall.end]) {
      const d = distance2D(point, candidate);
      if (d <= bestDist) {
        bestDist = d;
        bestPoint = candidate;
      }
    }
  }
  if (bestPoint) {
    return { snapped: { x: bestPoint.x, y: bestPoint.y }, didSnap: true };
  }
  return { snapped: point, didSnap: false };
}

/**
 * Привязка к ортогональным направлениям (0°, 45°, 90°) при удержании Shift.
 */
export function snapAngleFromAnchor(anchor: Point2D, target: Point2D, stepDegrees = 15): Point2D {
  const dx = target.x - anchor.x;
  const dy = target.y - anchor.y;
  const len = Math.hypot(dx, dy);
  if (len < EPSILON) return target;
  const stepRad = (stepDegrees * Math.PI) / 180;
  const angle = Math.atan2(dy, dx);
  const snappedAngle = Math.round(angle / stepRad) * stepRad;
  return {
    x: anchor.x + Math.cos(snappedAngle) * len,
    y: anchor.y + Math.sin(snappedAngle) * len,
  };
}

/**
 * Привязка к шагу сетки в единицах сцены.
 */
export function snapToGrid(point: Point2D, gridStepScene: number): Point2D {
  if (gridStepScene <= 0) return point;
  return {
    x: Math.round(point.x / gridStepScene) * gridStepScene,
    y: Math.round(point.y / gridStepScene) * gridStepScene,
  };
}

/**
 * Проверка попадания точки в повёрнутый прямоугольник объекта (в единицах сцены).
 */
export function isPointInRotatedRect(
  point: Point2D,
  center: Point2D,
  widthScene: number,
  depthScene: number,
  rotationRadians: number,
  paddingScene = 0,
): boolean {
  const dx = point.x - center.x;
  const dy = point.y - center.y;
  const cos = Math.cos(-rotationRadians);
  const sin = Math.sin(-rotationRadians);
  const localX = dx * cos - dy * sin;
  const localY = dx * sin + dy * cos;
  return (
    Math.abs(localX) <= widthScene / 2 + paddingScene &&
    Math.abs(localY) <= depthScene / 2 + paddingScene
  );
}

/**
 * Форматирование метров и площади на русском языке.
 */
export function formatMeters(meters: number, decimals = 2): string {
  return `${meters.toFixed(decimals)} м`;
}

export function formatArea(areaSqMeters: number): string {
  return `≈ ${areaSqMeters.toFixed(1)} м²`;
}

export function radToDeg(rad: number): number {
  return (rad * 180) / Math.PI;
}

export function degToRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

/**
 * Возвращает нормализованный угол стены [0°, 180°) и текстовое описание ориентации на русском.
 */
export function describeWallOrientation(wall: Pick<Wall, 'start' | 'end'>): {
  angleDeg: number;
  orientationRu: string;
} {
  const rawDeg = radToDeg(wallAngleRadians(wall));
  const norm = ((rawDeg % 180) + 180) % 180;
  const rounded = Math.round(norm * 10) / 10;
  const angleDeg = rounded >= 180 ? 0 : rounded;
  if (angleDeg <= 2 || angleDeg >= 178) {
    return { angleDeg: 0, orientationRu: 'Горизонтальная' };
  }
  if (Math.abs(angleDeg - 90) <= 2) {
    return { angleDeg: 90, orientationRu: 'Вертикальная' };
  }
  return { angleDeg, orientationRu: 'Наклонная' };
}

