import { getOpeningSpanMeters } from '../geometry/validation';
import type { FloorData, Opening, Wall } from '../model/types';
import { floor2DToWorld3D, type FloorCenterBounds } from './sceneCoords';

/**
 * Режим «Прогулка» в 3D: движение наблюдателя от первого лица по полу этажа.
 *
 * Модуль чистый (без React, DOM и Three.js): положение хранится в мировых координатах
 * 3D-сцены в метрах (те же, что даёт `floor2DToWorld3D`), препятствия строятся из того же
 * `FloorData`, что и 3D-сцена, — отдельного «3D-состояния» стен и мебели нет.
 *
 * Углы: `yaw` — поворот вокруг вертикальной оси (как `camera.rotation.y`, положительный —
 * влево), `pitch` — наклон взгляда вверх. При `yaw = 0` наблюдатель смотрит вдоль −Z.
 */

/** Высота глаз наблюдателя над полом, м */
export const WALK_EYE_HEIGHT_METERS = 1.6;
/** Радиус «тела» наблюдателя для столкновений, м */
export const WALK_BODY_RADIUS_METERS = 0.2;
/** Скорость шага, м/с */
export const WALK_SPEED_MPS = 2.4;
/** Множитель скорости с зажатым Shift */
export const WALK_RUN_MULTIPLIER = 2.5;
/** Скорость поворота стрелками, рад/с (~110°/с) */
export const WALK_TURN_SPEED_RAD = 1.9;
/** Предел наклона взгляда вверх/вниз, рад */
export const WALK_MAX_PITCH_RAD = 1.2;
/** Предметы ниже этой высоты (подиум, поддон) не мешают проходу, м */
export const WALK_MIN_OBSTACLE_HEIGHT_METERS = 0.3;

/** Длина перехода по стрелке направления, м */
export const WALK_ARROW_STEP_METERS = 2;
/** Стрелка направления показывается, если свободно хотя бы столько, м */
export const WALK_ARROW_MIN_FREE_METERS = 0.7;
/** Стрелка «в дверь» показывается для дверей не дальше этого расстояния, м */
export const WALK_DOOR_ARROW_RANGE_METERS = 7;
/** Не больше стольких стрелок «в дверь» одновременно */
export const WALK_MAX_DOOR_ARROWS = 3;
/** Точка плавного перехода считается достигнутой на этом расстоянии, м */
export const WALK_GLIDE_ARRIVE_METERS = 0.03;
/** Потолок не ниже этой высоты, даже если стены ниже, м */
export const WALK_MIN_CEILING_HEIGHT_METERS = 2.4;

/** Наибольший шаг одной итерации движения: меньше радиуса тела, чтобы не проскочить тонкую стену */
const MAX_SUBSTEP_METERS = 0.08;
/** Наибольшее перемещение за один вызов (защита от скачка при очень длинном кадре) */
const MAX_MOVE_METERS = 5;
const RESOLVE_PASSES = 6;
const EPS = 1e-6;

/** Физические коды клавиш движения (работают на любой раскладке) */
export const WALK_KEY_CODES: ReadonlySet<string> = new Set([
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'KeyW',
  'KeyA',
  'KeyS',
  'KeyD',
]);

/** Препятствие — ориентированный прямоугольник на полу (участок стены или предмет) */
export interface WalkBox {
  kind: 'wall' | 'object';
  /** Центр, мировые координаты, м */
  cx: number;
  cz: number;
  /** Единичный вектор продольной оси */
  ux: number;
  uz: number;
  /** Половина размера вдоль продольной оси, м */
  halfLength: number;
  /** Половина размера поперёк, м */
  halfThickness: number;
}

export interface WalkPose {
  x: number;
  z: number;
  yaw: number;
  pitch: number;
}

export interface WalkInput {
  /** +1 — вперёд, −1 — назад */
  forward: number;
  /** +1 — шаг вправо, −1 — влево */
  strafe: number;
  /** +1 — поворот влево, −1 — вправо */
  turn: number;
  run: boolean;
}

/**
 * Проходы в стене: проёмы с нижним краем у пола (те же границы, что у выреза в 3D-стене),
 * отсортированные вдоль стены.
 */
function wallFloorGaps(
  wall: Wall,
  openings: readonly Opening[],
  lengthM: number,
  mPerUnit: number,
): { id: string; s: number; e: number }[] {
  return openings
    .filter((op) => op.wallId === wall.id && op.sillHeightMeters <= 0.01)
    .map((op) => {
      const span = getOpeningSpanMeters(op, wall, { metersPerUnit: mPerUnit });
      const s = Math.max(0.01, Math.min(lengthM - 0.01, span.startM));
      const e = Math.max(s + 0.02, Math.min(lengthM - 0.01, span.endM));
      return { id: op.id, s, e };
    })
    .sort((g1, g2) => g1.s - g2.s);
}

/**
 * Строит препятствия для прогулки из модели этажа: сплошные участки стен (стена минус
 * проёмы, доходящие до пола, — как вырезы в `sceneBuilder.ts`) и предметы выше 0.3 м.
 */
export function buildWalkObstacles(
  floor: FloorData,
  bounds: FloorCenterBounds,
  mPerUnit: number,
): WalkBox[] {
  const boxes: WalkBox[] = [];

  for (const wall of floor.walls) {
    const a = floor2DToWorld3D(wall.start, bounds, mPerUnit);
    const b = floor2DToWorld3D(wall.end, bounds, mPerUnit);
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const lengthM = Math.hypot(dx, dz);
    if (lengthM < 0.02) continue;
    const ux = dx / lengthM;
    const uz = dz / lengthM;

    const gaps = wallFloorGaps(wall, floor.openings, lengthM, mPerUnit);

    let cursor = 0;
    const pushSolid = (from: number, to: number) => {
      if (to - from < 1e-4) return;
      const mid = (from + to) / 2;
      boxes.push({
        kind: 'wall',
        cx: a.x + ux * mid,
        cz: a.z + uz * mid,
        ux,
        uz,
        halfLength: (to - from) / 2,
        halfThickness: wall.thicknessMeters / 2,
      });
    };
    for (const gap of gaps) {
      pushSolid(cursor, gap.s);
      cursor = Math.max(cursor, gap.e);
    }
    pushSolid(cursor, lengthM);
  }

  for (const obj of floor.objects) {
    if (obj.heightMeters < WALK_MIN_OBSTACLE_HEIGHT_METERS) continue;
    const c = floor2DToWorld3D(obj.position, bounds, mPerUnit);
    // Поворот по часовой стрелке в 2D (Y вниз) — тот же угол в плоскости XZ мира
    boxes.push({
      kind: 'object',
      cx: c.x,
      cz: c.z,
      ux: Math.cos(obj.rotationRadians),
      uz: Math.sin(obj.rotationRadians),
      halfLength: obj.widthMeters / 2,
      halfThickness: obj.depthMeters / 2,
    });
  }

  return boxes;
}

/** Четыре угла препятствия в мировых координатах (для мини-карты) */
export function walkBoxCorners(box: WalkBox): { x: number; z: number }[] {
  const ax = box.ux * box.halfLength;
  const az = box.uz * box.halfLength;
  const bx = -box.uz * box.halfThickness;
  const bz = box.ux * box.halfThickness;
  return [
    { x: box.cx - ax - bx, z: box.cz - az - bz },
    { x: box.cx + ax - bx, z: box.cz + az - bz },
    { x: box.cx + ax + bx, z: box.cz + az + bz },
    { x: box.cx - ax + bx, z: box.cz - az + bz },
  ];
}

/** Горизонтальное направление взгляда при заданном повороте */
export function walkDirection(yaw: number): { x: number; z: number } {
  return { x: -Math.sin(yaw), z: -Math.cos(yaw) };
}

/** Поворот наблюдателя, при котором он смотрит вдоль горизонтального вектора (dx, dz) */
export function yawFromDirection(dx: number, dz: number): number {
  return Math.atan2(-dx, -dz);
}

export function walkInputFromKeys(keys: ReadonlySet<string>): WalkInput {
  const on = (code: string) => (keys.has(code) ? 1 : 0);
  return {
    forward: Math.max(on('ArrowUp'), on('KeyW')) - Math.max(on('ArrowDown'), on('KeyS')),
    strafe: on('KeyD') - on('KeyA'),
    turn: on('ArrowLeft') - on('ArrowRight'),
    run: keys.has('ShiftLeft') || keys.has('ShiftRight'),
  };
}

export function isWalkInputActive(input: WalkInput): boolean {
  return input.forward !== 0 || input.strafe !== 0 || input.turn !== 0;
}

/**
 * Выталкивает точку наблюдателя из препятствий: после вызова расстояние до каждого
 * прямоугольника не меньше радиуса тела (если точка не зажата между несколькими).
 */
export function resolveWalkCollisions(
  x: number,
  z: number,
  boxes: readonly WalkBox[],
  radius = WALK_BODY_RADIUS_METERS,
): { x: number; z: number } {
  let px = x;
  let pz = z;
  for (let pass = 0; pass < RESOLVE_PASSES; pass += 1) {
    let moved = false;
    for (const box of boxes) {
      const relX = px - box.cx;
      const relZ = pz - box.cz;
      const reach = box.halfLength + box.halfThickness + radius;
      if (Math.abs(relX) > reach || Math.abs(relZ) > reach) continue;

      // Локальные координаты: a — вдоль продольной оси, b — поперёк
      const a = relX * box.ux + relZ * box.uz;
      const b = -relX * box.uz + relZ * box.ux;
      const qa = Math.max(-box.halfLength, Math.min(box.halfLength, a));
      const qb = Math.max(-box.halfThickness, Math.min(box.halfThickness, b));
      let na = a;
      let nb = b;
      if (qa === a && qb === b) {
        // Точка внутри прямоугольника — выходим через ближайшую грань
        const penA = box.halfLength + radius - Math.abs(a);
        const penB = box.halfThickness + radius - Math.abs(b);
        if (penB <= penA) nb = (b >= 0 ? 1 : -1) * (box.halfThickness + radius);
        else na = (a >= 0 ? 1 : -1) * (box.halfLength + radius);
      } else {
        const da = a - qa;
        const db = b - qb;
        const d = Math.hypot(da, db);
        if (d >= radius - EPS) continue;
        const k = radius / d;
        na = qa + da * k;
        nb = qb + db * k;
      }
      px = box.cx + na * box.ux - nb * box.uz;
      pz = box.cz + na * box.uz + nb * box.ux;
      moved = true;
    }
    if (!moved) break;
  }
  return { x: px, z: pz };
}

/**
 * Сдвигает наблюдателя на (dx, dz) мелкими шагами со скольжением вдоль препятствий.
 * `boxes === null` — столкновения выключены (режим «Сквозь стены»).
 */
export function moveWithCollisions(
  x: number,
  z: number,
  dx: number,
  dz: number,
  boxes: readonly WalkBox[] | null,
  radius = WALK_BODY_RADIUS_METERS,
): { x: number; z: number } {
  let dist = Math.hypot(dx, dz);
  if (!Number.isFinite(dist) || dist < 1e-9) return { x, z };
  let mx = dx;
  let mz = dz;
  if (dist > MAX_MOVE_METERS) {
    mx = (dx / dist) * MAX_MOVE_METERS;
    mz = (dz / dist) * MAX_MOVE_METERS;
    dist = MAX_MOVE_METERS;
  }
  if (!boxes || boxes.length === 0) return { x: x + mx, z: z + mz };

  const steps = Math.max(1, Math.ceil(dist / MAX_SUBSTEP_METERS));
  let px = x;
  let pz = z;
  for (let i = 0; i < steps; i += 1) {
    const next = resolveWalkCollisions(px + mx / steps, pz + mz / steps, boxes, radius);
    px = next.x;
    pz = next.z;
  }
  return { x: px, z: pz };
}

/** Один шаг прогулки: поворот и перемещение за `dtSeconds` с учётом препятствий */
export function stepWalk(
  pose: WalkPose,
  input: WalkInput,
  dtSeconds: number,
  boxes: readonly WalkBox[] | null,
  radius = WALK_BODY_RADIUS_METERS,
): WalkPose {
  const dt = Math.max(0, Math.min(0.25, dtSeconds));
  const yaw = pose.yaw + input.turn * WALK_TURN_SPEED_RAD * dt;

  let forward = input.forward;
  let strafe = input.strafe;
  const len = Math.hypot(forward, strafe);
  if (len > 1) {
    forward /= len;
    strafe /= len;
  }
  if (forward === 0 && strafe === 0) return { ...pose, yaw };

  const speed = WALK_SPEED_MPS * (input.run ? WALK_RUN_MULTIPLIER : 1);
  const dir = walkDirection(yaw);
  // Вектор «вправо» от наблюдателя
  const rightX = Math.cos(yaw);
  const rightZ = -Math.sin(yaw);
  const moved = moveWithCollisions(
    pose.x,
    pose.z,
    (dir.x * forward + rightX * strafe) * speed * dt,
    (dir.z * forward + rightZ * strafe) * speed * dt,
    boxes,
    radius,
  );
  return { x: moved.x, z: moved.z, yaw, pitch: pose.pitch };
}

/** Перевод мировых координат в пиксели мини-карты (центр плана — центр карты) */
export interface WalkMinimapTransform {
  scale: number;
  originX: number;
  originY: number;
}

/** Запас на толщину наружных стен, м */
const MINIMAP_MARGIN_METERS = 1;

/**
 * Размер мини-карты под пропорции плана: длинная сторона — максимум,
 * короткая — по пропорции, но не меньше minSidePx.
 */
export function computeWalkMinimapSize(
  bounds: { width: number; depth: number },
  maxWidthPx: number,
  maxHeightPx: number,
  minSidePx: number,
): { width: number; height: number } {
  const w = Math.max(1, bounds.width + MINIMAP_MARGIN_METERS);
  const d = Math.max(1, bounds.depth + MINIMAP_MARGIN_METERS);
  const k = Math.min(maxWidthPx / w, maxHeightPx / d);
  return {
    width: Math.round(Math.min(maxWidthPx, Math.max(minSidePx, w * k))),
    height: Math.round(Math.min(maxHeightPx, Math.max(minSidePx, d * k))),
  };
}

export function computeWalkMinimapTransform(
  bounds: { width: number; depth: number },
  size: number | { width: number; height: number },
  paddingPx: number,
): WalkMinimapTransform {
  const width = typeof size === 'number' ? size : size.width;
  const height = typeof size === 'number' ? size : size.height;
  const w = Math.max(1, bounds.width + MINIMAP_MARGIN_METERS);
  const d = Math.max(1, bounds.depth + MINIMAP_MARGIN_METERS);
  const scale = Math.max(
    1e-6,
    Math.min(Math.max(1, width - paddingPx * 2) / w, Math.max(1, height - paddingPx * 2) / d),
  );
  return { scale, originX: width / 2, originY: height / 2 };
}

export function worldToMinimap(
  t: WalkMinimapTransform,
  x: number,
  z: number,
): { px: number; py: number } {
  return { px: t.originX + x * t.scale, py: t.originY + z * t.scale };
}

export function minimapToWorld(
  t: WalkMinimapTransform,
  px: number,
  py: number,
): { x: number; z: number } {
  return { x: (px - t.originX) / t.scale, z: (py - t.originY) / t.scale };
}

/** Масштабная линейка мини-карты: «круглая» длина 1–2–5 × 10ⁿ м не длиннее maxPx */
export function pickWalkScaleBar(
  scalePxPerMeter: number,
  maxPx: number,
): { meters: number; px: number } {
  let best = { meters: 0.1, px: 0.1 * scalePxPerMeter };
  for (let exp = -1; exp <= 4; exp++) {
    for (const m of [1, 2, 5]) {
      const meters = m * 10 ** exp;
      const px = meters * scalePxPerMeter;
      if (px <= maxPx) best = { meters: Number(meters.toPrecision(3)), px };
    }
  }
  return best;
}

/** Индекс помещения (контур в мировых метрах), в котором стоит наблюдатель, или -1 */
export function findWalkRoomIndex(
  rooms: readonly (readonly { x: number; z: number }[])[],
  x: number,
  z: number,
): number {
  let found = -1;
  let foundArea = Infinity;
  rooms.forEach((poly, i) => {
    if (poly.length < 3) return;
    let inside = false;
    let area = 0;
    for (let a = 0, b = poly.length - 1; a < poly.length; b = a++) {
      const pa = poly[a];
      const pb = poly[b];
      area += pb.x * pa.z - pa.x * pb.z;
      if (pa.z > z !== pb.z > z && x < ((pb.x - pa.x) * (z - pa.z)) / (pb.z - pa.z) + pa.x) {
        inside = !inside;
      }
    }
    // Вложенные контуры: берём самый маленький, содержащий точку
    if (inside && Math.abs(area) < foundArea) {
      found = i;
      foundArea = Math.abs(area);
    }
  });
  return found;
}

// ─────────────────────────────────────────────────────────────────────────────
// Стрелки направлений (как в панорамах карт) и плавный переход к точке
// ─────────────────────────────────────────────────────────────────────────────

/** Проход в стене (дверь или проём до пола) в мировых координатах */
export interface WalkDoor {
  id: string;
  /** Центр прохода на оси стены, м */
  x: number;
  z: number;
  /** Единичная нормаль к стене */
  nx: number;
  nz: number;
  /** Ширина прохода, м */
  width: number;
  halfThickness: number;
}

export function buildWalkDoors(
  floor: FloorData,
  bounds: FloorCenterBounds,
  mPerUnit: number,
): WalkDoor[] {
  const doors: WalkDoor[] = [];
  for (const wall of floor.walls) {
    const a = floor2DToWorld3D(wall.start, bounds, mPerUnit);
    const b = floor2DToWorld3D(wall.end, bounds, mPerUnit);
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const lengthM = Math.hypot(dx, dz);
    if (lengthM < 0.02) continue;
    const ux = dx / lengthM;
    const uz = dz / lengthM;
    for (const gap of wallFloorGaps(wall, floor.openings, lengthM, mPerUnit)) {
      const mid = (gap.s + gap.e) / 2;
      doors.push({
        id: gap.id,
        x: a.x + ux * mid,
        z: a.z + uz * mid,
        nx: -uz,
        nz: ux,
        width: gap.e - gap.s,
        halfThickness: wall.thicknessMeters / 2,
      });
    }
  }
  return doors;
}

/**
 * Преобладающее направление стен, рад в [0, π/2): вдоль него и поперёк ставятся стрелки
 * направлений. Стены, повёрнутые на 90°, считаются одним направлением.
 */
export function computeWalkAxisAngle(boxes: readonly WalkBox[]): number {
  let c = 0;
  let s = 0;
  for (const box of boxes) {
    if (box.kind !== 'wall') continue;
    const angle = Math.atan2(box.uz, box.ux);
    c += Math.cos(angle * 4) * box.halfLength;
    s += Math.sin(angle * 4) * box.halfLength;
  }
  if (Math.hypot(c, s) < 1e-9) return 0;
  const angle = Math.atan2(s, c) / 4;
  const quarter = Math.PI / 2;
  return ((angle % quarter) + quarter) % quarter;
}

/**
 * Сколько метров наблюдатель может пройти по прямой до первого препятствия (не больше maxDist).
 * Препятствия расширяются на радиус тела; те, которых наблюдатель уже касается, не мешают.
 */
export function walkFreeDistance(
  x: number,
  z: number,
  dirX: number,
  dirZ: number,
  boxes: readonly WalkBox[],
  maxDist: number,
  radius = WALK_BODY_RADIUS_METERS,
): number {
  const pad = Math.max(0, radius - 0.02);
  let best = maxDist;
  for (const box of boxes) {
    const relX = x - box.cx;
    const relZ = z - box.cz;
    const ha = box.halfLength + pad;
    const hb = box.halfThickness + pad;
    if (Math.hypot(relX, relZ) > ha + hb + best) continue;
    const oa = relX * box.ux + relZ * box.uz;
    const ob = -relX * box.uz + relZ * box.ux;
    if (Math.abs(oa) < ha && Math.abs(ob) < hb) continue;
    const da = dirX * box.ux + dirZ * box.uz;
    const db = -dirX * box.uz + dirZ * box.ux;

    let tMin = -Infinity;
    let tMax = Infinity;
    let miss = false;
    for (const [o, d, h] of [
      [oa, da, ha],
      [ob, db, hb],
    ] as const) {
      if (Math.abs(d) < 1e-9) {
        if (Math.abs(o) >= h) miss = true;
        continue;
      }
      const t1 = (-h - o) / d;
      const t2 = (h - o) / d;
      tMin = Math.max(tMin, Math.min(t1, t2));
      tMax = Math.min(tMax, Math.max(t1, t2));
    }
    if (miss || tMin > tMax || tMax <= 0 || tMin < 0) continue;
    if (tMin < best) best = tMin;
  }
  return Math.max(0, best);
}

/** Азимут направления на мини-карте и компасе стрелок: 0 — «вверх» (−Z), по часовой стрелке */
export function walkBearing(dirX: number, dirZ: number): number {
  return Math.atan2(dirX, -dirZ);
}

export interface WalkArrow {
  id: string;
  /** 'door' — пройти в дверь, 'axis' — шаг вдоль или поперёк стен */
  kind: 'axis' | 'door';
  dirX: number;
  dirZ: number;
  bearing: number;
  /** Точки, через которые наблюдатель плавно переходит по клику на стрелку */
  waypoints: { x: number; z: number }[];
}

/**
 * Стрелки, по которым можно перейти из текущей точки: в видимые двери (с выходом по другую
 * сторону стены) и на шаг вдоль преобладающих направлений стен, где есть свободное место.
 * `boxes === null` — столкновения выключены: доступны все четыре направления.
 */
export function computeWalkArrows(
  pose: { x: number; z: number },
  boxes: readonly WalkBox[] | null,
  doors: readonly WalkDoor[],
  axisAngle: number,
  radius = WALK_BODY_RADIUS_METERS,
): WalkArrow[] {
  const doorArrows: (WalkArrow & { dist: number })[] = [];
  if (boxes) {
    for (const door of doors) {
      if (door.width < radius * 2 + 0.1) continue;
      const relX = pose.x - door.x;
      const relZ = pose.z - door.z;
      const side = relX * door.nx + relZ * door.nz >= 0 ? 1 : -1;
      const approachOff = door.halfThickness + radius + 0.15;
      const exitOff = door.halfThickness + radius + 0.7;
      const approach = {
        x: door.x + door.nx * side * approachOff,
        z: door.z + door.nz * side * approachOff,
      };
      const exit = {
        x: door.x - door.nx * side * exitOff,
        z: door.z - door.nz * side * exitOff,
      };
      const ax = approach.x - pose.x;
      const az = approach.z - pose.z;
      const dist = Math.hypot(ax, az);
      if (dist > WALK_DOOR_ARROW_RANGE_METERS) continue;

      const atDoor = dist < 0.05;
      if (!atDoor) {
        // Дверь должна быть достижима по прямой
        const free = walkFreeDistance(pose.x, pose.z, ax / dist, az / dist, boxes, dist, radius);
        if (free < dist - 0.02) continue;
      }
      // Стрелка смотрит на сам проход
      const toDoor = Math.hypot(relX, relZ);
      const dirX = toDoor > 1e-6 ? -relX / toDoor : -door.nx * side;
      const dirZ = toDoor > 1e-6 ? -relZ / toDoor : -door.nz * side;
      doorArrows.push({
        id: `door-${door.id}`,
        kind: 'door',
        dirX,
        dirZ,
        bearing: walkBearing(dirX, dirZ),
        waypoints: atDoor ? [exit] : [approach, exit],
        dist,
      });
    }
    doorArrows.sort((a, b) => a.dist - b.dist);
    doorArrows.length = Math.min(doorArrows.length, WALK_MAX_DOOR_ARROWS);
  }

  const arrows: WalkArrow[] = doorArrows.map(({ dist: _dist, ...arrow }) => arrow);
  for (let k = 0; k < 4; k += 1) {
    const angle = axisAngle + (k * Math.PI) / 2;
    const dirX = Math.cos(angle);
    const dirZ = Math.sin(angle);
    // Рядом уже есть стрелка в дверь — не дублируем
    if (doorArrows.some((d) => d.dirX * dirX + d.dirZ * dirZ > Math.cos((25 * Math.PI) / 180))) {
      continue;
    }
    const free = boxes
      ? walkFreeDistance(pose.x, pose.z, dirX, dirZ, boxes, WALK_ARROW_STEP_METERS + 0.5, radius)
      : WALK_ARROW_STEP_METERS + 0.5;
    if (free < WALK_ARROW_MIN_FREE_METERS) continue;
    const step = Math.min(WALK_ARROW_STEP_METERS, free - 0.05);
    arrows.push({
      id: `axis-${k}`,
      kind: 'axis',
      dirX,
      dirZ,
      bearing: walkBearing(dirX, dirZ),
      waypoints: [{ x: pose.x + dirX * step, z: pose.z + dirZ * step }],
    });
  }
  return arrows;
}

/**
 * Один кадр плавного перехода к точке (клик по стрелке или по полу): скорость падает у цели,
 * препятствия обходятся скольжением. `blocked` — за кадр почти не приблизились к цели.
 */
export function glideWalk(
  x: number,
  z: number,
  target: { x: number; z: number },
  dtSeconds: number,
  boxes: readonly WalkBox[] | null,
  radius = WALK_BODY_RADIUS_METERS,
): { x: number; z: number; arrived: boolean; blocked: boolean } {
  const dx = target.x - x;
  const dz = target.z - z;
  const dist = Math.hypot(dx, dz);
  if (dist <= WALK_GLIDE_ARRIVE_METERS) return { x, z, arrived: true, blocked: false };
  const dt = Math.max(0, Math.min(0.25, dtSeconds));
  const speed = Math.max(1.5, Math.min(6, dist * 4));
  const step = Math.min(dist, speed * dt);
  if (step < 1e-6) return { x, z, arrived: false, blocked: false };
  const moved = moveWithCollisions(x, z, (dx / dist) * step, (dz / dist) * step, boxes, radius);
  const left = Math.hypot(target.x - moved.x, target.z - moved.z);
  const arrived = left <= WALK_GLIDE_ARRIVE_METERS;
  return { x: moved.x, z: moved.z, arrived, blocked: !arrived && dist - left < step * 0.2 };
}

// ─────────────────────────────────────────────────────────────────────────────
// Потолок и линейка
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Прямоугольник потолка над этажом в мировых координатах: охватывает все стены,
 * высота — по самой высокой стене (не ниже 2.4 м). Без стен потолка нет.
 */
export function computeWalkCeiling(
  floor: FloorData,
  bounds: FloorCenterBounds,
  mPerUnit: number,
): { minX: number; maxX: number; minZ: number; maxZ: number; y: number } | null {
  if (floor.walls.length === 0) return null;
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  let height = 0;
  let pad = 0;
  for (const wall of floor.walls) {
    for (const pt of [wall.start, wall.end]) {
      const w = floor2DToWorld3D(pt, bounds, mPerUnit);
      minX = Math.min(minX, w.x);
      maxX = Math.max(maxX, w.x);
      minZ = Math.min(minZ, w.z);
      maxZ = Math.max(maxZ, w.z);
    }
    height = Math.max(height, wall.heightMeters);
    pad = Math.max(pad, wall.thicknessMeters / 2);
  }
  return {
    minX: minX - pad,
    maxX: maxX + pad,
    minZ: minZ - pad,
    maxZ: maxZ + pad,
    y: Math.max(WALK_MIN_CEILING_HEIGHT_METERS, height),
  };
}

export interface WalkPoint3D {
  x: number;
  y: number;
  z: number;
}

export interface WalkRulerResult {
  /** Расстояние по прямой между точками, м */
  distance: number;
  /** Расстояние в плане (по горизонтали), м */
  horizontal: number;
  /** Перепад высот, м (неотрицательный) */
  vertical: number;
}

/** Замер линейки «Прогулки» между двумя точками 3D-сцены (координаты в метрах) */
export function measureWalkRuler(a: WalkPoint3D, b: WalkPoint3D): WalkRulerResult {
  const horizontal = Math.hypot(b.x - a.x, b.z - a.z);
  const vertical = Math.abs(b.y - a.y);
  return { distance: Math.hypot(horizontal, vertical), horizontal, vertical };
}
