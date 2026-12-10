import test from 'node:test';
import assert from 'node:assert/strict';
import type { FloorData, FloorObject, Opening, Wall } from '../model/types';
import {
  WALK_BODY_RADIUS_METERS,
  WALK_RUN_MULTIPLIER,
  WALK_SPEED_MPS,
  WALK_ARROW_STEP_METERS,
  buildWalkDoors,
  buildWalkObstacles,
  computeWalkArrows,
  computeWalkAxisAngle,
  computeWalkCeiling,
  computeWalkMinimapSize,
  computeWalkMinimapTransform,
  findWalkRoomIndex,
  glideWalk,
  isWalkInputActive,
  measureWalkRuler,
  minimapToWorld,
  pickWalkScaleBar,
  moveWithCollisions,
  resolveWalkCollisions,
  stepWalk,
  walkBearing,
  walkDirection,
  walkFreeDistance,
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

test('мини-карта: размер повторяет пропорции плана, план вписан с отступом', () => {
  const wide = computeWalkMinimapSize({ width: 14, depth: 9 }, 180, 150, 90);
  assert.equal(wide.width, 180);
  assert.ok(wide.height < 150 && wide.height >= 90, `h = ${wide.height}`);
  const tall = computeWalkMinimapSize({ width: 4, depth: 30 }, 180, 150, 90);
  assert.equal(tall.height, 150);
  assert.equal(tall.width, 90, 'узкий план не сжимает карту меньше минимума');

  const t = computeWalkMinimapTransform({ width: 14, depth: 9 }, wide, 12);
  const a = worldToMinimap(t, -7.5, -5);
  const b = worldToMinimap(t, 7.5, 5);
  assert.ok(a.px >= 12 - 1e-9 && a.py >= 12 - 1e-9);
  assert.ok(b.px <= wide.width - 12 + 1e-9 && b.py <= wide.height - 12 + 1e-9);
});

test('мини-карта: масштабная линейка — круглая длина не длиннее предела', () => {
  assert.deepEqual(pickWalkScaleBar(10, 44), { meters: 2, px: 20 });
  assert.deepEqual(pickWalkScaleBar(4, 44), { meters: 10, px: 40 });
  const tiny = pickWalkScaleBar(200, 44);
  assert.equal(tiny.meters, 0.2);
  assert.ok(tiny.px <= 44);
});

test('мини-карта: помещение под наблюдателем, вложенное — приоритетнее', () => {
  const big = [
    { x: 0, z: 0 },
    { x: 10, z: 0 },
    { x: 10, z: 10 },
    { x: 0, z: 10 },
  ];
  const small = [
    { x: 1, z: 1 },
    { x: 3, z: 1 },
    { x: 3, z: 3 },
    { x: 1, z: 3 },
  ];
  assert.equal(findWalkRoomIndex([big, small], 2, 2), 1);
  assert.equal(findWalkRoomIndex([big, small], 6, 6), 0);
  assert.equal(findWalkRoomIndex([big, small], 12, 6), -1);
});

// ── Стрелки направлений, плавный переход, потолок, линейка ──────────────────

const DOOR: Opening = {
  id: 'd',
  wallId: 'mid',
  type: 'door',
  positionRatio: 0.5,
  widthMeters: 0.9,
  heightMeters: 2.1,
  sillHeightMeters: 0,
};

/** Две комнаты 6 × 4 м друг над другом, между ними стена z = 0 с дверью посередине */
function twoRooms(openings: Opening[] = [DOOR]) {
  const floor = floorOf(
    [
      wall('top', -3, -4, 3, -4),
      wall('bottom', -3, 4, 3, 4),
      wall('left', -3, -4, -3, 4),
      wall('right', 3, -4, 3, 4),
      wall('mid', -3, 0, 3, 0),
    ],
    openings,
  );
  return {
    floor,
    boxes: buildWalkObstacles(floor, BOUNDS, 1),
    doors: buildWalkDoors(floor, BOUNDS, 1),
  };
}

test('walkFreeDistance: расстояние до стены с учётом радиуса тела', () => {
  const boxes = buildWalkObstacles(floorOf([wall('w', -5, 0, 5, 0, 0.2)]), BOUNDS, 1);
  const free = walkFreeDistance(0, 3, 0, -1, boxes, 10);
  // До оси стены 3 м, минус полутолщина 0.1 и радиус тела (с допуском 2 см)
  assert.ok(Math.abs(free - (3 - 0.1 - WALK_BODY_RADIUS_METERS)) < 0.03, `free = ${free}`);
  assert.equal(walkFreeDistance(0, 3, 0, 1, boxes, 10), 10, 'от стены — свободно');
  assert.equal(walkFreeDistance(0, 3, 1, 0, boxes, 4), 4, 'вдоль стены — свободно');
  // Наблюдатель, упёршийся в стену, может отойти от неё
  const touching = 0.1 + WALK_BODY_RADIUS_METERS;
  assert.equal(walkFreeDistance(0, touching, 0, 1, boxes, 2), 2);
  assert.ok(walkFreeDistance(0, touching, 0, -1, boxes, 2) < 0.05);
});

test('computeWalkAxisAngle: стрелки идут вдоль стен, в том числе повёрнутых', () => {
  const straight = buildWalkObstacles(
    floorOf([wall('a', 0, 0, 6, 0), wall('b', 0, 0, 0, 4)]),
    BOUNDS,
    1,
  );
  const a0 = computeWalkAxisAngle(straight);
  assert.ok(Math.min(a0, Math.PI / 2 - a0) < 1e-6, `угол ${a0}`);

  const tilt = Math.PI / 6;
  const rotated = buildWalkObstacles(
    floorOf([
      wall('a', 0, 0, 6 * Math.cos(tilt), 6 * Math.sin(tilt)),
      wall('b', 0, 0, -4 * Math.sin(tilt), 4 * Math.cos(tilt)),
    ]),
    BOUNDS,
    1,
  );
  assert.ok(Math.abs(computeWalkAxisAngle(rotated) - tilt) < 1e-6);
  assert.equal(computeWalkAxisAngle([]), 0);
});

test('computeWalkArrows: в центре комнаты — четыре направления, у стены — без стрелки в стену', () => {
  const { boxes } = twoRooms([]);
  const centre = computeWalkArrows({ x: 0, z: 2 }, boxes, [], 0);
  assert.equal(centre.length, 4);
  assert.ok(centre.every((a) => a.kind === 'axis' && a.waypoints.length === 1));
  // Шаг не длиннее 2 м и не дальше свободного места (до стены z = 0 всего ~1.7 м)
  const up = centre.find((a) => a.dirZ < -0.9)!;
  const stepUp = 2 - up.waypoints[0].z;
  assert.ok(stepUp > 1.5 && stepUp < 1.71, `шаг к стене ${stepUp}`);
  const right = centre.find((a) => a.dirX > 0.9)!;
  assert.ok(Math.abs(right.waypoints[0].x - WALK_ARROW_STEP_METERS) < 1e-9);

  const atWall = computeWalkArrows({ x: 0, z: 0.1 + WALK_BODY_RADIUS_METERS }, boxes, [], 0);
  assert.equal(atWall.length, 3);
  assert.ok(!atWall.some((a) => a.dirZ < -0.9), 'в стену идти некуда');

  // «Сквозь стены»: все четыре направления на полный шаг
  const ghost = computeWalkArrows({ x: 0, z: 0.3 }, null, [], 0);
  assert.equal(ghost.length, 4);
});

test('computeWalkArrows: стрелка в видимую дверь ведёт на другую сторону стены', () => {
  const { boxes, doors } = twoRooms();
  assert.equal(doors.length, 1);
  assert.ok(Math.abs(doors[0].x) < 1e-9 && Math.abs(doors[0].z) < 1e-9);
  assert.ok(Math.abs(doors[0].width - 0.9) < 1e-9);

  const arrows = computeWalkArrows({ x: 1, z: 2.5 }, boxes, doors, 0);
  const door = arrows.find((a) => a.kind === 'door');
  assert.ok(door, 'дверь видна из комнаты');
  assert.equal(door.waypoints.length, 2);
  assert.ok(door.waypoints[0].z > 0, 'сначала подходим к двери со своей стороны');
  assert.ok(door.waypoints[1].z < -0.5, 'затем выходим в соседнюю комнату');
  assert.ok(door.dirZ < 0 && door.dirX < 0, 'стрелка смотрит на дверь');
  // Направление «вверх» (к стене с дверью) не дублируется отдельной стрелкой, если совпадает с дверью
  const straight = computeWalkArrows({ x: 0, z: 2.5 }, boxes, doors, 0);
  assert.equal(straight.filter((a) => a.dirZ < -0.9).length, 1);
  assert.equal(straight.find((a) => a.dirZ < -0.9)!.kind, 'door');

  // Переход по точкам стрелки действительно приводит в соседнюю комнату
  let pos = { x: 1, z: 2.5 };
  for (const target of door.waypoints) {
    for (let i = 0; i < 600; i += 1) {
      const step = glideWalk(pos.x, pos.z, target, 1 / 60, boxes);
      pos = { x: step.x, z: step.z };
      assert.ok(!step.blocked, 'по пути к двери ничего не мешает');
      if (step.arrived) break;
    }
  }
  assert.ok(pos.z < -0.5 && Math.abs(pos.x) < 0.05, `оказались за дверью: ${pos.x}, ${pos.z}`);
});

test('computeWalkArrows: дверь за углом или за мебелью стрелкой не показывается', () => {
  const blocker: FloorObject = {
    id: 'o',
    kind: 'shelf',
    position: { x: 0, y: 1 },
    rotationRadians: 0,
    widthMeters: 2,
    depthMeters: 0.5,
    heightMeters: 1.8,
  };
  const floor = floorOf(twoRooms().floor.walls, [DOOR], [blocker]);
  const boxes = buildWalkObstacles(floor, BOUNDS, 1);
  const doors = buildWalkDoors(floor, BOUNDS, 1);
  const arrows = computeWalkArrows({ x: 0, z: 3 }, boxes, doors, 0);
  assert.ok(!arrows.some((a) => a.kind === 'door'));

  // Окно проходом не считается
  const win: Opening = { ...DOOR, id: 'n', type: 'window', sillHeightMeters: 0.9 };
  assert.equal(buildWalkDoors(floorOf(twoRooms().floor.walls, [win]), BOUNDS, 1).length, 0);
});

test('glideWalk: плавно доходит до точки и сообщает, если путь закрыт', () => {
  let pos = { x: 0, z: 0 };
  let frames = 0;
  for (; frames < 600; frames += 1) {
    const step = glideWalk(pos.x, pos.z, { x: 3, z: 4 }, 1 / 60, null);
    pos = { x: step.x, z: step.z };
    if (step.arrived) break;
  }
  assert.ok(Math.hypot(pos.x - 3, pos.z - 4) < 0.04);
  assert.ok(frames > 30 && frames < 240, `переход занял ${frames} кадров`);
  assert.equal(glideWalk(3, 4, { x: 3, z: 4 }, 1 / 60, null).arrived, true);

  const boxes = buildWalkObstacles(floorOf([wall('w', -5, 0, 5, 0, 0.2)]), BOUNDS, 1);
  const touching = 0.1 + WALK_BODY_RADIUS_METERS;
  const stuck = glideWalk(0, touching, { x: 0, z: -3 }, 1 / 60, boxes);
  assert.equal(stuck.blocked, true);
  assert.equal(stuck.arrived, false);
  assert.ok(stuck.z > 0);
});

test('computeWalkCeiling: потолок накрывает все стены на высоте самой высокой', () => {
  assert.equal(computeWalkCeiling(floorOf([]), BOUNDS, 1), null);
  const high = { ...wall('h', 0, 0, 6, 0, 0.3), heightMeters: 4.2 };
  const c = computeWalkCeiling(floorOf([high, wall('b', 0, 0, 0, 5, 0.2)]), BOUNDS, 1)!;
  assert.equal(c.y, 4.2);
  assert.ok(Math.abs(c.minX + 0.15) < 1e-9 && Math.abs(c.maxX - 6.15) < 1e-9);
  assert.ok(Math.abs(c.minZ + 0.15) < 1e-9 && Math.abs(c.maxZ - 5.15) < 1e-9);

  const low = { ...wall('l', 0, 0, 4, 0), heightMeters: 1.2 };
  assert.equal(computeWalkCeiling(floorOf([low]), BOUNDS, 1)!.y, 2.4);
  // Масштаб и центр плана — как у сцены
  const scaled = computeWalkCeiling(floorOf([wall('s', 100, 100, 300, 100, 0.2)]), { centerX: 4, centerZ: 2 }, 0.02)!;
  assert.ok(Math.abs(scaled.minX - (2 - 4 - 0.1)) < 1e-9 && Math.abs(scaled.maxX - (6 - 4 + 0.1)) < 1e-9);
});

test('measureWalkRuler: расстояние по прямой, в плане и перепад высот', () => {
  const m = measureWalkRuler({ x: 0, y: 0, z: 0 }, { x: 3, y: 0, z: 4 });
  assert.deepEqual(m, { distance: 5, horizontal: 5, vertical: 0 });
  const up = measureWalkRuler({ x: 1, y: 0.5, z: 1 }, { x: 1, y: 3, z: 1 });
  assert.ok(Math.abs(up.distance - 2.5) < 1e-9 && up.horizontal === 0 && up.vertical === 2.5);
  const diag = measureWalkRuler({ x: 0, y: 3, z: 0 }, { x: 3, y: 0, z: 4 });
  assert.ok(Math.abs(diag.distance - Math.sqrt(34)) < 1e-9);
  assert.equal(diag.vertical, 3);
});

test('walkBearing: 0 — вверх на мини-карте (−Z), по часовой стрелке', () => {
  assert.ok(Math.abs(walkBearing(0, -1)) < 1e-9);
  assert.ok(Math.abs(walkBearing(1, 0) - Math.PI / 2) < 1e-9);
  assert.ok(Math.abs(Math.abs(walkBearing(0, 1)) - Math.PI) < 1e-9);
  // Азимут взгляда наблюдателя равен −yaw
  const d = walkDirection(0.6);
  assert.ok(Math.abs(walkBearing(d.x, d.z) + 0.6) < 1e-9);
});
