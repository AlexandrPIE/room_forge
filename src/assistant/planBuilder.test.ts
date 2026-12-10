import test from 'node:test';
import assert from 'node:assert/strict';
import { detectRooms } from '../geometry/rooms';
import { validateAndParseProject, serializeProject } from '../storage/serializer';
import type { FloorObject, RoomForgeProject } from '../model/types';
import { buildFloorFromSpec, EXTERIOR_WALL_THICKNESS_METERS, INTERIOR_WALL_THICKNESS_METERS } from './planBuilder';
import { parsePlanSpec, type PlanSpec } from './planSpec';

let counter = 0;
const idFactory = (prefix: string) => `${prefix}-${++counter}`;

function parse(raw: unknown): PlanSpec {
  const res = parsePlanSpec(raw);
  assert.ok(res.ok, `описание должно разбираться: ${res.ok ? '' : res.errors.join('; ')}`);
  return res.spec;
}

/** Квартира 9×7 м: гостиная сверху, спальня и санузел снизу */
const APARTMENT = {
  name: 'Квартира',
  rooms: [
    { id: 'living', name: 'Кухня-гостиная', x: 0, y: 0, width: 9, depth: 4 },
    { id: 'bed', name: 'Спальня', x: 0, y: 4, width: 5.5, depth: 3 },
    { id: 'bath', name: 'Санузел', x: 5.5, y: 4, width: 3.5, depth: 3 },
  ],
  doors: [
    { room: 'living', side: 'north' },
    { between: ['living', 'bed'] },
    { between: ['living', 'bath'] },
  ],
  windows: [
    { room: 'living', side: 'north', count: 2 },
    { room: 'bed', side: 'south', count: 1 },
  ],
  items: [
    { kind: 'sofa', room: 'living', placement: 'wall', side: 'west' },
    { kind: 'table', room: 'living', placement: 'center', withChairs: true },
    { kind: 'bed-double', room: 'bed', placement: 'wall', side: 'west' },
    { kind: 'toilet', room: 'bath', placement: 'wall', side: 'east' },
    { kind: 'shower', room: 'bath', placement: 'corner' },
  ],
};

function boxOf(o: FloorObject) {
  const quarter = Math.abs(Math.round(o.rotationRadians / (Math.PI / 2))) % 2 === 1;
  const w = quarter ? o.depthMeters : o.widthMeters;
  const d = quarter ? o.widthMeters : o.depthMeters;
  return { x0: o.position.x - w / 2, y0: o.position.y - d / 2, x1: o.position.x + w / 2, y1: o.position.y + d / 2 };
}

test('parsePlanSpec: привязка к сетке, сдвиг к началу координат, отбрасывание неизвестного', () => {
  const res = parsePlanSpec({
    name: 'Тест',
    rooms: [
      { id: 'a', name: 'A', x: -2.02, y: 1, width: '4,01', depth: 3 },
      { id: 'b', name: 'B', x: 1.99, y: 1, width: 3, depth: 3 },
    ],
    doors: [{ between: ['a', 'zzz'] }],
    windows: [{ room: 'a', side: 'север', count: 99 }],
    items: [
      { kind: 'server-rack', room: 'a' },
      { kind: 'desk', room: 'a', count: 3 },
    ],
  });
  assert.ok(res.ok);
  if (!res.ok) return;
  assert.deepEqual(
    res.spec.rooms.map((r) => [r.x, r.y, r.width, r.depth]),
    [
      [0, 0, 4, 3],
      [4, 0, 3, 3],
    ],
  );
  assert.equal(res.spec.doors.length, 0, 'дверь в несуществующее помещение пропущена');
  assert.equal(res.spec.windows[0].side, 'north');
  assert.equal(res.spec.windows[0].count, 12, 'число окон ограничено');
  assert.equal(res.spec.items.length, 1, 'предмета не из каталога нет');
  assert.equal(res.spec.items[0].placement, 'grid', 'несколько предметов без правила — рядами');
  assert.ok(res.warnings.some((w) => w.includes('server-rack')));
});

test('parsePlanSpec: пустой и некорректный ответ — ошибка', () => {
  assert.equal(parsePlanSpec(null).ok, false);
  assert.equal(parsePlanSpec({ rooms: [] }).ok, false);
  const tiny = parsePlanSpec({ rooms: [{ id: 'a', x: 0, y: 0, width: 0.2, depth: 3 }] });
  assert.equal(tiny.ok, false);
  const dup = parsePlanSpec({
    rooms: [
      { id: 'a', x: 0, y: 0, width: 3, depth: 3 },
      { id: 'a', x: 3, y: 0, width: 3, depth: 3 },
    ],
  });
  assert.equal(dup.ok, false);
});

test('buildFloorFromSpec: стены без дублей, наружные толще внутренних, помещения замкнуты', () => {
  const res = buildFloorFromSpec(parse(APARTMENT), { idFactory });
  assert.deepEqual(res.errors, []);
  const { walls } = res.floor;
  // Внешний контур 9×7 + горизонтальная перегородка на y=4 + вертикальная между спальней и санузлом
  const ext = walls.filter((w) => w.thicknessMeters === EXTERIOR_WALL_THICKNESS_METERS);
  const int = walls.filter((w) => w.thicknessMeters === INTERIOR_WALL_THICKNESS_METERS);
  assert.equal(int.length, 2);
  const extLength = ext.reduce((s, w) => s + Math.hypot(w.end.x - w.start.x, w.end.y - w.start.y), 0);
  assert.ok(Math.abs(extLength - 32) < 1e-6, `периметр наружных стен 32 м, получено ${extLength}`);
  // Никакие две стены не лежат друг на друге
  for (let i = 0; i < walls.length; i++) {
    for (let j = i + 1; j < walls.length; j++) {
      const p = walls[i];
      const q = walls[j];
      const sameH = p.start.y === p.end.y && q.start.y === q.end.y && p.start.y === q.start.y;
      const sameV = p.start.x === p.end.x && q.start.x === q.end.x && p.start.x === q.start.x;
      if (sameH) assert.ok(Math.min(p.end.x, q.end.x) <= Math.max(p.start.x, q.start.x) + 1e-9);
      if (sameV) assert.ok(Math.min(p.end.y, q.end.y) <= Math.max(p.start.y, q.start.y) + 1e-9);
    }
  }
  const detected = detectRooms(walls, res.floor.calibration);
  const areas = detected.rooms.map((r) => Number((r.areaMetersSq ?? 0).toFixed(2))).sort((a, b) => a - b);
  assert.deepEqual(areas, [10.5, 16.5, 36]);
});

test('buildFloorFromSpec: двери на общих стенах, окна на наружных', () => {
  const res = buildFloorFromSpec(parse(APARTMENT), { idFactory });
  assert.equal(res.counts.doors, 3);
  assert.equal(res.counts.windows, 3);
  const wallById = new Map(res.floor.walls.map((w) => [w.id, w]));
  for (const o of res.floor.openings) {
    const wall = wallById.get(o.wallId);
    assert.ok(wall, 'проём привязан к существующей стене');
    assert.ok(o.positionRatio > 0 && o.positionRatio < 1);
    if (o.type === 'window') assert.equal(wall.thicknessMeters, EXTERIOR_WALL_THICKNESS_METERS, 'окно — на наружной стене');
  }
  const interiorDoors = res.floor.openings.filter(
    (o) => o.type === 'door' && wallById.get(o.wallId)!.thicknessMeters === INTERIOR_WALL_THICKNESS_METERS,
  );
  assert.equal(interiorDoors.length, 2);
});

test('buildFloorFromSpec: мебель внутри помещений, без пересечений, спинкой к стене', () => {
  const res = buildFloorFromSpec(parse(APARTMENT), { idFactory });
  const objs = res.floor.objects;
  assert.ok(objs.length >= 5 + 2, 'стол со стульями и остальные предметы расставлены');
  for (let i = 0; i < objs.length; i++) {
    const p = boxOf(objs[i]);
    assert.ok(p.x0 >= 0 && p.y0 >= 0 && p.x1 <= 9 && p.y1 <= 7, `${objs[i].kind} внутри плана`);
    for (let j = i + 1; j < objs.length; j++) {
      const q = boxOf(objs[j]);
      const overlap = p.x0 < q.x1 - 1e-6 && q.x0 < p.x1 - 1e-6 && p.y0 < q.y1 - 1e-6 && q.y0 < p.y1 - 1e-6;
      assert.ok(!overlap, `${objs[i].kind} и ${objs[j].kind} не пересекаются`);
    }
  }
  const bed = objs.find((o) => o.kind === 'bed-double')!;
  assert.ok(Math.abs(bed.rotationRadians - -Math.PI / 2) < 1e-9, 'изголовье кровати у западной стены');
  assert.ok(boxOf(bed).x0 < 0.3, 'кровать прижата к западной стене');
  const sofa = objs.find((o) => o.kind === 'sofa')!;
  assert.ok(boxOf(sofa).x0 < 0.3 && boxOf(sofa).y1 <= 4);
});

test('buildFloorFromSpec: рабочие места рядами со стульями перед столами', () => {
  const spec = parse({
    name: 'Офис',
    rooms: [{ id: 'open', name: 'Опен-спейс', x: 0, y: 0, width: 8, depth: 6 }],
    doors: [{ room: 'open', side: 'south' }],
    windows: [{ room: 'open', side: 'north', count: 3 }],
    items: [{ kind: 'desk', room: 'open', count: 6, placement: 'grid', withChairs: true }],
  });
  const res = buildFloorFromSpec(spec, { idFactory });
  const desks = res.floor.objects.filter((o) => o.kind === 'desk');
  const chairs = res.floor.objects.filter((o) => o.kind === 'chair');
  assert.equal(desks.length, 6);
  assert.equal(chairs.length, 6);
  for (const desk of desks) {
    const chair = chairs.find(
      (c) => Math.abs(c.position.x - desk.position.x) < 1e-6 && c.position.y > desk.position.y,
    );
    assert.ok(chair, 'стул стоит перед столом');
    assert.ok(Math.abs(chair.rotationRadians - Math.PI) < 1e-9, 'стул развёрнут к столу');
  }
  assert.deepEqual(res.skipped, []);
});

test('buildFloorFromSpec: перекрытие помещений — блокирующая ошибка, несмежная дверь — подсказка для исправления', () => {
  const overlap = buildFloorFromSpec(
    parse({
      rooms: [
        { id: 'a', name: 'A', x: 0, y: 0, width: 5, depth: 4 },
        { id: 'b', name: 'B', x: 4, y: 0, width: 4, depth: 4 },
      ],
    }),
    { idFactory },
  );
  assert.equal(overlap.errors.length, 1);
  assert.equal(overlap.floor.walls.length, 0);

  const apart = buildFloorFromSpec(
    parse({
      rooms: [
        { id: 'a', name: 'A', x: 0, y: 0, width: 4, depth: 4 },
        { id: 'b', name: 'B', x: 6, y: 0, width: 4, depth: 4 },
      ],
      doors: [{ between: ['a', 'b'] }],
    }),
    { idFactory },
  );
  assert.deepEqual(apart.errors, []);
  assert.equal(apart.counts.doors, 0);
  assert.equal(apart.repairHints.length, 1);
});

test('buildFloorFromSpec: не поместившаяся мебель попадает в отчёт, а не ставится внахлёст', () => {
  const res = buildFloorFromSpec(
    parse({
      rooms: [{ id: 'wc', name: 'Туалет', x: 0, y: 0, width: 1.5, depth: 1.5 }],
      items: [{ kind: 'bed-double', room: 'wc', placement: 'wall' }],
    }),
    { idFactory },
  );
  assert.equal(res.floor.objects.length, 0);
  assert.ok(res.skipped.some((s) => s.includes('Туалет')));
});

test('buildFloorFromSpec: результат проходит строгую проверку формата .roomforge.json', () => {
  const res = buildFloorFromSpec(parse(APARTMENT), { idFactory });
  const project: RoomForgeProject = { format: 'roomforge', version: 1, name: res.name, floor: res.floor };
  const parsed = validateAndParseProject(serializeProject(project));
  assert.ok(parsed.ok, parsed.ok ? '' : parsed.error);
});
