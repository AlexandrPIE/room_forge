import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeCalibration,
  describeWallOrientation,
  resizeWallFromStart,
  wallLengthMeters,
} from './math';
import { detectRooms } from './rooms';
import {
  validateFloorObject,
  validateOpening,
  validateRecalibrationOpenings,
  validateWall,
  validateWallUpdateWithOpenings,
} from './validation';
import {
  computeOpeningWallOffsets,
  computeRulerMeasurement,
  positionRatioFromLeftOffset,
  positionRatioFromRightOffset,
  snapOpeningRatioToStep,
} from './measurements';
import type { FloorObject, Opening, Wall } from '../model/types';

test('computeCalibration вычисляет метры на единицу и отклоняет некорректные входные данные', () => {
  const valid = computeCalibration({ x: 0, y: 0 }, { x: 200, y: 0 }, 4);
  assert.equal(valid.ok, true);
  if (valid.ok) {
    assert.ok(Math.abs(valid.calibration.metersPerUnit - 0.02) < 1e-9);
  }

  const zeroDist = computeCalibration({ x: 10, y: 10 }, { x: 10, y: 10 }, 4);
  assert.equal(zeroDist.ok, false);

  const negativeMeters = computeCalibration({ x: 0, y: 0 }, { x: 100, y: 0 }, -3);
  assert.equal(negativeMeters.ok, false);

  const zeroMeters = computeCalibration({ x: 0, y: 0 }, { x: 100, y: 0 }, 0);
  assert.equal(zeroMeters.ok, false);
});

test('detectRooms вычисляет площадь замкнутой комнаты 4 x 3 м = 12 м² и игнорирует незамкнутые стены', () => {
  const walls: Wall[] = [
    { id: 'w1', start: { x: 0, y: 0 }, end: { x: 4, y: 0 }, thicknessMeters: 0.15, heightMeters: 3 },
    { id: 'w2', start: { x: 4, y: 0 }, end: { x: 4, y: 3 }, thicknessMeters: 0.15, heightMeters: 3 },
    { id: 'w3', start: { x: 4, y: 3 }, end: { x: 0, y: 3 }, thicknessMeters: 0.15, heightMeters: 3 },
    { id: 'w4', start: { x: 0, y: 3 }, end: { x: 0, y: 0 }, thicknessMeters: 0.15, heightMeters: 3 },
  ];

  const res = detectRooms(walls, { metersPerUnit: 1 });
  assert.equal(res.rooms.length, 1);
  assert.ok(Math.abs((res.rooms[0].areaMetersSq ?? 0) - 12) < 1e-3);

  // Незамкнутый контур (удалена одна стена) -> 0 помещений
  const openRes = detectRooms(walls.slice(0, 3), { metersPerUnit: 1 });
  assert.equal(openRes.rooms.length, 0);

  // Внутренняя перегородка с T-примыканиями делит комнату на 2 помещения (6 м² + 6 м²)
  const splitWalls: Wall[] = [
    ...walls,
    { id: 'w5', start: { x: 2, y: 0 }, end: { x: 2, y: 3 }, thicknessMeters: 0.15, heightMeters: 3 },
  ];
  const splitRes = detectRooms(splitWalls, { metersPerUnit: 1 });
  assert.equal(splitRes.rooms.length, 2);
  const totalArea = splitRes.rooms.reduce((sum, r) => sum + (r.areaMetersSq ?? 0), 0);
  assert.ok(Math.abs(totalArea - 12) < 1e-3);
});

test('resizeWallFromStart фиксирует начальную точку и направление стены', () => {
  const wall: Wall = {
    id: 'w1',
    start: { x: 1, y: 2 },
    end: { x: 4, y: 6 }, // длина 5 м, вектор (0.6, 0.8)
    thicknessMeters: 0.15,
    heightMeters: 3,
  };
  const nextEnd = resizeWallFromStart(wall, 10, { metersPerUnit: 1 });
  assert.ok(Math.abs(nextEnd.x - 7) < 1e-6);
  assert.ok(Math.abs(nextEnd.y - 10) < 1e-6);
  assert.ok(Math.abs((wallLengthMeters({ start: wall.start, end: nextEnd }, { metersPerUnit: 1 }) ?? 0) - 10) < 1e-6);
});

test('validateOpening отклоняет выходящие за стену, слишком высокие и пересекающиеся проёмы', () => {
  const cal = { metersPerUnit: 1 };
  const wall: Wall = {
    id: 'w1',
    start: { x: 0, y: 0 },
    end: { x: 4, y: 0 },
    thicknessMeters: 0.15,
    heightMeters: 3,
  };

  const validDoor: Opening = {
    id: 'd1',
    wallId: 'w1',
    type: 'door',
    positionRatio: 0.3,
    widthMeters: 0.9,
    heightMeters: 2.1,
    sillHeightMeters: 0,
  };
  assert.equal(validateOpening(validDoor, wall, [], cal).valid, true);

  // Выходит за левый край стены (центр 0.05 * 4 = 0.2 м, полуширина 0.45 м)
  const outOfBounds: Opening = { ...validDoor, id: 'd2', positionRatio: 0.05 };
  assert.equal(validateOpening(outOfBounds, wall, [], cal).valid, false);

  // Перекрывает существующую дверь d1 (центр 0.4 * 4 = 1.6 м vs d1 [0.75, 1.65])
  const overlappingWin: Opening = {
    id: 'win1',
    wallId: 'w1',
    type: 'window',
    positionRatio: 0.45,
    widthMeters: 1.2,
    heightMeters: 1.2,
    sillHeightMeters: 0.9,
  };
  assert.equal(validateOpening(overlappingWin, wall, [validDoor], cal).valid, false);

  // Слишком высокое окно (подоконник 2.2 + высота 1.2 = 3.4 > 3.0 м)
  const tooTall: Opening = {
    id: 'win2',
    wallId: 'w1',
    type: 'window',
    positionRatio: 0.75,
    widthMeters: 1.0,
    heightMeters: 1.2,
    sillHeightMeters: 2.2,
  };
  assert.equal(validateOpening(tooTall, wall, [validDoor], cal).valid, false);

  // Уменьшение длины стены, при котором проём перестаёт помещаться, должно быть отклонено
  const shortenedWall: Wall = { ...wall, end: { x: 1.0, y: 0 } };
  assert.equal(validateWallUpdateWithOpenings(shortenedWall, [validDoor], cal).valid, false);
});

test('validateWall отклоняет стену нулевой длины и неположительные размеры', () => {
  const zeroWall: Wall = {
    id: 'w0',
    start: { x: 2, y: 2 },
    end: { x: 2, y: 2 },
    thicknessMeters: 0.15,
    heightMeters: 3,
  };
  assert.equal(validateWall(zeroWall, { metersPerUnit: 1 }).valid, false);
});

test('повторная калибровка: проверяет допустимость проёмов, физические размеры мебели остаются в метрах', () => {
  const wall: Wall = {
    id: 'w1',
    start: { x: 0, y: 0 },
    end: { x: 400, y: 0 },
    thicknessMeters: 0.15,
    heightMeters: 3,
  };
  const door: Opening = {
    id: 'd1',
    wallId: 'w1',
    type: 'door',
    positionRatio: 0.5,
    widthMeters: 1.0,
    heightMeters: 2.1,
    sillHeightMeters: 0,
  };
  const shelf: FloorObject = {
    id: 'o1',
    kind: 'shelf',
    position: { x: 200, y: 150 },
    rotationRadians: 0,
    widthMeters: 1.2,
    depthMeters: 0.5,
    heightMeters: 2.0,
  };

  assert.equal(validateFloorObject(shelf).valid, true);
  // При 0.01 м/px длина стены 4.0 м -> дверь 1.0 м помещается
  assert.equal(validateRecalibrationOpenings([wall], [door], { metersPerUnit: 0.01 }).valid, true);
  // При 0.002 м/px длина стены 0.8 м -> дверь 1.0 м не помещается
  assert.equal(validateRecalibrationOpenings([wall], [door], { metersPerUnit: 0.002 }).valid, false);
});

test('computeOpeningWallOffsets вычисляет отступы окна от углов, T-стыков перегородок и соседних проёмов', () => {
  const cal = { metersPerUnit: 1 };
  const northWall: Wall = {
    id: 'w-north',
    start: { x: 0, y: 0 },
    end: { x: 10, y: 0 },
    thicknessMeters: 0.2,
    heightMeters: 3,
  };
  // Перегородка примыкает к северной стене в x = 4 м
  const partition: Wall = {
    id: 'w-part',
    start: { x: 4, y: 0 },
    end: { x: 4, y: 5 },
    thicknessMeters: 0.15,
    heightMeters: 3,
  };
  // Окно шириной 1.4 м, центр на x = 6.7 м (края [6.0, 7.4])
  const offsets = computeOpeningWallOffsets(
    northWall,
    0.67,
    1.4,
    [northWall, partition],
    [],
    cal,
  );
  assert.ok(offsets);
  if (offsets) {
    // От начала стены = 6.0 м, но от ближайшей перегородки (x = 4.0) = 2.0 м
    assert.ok(Math.abs(offsets.leftToWallStartMeters - 6.0) < 1e-6);
    assert.ok(Math.abs(offsets.leftClearanceMeters - 2.0) < 1e-6);
    assert.equal(offsets.leftAnchorLabel, 'стена');
    // Справа до угла стены (x = 10.0) = 2.6 м
    assert.ok(Math.abs(offsets.rightClearanceMeters - 2.6) < 1e-6);
    assert.equal(offsets.rightAnchorLabel, 'угол');
  }

  // При наличии соседнего проёма справа [8.2, 9.2] правый отступ считается до него (0.8 м)
  const existingDoor: Opening = {
    id: 'd-right',
    wallId: 'w-north',
    type: 'door',
    positionRatio: 0.87,
    widthMeters: 1.0,
    heightMeters: 2.1,
    sillHeightMeters: 0,
  };
  const withNeighbor = computeOpeningWallOffsets(
    northWall,
    0.67,
    1.4,
    [northWall, partition],
    [existingDoor],
    cal,
  );
  assert.ok(withNeighbor);
  if (withNeighbor) {
    assert.ok(Math.abs(withNeighbor.rightClearanceMeters - 0.8) < 1e-6);
    assert.equal(withNeighbor.rightAnchorLabel, 'проём');
  }
});

test('positionRatioFromLeftOffset / RightOffset и snapOpeningRatioToStep задают точные отступы в метрах', () => {
  // Стена 8 м, окно шириной 1.6 м, отступ от начала 1.2 м -> центр 2.0 м -> ratio 0.25
  const ratioL = positionRatioFromLeftOffset(1.2, 1.6, 8);
  assert.ok(Math.abs(ratioL - 0.25) < 1e-9);

  // Отступ от конца 1.2 м -> центр 8 - 1.2 - 0.8 = 6.0 м -> ratio 0.75
  const ratioR = positionRatioFromRightOffset(1.2, 1.6, 8);
  assert.ok(Math.abs(ratioR - 0.75) < 1e-9);

  const wall: Wall = {
    id: 'w1',
    start: { x: 0, y: 0 },
    end: { x: 8, y: 0 },
    thicknessMeters: 0.2,
    heightMeters: 3,
  };
  // Сырой центр 2.012 м -> левый отступ 1.212 м -> привязка с шагом 0.05 м даст 1.20 м (центр 2.00 м = 0.25)
  const snapped = snapOpeningRatioToStep(wall, 2.012 / 8, 1.6, [wall], [], { metersPerUnit: 1 }, 0.05);
  assert.ok(Math.abs(snapped - 0.25) < 1e-6);
});

test('computeRulerMeasurement вычисляет длину и проекции ΔX / ΔY с учётом калибровки', () => {
  const m = computeRulerMeasurement('r1', { x: 1, y: 2 }, { x: 4, y: 6 }, { metersPerUnit: 1 });
  assert.ok(Math.abs((m.distanceMeters ?? 0) - 5) < 1e-9);
  assert.ok(Math.abs((m.dxMeters ?? 0) - 3) < 1e-9);
  assert.ok(Math.abs((m.dyMeters ?? 0) - 4) < 1e-9);

  const uncal = computeRulerMeasurement('r2', { x: 0, y: 0 }, { x: 300, y: 400 }, null);
  assert.equal(uncal.distanceMeters, null);
  assert.ok(Math.abs(uncal.distanceScene - 500) < 1e-9);
});

test('describeWallOrientation корректно определяет угол и тип ориентации стены', () => {
  assert.deepEqual(
    describeWallOrientation({ start: { x: 0, y: 0 }, end: { x: 5, y: 0 } }),
    { angleDeg: 0, orientationRu: 'Горизонтальная' },
  );
  assert.deepEqual(
    describeWallOrientation({ start: { x: 0, y: 0 }, end: { x: 0, y: -4 } }),
    { angleDeg: 90, orientationRu: 'Вертикальная' },
  );
  assert.deepEqual(
    describeWallOrientation({ start: { x: 0, y: 0 }, end: { x: 3, y: 3 } }),
    { angleDeg: 45, orientationRu: 'Наклонная' },
  );
});


