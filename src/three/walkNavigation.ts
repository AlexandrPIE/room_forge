import { getOpeningSpanMeters } from '../geometry/validation';
import type { FloorData } from '../model/types';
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

    // Проходы: проёмы с нижним краем у пола (те же границы, что у выреза в 3D-стене)
    const gaps = floor.openings
      .filter((op) => op.wallId === wall.id && op.sillHeightMeters <= 0.01)
      .map((op) => {
        const span = getOpeningSpanMeters(op, wall, { metersPerUnit: mPerUnit });
        const s = Math.max(0.01, Math.min(lengthM - 0.01, span.startM));
        const e = Math.max(s + 0.02, Math.min(lengthM - 0.01, span.endM));
        return { s, e };
      })
      .sort((g1, g2) => g1.s - g2.s);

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

/** Перевод мировых координат в пиксели квадратной мини-карты (центр плана — центр карты) */
export interface WalkMinimapTransform {
  scale: number;
  origin: number;
}

export function computeWalkMinimapTransform(
  bounds: { width: number; depth: number },
  sizePx: number,
  paddingPx: number,
): WalkMinimapTransform {
  // Запас 1 м на толщину наружных стен
  const span = Math.max(1, Math.max(bounds.width, bounds.depth) + 1);
  const usable = Math.max(1, sizePx - paddingPx * 2);
  return { scale: usable / span, origin: sizePx / 2 };
}

export function worldToMinimap(
  t: WalkMinimapTransform,
  x: number,
  z: number,
): { px: number; py: number } {
  return { px: t.origin + x * t.scale, py: t.origin + z * t.scale };
}

export function minimapToWorld(
  t: WalkMinimapTransform,
  px: number,
  py: number,
): { x: number; z: number } {
  return { x: (px - t.origin) / t.scale, z: (py - t.origin) / t.scale };
}
