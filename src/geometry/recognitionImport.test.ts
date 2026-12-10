import test from 'node:test';
import assert from 'node:assert/strict';
import type { DetectedOpening, DetectedWallSegment } from '../model/types';
import { DEFAULT_WALL_THICKNESS_METERS } from '../model/defaults';
import {
  buildRecognizedFloorAdditions,
  reanchorDetectedOpenings,
  recognizedWallThicknessMeters,
} from './recognitionImport';

let counter = 0;
const createId = (prefix: string) => `${prefix}-${++counter}`;

// Стена 400 px; при масштабе 0.01 м/px это 4 м
const segment: DetectedWallSegment = {
  id: 'rec-wall-1',
  start: { x: 100, y: 100 },
  end: { x: 500, y: 100 },
  estimatedThicknessPx: 24,
};
const door: DetectedOpening = {
  id: 'rec-opening-1',
  segmentId: 'rec-wall-1',
  type: 'door',
  positionRatio: 0.3,
  widthPx: 90,
  evidence: 'door-arc',
};
const window: DetectedOpening = {
  id: 'rec-opening-2',
  segmentId: 'rec-wall-1',
  type: 'window',
  positionRatio: 0.75,
  widthPx: 120,
  evidence: 'window-lines',
};

test('толщина стены переводится из пикселей в метры только при известном масштабе', () => {
  assert.equal(recognizedWallThicknessMeters(24, { metersPerUnit: 0.01 }), 0.24);
  assert.equal(recognizedWallThicknessMeters(24, null), DEFAULT_WALL_THICKNESS_METERS);
  assert.equal(recognizedWallThicknessMeters(1, { metersPerUnit: 0.01 }), 0.05, 'нижняя граница');
  assert.equal(recognizedWallThicknessMeters(500, { metersPerUnit: 0.01 }), 1.0, 'верхняя граница');
});

test('при калибровке стена и проёмы переносятся вместе, ширина проёма — в метрах', () => {
  const result = buildRecognizedFloorAdditions([segment], [door, window], { metersPerUnit: 0.01 }, createId);
  assert.equal(result.walls.length, 1);
  assert.equal(result.walls[0].thicknessMeters, 0.24);
  assert.equal(result.openings.length, 2);
  const [d, w] = result.openings;
  assert.equal(d.wallId, result.walls[0].id);
  assert.equal(d.type, 'door');
  assert.equal(d.widthMeters, 0.9);
  assert.equal(d.sillHeightMeters, 0);
  assert.equal(w.type, 'window');
  assert.equal(w.widthMeters, 1.2);
  assert.ok(w.sillHeightMeters > 0);
  assert.deepEqual(result.evidenceCounts, { 'door-arc': 1, 'window-lines': 1, gap: 0 });
  assert.equal(result.openingsSkipped, 0);
});

test('проём, не прошедший валидацию (пересечение), пропускается и учитывается', () => {
  const overlapping: DetectedOpening = { ...door, id: 'rec-opening-3', positionRatio: 0.32 };
  const result = buildRecognizedFloorAdditions([segment], [door, overlapping], { metersPerUnit: 0.01 }, createId);
  assert.equal(result.openings.length, 1);
  assert.equal(result.openingsSkipped, 1);
});

test('без калибровки дверной проём сохраняется разрывом стены, окно пропускается', () => {
  const result = buildRecognizedFloorAdditions([segment], [door, window], null, createId);
  assert.equal(result.openings.length, 0);
  assert.equal(result.doorGapsKept, 1);
  assert.equal(result.openingsSkipped, 1);
  assert.equal(result.walls.length, 2);
  const [left, right] = result.walls;
  // Разрыв 90 px с центром в 0.3 · 400 = 120 px от начала стены: x = 175..265
  assert.ok(Math.abs(left.end.x - 175) < 1e-6);
  assert.ok(Math.abs(right.start.x - 265) < 1e-6);
  assert.equal(right.end.x, 500);
});

test('разрыв уже минимальной ширины проёма не расширяется, а пропускается', () => {
  const narrow: DetectedOpening = { ...door, id: 'rec-opening-9', widthPx: 20, evidence: 'gap' };
  const result = buildRecognizedFloorAdditions([segment], [narrow, window], { metersPerUnit: 0.01 }, createId);
  assert.equal(result.openings.length, 1);
  assert.equal(result.openings[0].type, 'window');
  assert.equal(result.openingsSkipped, 1);
  assert.equal(result.evidenceCounts.gap, 0);
});

test('после сдвига концов стены проём остаётся на своём месте подложки', () => {
  // Дверь в 0.3 исходной стены: x = 100 + 0.3 · 400 = 220
  const extended: DetectedWallSegment = { ...segment, start: { x: 20, y: 100 } };
  const [moved] = reanchorDetectedOpenings([door], [segment], [extended]);
  assert.ok(Math.abs(20 + moved.positionRatio * 480 - 220) < 0.1, 'центр двери остался при x = 220');
  // Стена укорочена так, что окно (x = 400) оказалось за её концом — окно отбрасывается
  const shortened: DetectedWallSegment = { ...segment, end: { x: 380, y: 100 } };
  const kept = reanchorDetectedOpenings([door, window], [segment], [shortened]);
  assert.deepEqual(kept.map((o) => o.id), ['rec-opening-1']);
  // Удалённая стена — её проёмы не переносятся
  assert.deepEqual(reanchorDetectedOpenings([door], [segment], []), []);
});
