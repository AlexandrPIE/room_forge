import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeWheelPanDelta,
  floor2DToWorld3D,
  resolveMetersPerUnit,
  snapWorld3DPoint,
  world3DToFloor2D,
} from './sceneCoords';

test('floor2DToWorld3D и world3DToFloor2D выполняют точное обратное преобразование', () => {
  const bounds = { centerX: 7.5, centerZ: 4.25 };
  const mPerUnit = 0.025;
  const orig = { x: 420, y: 310 };

  const world = floor2DToWorld3D(orig, bounds, mPerUnit);
  assert.ok(Math.abs(world.x - (420 * 0.025 - 7.5)) < 1e-9);
  assert.ok(Math.abs(world.z - (310 * 0.025 - 4.25)) < 1e-9);

  const back = world3DToFloor2D(world.x, world.z, bounds, mPerUnit);
  assert.ok(Math.abs(back.x - orig.x) < 1e-9);
  assert.ok(Math.abs(back.y - orig.y) < 1e-9);
});

test('resolveMetersPerUnit использует 0.01 для некалиброванного чертежа', () => {
  assert.equal(resolveMetersPerUnit(null), 0.01);
  assert.equal(resolveMetersPerUnit({ metersPerUnit: 1 }), 1);
  assert.equal(resolveMetersPerUnit({ metersPerUnit: 0.04 }), 0.04);
});

test('snapWorld3DPoint округляет к шагу 0.25 м при включённой привязке', () => {
  const snapped = snapWorld3DPoint(1.36, -2.63, true, 0.25);
  assert.equal(snapped.x, 1.25);
  assert.equal(snapped.z, -2.75);

  const free = snapWorld3DPoint(1.36, -2.63, false, 0.25);
  assert.equal(free.x, 1.36);
  assert.equal(free.z, -2.63);
});

test('computeWheelPanDelta панорамирует по тачпаду и блокирует pinch-zoom (ctrlKey)', () => {
  assert.equal(
    computeWheelPanDelta({ deltaX: 0, deltaY: -120, deltaMode: 0, ctrlKey: true }),
    null,
  );
  assert.deepEqual(
    computeWheelPanDelta({ deltaX: 18, deltaY: -24, deltaMode: 0, ctrlKey: false }),
    { dx: 18, dy: -24 },
  );
  assert.deepEqual(
    computeWheelPanDelta({ deltaX: 2, deltaY: 3, deltaMode: 1, ctrlKey: false }),
    { dx: 32, dy: 48 },
  );
  assert.equal(
    computeWheelPanDelta({ deltaX: 0, deltaY: 0, deltaMode: 0, ctrlKey: false }),
    null,
  );
});
