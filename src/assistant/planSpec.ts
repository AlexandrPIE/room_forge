/**
 * Описание планировки, которое ИИ-ассистент возвращает вместо готовой геометрии.
 *
 * Модель описывает только смысл: прямоугольные помещения в метрах, двери между ними,
 * окна на наружных стенах и предметы каталога с правилом расстановки. Стены, проёмы
 * и координаты мебели строит детерминированный `planBuilder.ts` и проверяет
 * `src/geometry/validation.ts`, поэтому неточность модели не ломает геометрию проекта.
 *
 * Система координат описания: метры, X — на восток (вправо), Y — на юг (вниз),
 * «север» — верх плана. Размеры помещений — по осям стен.
 *
 * Модуль чистый: без React, DOM и Node API (используется и в браузере, и на сервере).
 */

import { CATALOG_BY_KIND } from '../model/catalog';
import type { FurnitureKind } from '../model/types';

export type PlanSide = 'north' | 'south' | 'east' | 'west';

export const PLAN_SIDES: readonly PlanSide[] = ['north', 'east', 'south', 'west'];

export const PLAN_SIDE_RU: Record<PlanSide, string> = {
  north: 'северной',
  east: 'восточной',
  south: 'южной',
  west: 'западной',
};

export type ItemPlacement = 'wall' | 'center' | 'corner' | 'grid';

export interface PlanRoomSpec {
  /** Короткий идентификатор помещения, на него ссылаются двери, окна и предметы */
  id: string;
  /** Название помещения по-русски */
  name: string;
  /** Левый верхний (северо-западный) угол по осям стен, м */
  x: number;
  y: number;
  /** Размер по оси X (запад–восток), м */
  width: number;
  /** Размер по оси Y (север–юг), м */
  depth: number;
}

export interface PlanDoorSpec {
  /** Внутренняя дверь между двумя смежными помещениями */
  between?: [string, string];
  /** Наружная дверь (вход): помещение и сторона наружной стены */
  room?: string;
  side?: PlanSide;
  /** Ширина полотна, м (по умолчанию 0.9) */
  widthMeters?: number;
}

export interface PlanWindowSpec {
  room: string;
  /** Сторона наружной стены; без неё выбирается самая длинная наружная сторона */
  side?: PlanSide;
  /** Количество окон на этой стороне (по умолчанию 1) */
  count: number;
  /** Ширина одного окна, м (по умолчанию 1.2) */
  widthMeters?: number;
}

export interface PlanItemSpec {
  kind: FurnitureKind;
  room: string;
  /** Количество одинаковых предметов (по умолчанию 1) */
  count: number;
  /**
   * Правило расстановки:
   * - `wall` — спинкой к стене `side` (без стороны — к любой свободной стене);
   * - `center` — в центре помещения;
   * - `corner` — в углу;
   * - `grid` — рядами (рабочие места, стеллажи).
   */
  placement: ItemPlacement;
  side?: PlanSide;
  /** Поставить стулья к столам (`desk` — один стул, `table` — по обеим длинным сторонам) */
  withChairs?: boolean;
}

export interface PlanSpec {
  /** Название проекта */
  name: string;
  /** Высота стен, м (по умолчанию 3.0) */
  wallHeightMeters?: number;
  rooms: PlanRoomSpec[];
  doors: PlanDoorSpec[];
  windows: PlanWindowSpec[];
  items: PlanItemSpec[];
  /** Короткий комментарий модели для пользователя (что учтено, чего нет в каталоге) */
  comment?: string;
}

/** Ограничения описания: защищают построитель и сервер от огромных ответов */
export const PLAN_SPEC_LIMITS = {
  maxRooms: 40,
  maxDoors: 80,
  maxWindows: 80,
  maxItemEntries: 120,
  maxItemCount: 50,
  maxTotalItems: 300,
  minRoomSizeMeters: 0.8,
  maxRoomSizeMeters: 80,
  maxExtentMeters: 150,
  maxWindowCount: 12,
  minWallHeightMeters: 2.0,
  maxWallHeightMeters: 12.0,
  /** Сетка, к которой привязываются координаты и размеры помещений, м */
  gridMeters: 0.05,
  maxNameLength: 80,
  maxCommentLength: 600,
} as const;

export type ParsePlanSpecResult =
  | { ok: true; spec: PlanSpec; warnings: string[] }
  | { ok: false; errors: string[]; warnings: string[] };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function toNumber(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v.trim().replace(',', '.'));
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function toText(v: unknown, maxLen: number): string | null {
  if (typeof v !== 'string') return null;
  // Управляющие символы убираем: строка попадает в интерфейс и в имя файла
  const clean = v.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) return null;
  return clean.slice(0, maxLen);
}

function toSide(v: unknown): PlanSide | undefined {
  if (typeof v !== 'string') return undefined;
  const s = v.trim().toLowerCase();
  const aliases: Record<string, PlanSide> = {
    north: 'north', n: 'north', top: 'north', 'север': 'north',
    south: 'south', s: 'south', bottom: 'south', 'юг': 'south',
    east: 'east', e: 'east', right: 'east', 'восток': 'east',
    west: 'west', w: 'west', left: 'west', 'запад': 'west',
  };
  return aliases[s];
}

const snap = (v: number) => {
  const g = PLAN_SPEC_LIMITS.gridMeters;
  return Math.round(v / g) * g;
};

/** Округление к сетке без хвостов вида 2.3000000000000003 */
function snapClean(v: number): number {
  return Number(snap(v).toFixed(3));
}

function clampInt(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(v)));
}

/**
 * Строгий разбор описания планировки из JSON-ответа модели.
 * Ошибки (`errors`) делают описание непригодным, предупреждения (`warnings`) — пропущенные
 * элементы. Тексты на русском: их видит пользователь и (при исправлении) сама модель.
 */
export function parsePlanSpec(raw: unknown): ParsePlanSpecResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const L = PLAN_SPEC_LIMITS;

  if (!isRecord(raw)) {
    return { ok: false, errors: ['Ответ должен быть JSON-объектом с полями rooms, doors, windows, items.'], warnings };
  }

  const name = toText(raw.name, L.maxNameLength) ?? 'План от ассистента';
  const comment = toText(raw.comment, L.maxCommentLength) ?? undefined;

  let wallHeightMeters: number | undefined;
  if (raw.wallHeightMeters !== undefined && raw.wallHeightMeters !== null) {
    const h = toNumber(raw.wallHeightMeters);
    if (h === null || h < L.minWallHeightMeters || h > L.maxWallHeightMeters) {
      warnings.push(
        `Высота стен должна быть от ${L.minWallHeightMeters} до ${L.maxWallHeightMeters} м — взята 3.0 м.`,
      );
    } else {
      wallHeightMeters = Number(h.toFixed(2));
    }
  }

  // --- Помещения ---
  const rawRooms = Array.isArray(raw.rooms) ? raw.rooms : [];
  if (!Array.isArray(raw.rooms)) errors.push('Поле rooms должно быть массивом помещений.');
  if (rawRooms.length > L.maxRooms) {
    errors.push(`Слишком много помещений: ${rawRooms.length} (не больше ${L.maxRooms}).`);
  }
  const rooms: PlanRoomSpec[] = [];
  const roomIds = new Set<string>();
  rawRooms.slice(0, L.maxRooms).forEach((r, i) => {
    const label = `Помещение №${i + 1}`;
    if (!isRecord(r)) {
      errors.push(`${label}: ожидается объект.`);
      return;
    }
    const id = toText(r.id, 40) ?? `room-${i + 1}`;
    if (roomIds.has(id)) {
      errors.push(`${label}: идентификатор «${id}» повторяется.`);
      return;
    }
    const x = toNumber(r.x);
    const y = toNumber(r.y);
    const width = toNumber(r.width);
    const depth = toNumber(r.depth);
    if (x === null || y === null || width === null || depth === null) {
      errors.push(`${label} («${id}»): нужны числа x, y, width, depth в метрах.`);
      return;
    }
    if (
      width < L.minRoomSizeMeters ||
      depth < L.minRoomSizeMeters ||
      width > L.maxRoomSizeMeters ||
      depth > L.maxRoomSizeMeters
    ) {
      errors.push(
        `${label} («${id}»): размеры ${width}×${depth} м вне диапазона ${L.minRoomSizeMeters}–${L.maxRoomSizeMeters} м.`,
      );
      return;
    }
    roomIds.add(id);
    rooms.push({
      id,
      name: toText(r.name, 60) ?? `Помещение ${i + 1}`,
      x: snapClean(x),
      y: snapClean(y),
      width: snapClean(width),
      depth: snapClean(depth),
    });
  });

  if (rooms.length > 0) {
    // Сдвигаем план к началу координат: отрицательные координаты модели допустимы
    const minX = Math.min(...rooms.map((r) => r.x));
    const minY = Math.min(...rooms.map((r) => r.y));
    for (const r of rooms) {
      r.x = snapClean(r.x - minX);
      r.y = snapClean(r.y - minY);
    }
    const maxX = Math.max(...rooms.map((r) => r.x + r.width));
    const maxY = Math.max(...rooms.map((r) => r.y + r.depth));
    if (maxX > L.maxExtentMeters || maxY > L.maxExtentMeters) {
      errors.push(`План слишком большой: ${maxX.toFixed(1)}×${maxY.toFixed(1)} м (не больше ${L.maxExtentMeters} м).`);
    }
  }

  // --- Двери ---
  const rawDoors = Array.isArray(raw.doors) ? raw.doors : [];
  const doors: PlanDoorSpec[] = [];
  rawDoors.slice(0, L.maxDoors).forEach((d, i) => {
    const label = `Дверь №${i + 1}`;
    if (!isRecord(d)) {
      warnings.push(`${label}: пропущена — ожидается объект.`);
      return;
    }
    const width = toNumber(d.widthMeters);
    const widthMeters = width !== null && width >= 0.6 && width <= 3 ? Number(width.toFixed(2)) : undefined;
    if (Array.isArray(d.between)) {
      const a = toText(d.between[0], 40);
      const b = toText(d.between[1], 40);
      if (!a || !b || a === b || !roomIds.has(a) || !roomIds.has(b)) {
        warnings.push(`${label}: пропущена — в between нужны два разных существующих помещения.`);
        return;
      }
      doors.push({ between: [a, b], widthMeters });
      return;
    }
    const room = toText(d.room, 40);
    if (!room || !roomIds.has(room)) {
      warnings.push(`${label}: пропущена — неизвестное помещение «${room ?? ''}».`);
      return;
    }
    doors.push({ room, side: toSide(d.side), widthMeters });
  });

  // --- Окна ---
  const rawWindows = Array.isArray(raw.windows) ? raw.windows : [];
  const windows: PlanWindowSpec[] = [];
  rawWindows.slice(0, L.maxWindows).forEach((w, i) => {
    const label = `Окно №${i + 1}`;
    if (!isRecord(w)) {
      warnings.push(`${label}: пропущено — ожидается объект.`);
      return;
    }
    const room = toText(w.room, 40);
    if (!room || !roomIds.has(room)) {
      warnings.push(`${label}: пропущено — неизвестное помещение «${room ?? ''}».`);
      return;
    }
    const count = toNumber(w.count);
    const width = toNumber(w.widthMeters);
    windows.push({
      room,
      side: toSide(w.side),
      count: count === null ? 1 : clampInt(count, 1, L.maxWindowCount),
      widthMeters: width !== null && width >= 0.4 && width <= 4 ? Number(width.toFixed(2)) : undefined,
    });
  });

  // --- Предметы ---
  const rawItems = Array.isArray(raw.items) ? raw.items : [];
  const items: PlanItemSpec[] = [];
  let total = 0;
  rawItems.slice(0, L.maxItemEntries).forEach((it, i) => {
    const label = `Предмет №${i + 1}`;
    if (!isRecord(it)) {
      warnings.push(`${label}: пропущен — ожидается объект.`);
      return;
    }
    const kind = toText(it.kind, 40);
    if (!kind || !(kind in CATALOG_BY_KIND)) {
      warnings.push(`${label}: «${kind ?? '?'}» нет в каталоге RoomForge — пропущен.`);
      return;
    }
    const room = toText(it.room, 40);
    if (!room || !roomIds.has(room)) {
      warnings.push(`${label} (${CATALOG_BY_KIND[kind as FurnitureKind].nameRu}): неизвестное помещение «${room ?? ''}» — пропущен.`);
      return;
    }
    const countRaw = toNumber(it.count);
    let count = countRaw === null ? 1 : clampInt(countRaw, 1, L.maxItemCount);
    if (total + count > L.maxTotalItems) {
      count = L.maxTotalItems - total;
      warnings.push(`Слишком много предметов: расставлено не больше ${L.maxTotalItems}.`);
    }
    if (count <= 0) return;
    total += count;
    const placementRaw = typeof it.placement === 'string' ? it.placement.trim().toLowerCase() : '';
    const placement: ItemPlacement =
      placementRaw === 'wall' || placementRaw === 'center' || placementRaw === 'corner' || placementRaw === 'grid'
        ? placementRaw
        : count > 2
          ? 'grid'
          : 'wall';
    items.push({
      kind: kind as FurnitureKind,
      room,
      count,
      placement,
      side: toSide(it.side),
      withChairs: it.withChairs === true,
    });
  });

  if (rooms.length === 0 && errors.length === 0) {
    errors.push('В описании нет ни одного помещения.');
  }

  if (errors.length > 0) return { ok: false, errors, warnings };
  return {
    ok: true,
    spec: { name, wallHeightMeters, rooms, doors, windows, items, comment },
    warnings,
  };
}
