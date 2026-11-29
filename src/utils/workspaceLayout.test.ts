import test from 'node:test';
import assert from 'node:assert/strict';
import {
  computeSidebarDragOutcome,
  computeSplitRatio,
  parseLiveNumberDraft,
} from './workspaceLayout';

test('computeSidebarDragOutcome сворачивает левый и правый сайдбар при перетаскивании к краю', () => {
  const leftCollapse = computeSidebarDragOutcome({
    side: 'left',
    wasPinned: true,
    startX: 248,
    currentX: 80,
    containerLeft: 0,
    containerWidth: 1440,
    currentWidth: 248,
    startedFromEdgeStrip: false,
  });
  assert.equal(leftCollapse.pinned, false);
  assert.equal(leftCollapse.willCollapse, true);

  const rightCollapse = computeSidebarDragOutcome({
    side: 'right',
    wasPinned: true,
    startX: 1160,
    currentX: 1360,
    containerLeft: 0,
    containerWidth: 1440,
    currentWidth: 280,
    startedFromEdgeStrip: false,
  });
  assert.equal(rightCollapse.pinned, false);
  assert.equal(rightCollapse.willCollapse, true);
});

test('computeSidebarDragOutcome изменяет ширину закреплённого сайдбара в пределах 200..380 px', () => {
  const resized = computeSidebarDragOutcome({
    side: 'left',
    wasPinned: true,
    startX: 248,
    currentX: 310,
    containerLeft: 0,
    containerWidth: 1440,
    currentWidth: 248,
    startedFromEdgeStrip: false,
  });
  assert.equal(resized.pinned, true);
  assert.equal(resized.width, 310);

  const clampedMax = computeSidebarDragOutcome({
    side: 'left',
    wasPinned: true,
    startX: 248,
    currentX: 520,
    containerLeft: 0,
    containerWidth: 1440,
    currentWidth: 248,
    startedFromEdgeStrip: false,
  });
  assert.equal(clampedMax.pinned, true);
  assert.equal(clampedMax.width, 380);
});

test('computeSidebarDragOutcome возвращает скрытый/всплывающий сайдбар в фиксированное состояние при вытягивании', () => {
  const repinFromEdge = computeSidebarDragOutcome({
    side: 'left',
    wasPinned: false,
    startX: 4,
    currentX: 140,
    containerLeft: 0,
    containerWidth: 1440,
    currentWidth: 248,
    startedFromEdgeStrip: true,
  });
  assert.equal(repinFromEdge.pinned, true);
  assert.equal(repinFromEdge.width, 200);

  const repinHoveredRight = computeSidebarDragOutcome({
    side: 'right',
    wasPinned: false,
    startX: 1160,
    currentX: 1120,
    containerLeft: 0,
    containerWidth: 1440,
    currentWidth: 280,
    startedFromEdgeStrip: false,
  });
  assert.equal(repinHoveredRight.pinned, true);
  assert.equal(repinHoveredRight.width, 320);
});

test('computeSplitRatio ограничивает долю ширины 2D и 3D видов диапазоном 20%..80%', () => {
  assert.equal(computeSplitRatio(500, 0, 1000), 0.5);
  assert.equal(computeSplitRatio(50, 0, 1000), 0.2);
  assert.equal(computeSplitRatio(950, 0, 1000), 0.8);
  assert.equal(computeSplitRatio(400, 100, 1000), 0.3);
});

test('parseLiveNumberDraft динамически парсит числа и безопасно игнорирует незавершённый ввод', () => {
  assert.equal(parseLiveNumberDraft('2.45', 0.1), 2.45);
  assert.equal(parseLiveNumberDraft('1,8', 0.1), 1.8);
  assert.equal(parseLiveNumberDraft('', 0.1), null);
  assert.equal(parseLiveNumberDraft('0', 0.1), null);
  assert.equal(parseLiveNumberDraft('-', 0.1), null);
});
