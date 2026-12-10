import test from 'node:test';
import assert from 'node:assert/strict';
import { detectRooms } from '../geometry/rooms';
import type { Point2D, RecognitionProposal, Wall } from '../model/types';
import { buildSyntheticPlan, buildSyntheticPlans, type SyntheticPlan } from './syntheticPlans';
import { detectWallsFromImageData } from './wallDetector';

/**
 * Сквозная проверка распознавания на синтетических планах с эталонной разметкой:
 * каждая эталонная стена найдена (оба конца в пределах допуска), лишних стен нет,
 * проёмы найдены с правильным типом, а замкнутые помещения совпадают с эталоном.
 */

function detect(plan: SyntheticPlan): RecognitionProposal {
  return detectWallsFromImageData({
    rgba: plan.rgba.slice(),
    width: plan.width,
    height: plan.height,
    originalWidthPx: plan.width,
    originalHeightPx: plan.height,
    mode: 'balanced',
  });
}

function endpointDistance(a: { start: Point2D; end: Point2D }, b: { start: Point2D; end: Point2D }): number {
  const d = (p: Point2D, q: Point2D) => Math.hypot(p.x - q.x, p.y - q.y);
  return Math.min(Math.max(d(a.start, b.start), d(a.end, b.end)), Math.max(d(a.start, b.end), d(a.end, b.start)));
}

function toWalls(items: Array<{ start: Point2D; end: Point2D }>): Wall[] {
  return items.map((s, i) => ({
    id: `w${i}`,
    start: s.start,
    end: s.end,
    thicknessMeters: 0.15,
    heightMeters: 3,
  }));
}

test('синтетические планы детерминированы и содержат эталон', () => {
  const a = buildSyntheticPlans();
  const b = buildSyntheticPlans();
  assert.equal(a.length, 14);
  for (let i = 0; i < a.length; i++) {
    assert.equal(a[i].id, b[i].id);
    assert.deepEqual(a[i].walls, b[i].walls);
    assert.ok(a[i].rgba.length === a[i].width * a[i].height * 4);
    assert.ok(a[i].walls.length > 0);
  }
});

for (const plan of buildSyntheticPlans()) {
  test(`распознавание плана «${plan.titleRu}» (${plan.id}) совпадает с эталоном`, () => {
    const proposal = detect(plan);

    // Стены: взаимно-однозначное соответствие по концам
    const unmatched = [...proposal.segments];
    for (const truth of plan.walls) {
      const tol = Math.max(10, truth.thicknessPx * 1.5);
      const idx = unmatched.findIndex((s) => endpointDistance(s, truth) <= tol);
      assert.ok(idx >= 0, `Не найдена стена (${truth.start.x},${truth.start.y})–(${truth.end.x},${truth.end.y})`);
      unmatched.splice(idx, 1);
    }
    assert.equal(unmatched.length, 0, `Лишние стены: ${JSON.stringify(unmatched.map((s) => [s.start, s.end]))}`);

    // Проёмы: тип и положение
    const openings = proposal.openings ?? [];
    assert.equal(openings.length, plan.openings.length, 'Число проёмов не совпадает с эталоном');
    for (const truth of plan.openings) {
      const hit = openings.find((o) => {
        const seg = proposal.segments.find((s) => s.id === o.segmentId)!;
        const x = seg.start.x + (seg.end.x - seg.start.x) * o.positionRatio;
        const y = seg.start.y + (seg.end.y - seg.start.y) * o.positionRatio;
        return Math.hypot(x - truth.center.x, y - truth.center.y) <= Math.max(12, truth.widthPx / 2);
      });
      assert.ok(hit, `Не найден проём ${truth.type} в (${truth.center.x}, ${truth.center.y})`);
      assert.equal(hit.type, truth.type);
      assert.ok(Math.abs(hit.widthPx - truth.widthPx) <= 8, `Ширина проёма ${hit.widthPx} vs ${truth.widthPx}`);
    }

    // Помещения: число и площади (основа точной 3D-модели)
    const calibration = { metersPerUnit: 0.01 };
    const truthRooms = detectRooms(toWalls(plan.walls), calibration).rooms;
    const foundRooms = detectRooms(toWalls(proposal.segments), calibration).rooms;
    assert.equal(foundRooms.length, truthRooms.length, 'Число замкнутых помещений');
    const truthAreas = truthRooms.map((r) => r.areaSceneSq).sort((p, q) => p - q);
    const foundAreas = foundRooms.map((r) => r.areaSceneSq).sort((p, q) => p - q);
    truthAreas.forEach((area, i) => {
      assert.ok(Math.abs(foundAreas[i] - area) / area < 0.03, `Площадь помещения ${foundAreas[i]} vs ${area}`);
    });
  });
}

test('перекошенный скан выравнивается: угол ≈ 1.2° и концы стен в исходных координатах', () => {
  const plan = buildSyntheticPlan('skewed')!;
  const proposal = detect(plan);
  assert.ok(Math.abs((proposal.deskewDegrees ?? 0) - 1.2) < 0.15, `Угол ${proposal.deskewDegrees}`);
  for (const truth of plan.walls) {
    const best = Math.min(...proposal.segments.map((s) => endpointDistance(s, truth)));
    assert.ok(best <= 3, `Ошибка концов ${best.toFixed(2)} px`);
  }
});

test('толщина стены оценивается по растру с точностью ±2 px', () => {
  const plan = buildSyntheticPlan('partitions')!;
  const proposal = detect(plan);
  for (const truth of plan.walls) {
    const seg = proposal.segments.find((s) => endpointDistance(s, truth) <= 10)!;
    assert.ok(Math.abs(seg.estimatedThicknessPx - truth.thicknessPx) <= 2, `${seg.estimatedThicknessPx} vs ${truth.thicknessPx}`);
  }
});
