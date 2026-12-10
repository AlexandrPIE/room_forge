/**
 * Детерминированный построитель 2D-чертежа по описанию планировки (`PlanSpec`).
 *
 * 1. Помещения-прямоугольники переводятся в целочисленную сетку 0.05 м, проверяются
 *    на перекрытия.
 * 2. Рёбра помещений на одной линии разбиваются на элементарные участки; участок с
 *    помещением по одну сторону — наружная стена, по обе — внутренняя. Соседние участки
 *    одного типа сливаются в одну стену (Т-примыкания поддерживает `rooms.ts`).
 * 3. Двери ставятся по центру общего участка смежных помещений (или наружной стороны),
 *    окна — равномерно по наружной стороне. Каждый проём проверяется `validateOpening`.
 * 4. Предметы каталога расставляются по правилу (`wall` / `center` / `corner` / `grid`)
 *    без пересечений друг с другом и с зоной открывания дверей; каждый проверяется
 *    `validateFloorObject`. Не поместившееся попадает в отчёт, а не «впихивается».
 *
 * Результат — `FloorData` в метрах (`metersPerUnit = 1`, без подложки). Модуль чистый.
 */

import { getCatalogItem } from '../model/catalog';
import {
  createEntityId,
  DEFAULT_DOOR_HEIGHT_METERS,
  DEFAULT_DOOR_SILL_METERS,
  DEFAULT_DOOR_WIDTH_METERS,
  DEFAULT_WALL_HEIGHT_METERS,
  DEFAULT_WINDOW_HEIGHT_METERS,
  DEFAULT_WINDOW_SILL_METERS,
  DEFAULT_WINDOW_WIDTH_METERS,
} from '../model/defaults';
import {
  validateFloorObject,
  validateOpening,
  validateWall,
} from '../geometry/validation';
import type {
  FloorCalibration,
  FloorData,
  FloorObject,
  FurnitureKind,
  Opening,
  OpeningType,
  Wall,
} from '../model/types';
import {
  PLAN_SIDE_RU,
  PLAN_SIDES,
  PLAN_SPEC_LIMITS,
  type PlanItemSpec,
  type PlanRoomSpec,
  type PlanSide,
  type PlanSpec,
} from './planSpec';

export const EXTERIOR_WALL_THICKNESS_METERS = 0.25;
export const INTERIOR_WALL_THICKNESS_METERS = 0.12;
/** Отступ мебели от оси стены: половина наружной стены и небольшой зазор */
const WALL_CLEARANCE_METERS = EXTERIOR_WALL_THICKNESS_METERS / 2 + 0.03;
/** Зазор между соседними предметами */
const ITEM_GAP_METERS = 0.05;
/** Глубина зоны открывания двери по обе стороны стены */
const DOOR_SWING_DEPTH_METERS = 1.0;
/** Минимальный отступ проёма от угла помещения */
const OPENING_CORNER_MARGIN_METERS = 0.15;
const MIN_DOOR_WIDTH_METERS = 0.7;

const GRID = PLAN_SPEC_LIMITS.gridMeters;
const toUnits = (m: number) => Math.round(m / GRID);
const toMeters = (u: number) => Number((u * GRID).toFixed(3));

const CALIBRATION: FloorCalibration = { metersPerUnit: 1 };

export interface BuiltRoomSummary {
  id: string;
  name: string;
  areaM2: number;
  /** Прямоугольник помещения по осям стен, м */
  x: number;
  y: number;
  width: number;
  depth: number;
}

export interface PlanBuildResult {
  floor: FloorData;
  name: string;
  rooms: BuiltRoomSummary[];
  /** Блокирующие ошибки: план нельзя применять */
  errors: string[];
  /** Пропущенные элементы (проём не поместился, предмет не влез) */
  skipped: string[];
  /** Ошибки и пропуски, которые имеет смысл вернуть модели на исправление */
  repairHints: string[];
  counts: { walls: number; doors: number; windows: number; objects: number };
}

export interface PlanBuildOptions {
  /** Генератор идентификаторов (для детерминированных тестов) */
  idFactory?: (prefix: 'wall' | 'door' | 'window' | 'object') => string;
}

interface IntRoom {
  spec: PlanRoomSpec;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

/** Ориентация линии стены: горизонтальная (y = const) или вертикальная (x = const) */
type Axis = 'h' | 'v';

interface WallRun {
  wall: Wall;
  axis: Axis;
  /** Координата линии в единицах сетки */
  line: number;
  /** Интервал вдоль линии в единицах сетки */
  a: number;
  b: number;
  exterior: boolean;
}

interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

function boxesOverlap(p: Box, q: Box, eps = 1e-6): boolean {
  return p.x0 < q.x1 - eps && q.x0 < p.x1 - eps && p.y0 < q.y1 - eps && q.y0 < p.y1 - eps;
}

function boxInside(inner: Box, outer: Box, eps = 1e-6): boolean {
  return (
    inner.x0 >= outer.x0 - eps &&
    inner.y0 >= outer.y0 - eps &&
    inner.x1 <= outer.x1 + eps &&
    inner.y1 <= outer.y1 + eps
  );
}

/** Сторона помещения → линия и интервал в единицах сетки */
function roomEdge(r: IntRoom, side: PlanSide): { axis: Axis; line: number; a: number; b: number } {
  switch (side) {
    case 'north':
      return { axis: 'h', line: r.y0, a: r.x0, b: r.x1 };
    case 'south':
      return { axis: 'h', line: r.y1, a: r.x0, b: r.x1 };
    case 'west':
      return { axis: 'v', line: r.x0, a: r.y0, b: r.y1 };
    case 'east':
      return { axis: 'v', line: r.x1, a: r.y0, b: r.y1 };
  }
}

/** Поворот предмета так, чтобы его задняя сторона (−Y модели) была у стены `side` */
const BACK_TO_SIDE_ROTATION: Record<PlanSide, number> = {
  north: 0,
  east: Math.PI / 2,
  south: Math.PI,
  west: -Math.PI / 2,
};

function footprint(w: number, d: number, rotation: number): { fw: number; fd: number } {
  const quarter = Math.abs(Math.round((rotation / (Math.PI / 2)))) % 2 === 1;
  return quarter ? { fw: d, fd: w } : { fw: w, fd: d };
}

/** Направление «вперёд» предмета (+Y модели) в координатах плана */
function forwardVector(rotation: number): { x: number; y: number } {
  return { x: -Math.sin(rotation), y: Math.cos(rotation) };
}

export function buildFloorFromSpec(spec: PlanSpec, options: PlanBuildOptions = {}): PlanBuildResult {
  const idFactory = options.idFactory ?? createEntityId;
  const errors: string[] = [];
  const skipped: string[] = [];
  const repairHints: string[] = [];
  const wallHeight = spec.wallHeightMeters ?? DEFAULT_WALL_HEIGHT_METERS;

  const rooms: IntRoom[] = spec.rooms.map((r) => ({
    spec: r,
    x0: toUnits(r.x),
    y0: toUnits(r.y),
    x1: toUnits(r.x + r.width),
    y1: toUnits(r.y + r.depth),
  }));
  const roomById = new Map(rooms.map((r) => [r.spec.id, r]));

  // --- 1. Перекрытия помещений ---
  for (let i = 0; i < rooms.length; i++) {
    for (let j = i + 1; j < rooms.length; j++) {
      const p = rooms[i];
      const q = rooms[j];
      const ox = Math.min(p.x1, q.x1) - Math.max(p.x0, q.x0);
      const oy = Math.min(p.y1, q.y1) - Math.max(p.y0, q.y0);
      if (ox > 0 && oy > 0) {
        errors.push(
          `Помещения «${p.spec.name}» и «${q.spec.name}» перекрываются на ${toMeters(ox)}×${toMeters(oy)} м — смежные помещения должны только касаться сторонами.`,
        );
      }
    }
  }

  const summaryRooms: BuiltRoomSummary[] = rooms.map((r) => ({
    id: r.spec.id,
    name: r.spec.name,
    areaM2: Number((r.spec.width * r.spec.depth).toFixed(2)),
    x: r.spec.x,
    y: r.spec.y,
    width: r.spec.width,
    depth: r.spec.depth,
  }));

  const emptyFloor: FloorData = {
    background: null,
    calibration: { ...CALIBRATION },
    walls: [],
    openings: [],
    objects: [],
  };
  if (errors.length > 0 || rooms.length === 0) {
    if (rooms.length === 0) errors.push('В описании нет ни одного помещения.');
    return {
      floor: emptyFloor,
      name: spec.name,
      rooms: summaryRooms,
      errors,
      skipped,
      repairHints: [...errors],
      counts: { walls: 0, doors: 0, windows: 0, objects: 0 },
    };
  }

  // --- 2. Стены ---
  // Для каждой линии собираем рёбра помещений с указанием стороны, где лежит помещение
  interface EdgeRef {
    a: number;
    b: number;
    /** −1: помещение «до» линии (севернее / западнее), +1: «после» */
    dir: -1 | 1;
  }
  const lines = new Map<string, { axis: Axis; line: number; edges: EdgeRef[] }>();
  const addEdge = (axis: Axis, line: number, a: number, b: number, dir: -1 | 1) => {
    const key = `${axis}:${line}`;
    let entry = lines.get(key);
    if (!entry) {
      entry = { axis, line, edges: [] };
      lines.set(key, entry);
    }
    entry.edges.push({ a, b, dir });
  };
  for (const r of rooms) {
    addEdge('h', r.y0, r.x0, r.x1, 1);
    addEdge('h', r.y1, r.x0, r.x1, -1);
    addEdge('v', r.x0, r.y0, r.y1, 1);
    addEdge('v', r.x1, r.y0, r.y1, -1);
  }

  const runs: WallRun[] = [];
  const sortedLines = [...lines.values()].sort((p, q) =>
    p.axis === q.axis ? p.line - q.line : p.axis === 'h' ? -1 : 1,
  );
  for (const { axis, line, edges } of sortedLines) {
    const breaks = [...new Set(edges.flatMap((e) => [e.a, e.b]))].sort((p, q) => p - q);
    let cur: { a: number; b: number; exterior: boolean } | null = null;
    const flush = () => {
      if (!cur) return;
      const thickness = cur.exterior ? EXTERIOR_WALL_THICKNESS_METERS : INTERIOR_WALL_THICKNESS_METERS;
      const start =
        axis === 'h' ? { x: toMeters(cur.a), y: toMeters(line) } : { x: toMeters(line), y: toMeters(cur.a) };
      const end =
        axis === 'h' ? { x: toMeters(cur.b), y: toMeters(line) } : { x: toMeters(line), y: toMeters(cur.b) };
      const wall: Wall = {
        id: idFactory('wall'),
        start,
        end,
        thicknessMeters: thickness,
        heightMeters: wallHeight,
      };
      const check = validateWall(wall, CALIBRATION);
      if (check.valid) {
        runs.push({ wall, axis, line, a: cur.a, b: cur.b, exterior: cur.exterior });
      } else {
        skipped.push(`Стена ${toMeters(cur.b - cur.a)} м пропущена: ${check.error}`);
      }
      cur = null;
    };
    for (let i = 0; i + 1 < breaks.length; i++) {
      const a = breaks[i];
      const b = breaks[i + 1];
      const covering = edges.filter((e) => e.a <= a && e.b >= b);
      if (covering.length === 0) {
        flush();
        continue;
      }
      const hasBefore = covering.some((e) => e.dir === -1);
      const hasAfter = covering.some((e) => e.dir === 1);
      const exterior = !(hasBefore && hasAfter);
      if (cur && cur.b === a && cur.exterior === exterior) {
        cur.b = b;
      } else {
        flush();
        cur = { a, b, exterior };
      }
    }
    flush();
  }
  const walls = runs.map((r) => r.wall);

  // --- 3. Проёмы ---
  const openings: Opening[] = [];
  /** Зоны открывания дверей — в них не ставим мебель */
  const doorZones: Box[] = [];
  let doorCount = 0;
  let windowCount = 0;

  const runsOn = (axis: Axis, line: number) => runs.filter((r) => r.axis === axis && r.line === line);

  /**
   * Пытается поставить проём шириной `widthM` в интервал [a, b] линии (единицы сетки).
   * Перебирает позиции от `preferred` к краям, проверяя проём через `validateOpening`.
   */
  const placeOpening = (
    axis: Axis,
    line: number,
    a: number,
    b: number,
    type: OpeningType,
    widthM: number,
    preferredM: number,
  ): Opening | null => {
    const margin = OPENING_CORNER_MARGIN_METERS;
    const lo = toMeters(a) + margin + widthM / 2;
    const hi = toMeters(b) - margin - widthM / 2;
    if (hi < lo - 1e-9) return null;
    const center = Math.min(hi, Math.max(lo, preferredM));
    const candidates = [center];
    for (let step = 0.1; step <= hi - lo + 0.1; step += 0.1) {
      if (center + step <= hi + 1e-9) candidates.push(center + step);
      if (center - step >= lo - 1e-9) candidates.push(center - step);
    }
    for (const c of candidates) {
      const run = runsOn(axis, line).find((r) => toMeters(r.a) < c && toMeters(r.b) > c);
      if (!run) continue;
      const wallLen = toMeters(run.b - run.a);
      const opening: Opening = {
        id: idFactory(type),
        wallId: run.wall.id,
        type,
        positionRatio: (c - toMeters(run.a)) / wallLen,
        widthMeters: widthM,
        heightMeters: type === 'door' ? DEFAULT_DOOR_HEIGHT_METERS : DEFAULT_WINDOW_HEIGHT_METERS,
        sillHeightMeters: type === 'door' ? DEFAULT_DOOR_SILL_METERS : DEFAULT_WINDOW_SILL_METERS,
      };
      // Проём не должен залезать на соседнюю стену той же линии
      const half = widthM / 2;
      if (c - half < toMeters(run.a) + 0.02 || c + half > toMeters(run.b) - 0.02) continue;
      const siblings = openings.filter((o) => o.wallId === run.wall.id);
      const check = validateOpening(opening, run.wall, siblings, CALIBRATION);
      if (check.valid) {
        openings.push(opening);
        if (type === 'door') {
          const span = { lo: c - half - 0.05, hi: c + half + 0.05 };
          const l = toMeters(line);
          doorZones.push(
            axis === 'h'
              ? { x0: span.lo, x1: span.hi, y0: l - DOOR_SWING_DEPTH_METERS, y1: l + DOOR_SWING_DEPTH_METERS }
              : { x0: l - DOOR_SWING_DEPTH_METERS, x1: l + DOOR_SWING_DEPTH_METERS, y0: span.lo, y1: span.hi },
          );
        }
        return opening;
      }
    }
    return null;
  };

  /** Наружные участки стороны помещения, от длинного к короткому */
  const exteriorSegments = (room: IntRoom, side: PlanSide): { a: number; b: number }[] => {
    const e = roomEdge(room, side);
    return runsOn(e.axis, e.line)
      .filter((r) => r.exterior && r.b > e.a && r.a < e.b)
      .map((r) => ({ a: Math.max(r.a, e.a), b: Math.min(r.b, e.b) }))
      .filter((s) => s.b > s.a)
      .sort((p, q) => q.b - q.a - (p.b - p.a));
  };

  const bestExteriorSide = (room: IntRoom): PlanSide | null => {
    let best: { side: PlanSide; len: number } | null = null;
    for (const side of PLAN_SIDES) {
      const seg = exteriorSegments(room, side)[0];
      const len = seg ? seg.b - seg.a : 0;
      if (len > 0 && (!best || len > best.len)) best = { side, len };
    }
    return best?.side ?? null;
  };

  // Сначала внутренние двери, затем входы, затем окна — двери важнее окон
  for (const door of spec.doors) {
    let width = door.widthMeters ?? DEFAULT_DOOR_WIDTH_METERS;
    if (door.between) {
      const [ida, idb] = door.between;
      const p = roomById.get(ida);
      const q = roomById.get(idb);
      if (!p || !q) continue;
      // Общая сторона двух помещений
      let shared: { axis: Axis; line: number; a: number; b: number } | null = null;
      for (const side of PLAN_SIDES) {
        const ep = roomEdge(p, side);
        const opposite: PlanSide =
          side === 'north' ? 'south' : side === 'south' ? 'north' : side === 'east' ? 'west' : 'east';
        const eq = roomEdge(q, opposite);
        if (ep.axis === eq.axis && ep.line === eq.line) {
          const a = Math.max(ep.a, eq.a);
          const b = Math.min(ep.b, eq.b);
          if (b > a && (!shared || b - a > shared.b - shared.a)) shared = { axis: ep.axis, line: ep.line, a, b };
        }
      }
      const label = `Дверь между «${p.spec.name}» и «${q.spec.name}»`;
      if (!shared) {
        const msg = `${label} пропущена: помещения не имеют общей стены.`;
        skipped.push(msg);
        repairHints.push(msg);
        continue;
      }
      const sharedLen = toMeters(shared.b - shared.a) - 2 * OPENING_CORNER_MARGIN_METERS;
      if (sharedLen < width) width = Math.max(MIN_DOOR_WIDTH_METERS, Number(sharedLen.toFixed(2)));
      const placed = placeOpening(
        shared.axis,
        shared.line,
        shared.a,
        shared.b,
        'door',
        width,
        toMeters((shared.a + shared.b) / 2),
      );
      if (placed) doorCount++;
      else {
        const msg = `${label} пропущена: общая стена короче ${(width + 2 * OPENING_CORNER_MARGIN_METERS).toFixed(2)} м или занята.`;
        skipped.push(msg);
        repairHints.push(msg);
      }
      continue;
    }
    const room = door.room ? roomById.get(door.room) : undefined;
    if (!room) continue;
    const side = door.side ?? bestExteriorSide(room);
    const seg = side ? exteriorSegments(room, side)[0] : undefined;
    if (!side || !seg) {
      const msg = `Входная дверь в «${room.spec.name}» пропущена: у помещения нет наружной стены${door.side ? ` с ${PLAN_SIDE_RU[door.side]} стороны` : ''}.`;
      skipped.push(msg);
      repairHints.push(msg);
      continue;
    }
    const e = roomEdge(room, side);
    const placed = placeOpening(e.axis, e.line, seg.a, seg.b, 'door', width, toMeters((seg.a + seg.b) / 2));
    if (placed) doorCount++;
    else skipped.push(`Входная дверь в «${room.spec.name}» не поместилась на ${PLAN_SIDE_RU[side]} стене.`);
  }

  for (const win of spec.windows) {
    const room = roomById.get(win.room);
    if (!room) continue;
    const side = win.side ?? bestExteriorSide(room);
    const seg = side ? exteriorSegments(room, side)[0] : undefined;
    if (!side || !seg) {
      const msg = `Окна в «${room.spec.name}» пропущены: у помещения нет наружной стены${win.side ? ` с ${PLAN_SIDE_RU[win.side]} стороны` : ''}.`;
      skipped.push(msg);
      repairHints.push(msg);
      continue;
    }
    const width = win.widthMeters ?? DEFAULT_WINDOW_WIDTH_METERS;
    const e = roomEdge(room, side);
    const segLen = toMeters(seg.b - seg.a);
    let placedHere = 0;
    for (let i = 0; i < win.count; i++) {
      const preferred = toMeters(seg.a) + (segLen * (i + 0.5)) / win.count;
      if (placeOpening(e.axis, e.line, seg.a, seg.b, 'window', width, preferred)) placedHere++;
    }
    windowCount += placedHere;
    if (placedHere < win.count) {
      skipped.push(
        `«${room.spec.name}»: на ${PLAN_SIDE_RU[side]} стене поместилось окон ${placedHere} из ${win.count}.`,
      );
    }
  }

  // --- 4. Мебель и оборудование ---
  const objects: FloorObject[] = [];
  const occupied: Box[] = [];
  const unplaced = new Map<string, { room: string; name: string; n: number }>();
  const noteUnplaced = (room: IntRoom, kind: FurnitureKind, n = 1) => {
    const key = `${room.spec.id}:${kind}`;
    const prev = unplaced.get(key);
    if (prev) prev.n += n;
    else unplaced.set(key, { room: room.spec.name, name: getCatalogItem(kind).nameRu, n });
  };

  const innerBox = (room: IntRoom): Box => ({
    x0: toMeters(room.x0) + WALL_CLEARANCE_METERS,
    y0: toMeters(room.y0) + WALL_CLEARANCE_METERS,
    x1: toMeters(room.x1) - WALL_CLEARANCE_METERS,
    y1: toMeters(room.y1) - WALL_CLEARANCE_METERS,
  });

  const boxAt = (cx: number, cy: number, fw: number, fd: number): Box => ({
    x0: cx - fw / 2,
    y0: cy - fd / 2,
    x1: cx + fw / 2,
    y1: cy + fd / 2,
  });

  const isFree = (box: Box, inner: Box, extraBlocked: Box[] = []) => {
    if (!boxInside(box, inner)) return false;
    const padded: Box = {
      x0: box.x0 - ITEM_GAP_METERS / 2,
      y0: box.y0 - ITEM_GAP_METERS / 2,
      x1: box.x1 + ITEM_GAP_METERS / 2,
      y1: box.y1 + ITEM_GAP_METERS / 2,
    };
    return (
      !occupied.some((o) => boxesOverlap(padded, o)) &&
      !doorZones.some((z) => boxesOverlap(box, z)) &&
      !extraBlocked.some((z) => boxesOverlap(box, z))
    );
  };

  const commitObject = (kind: FurnitureKind, cx: number, cy: number, rotation: number): FloorObject | null => {
    const cat = getCatalogItem(kind);
    const obj: FloorObject = {
      id: idFactory('object'),
      kind,
      position: { x: Number(cx.toFixed(3)), y: Number(cy.toFixed(3)) },
      rotationRadians: rotation,
      widthMeters: cat.defaultWidthMeters,
      depthMeters: cat.defaultDepthMeters,
      heightMeters: cat.defaultHeightMeters,
    };
    if (!validateFloorObject(obj).valid) return null;
    const { fw, fd } = footprint(obj.widthMeters, obj.depthMeters, rotation);
    occupied.push(boxAt(cx, cy, fw, fd));
    objects.push(obj);
    return obj;
  };

  /** Позиция предмета спинкой к стене `side`, со сдвигом `t` вдоль стены (м от начала) */
  const wallSlot = (inner: Box, side: PlanSide, fw: number, fd: number, t: number) => {
    switch (side) {
      case 'north':
        return { cx: inner.x0 + t + fw / 2, cy: inner.y0 + fd / 2 };
      case 'south':
        return { cx: inner.x0 + t + fw / 2, cy: inner.y1 - fd / 2 };
      case 'west':
        return { cx: inner.x0 + fw / 2, cy: inner.y0 + t + fd / 2 };
      case 'east':
        return { cx: inner.x1 - fw / 2, cy: inner.y0 + t + fd / 2 };
    }
  };

  const tryAlongWall = (room: IntRoom, kind: FurnitureKind, side: PlanSide, reserveFront = 0): boolean => {
    const cat = getCatalogItem(kind);
    const inner = innerBox(room);
    const rotation = BACK_TO_SIDE_ROTATION[side];
    const { fw, fd } = footprint(cat.defaultWidthMeters, cat.defaultDepthMeters, rotation);
    const along = side === 'north' || side === 'south' ? inner.x1 - inner.x0 : inner.y1 - inner.y0;
    const span = side === 'north' || side === 'south' ? fw : fd;
    for (let t = 0; t + span <= along + 1e-9; t += 0.05) {
      const { cx, cy } = wallSlot(inner, side, fw, fd, t);
      const box = boxAt(cx, cy, fw, fd);
      // Перед предметом оставляем проход (например, место для стула)
      const f = forwardVector(rotation);
      const front: Box[] =
        reserveFront > 0
          ? [
              boxAt(
                cx + f.x * (fd / 2 + reserveFront / 2),
                cy + f.y * (fd / 2 + reserveFront / 2),
                side === 'north' || side === 'south' ? fw : reserveFront,
                side === 'north' || side === 'south' ? reserveFront : fd,
              ),
            ]
          : [];
      if (isFree(box, inner, front)) {
        commitObject(kind, cx, cy, rotation);
        return true;
      }
    }
    return false;
  };

  /** Любое свободное место: перебор позиций сеткой от центра к краям */
  const tryAnywhere = (room: IntRoom, kind: FurnitureKind, preferCenter: boolean): FloorObject | null => {
    const cat = getCatalogItem(kind);
    const inner = innerBox(room);
    const w = inner.x1 - inner.x0;
    const h = inner.y1 - inner.y0;
    const step = Math.max(0.1, Math.max(w, h) / 120);
    for (const rotation of [0, Math.PI / 2]) {
      const { fw, fd } = footprint(cat.defaultWidthMeters, cat.defaultDepthMeters, rotation);
      const candidates: { cx: number; cy: number; dist: number }[] = [];
      const ccx = (inner.x0 + inner.x1) / 2;
      const ccy = (inner.y0 + inner.y1) / 2;
      for (let cx = inner.x0 + fw / 2; cx <= inner.x1 - fw / 2 + 1e-9; cx += step) {
        for (let cy = inner.y0 + fd / 2; cy <= inner.y1 - fd / 2 + 1e-9; cy += step) {
          const dist = preferCenter ? Math.hypot(cx - ccx, cy - ccy) : cy * 1000 + cx;
          candidates.push({ cx, cy, dist });
        }
      }
      candidates.sort((p, q) => p.dist - q.dist);
      for (const c of candidates) {
        if (isFree(boxAt(c.cx, c.cy, fw, fd), inner)) return commitObject(kind, c.cx, c.cy, rotation);
      }
    }
    return null;
  };

  /** Стулья к столу: у письменного — один спереди, у обеденного — вдоль длинных сторон */
  const addChairs = (room: IntRoom, table: FloorObject) => {
    const chair = getCatalogItem('chair');
    const inner = innerBox(room);
    const seats: { cx: number; cy: number; rotation: number }[] = [];
    const rot = table.rotationRadians;
    const f = forwardVector(rot);
    const { fw: tfw, fd: tfd } = footprint(table.widthMeters, table.depthMeters, rot);
    if (table.kind === 'desk') {
      const off = table.depthMeters / 2 + 0.05 + chair.defaultDepthMeters / 2;
      seats.push({ cx: table.position.x + f.x * off, cy: table.position.y + f.y * off, rotation: rot + Math.PI });
    } else {
      // Длинные стороны стола в координатах плана
      const horizontalLong = tfw >= tfd;
      const long = horizontalLong ? tfw : tfd;
      const short = horizontalLong ? tfd : tfw;
      const perSide = Math.max(1, Math.floor((long + 0.05) / 0.65));
      const off = short / 2 + 0.05 + chair.defaultDepthMeters / 2;
      for (let i = 0; i < perSide; i++) {
        const t = -long / 2 + (long * (i + 0.5)) / perSide;
        if (horizontalLong) {
          seats.push({ cx: table.position.x + t, cy: table.position.y - off, rotation: 0 });
          seats.push({ cx: table.position.x + t, cy: table.position.y + off, rotation: Math.PI });
        } else {
          seats.push({ cx: table.position.x - off, cy: table.position.y + t, rotation: -Math.PI / 2 });
          seats.push({ cx: table.position.x + off, cy: table.position.y + t, rotation: Math.PI / 2 });
        }
      }
    }
    for (const s of seats) {
      // Стул смотрит на стол (+Y модели направлен к столу), спинка — с внешней стороны
      const { fw, fd } = footprint(chair.defaultWidthMeters, chair.defaultDepthMeters, s.rotation);
      if (isFree(boxAt(s.cx, s.cy, fw, fd), inner)) commitObject('chair', s.cx, s.cy, s.rotation);
      else noteUnplaced(room, 'chair');
    }
  };

  const placeGrid = (room: IntRoom, item: PlanItemSpec) => {
    const cat = getCatalogItem(item.kind);
    const inner = innerBox(room);
    const w = cat.defaultWidthMeters;
    const d = cat.defaultDepthMeters;
    const chairDepth = item.withChairs && item.kind === 'desk' ? getCatalogItem('chair').defaultDepthMeters + 0.1 : 0;
    // Ряды смотрят на юг (rotation 0): за рядом — проход 0.9 м (с учётом стула)
    const colGap = 0.1;
    const rowPitch = d + chairDepth + 0.9;
    const innerW = inner.x1 - inner.x0;
    const innerH = inner.y1 - inner.y0;
    const cols = Math.max(1, Math.floor((innerW + colGap) / (w + colGap)));
    const rowsFit = Math.max(1, Math.floor((innerH - d - chairDepth) / rowPitch) + 1);
    const usedCols = Math.min(cols, item.count);
    const rows = Math.min(rowsFit, Math.ceil(item.count / usedCols));
    const blockW = usedCols * w + (usedCols - 1) * colGap;
    const blockH = (rows - 1) * rowPitch + d + chairDepth;
    const startX = inner.x0 + Math.max(0, (innerW - blockW) / 2);
    const startY = inner.y0 + Math.max(0, (innerH - blockH) / 2);
    let placed = 0;
    for (let rIdx = 0; rIdx < rows && placed < item.count; rIdx++) {
      for (let c = 0; c < usedCols && placed < item.count; c++) {
        const cx = startX + c * (w + colGap) + w / 2;
        const cy = startY + rIdx * rowPitch + d / 2;
        const reserve = chairDepth > 0 ? [boxAt(cx, cy + d / 2 + chairDepth / 2, w, chairDepth)] : [];
        if (isFree(boxAt(cx, cy, w, d), inner, reserve)) {
          const obj = commitObject(item.kind, cx, cy, 0);
          if (obj) {
            placed++;
            if (item.withChairs && (item.kind === 'desk' || item.kind === 'table')) addChairs(room, obj);
          }
        }
      }
    }
    // То, что не встало в сетку (мешает дверь), — в любое свободное место
    for (; placed < item.count; placed++) {
      const obj = tryAnywhere(room, item.kind, false);
      if (!obj) {
        noteUnplaced(room, item.kind, item.count - placed);
        break;
      }
      if (item.withChairs && (item.kind === 'desk' || item.kind === 'table')) addChairs(room, obj);
    }
  };

  // Крупное ставим первым: так мелочь не занимает место кроватей и стеллажей
  const ordered = [...spec.items].sort((p, q) => {
    const a = getCatalogItem(p.kind);
    const b = getCatalogItem(q.kind);
    return b.defaultWidthMeters * b.defaultDepthMeters - a.defaultWidthMeters * a.defaultDepthMeters;
  });

  for (const item of ordered) {
    const room = roomById.get(item.room);
    if (!room) continue;
    if (item.placement === 'grid') {
      placeGrid(room, item);
      continue;
    }
    const withChairs = item.withChairs && (item.kind === 'desk' || item.kind === 'table');
    const chairReserve = withChairs && item.kind === 'desk' ? getCatalogItem('chair').defaultDepthMeters + 0.15 : 0;
    for (let n = 0; n < item.count; n++) {
      let obj: FloorObject | null = null;
      const before = objects.length;
      if (item.placement === 'wall' || item.placement === 'corner') {
        const sides = item.side ? [item.side, ...PLAN_SIDES.filter((s) => s !== item.side)] : [...PLAN_SIDES];
        for (const side of sides) {
          if (tryAlongWall(room, item.kind, side, chairReserve)) {
            obj = objects[before];
            break;
          }
        }
      }
      if (!obj) obj = tryAnywhere(room, item.kind, item.placement === 'center');
      if (!obj) {
        noteUnplaced(room, item.kind, item.count - n);
        break;
      }
      if (withChairs) addChairs(room, obj);
    }
  }

  for (const u of unplaced.values()) {
    skipped.push(`Не поместилось в «${u.room}»: ${u.name}${u.n > 1 ? ` ×${u.n}` : ''}.`);
  }

  return {
    floor: { background: null, calibration: { ...CALIBRATION }, walls, openings, objects },
    name: spec.name,
    rooms: summaryRooms,
    errors,
    skipped,
    repairHints,
    counts: { walls: walls.length, doors: doorCount, windows: windowCount, objects: objects.length },
  };
}
