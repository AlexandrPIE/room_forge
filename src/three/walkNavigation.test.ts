import test from 'node:test';
import assert from 'node:assert/strict';
import type { FloorData, FloorObject, Opening, Wall } from '../model/types';
import {
  WALK_BODY_RADIUS_METERS,
  WALK_RUN_MULTIPLIER,
  WALK_SPEED_MPS,
  buildWalkObstacles,
  computeWalkMinimapTransform,
  isWalkInputActive,
  minimapToWorld,
  moveWithCollisions,
  resolveWalkCollisions,
  stepWalk,
  walkDirection,
  walkInputFromKeys,
  worldToMinimap,
  yawFromDirection,
  type WalkInput,
} from './walkNavigation';

const BOUNDS = { centerX: 0, centerZ: 0 };
const IDLE: WalkInput = { forward: 0, strafe: 0, turn: 0, run: false };

function wall(id: string, x1: number, y1: number, x2: number, y2: number, t = 0.2): Wall {
  return {
    id,
    start: { x: x1, y: y1 },
    end: { x: x2, y: y2 },
    thicknessMeters: t,
    heightMeters: 3,
  };
}

function floorOf(walls: Wall[], openings: Opening[] = [], objects: FloorObject[] = []): FloorData {
  return { background: null, calibration: { metersPerUnit: 1 }, walls, openings, objects };
}

/** Идём вперёд `seconds` секунд кадрами по 1/60 с */
function walkFor(
  start: { x: number; z: number; yaw: number },
  seconds: number,
  boxes: ReturnType<typeof buildWalkObstacles> | null,
  input: Partial<WalkInput> = {},
) {
  let pose = { ...start, pitch: 0 };
  const frames = Math.round(seconds * 60);
  for (let i = 0; i < frames; i += 1) {
    pose = stepWalk(pose, { ...IDLE, forward: 1, ...input }, 1 / 60, boxes);
  }
  return pose;
}

test('walkInputFromKeys: стрелки и WASD, Shift — бег', () => {
  assert.deepEqual(walkInputFromKeys(new Set()), IDLE);
  assert.equal(isWalkInputActive(walkInputFromKeys(new Set(['ShiftLeft']))), false);

  const fwd = walkInputFromKeys(new Set(['ArrowUp', 'KeyW', 'ShiftRight']));
  assert.equal(fwd.forward, 1);
  assert.equal(fwd.run, true);

  const mixed = walkInputFromKeys(new Set(['ArrowDown', 'ArrowLeft', 'KeyD']));
  assert.deepEqual(mixed, { forward: -1, strafe: 1, turn: 1, run: false });
  assert.equal(walkInputFromKeys(new Set(['ArrowUp', 'ArrowDown'])).forward, 0);
});

test('stepWalk: движение вдоль взгляда, поворот стрелками и бег', () => {
  const start = { x: 0, z: 0, yaw: 0, pitch: 0.3 };
  const step = stepWalk(start, { ...IDLE, forward: 1 }, 0.1, null);
  assert.ok(Math.abs(step.x) < 1e-9);
  assert.ok(Math.abs(step.z + WALK_SPEED_MPS * 0.1) < 1e-9, 'при yaw = 0 идём вдоль −Z');
  assert.equal(step.pitch, 0.3);

  const run = stepWalk(start, { ...IDLE, forward: 1, run: true }, 0.1, null);
  assert.ok(Math.abs(run.z + WALK_SPEED_MPS * WALK_RUN_MULTIPLIER * 0.1) < 1e-9);

  const turned = stepWalk(start, { ...IDLE, turn: 1 }, 0.1, null);
  assert.ok(turned.yaw > 0);
  assert.equal(turned.x, 0);
  assert.ok(walkDirection(turned.yaw).x < 0, 'положительный поворот — влево (−X)');

  // Шаг вправо при yaw = 0 — вдоль +X; диагональ не быстрее прямого шага
  const strafe = stepWalk(start, { ...IDLE, strafe: 1 }, 0.1, null);
  assert.ok(Math.abs(strafe.x - WALK_SPEED_MPS * 0.1) < 1e-9);
  const diag = stepWalk(start, { ...IDLE, forward: 1, strafe: 1 }, 0.1, null);
  assert.ok(Math.abs(Math.hypot(diag.x, diag.z) - WALK_SPEED_MPS * 0.1) < 1e-9);
});

test('yawFromDirection обратна walkDirection', () => {
  for (const yaw of [-2.5, -1, 0, 0.7, 3]) {
    const d = walkDirection(yaw);
    const back = walkDirection(yawFromDirection(d.x, d.z));
    assert.ok(Math.abs(back.x - d.x) < 1e-9 && Math.abs(back.z - d.z) < 1e-9);
  }
});

test('стена останавливает наблюдателя на расстоянии радиуса тела', () => {
  const boxes = buildWalkObstacles(floorOf([wall('w', -5, 0, 5, 0, 0.2)]), BOUNDS, 1);
  assert.equal(boxes.length, 1);
  const pose = walkFor({ x: 0, z: 2, yaw: 0 }, 3, boxes);
  assert.ok(Math.abs(pose.z - (0.1 + WALK_BODY_RADIUS_METERS)) < 1e-3, `z = ${pose.z}`);
});

test('вдоль стены наблюдатель скользит, а не застревает', () => {
  const boxes = buildWalkObstacles(floorOf([wall('w', -20, 0, 20, 0, 0.2)]), BOUNDS, 1);
  // Смотрим под 45° в стену: вперёд −Z и влево −X
  const pose = walkFor({ x: 0, z: 0.5, yaw: Math.PI / 4 }, 2, boxes);
  assert.ok(pose.z >= 0.1 + WALK_BODY_RADIUS_METERS - 1e-3);
  assert.ok(pose.x < -2, `смещение вдоль стены, x = ${pose.x}`);
});

test('тонкая стена не проскакивается даже при длинном кадре и беге', () => {
  const boxes = buildWalkObstacles(floorOf([wall('w', -5, 0, 5, 0, 0.05)]), BOUNDS, 1);
  let pose = { x: 0, z: 1, yaw: 0, pitch: 0 };
  for (let i = 0; i < 20; i += 1) {
    pose = stepWalk(pose, { ...IDLE, forward: 1, run: true }, 0.25, boxes);
  }
  assert.ok(pose.z > 0, `остались перед стеной, z = ${pose.z}`);
});

test('через дверь можно пройти, через окно — нельзя', () => {
  const w = wall('w', -5, 0, 5, 0, 0.2);
  const door: Opening = {
    id: 'd',
    wallId: 'w',
    type: 'door',
    positionRatio: 0.5,
    widthMeters: 0.9,
    heightMeters: 2.1,
    sillHeightMeters: 0,
  };
  const win: Opening = { ...door, id: 'n', type: 'window', sillHeightMeters: 0.9, heightMeters: 1.2 };

  const withDoor = buildWalkObstacles(floorOf([w], [door]), BOUNDS, 1);
  assert.equal(withDoor.length, 2, 'стена делится дверью на два участка');
  const through = walkFor({ x: 0, z: 2, yaw: 0 }, 3, withDoor);
  assert.ok(through.z < -1, `прошли в дверь, z = ${through.z}`);

  // Мимо двери — стена на месте
  const blocked = walkFor({ x: 2, z: 2, yaw: 0 }, 3, withDoor);
  assert.ok(blocked.z > 0);

  const withWindow = buildWalkObstacles(floorOf([w], [win]), BOUNDS, 1);
  assert.equal(withWindow.length, 1);
  assert.ok(walkFor({ x: 0, z: 2, yaw: 0 }, 3, withWindow).z > 0);
});

test('мебель мешает проходу, низкий предмет — нет; поворот учитывается', () => {
  const shelf: FloorObject = {
    id: 'o',
    kind: 'shelf',
    position: { x: 0, y: 0 },
    rotationRadians: Math.PI / 2,
    widthMeters: 2,
    depthMeters: 0.4,
    heightMeters: 1.8,
  };
  const boxes = buildWalkObstacles(floorOf([], [], [shelf]), BOUNDS, 1);
  assert.equal(boxes.length, 1);
  // После поворота на 90° стеллаж вытянут вдоль Z: по X занимает ±0.2 м
  const side = walkFor({ x: 2, z: 0, yaw: Math.PI / 2 }, 2, boxes);
  assert.ok(Math.abs(side.x - (0.2 + WALK_BODY_RADIUS_METERS)) < 1e-3, `x = ${side.x}`);
  // Вдоль X на z = 0.9 он всё ещё на пути (длина ±1 м по Z)
  assert.ok(walkFor({ x: 2, z: 0.9, yaw: Math.PI / 2 }, 2, boxes).x > 0);

  const podium: FloorObject = { ...shelf, id: 'p', kind: 'podium', heightMeters: 0.2 };
  assert.equal(buildWalkObstacles(floorOf([], [], [podium]), BOUNDS, 1).length, 0);
});

test('координаты препятствий совпадают с 3D-сценой: масштаб и центр плана', () => {
  const boxes = buildWalkObstacles(
    floorOf([wall('w', 100, 200, 300, 200, 0.3)]),
    { centerX: 4, centerZ: 3 },
    0.02,
  );
  assert.equal(boxes.length, 1);
  assert.ok(Math.abs(boxes[0].cx - (200 * 0.02 - 4)) < 1e-9);
  assert.ok(Math.abs(boxes[0].cz - (200 * 0.02 - 3)) < 1e-9);
  assert.ok(Math.abs(boxes[0].halfLength - 2) < 1e-9);
  assert.equal(boxes[0].halfThickness, 0.15);
});

test('точка внутри стены выталкивается наружу; без столкновений стены не мешают', () => {
  const boxes = buildWalkObstacles(floorOf([wall('w', -5, 0, 5, 0, 0.4)]), BOUNDS, 1);
  const out = resolveWalkCollisions(1, 0.05, boxes);
  assert.ok(Math.abs(out.z - (0.2 + WALK_BODY_RADIUS_METERS)) < 1e-9);
  assert.equal(out.x, 1);

  const free = moveWithCollisions(0, 2, 0, -4, null);
  assert.deepEqual(free, { x: 0, z: -2 });
  assert.ok(walkFor({ x: 0, z: 2, yaw: 0 }, 3, null).z < -4);
});

test('в углу двух стен наблюдатель не проходит наружу', () => {
  const boxes = buildWalkObstacles(
    floorOf([wall('a', 0, 0, 6, 0, 0.2), wall('b', 0, 0, 0, 6, 0.2)]),
    BOUNDS,
    1,
  );
  // Идём по диагонали в угол (0, 0) изнутри комнаты
  const pose = walkFor({ x: 3, z: 3, yaw: Math.PI / 4 }, 5, boxes, { run: true });
  assert.ok(pose.x >= 0.1 + WALK_BODY_RADIUS_METERS - 1e-3, `x = ${pose.x}`);
  assert.ok(pose.z >= 0.1 + WALK_BODY_RADIUS_METERS - 1e-3, `z = ${pose.z}`);
});

test('мини-карта: план помещается целиком, преобразование обратимо', () => {
  const t = computeWalkMinimapTransform({ width: 20, depth: 10 }, 148, 10);
  const corner = worldToMinimap(t, 10, 5);
  assert.ok(corner.px <= 148 - 10 && corner.py <= 148 - 10);
  assert.deepEqual(worldToMinimap(t, 0, 0), { px: 74, py: 74 });
  const back = minimapToWorld(t, corner.px, corner.py);
  assert.ok(Math.abs(back.x - 10) < 1e-9 && Math.abs(back.z - 5) < 1e-9);
});
