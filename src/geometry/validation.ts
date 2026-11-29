import type {
  FloorCalibration,
  FloorObject,
  Opening,
  ValidationResult,
  Wall,
} from '../model/types';
import { wallLengthMeters, wallLengthScene } from './math';

export const MIN_WALL_LENGTH_METERS = 0.1;
export const MIN_WALL_LENGTH_SCENE = 0.05;
export const MIN_WALL_THICKNESS_METERS = 0.03;
export const MAX_WALL_THICKNESS_METERS = 3.0;
export const MIN_WALL_HEIGHT_METERS = 0.5;
export const MAX_WALL_HEIGHT_METERS = 25.0;

export const MIN_OPENING_SIZE_METERS = 0.2;
export const OPENING_EDGE_MARGIN_METERS = 0.02;
export const OPENING_GAP_METERS = 0.02;

export const MIN_OBJECT_SIZE_METERS = 0.1;
export const MAX_OBJECT_SIZE_METERS = 50.0;

/**
 * Проверяет корректность параметров стены.
 */
export function validateWall(
  wall: Wall,
  calibration: FloorCalibration | null,
): ValidationResult {
  if (
    !Number.isFinite(wall.start.x) ||
    !Number.isFinite(wall.start.y) ||
    !Number.isFinite(wall.end.x) ||
    !Number.isFinite(wall.end.y)
  ) {
    return { valid: false, error: 'Координаты стены содержат некорректные числовые значения.' };
  }

  const lenScene = wallLengthScene(wall);
  if (lenScene < MIN_WALL_LENGTH_SCENE) {
    return { valid: false, error: 'Нельзя создать стену нулевой длины.' };
  }

  const lenMeters = wallLengthMeters(wall, calibration);
  if (lenMeters !== null && lenMeters < MIN_WALL_LENGTH_METERS) {
    return {
      valid: false,
      error: `Длина стены должна быть не меньше ${MIN_WALL_LENGTH_METERS} м.`,
    };
  }

  if (
    !Number.isFinite(wall.thicknessMeters) ||
    wall.thicknessMeters < MIN_WALL_THICKNESS_METERS ||
    wall.thicknessMeters > MAX_WALL_THICKNESS_METERS
  ) {
    return {
      valid: false,
      error: `Толщина стены должна быть от ${MIN_WALL_THICKNESS_METERS} до ${MAX_WALL_THICKNESS_METERS} м.`,
    };
  }

  if (
    !Number.isFinite(wall.heightMeters) ||
    wall.heightMeters < MIN_WALL_HEIGHT_METERS ||
    wall.heightMeters > MAX_WALL_HEIGHT_METERS
  ) {
    return {
      valid: false,
      error: `Высота стены должна быть от ${MIN_WALL_HEIGHT_METERS} до ${MAX_WALL_HEIGHT_METERS} м.`,
    };
  }

  return { valid: true };
}

/**
 * Вычисляет интервал проёма [startM, endM] в метрах вдоль стены.
 * Если проект не калиброван, используется условная длина (fallbackMetersPerUnit = 0.01).
 */
export function getOpeningSpanMeters(
  opening: Opening,
  wall: Wall,
  calibration: FloorCalibration | null,
): { startM: number; endM: number; wallLenM: number } {
  const mPerUnit = calibration?.metersPerUnit ?? 0.01;
  const wallLenM = wallLengthScene(wall) * mPerUnit;
  const centerM = opening.positionRatio * wallLenM;
  const halfW = opening.widthMeters / 2;
  return {
    startM: centerM - halfW,
    endM: centerM + halfW,
    wallLenM,
  };
}

/**
 * Проверяет корректность проёма (двери или окна) на заданной стене с учётом остальных проёмов этой стены.
 */
export function validateOpening(
  opening: Opening,
  wall: Wall | undefined,
  existingOpenings: Opening[],
  calibration: FloorCalibration | null,
): ValidationResult {
  if (!wall) {
    return { valid: false, error: 'Не найдена стена, к которой привязан проём.' };
  }

  if (!calibration) {
    return {
      valid: false,
      error: 'Сначала выполните калибровку масштаба, чтобы задавать проёмы в метрах.',
    };
  }

  if (!Number.isFinite(opening.positionRatio) || opening.positionRatio <= 0 || opening.positionRatio >= 1) {
    return {
      valid: false,
      error: 'Позиция проёма должна находиться строго в пределах длины стены.',
    };
  }

  if (!Number.isFinite(opening.widthMeters) || opening.widthMeters < MIN_OPENING_SIZE_METERS) {
    return {
      valid: false,
      error: `Ширина проёма должна быть не меньше ${MIN_OPENING_SIZE_METERS} м.`,
    };
  }

  if (!Number.isFinite(opening.heightMeters) || opening.heightMeters < MIN_OPENING_SIZE_METERS) {
    return {
      valid: false,
      error: `Высота проёма должна быть не меньше ${MIN_OPENING_SIZE_METERS} м.`,
    };
  }

  if (!Number.isFinite(opening.sillHeightMeters) || opening.sillHeightMeters < 0) {
    return {
      valid: false,
      error: 'Высота подоконника не может быть отрицательной.',
    };
  }

  if (opening.type === 'door' && opening.sillHeightMeters > 0.001) {
    return {
      valid: false,
      error: 'Нижний край двери должен располагаться на уровне пола (0 м).',
    };
  }

  if (opening.sillHeightMeters + opening.heightMeters > wall.heightMeters + 1e-6) {
    return {
      valid: false,
      error: `Проём превышает высоту стены (${wall.heightMeters.toFixed(2)} м). Уменьшите высоту проёма или подоконника.`,
    };
  }

  const span = getOpeningSpanMeters(opening, wall, calibration);

  if (span.wallLenM < opening.widthMeters + OPENING_EDGE_MARGIN_METERS * 2) {
    return {
      valid: false,
      error: `Стена слишком короткая (${span.wallLenM.toFixed(2)} м) для проёма шириной ${opening.widthMeters.toFixed(2)} м.`,
    };
  }

  if (
    span.startM < OPENING_EDGE_MARGIN_METERS - 1e-6 ||
    span.endM > span.wallLenM - OPENING_EDGE_MARGIN_METERS + 1e-6
  ) {
    return {
      valid: false,
      error: 'Проём выходит за пределы стены. Сдвиньте его к центру или уменьшите ширину.',
    };
  }

  // Проверка пересечения с другими проёмами на той же стене
  const siblingOpenings = existingOpenings.filter(
    (other) => other.wallId === wall.id && other.id !== opening.id,
  );
  for (const other of siblingOpenings) {
    const otherSpan = getOpeningSpanMeters(other, wall, calibration);
    const overlaps =
      span.startM < otherSpan.endM + OPENING_GAP_METERS - 1e-6 &&
      span.endM > otherSpan.startM - OPENING_GAP_METERS + 1e-6;
    if (overlaps) {
      return {
        valid: false,
        error: 'Проём пересекается с другим проёмом на этой стене. Выберите свободный участок.',
      };
    }
  }

  return { valid: true };
}

/**
 * Проверяет, допустимо ли изменение стены с учётом всех уже размещённых на ней проёмов.
 */
export function validateWallUpdateWithOpenings(
  updatedWall: Wall,
  allOpenings: Opening[],
  calibration: FloorCalibration | null,
): ValidationResult {
  const baseCheck = validateWall(updatedWall, calibration);
  if (!baseCheck.valid) return baseCheck;

  const attached = allOpenings.filter((o) => o.wallId === updatedWall.id);
  if (attached.length === 0) {
    return { valid: true };
  }

  if (!calibration) {
    return { valid: true };
  }

  for (const op of attached) {
    const res = validateOpening(op, updatedWall, attached, calibration);
    if (!res.valid) {
      return {
        valid: false,
        error: `Невозможно изменить стену: привязанный проём станет некорректным (${res.error})`,
      };
    }
  }

  return { valid: true };
}

/**
 * Проверяет, останутся ли все существующие проёмы корректными после повторной калибровки.
 */
export function validateRecalibrationOpenings(
  walls: Wall[],
  openings: Opening[],
  newCalibration: FloorCalibration,
): ValidationResult {
  const wallMap = new Map(walls.map((w) => [w.id, w]));
  for (const op of openings) {
    const wall = wallMap.get(op.wallId);
    const res = validateOpening(op, wall, openings, newCalibration);
    if (!res.valid) {
      return {
        valid: false,
        error: `При новом масштабе существующий проём не помещается в стену: ${res.error}`,
      };
    }
  }
  return { valid: true };
}

/**
 * Проверяет корректность параметров мебели / оборудования.
 */
export function validateFloorObject(obj: FloorObject): ValidationResult {
  if (!Number.isFinite(obj.position.x) || !Number.isFinite(obj.position.y)) {
    return { valid: false, error: 'Координаты объекта содержат некорректные значения.' };
  }
  if (!Number.isFinite(obj.rotationRadians)) {
    return { valid: false, error: 'Угол поворота объекта некорректен.' };
  }
  for (const [label, val] of [
    ['Ширина', obj.widthMeters],
    ['Глубина', obj.depthMeters],
    ['Высота', obj.heightMeters],
  ] as const) {
    if (!Number.isFinite(val) || val < MIN_OBJECT_SIZE_METERS || val > MAX_OBJECT_SIZE_METERS) {
      return {
        valid: false,
        error: `${label} объекта должна быть от ${MIN_OBJECT_SIZE_METERS} до ${MAX_OBJECT_SIZE_METERS} м.`,
      };
    }
  }
  return { valid: true };
}
