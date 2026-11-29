import { CATALOG_BY_KIND } from '../model/catalog';
import { MAX_PROJECT_FILE_SIZE_BYTES } from '../model/defaults';
import type {
  FloorBackground,
  FloorCalibration,
  FloorObject,
  FurnitureKind,
  Opening,
  Point2D,
  RoomForgeProject,
  Wall,
} from '../model/types';
import {
  validateFloorObject,
  validateOpening,
  validateWall,
} from '../geometry/validation';

export type ParseProjectResult =
  | { ok: true; project: RoomForgeProject }
  | { ok: false; error: string };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function isFiniteNumber(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

function parsePoint(raw: unknown): Point2D | null {
  if (!isRecord(raw) || !isFiniteNumber(raw.x) || !isFiniteNumber(raw.y)) {
    return null;
  }
  if (Math.abs(raw.x) > 1e6 || Math.abs(raw.y) > 1e6) {
    return null;
  }
  return { x: raw.x, y: raw.y };
}

function parseBackground(raw: unknown): { ok: true; value: FloorBackground | null } | { ok: false; error: string } {
  if (raw === null || raw === undefined) {
    return { ok: true, value: null };
  }
  if (!isRecord(raw)) {
    return { ok: false, error: 'Некорректная структура данных подложки (background).' };
  }
  if (typeof raw.imageDataUrl !== 'string' || !/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=\s]+$/i.test(raw.imageDataUrl)) {
    return { ok: false, error: 'Подложка проекта повреждена или имеет неподдерживаемый формат изображения.' };
  }
  if (!isFiniteNumber(raw.sourcePage) || raw.sourcePage < 1 || !Number.isInteger(raw.sourcePage)) {
    return { ok: false, error: 'Некорректный номер страницы подложки (sourcePage).' };
  }
  if (!isFiniteNumber(raw.widthPx) || raw.widthPx < 16 || raw.widthPx > 16384) {
    return { ok: false, error: 'Недопустимая ширина подложки (widthPx).' };
  }
  if (!isFiniteNumber(raw.heightPx) || raw.heightPx < 16 || raw.heightPx > 16384) {
    return { ok: false, error: 'Недопустимая высота подложки (heightPx).' };
  }
  return {
    ok: true,
    value: {
      imageDataUrl: raw.imageDataUrl,
      sourcePage: raw.sourcePage,
      widthPx: raw.widthPx,
      heightPx: raw.heightPx,
    },
  };
}

function parseCalibration(raw: unknown): { ok: true; value: FloorCalibration | null } | { ok: false; error: string } {
  if (raw === null || raw === undefined) {
    return { ok: true, value: null };
  }
  if (!isRecord(raw)) {
    return { ok: false, error: 'Некорректная структура калибровки (calibration).' };
  }
  if (!isFiniteNumber(raw.metersPerUnit) || raw.metersPerUnit <= 0 || raw.metersPerUnit > 1000) {
    return { ok: false, error: 'Некорректный коэффициент масштаба (metersPerUnit).' };
  }
  const cal: FloorCalibration = { metersPerUnit: raw.metersPerUnit };
  if (Array.isArray(raw.referencePoints) && raw.referencePoints.length === 2) {
    const pA = parsePoint(raw.referencePoints[0]);
    const pB = parsePoint(raw.referencePoints[1]);
    if (pA && pB) {
      cal.referencePoints = [pA, pB];
    }
  }
  if (isFiniteNumber(raw.referenceDistanceMeters) && raw.referenceDistanceMeters > 0) {
    cal.referenceDistanceMeters = raw.referenceDistanceMeters;
  }
  return { ok: true, value: cal };
}

/**
 * Сериализует проект RoomForge в форматированный JSON.
 */
export function serializeProject(project: RoomForgeProject): string {
  return JSON.stringify(project, null, 2);
}

/**
 * Выполняет строгую проверку структуры, версии и числовых границ файла `.roomforge.json`.
 */
export function validateAndParseProject(jsonText: string, byteSize?: number): ParseProjectResult {
  const actualBytes = byteSize ?? new TextEncoder().encode(jsonText).length;
  if (actualBytes > MAX_PROJECT_FILE_SIZE_BYTES) {
    return {
      ok: false,
      error: `Размер файла превышает допустимый предел (${Math.round(MAX_PROJECT_FILE_SIZE_BYTES / (1024 * 1024))} МБ).`,
    };
  }

  let raw: unknown;
  try {
    raw = JSON.parse(jsonText);
  } catch {
    return {
      ok: false,
      error: 'Файл не является корректным JSON. Убедитесь, что выбран файл формата .roomforge.json.',
    };
  }

  if (!isRecord(raw)) {
    return { ok: false, error: 'Корневой элемент файла проекта должен быть JSON-объектом.' };
  }

  if (raw.format !== 'roomforge') {
    return {
      ok: false,
      error: 'Неподдерживаемый файл: отсутствует маркер формата "roomforge".',
    };
  }

  if (raw.version !== 1) {
    return {
      ok: false,
      error: `Версия формата файла (${String(raw.version)}) не поддерживается данной версией RoomForge (ожидается версия 1).`,
    };
  }

  if (typeof raw.name !== 'string' || raw.name.trim().length === 0 || raw.name.length > 200) {
    return { ok: false, error: 'Некорректное название проекта в файле.' };
  }

  if (!isRecord(raw.floor)) {
    return { ok: false, error: 'Отсутствует секция данных этажа (floor).' };
  }

  const bgRes = parseBackground(raw.floor.background);
  if (!bgRes.ok) return { ok: false, error: bgRes.error };

  const calRes = parseCalibration(raw.floor.calibration);
  if (!calRes.ok) return { ok: false, error: calRes.error };

  if (!Array.isArray(raw.floor.walls) || !Array.isArray(raw.floor.openings) || !Array.isArray(raw.floor.objects)) {
    return {
      ok: false,
      error: 'Повреждена структура этажа: поля walls, openings и objects должны быть массивами.',
    };
  }

  if (raw.floor.walls.length > 2000 || raw.floor.openings.length > 2000 || raw.floor.objects.length > 2000) {
    return {
      ok: false,
      error: 'Превышено максимально допустимое количество элементов в одном проекте (2000).',
    };
  }

  // Валидация стен
  const walls: Wall[] = [];
  const wallIds = new Set<string>();
  for (let i = 0; i < raw.floor.walls.length; i++) {
    const w = raw.floor.walls[i];
    if (!isRecord(w) || typeof w.id !== 'string' || !w.id.trim()) {
      return { ok: false, error: `Стена #${i + 1} имеет некорректный идентификатор.` };
    }
    if (wallIds.has(w.id)) {
      return { ok: false, error: `Обнаружен дублирующийся идентификатор стены "${w.id}".` };
    }
    const start = parsePoint(w.start);
    const end = parsePoint(w.end);
    if (!start || !end) {
      return { ok: false, error: `Стена "${w.id}" содержит некорректные координаты.` };
    }
    if (!isFiniteNumber(w.thicknessMeters) || !isFiniteNumber(w.heightMeters)) {
      return { ok: false, error: `Стена "${w.id}" содержит некорректную толщину или высоту.` };
    }
    const wall: Wall = {
      id: w.id,
      start,
      end,
      thicknessMeters: w.thicknessMeters,
      heightMeters: w.heightMeters,
    };
    const check = validateWall(wall, calRes.value);
    if (!check.valid) {
      return { ok: false, error: `Ошибка в стене "${w.id}": ${check.error}` };
    }
    wallIds.add(w.id);
    walls.push(wall);
  }

  const wallMap = new Map(walls.map((w) => [w.id, w]));

  // Валидация проёмов
  const openings: Opening[] = [];
  const openingIds = new Set<string>();
  for (let i = 0; i < raw.floor.openings.length; i++) {
    const o = raw.floor.openings[i];
    if (!isRecord(o) || typeof o.id !== 'string' || !o.id.trim()) {
      return { ok: false, error: `Проём #${i + 1} имеет некорректный идентификатор.` };
    }
    if (openingIds.has(o.id)) {
      return { ok: false, error: `Обнаружен дублирующийся идентификатор проёма "${o.id}".` };
    }
    if (typeof o.wallId !== 'string' || !wallMap.has(o.wallId)) {
      return { ok: false, error: `Проём "${o.id}" ссылается на несуществующую стену.` };
    }
    if (o.type !== 'door' && o.type !== 'window') {
      return { ok: false, error: `Проём "${o.id}" имеет неизвестный тип "${String(o.type)}".` };
    }
    if (
      !isFiniteNumber(o.positionRatio) ||
      !isFiniteNumber(o.widthMeters) ||
      !isFiniteNumber(o.heightMeters) ||
      !isFiniteNumber(o.sillHeightMeters)
    ) {
      return { ok: false, error: `Проём "${o.id}" содержит некорректные числовые параметры.` };
    }
    const opening: Opening = {
      id: o.id,
      wallId: o.wallId,
      type: o.type,
      positionRatio: o.positionRatio,
      widthMeters: o.widthMeters,
      heightMeters: o.heightMeters,
      sillHeightMeters: o.sillHeightMeters,
    };
    const check = validateOpening(opening, wallMap.get(o.wallId), openings, calRes.value);
    if (!check.valid) {
      return { ok: false, error: `Ошибка в проёме "${o.id}": ${check.error}` };
    }
    openingIds.add(o.id);
    openings.push(opening);
  }

  // Валидация объектов мебели
  const objects: FloorObject[] = [];
  const objectIds = new Set<string>();
  const validKinds = new Set(Object.keys(CATALOG_BY_KIND));
  for (let i = 0; i < raw.floor.objects.length; i++) {
    const obj = raw.floor.objects[i];
    if (!isRecord(obj) || typeof obj.id !== 'string' || !obj.id.trim()) {
      return { ok: false, error: `Объект #${i + 1} имеет некорректный идентификатор.` };
    }
    if (objectIds.has(obj.id)) {
      return { ok: false, error: `Обнаружен дублирующийся идентификатор объекта "${obj.id}".` };
    }
    if (typeof obj.kind !== 'string' || !validKinds.has(obj.kind)) {
      return { ok: false, error: `Объект "${obj.id}" имеет неподдерживаемый тип "${String(obj.kind)}".` };
    }
    const pos = parsePoint(obj.position);
    if (!pos) {
      return { ok: false, error: `Объект "${obj.id}" содержит некорректные координаты.` };
    }
    if (
      !isFiniteNumber(obj.rotationRadians) ||
      !isFiniteNumber(obj.widthMeters) ||
      !isFiniteNumber(obj.depthMeters) ||
      !isFiniteNumber(obj.heightMeters)
    ) {
      return { ok: false, error: `Объект "${obj.id}" содержит некорректные размеры или поворот.` };
    }
    const parsedObj: FloorObject = {
      id: obj.id,
      kind: obj.kind as FurnitureKind,
      position: pos,
      rotationRadians: obj.rotationRadians,
      widthMeters: obj.widthMeters,
      depthMeters: obj.depthMeters,
      heightMeters: obj.heightMeters,
    };
    const check = validateFloorObject(parsedObj);
    if (!check.valid) {
      return { ok: false, error: `Ошибка в объекте "${obj.id}": ${check.error}` };
    }
    objectIds.add(obj.id);
    objects.push(parsedObj);
  }

  return {
    ok: true,
    project: {
      format: 'roomforge',
      version: 1,
      name: raw.name.trim(),
      floor: {
        background: bgRes.value,
        calibration: calRes.value,
        walls,
        openings,
        objects,
      },
    },
  };
}

/**
 * Создаёт безопасное имя файла на основе названия проекта.
 */
export function sanitizeProjectFilename(projectName: string, extension: string): string {
  const cleaned = projectName
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]+/g, '')
    .replace(/\s+/g, '_')
    .slice(0, 64);
  const base = cleaned || 'roomforge_project';
  return `${base}${extension}`;
}

export function triggerFileDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
