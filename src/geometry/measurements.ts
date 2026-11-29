import type { FloorCalibration, Opening, Point2D, Wall } from '../model/types';
import {
  distance2D,
  EPSILON,
  projectPointOnSegment,
  sceneToMeters,
  segmentIntersection,
  wallLengthScene,
} from './math';

export interface OpeningWallOffsets {
  /** Полная длина стены в метрах (или условных единицах, если нет калибровки — см. isCalibrated) */
  wallLengthMeters: number;
  wallLengthScene: number;
  isCalibrated: boolean;
  /** Координаты краёв проёма вдоль стены (в метрах от wall.start, либо в ед. сцены если не калиброван) */
  openingStartMeters: number;
  openingEndMeters: number;
  /** Отступы от концов самой стены */
  leftToWallStartMeters: number;
  rightToWallEndMeters: number;
  /** Ближайшие опорные ориентиры (стык перпендикулярной стены, край стены или соседний проём) */
  leftAnchorT: number;
  rightAnchorT: number;
  leftAnchorPoint: Point2D;
  rightAnchorPoint: Point2D;
  leftAnchorLabel: 'угол' | 'стена' | 'проём';
  rightAnchorLabel: 'угол' | 'стена' | 'проём';
  /** Отступы от ближайших ориентиров (то, что нужно пользователю при разметке окна/двери) */
  leftClearanceMeters: number;
  rightClearanceMeters: number;
  /** Точки левого и правого краёв проёма в координатах сцены */
  openingStartPoint: Point2D;
  openingEndPoint: Point2D;
}

export interface RulerMeasurement {
  id: string;
  start: Point2D;
  end: Point2D;
  distanceScene: number;
  dxScene: number;
  dyScene: number;
  distanceMeters: number | null;
  dxMeters: number | null;
  dyMeters: number | null;
  angleDegrees: number;
}

function pointOnWall(wall: Wall, t: number): Point2D {
  return {
    x: wall.start.x + (wall.end.x - wall.start.x) * t,
    y: wall.start.y + (wall.end.y - wall.start.y) * t,
  };
}

/**
 * Находит все точки примыкания других стен (T-стыки и пересечения) вдоль заданной стены.
 * Возвращает массив параметров t ∈ (0.01, 0.99).
 */
export function findWallJunctionTs(targetWall: Wall, allWalls: Wall[], toleranceScene: number): number[] {
  const len = wallLengthScene(targetWall);
  if (len < EPSILON) return [];
  const ts: number[] = [];

  for (const other of allWalls) {
    if (other.id === targetWall.id) continue;

    // 1. Проверка точного пересечения отрезков
    const inter = segmentIntersection(targetWall.start, targetWall.end, other.start, other.end, 1e-4);
    if (inter && inter.tA > 0.01 && inter.tA < 0.99) {
      ts.push(inter.tA);
      continue;
    }

    // 2. Проверка близости концов другой стены к телу targetWall (T-стык с небольшим зазором)
    for (const pt of [other.start, other.end]) {
      const proj = projectPointOnSegment(pt, targetWall.start, targetWall.end);
      if (proj.distance <= toleranceScene && proj.t > 0.01 && proj.t < 0.99) {
        ts.push(proj.t);
      }
    }
  }

  ts.sort((a, b) => a - b);
  // Дедупликация близких стыков
  const deduped: number[] = [];
  for (const t of ts) {
    if (deduped.length === 0 || Math.abs(t - deduped[deduped.length - 1]) * len > toleranceScene * 0.5) {
      deduped.push(t);
    }
  }
  return deduped;
}

/**
 * Рассчитывает точные отступы окна или двери до углов стены, примыкающих перегородок (T-стыков)
 * и соседних проёмов на той же стене.
 */
export function computeOpeningWallOffsets(
  wall: Wall,
  positionRatio: number,
  widthMeters: number,
  allWalls: Wall[],
  openingsOnSameWall: Opening[],
  calibration: FloorCalibration | null,
  excludeOpeningId?: string,
): OpeningWallOffsets | null {
  const lenScene = wallLengthScene(wall);
  if (lenScene < EPSILON) return null;

  const isCalibrated = Boolean(calibration && calibration.metersPerUnit > 0);
  const mPerUnit = isCalibrated ? calibration!.metersPerUnit : 0.01;
  const wallLengthMeters = lenScene * mPerUnit;

  const centerM = positionRatio * wallLengthMeters;
  const halfW = widthMeters / 2;
  const openingStartMeters = centerM - halfW;
  const openingEndMeters = centerM + halfW;

  const startT = Math.max(0, Math.min(1, openingStartMeters / wallLengthMeters));
  const endT = Math.max(0, Math.min(1, openingEndMeters / wallLengthMeters));

  // Порог T-стыка: половина толщины стены (минимум 0.12 м в единицах сцены)
  const junctionTolScene = Math.max(wall.thicknessMeters / mPerUnit, 0.12 / mPerUnit);
  const junctionTs = findWallJunctionTs(wall, allWalls, junctionTolScene);

  // Кандидаты ориентиров слева от openingStartMeters
  let leftAnchorT = 0;
  let leftAnchorLabel: 'угол' | 'стена' | 'проём' = 'угол';

  for (const jt of junctionTs) {
    if (jt <= startT + 1e-4 && jt > leftAnchorT) {
      leftAnchorT = jt;
      leftAnchorLabel = 'стена';
    }
  }

  // Кандидаты ориентиров справа от openingEndMeters
  let rightAnchorT = 1;
  let rightAnchorLabel: 'угол' | 'стена' | 'проём' = 'угол';

  for (const jt of junctionTs) {
    if (jt >= endT - 1e-4 && jt < rightAnchorT) {
      rightAnchorT = jt;
      rightAnchorLabel = 'стена';
    }
  }

  // Также учитываем ближайшие соседние проёмы на этой же стене
  for (const other of openingsOnSameWall) {
    if (other.id === excludeOpeningId || other.wallId !== wall.id) continue;
    const otherStartT = (other.positionRatio * wallLengthMeters - other.widthMeters / 2) / wallLengthMeters;
    const otherEndT = (other.positionRatio * wallLengthMeters + other.widthMeters / 2) / wallLengthMeters;

    if (otherEndT <= startT + 1e-4 && otherEndT > leftAnchorT) {
      leftAnchorT = otherEndT;
      leftAnchorLabel = 'проём';
    }
    if (otherStartT >= endT - 1e-4 && otherStartT < rightAnchorT) {
      rightAnchorT = otherStartT;
      rightAnchorLabel = 'проём';
    }
  }

  const leftAnchorMeters = leftAnchorT * wallLengthMeters;
  const rightAnchorMeters = rightAnchorT * wallLengthMeters;

  return {
    wallLengthMeters,
    wallLengthScene: lenScene,
    isCalibrated,
    openingStartMeters,
    openingEndMeters,
    leftToWallStartMeters: Math.max(0, openingStartMeters),
    rightToWallEndMeters: Math.max(0, wallLengthMeters - openingEndMeters),
    leftAnchorT,
    rightAnchorT,
    leftAnchorPoint: pointOnWall(wall, leftAnchorT),
    rightAnchorPoint: pointOnWall(wall, rightAnchorT),
    leftAnchorLabel,
    rightAnchorLabel,
    leftClearanceMeters: Math.max(0, openingStartMeters - leftAnchorMeters),
    rightClearanceMeters: Math.max(0, rightAnchorMeters - openingEndMeters),
    openingStartPoint: pointOnWall(wall, startT),
    openingEndPoint: pointOnWall(wall, endT),
  };
}

/**
 * Преобразует желаемый отступ от начала стены (до левого края проёма, в метрах) в positionRatio.
 */
export function positionRatioFromLeftOffset(
  leftOffsetMeters: number,
  openingWidthMeters: number,
  wallLengthMeters: number,
): number {
  if (wallLengthMeters <= EPSILON) return 0.5;
  return (leftOffsetMeters + openingWidthMeters / 2) / wallLengthMeters;
}

/**
 * Преобразует желаемый отступ от конца стены (от правого края проёма, в метрах) в positionRatio.
 */
export function positionRatioFromRightOffset(
  rightOffsetMeters: number,
  openingWidthMeters: number,
  wallLengthMeters: number,
): number {
  if (wallLengthMeters <= EPSILON) return 0.5;
  return (wallLengthMeters - rightOffsetMeters - openingWidthMeters / 2) / wallLengthMeters;
}

/**
 * Привязывает положение проёма вдоль стены к шагу 0.05 м от ближайшего левого ориентира,
 * чтобы удобно выставлять точные отступы (например, 1.00 м, 1.25 м, 1.50 м от угла).
 */
export function snapOpeningRatioToStep(
  wall: Wall,
  rawT: number,
  widthMeters: number,
  allWalls: Wall[],
  openingsOnSameWall: Opening[],
  calibration: FloorCalibration | null,
  stepMeters = 0.05,
): number {
  if (!calibration || calibration.metersPerUnit <= 0 || stepMeters <= 0) {
    return rawT;
  }
  const offsets = computeOpeningWallOffsets(
    wall,
    rawT,
    widthMeters,
    allWalls,
    openingsOnSameWall,
    calibration,
  );
  if (!offsets || offsets.wallLengthMeters <= EPSILON) return rawT;

  const anchorM = offsets.leftAnchorT * offsets.wallLengthMeters;
  const rawLeftClearance = offsets.openingStartMeters - anchorM;
  const snappedClearance = Math.max(0, Math.round(rawLeftClearance / stepMeters) * stepMeters);
  const nextCenterM = anchorM + snappedClearance + widthMeters / 2;
  const halfW = widthMeters / 2;
  const clampedCenterM = Math.max(
    halfW + 0.02,
    Math.min(offsets.wallLengthMeters - halfW - 0.02, nextCenterM),
  );
  return clampedCenterM / offsets.wallLengthMeters;
}

/**
 * Вычисляет метрики отрезка линейки между двумя точками сцены.
 */
export function computeRulerMeasurement(
  id: string,
  start: Point2D,
  end: Point2D,
  calibration: FloorCalibration | null,
): RulerMeasurement {
  const dxScene = end.x - start.x;
  const dyScene = end.y - start.y;
  const distanceScene = distance2D(start, end);
  const angleDegrees = ((Math.atan2(dyScene, dxScene) * 180) / Math.PI + 360) % 360;

  return {
    id,
    start,
    end,
    distanceScene,
    dxScene: Math.abs(dxScene),
    dyScene: Math.abs(dyScene),
    distanceMeters: sceneToMeters(distanceScene, calibration),
    dxMeters: sceneToMeters(Math.abs(dxScene), calibration),
    dyMeters: sceneToMeters(Math.abs(dyScene), calibration),
    angleDegrees,
  };
}

/**
 * Привязка точки линейки: сначала к углам стен, затем к ближайшей проекции на ось стены.
 */
export function findRulerWallSnap(
  point: Point2D,
  walls: Wall[],
  endpointThresholdScene: number,
  wallThresholdScene: number,
): { snapped: Point2D; kind: 'endpoint' | 'wall' | 'none' } {
  let bestEndDist = endpointThresholdScene;
  let bestEnd: Point2D | null = null;
  for (const wall of walls) {
    for (const pt of [wall.start, wall.end]) {
      const d = distance2D(point, pt);
      if (d <= bestEndDist) {
        bestEndDist = d;
        bestEnd = pt;
      }
    }
  }
  if (bestEnd) {
    return { snapped: { x: bestEnd.x, y: bestEnd.y }, kind: 'endpoint' };
  }

  let bestWallDist = wallThresholdScene;
  let bestWallPt: Point2D | null = null;
  for (const wall of walls) {
    const proj = projectPointOnSegment(point, wall.start, wall.end);
    if (proj.distance <= bestWallDist) {
      bestWallDist = proj.distance;
      bestWallPt = proj.closest;
    }
  }
  if (bestWallPt) {
    return { snapped: bestWallPt, kind: 'wall' };
  }

  return { snapped: point, kind: 'none' };
}
