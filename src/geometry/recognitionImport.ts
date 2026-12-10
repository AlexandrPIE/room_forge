import {
  DEFAULT_DOOR_HEIGHT_METERS,
  DEFAULT_DOOR_SILL_METERS,
  DEFAULT_WALL_HEIGHT_METERS,
  DEFAULT_WALL_THICKNESS_METERS,
  DEFAULT_WINDOW_HEIGHT_METERS,
  DEFAULT_WINDOW_SILL_METERS,
} from '../model/defaults';
import type {
  DetectedOpening,
  DetectedWallSegment,
  FloorCalibration,
  Opening,
  OpeningEvidence,
  Wall,
} from '../model/types';
import { validateOpening, validateWall } from './validation';

/** Допустимый диапазон толщины стены, оценённой по растру (м) */
export const RECOGNIZED_WALL_THICKNESS_RANGE_METERS: [number, number] = [0.05, 1.0];
/** Минимальная ширина распознанного проёма (м): более узкие разрывы — артефакты */
export const MIN_RECOGNIZED_OPENING_WIDTH_METERS = 0.3;

export interface RecognizedFloorAdditions {
  walls: Wall[];
  openings: Opening[];
  /** Сегменты, не прошедшие `validateWall` */
  wallsSkipped: number;
  /** Проёмы, не прошедшие `validateOpening` (или не переносимые без калибровки) */
  openingsSkipped: number;
  /** Сколько проёмов найдено по каждому признаку (среди перенесённых) */
  evidenceCounts: Record<OpeningEvidence, number>;
  /** Сколько дверных разрывов сохранено как разрыв стены (план без калибровки) */
  doorGapsKept: number;
}

interface SegmentEnds {
  start: { x: number; y: number };
  end: { x: number; y: number };
}

/**
 * Доля положения проёма на стене после того, как пользователь сдвинул концы предложенной стены.
 * Проём привязан к месту на подложке: его центр на исходной оси проецируется на новую ось,
 * поэтому удлинение или укорочение стены не смещает дверь относительно чертежа.
 */
export function reanchorPositionRatio(original: SegmentEnds, edited: SegmentEnds, positionRatio: number): number {
  const cx = original.start.x + (original.end.x - original.start.x) * positionRatio;
  const cy = original.start.y + (original.end.y - original.start.y) * positionRatio;
  const dx = edited.end.x - edited.start.x;
  const dy = edited.end.y - edited.start.y;
  const len2 = dx * dx + dy * dy;
  if (len2 <= 1e-12) return positionRatio;
  return ((cx - edited.start.x) * dx + (cy - edited.start.y) * dy) / len2;
}

/**
 * Проёмы, пересчитанные на отредактированные стены предложения: только для оставленных стен,
 * с долей по месту на подложке; проёмы, оказавшиеся вне укороченной стены, отбрасываются.
 */
export function reanchorDetectedOpenings(
  openings: DetectedOpening[],
  originalSegments: DetectedWallSegment[],
  editedSegments: DetectedWallSegment[],
): DetectedOpening[] {
  const originalById = new Map(originalSegments.map((s) => [s.id, s]));
  const editedById = new Map(editedSegments.map((s) => [s.id, s]));
  const result: DetectedOpening[] = [];
  for (const opening of openings) {
    const edited = editedById.get(opening.segmentId);
    if (!edited) continue;
    const original = originalById.get(opening.segmentId) ?? edited;
    const ratio = reanchorPositionRatio(original, edited, opening.positionRatio);
    if (!(ratio > 0 && ratio < 1)) continue;
    result.push({ ...opening, positionRatio: Math.round(ratio * 10000) / 10000 });
  }
  return result;
}

/**
 * Толщина стены в метрах по оценке в пикселях подложки; без калибровки — значение по умолчанию.
 */
export function recognizedWallThicknessMeters(
  estimatedThicknessPx: number,
  calibration: FloorCalibration | null,
): number {
  if (!calibration || !Number.isFinite(estimatedThicknessPx) || estimatedThicknessPx <= 0) {
    return DEFAULT_WALL_THICKNESS_METERS;
  }
  const [min, max] = RECOGNIZED_WALL_THICKNESS_RANGE_METERS;
  const meters = Math.round(estimatedThicknessPx * calibration.metersPerUnit * 100) / 100;
  return Math.min(max, Math.max(min, meters));
}

function lerp(a: { x: number; y: number }, b: { x: number; y: number }, t: number) {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
}

/**
 * Превращает подтверждённое пользователем предложение распознавания в стены и проёмы модели.
 * Чистая функция: каждая стена проверяется `validateWall`, каждый проём — `validateOpening`.
 *
 * - Толщина стены берётся из растра, если план откалиброван.
 * - Проёмы переносятся только при известном масштабе (ширина проёма хранится в метрах).
 * - Без калибровки дверной проём сохраняется как разрыв стены (стена делится на части),
 *   чтобы проход не «замуровывался»; окна пропускаются, стена остаётся сплошной.
 */
export function buildRecognizedFloorAdditions(
  segments: DetectedWallSegment[],
  detectedOpenings: DetectedOpening[],
  calibration: FloorCalibration | null,
  createId: (prefix: 'wall' | 'door' | 'window') => string,
): RecognizedFloorAdditions {
  const result: RecognizedFloorAdditions = {
    walls: [],
    openings: [],
    wallsSkipped: 0,
    openingsSkipped: 0,
    evidenceCounts: { 'door-arc': 0, 'window-lines': 0, gap: 0 },
    doorGapsKept: 0,
  };

  const bySegment = new Map<string, DetectedOpening[]>();
  for (const opening of detectedOpenings) {
    const list = bySegment.get(opening.segmentId) ?? [];
    list.push(opening);
    bySegment.set(opening.segmentId, list);
  }

  const makeWall = (seg: DetectedWallSegment, start = seg.start, end = seg.end): Wall => ({
    id: createId('wall'),
    start: { x: start.x, y: start.y },
    end: { x: end.x, y: end.y },
    thicknessMeters: recognizedWallThicknessMeters(seg.estimatedThicknessPx, calibration),
    heightMeters: DEFAULT_WALL_HEIGHT_METERS,
  });

  for (const seg of segments) {
    const segOpenings = [...(bySegment.get(seg.id) ?? [])].sort(
      (a, b) => a.positionRatio - b.positionRatio,
    );
    const length = Math.hypot(seg.end.x - seg.start.x, seg.end.y - seg.start.y);

    if (!calibration) {
      // Без масштаба: дверные разрывы сохраняем геометрически, окна не переносим
      const doors = segOpenings.filter((o) => o.type === 'door' && length > 0);
      result.openingsSkipped += segOpenings.length - doors.length;
      let from = 0;
      const pieces: Array<[number, number]> = [];
      for (const door of doors) {
        const half = door.widthPx / 2 / length;
        const gapStart = door.positionRatio - half;
        const gapEnd = door.positionRatio + half;
        if (gapStart <= from || gapEnd >= 1) {
          result.openingsSkipped++;
          continue;
        }
        pieces.push([from, gapStart]);
        from = gapEnd;
        result.doorGapsKept++;
      }
      pieces.push([from, 1]);
      for (const [a, b] of pieces) {
        const wall = makeWall(seg, lerp(seg.start, seg.end, a), lerp(seg.start, seg.end, b));
        if (validateWall(wall, calibration).valid) result.walls.push(wall);
        else result.wallsSkipped++;
      }
      continue;
    }

    const wall = makeWall(seg);
    if (!validateWall(wall, calibration).valid) {
      result.wallsSkipped++;
      result.openingsSkipped += segOpenings.length;
      continue;
    }
    result.walls.push(wall);

    const accepted: Opening[] = [];
    for (const detected of segOpenings) {
      const widthMeters = Math.round(detected.widthPx * calibration.metersPerUnit * 100) / 100;
      // Разрыв уже минимальной ширины — артефакт растра, а не проём: не расширяем, а пропускаем
      if (widthMeters < MIN_RECOGNIZED_OPENING_WIDTH_METERS) {
        result.openingsSkipped++;
        continue;
      }
      const isDoor = detected.type === 'door';
      const opening: Opening = {
        id: createId(detected.type),
        wallId: wall.id,
        type: detected.type,
        positionRatio: detected.positionRatio,
        widthMeters,
        heightMeters: isDoor ? DEFAULT_DOOR_HEIGHT_METERS : DEFAULT_WINDOW_HEIGHT_METERS,
        sillHeightMeters: isDoor ? DEFAULT_DOOR_SILL_METERS : DEFAULT_WINDOW_SILL_METERS,
      };
      if (validateOpening(opening, wall, accepted, calibration).valid) {
        accepted.push(opening);
        result.evidenceCounts[detected.evidence]++;
      } else {
        result.openingsSkipped++;
      }
    }
    result.openings.push(...accepted);
  }

  return result;
}
