import test from 'node:test';
import assert from 'node:assert/strict';
import {
  classifyGap,
  findOpeningsAlongWall,
  hasDoorArc,
  isCorridorGap,
  hasWindowLines,
  type MaskView,
  type OpeningSearchOptions,
  type WallAxis,
} from './openingDetector';

const W = 300;
const H = 160;

function blank(): MaskView {
  return { mask: new Uint8Array(W * H), width: W, height: H };
}
function rect(view: MaskView, x0: number, y0: number, w: number, h: number) {
  for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) view.mask[y * W + x] = 1;
}
function arc(view: MaskView, cx: number, cy: number, r: number, from: number, to: number) {
  for (let a = from; a <= to; a += 0.2) {
    const rad = (a * Math.PI) / 180;
    view.mask[Math.round(cy + Math.sin(rad) * r) * W + Math.round(cx + Math.cos(rad) * r)] = 1;
  }
}

/** Горизонтальная залитая стена y = 60..69 (ось y = 64.5), x = 20..279 */
const axis: WallAxis = { x1: 20, y1: 64.5, x2: 279, y2: 64.5, thickness: 10 };
const options: OpeningSearchOptions = { minWidthPx: 8, maxWidthPx: 120, maxPlainGapPx: 45, allowPlainGaps: true };

test('дверь с дугой открывания классифицируется как door-arc', () => {
  const view = blank();
  rect(view, 20, 60, 100, 10);
  rect(view, 160, 60, 120, 10); // проём x = 120..159 (40 px)
  rect(view, 120, 70, 2, 40); // створка от откоса вниз
  arc(view, 120, 70, 40, 0, 90); // дуга от конца створки ко второму откосу
  assert.equal(hasDoorArc(view, axis, 100, 140), true);
  const found = findOpeningsAlongWall(view, axis, options);
  assert.equal(found.length, 1);
  assert.equal(found[0].type, 'door');
  assert.equal(found[0].evidence, 'door-arc');
  assert.ok(Math.abs(found[0].endAlong - found[0].startAlong - 40) <= 1);
});

test('окно с тремя линиями остекления классифицируется как window-lines', () => {
  const view = blank();
  rect(view, 20, 60, 100, 10);
  rect(view, 180, 60, 100, 10); // проём x = 120..179 (60 px)
  rect(view, 120, 60, 60, 1);
  rect(view, 120, 64, 60, 2);
  rect(view, 120, 68, 60, 2);
  assert.equal(hasWindowLines(view, axis, 100, 160), true);
  const found = findOpeningsAlongWall(view, axis, options);
  assert.equal(found.length, 1);
  assert.equal(found[0].type, 'window');
  assert.equal(found[0].evidence, 'window-lines');
});

test('чистый разрыв правдоподобной ширины — дверь по признаку gap; слишком широкий разрыв отклоняется', () => {
  const view = blank();
  rect(view, 20, 60, 100, 10);
  rect(view, 150, 60, 130, 10); // разрыв 30 px
  const found = findOpeningsAlongWall(view, axis, options);
  assert.equal(found.length, 1);
  assert.equal(found[0].evidence, 'gap');
  const strict = findOpeningsAlongWall(view, axis, { ...options, allowPlainGaps: false });
  assert.equal(strict.length, 0, 'Без разрешения «чистых» разрывов проём не создаётся');

  const wide = blank();
  rect(wide, 20, 60, 60, 10);
  rect(wide, 200, 60, 80, 10); // разрыв 120 px > maxPlainGapPx
  assert.equal(findOpeningsAlongWall(wide, axis, options).length, 0);
});

test('сплошная стена без разрывов проёмов не содержит', () => {
  const view = blank();
  rect(view, 20, 60, 260, 10);
  assert.equal(findOpeningsAlongWall(view, axis, options).length, 0);
});

test('широкое окно (витрина) допускается до maxWindowWidthPx, а такой же широкий пустой разрыв — нет', () => {
  const view = blank();
  rect(view, 20, 60, 50, 10);
  rect(view, 230, 60, 50, 10); // проём x = 70..229 (160 px)
  const narrow: OpeningSearchOptions = { ...options, maxWidthPx: 60, maxWindowWidthPx: 170 };
  assert.equal(findOpeningsAlongWall(view, axis, narrow).length, 0, 'пустой разрыв шире двери — не проём');
  rect(view, 70, 60, 160, 1);
  rect(view, 70, 64, 160, 2);
  rect(view, 70, 68, 160, 2);
  const found = findOpeningsAlongWall(view, axis, narrow);
  assert.equal(found.length, 1);
  assert.equal(found[0].type, 'window');
  assert.equal(findOpeningsAlongWall(view, axis, { ...narrow, maxWindowWidthPx: 100 }).length, 0);
});

test('на плане с заливкой помещений разрыв с чистым листом по обе стороны — коридор, а не дверь', () => {
  const view = blank();
  rect(view, 20, 60, 100, 10);
  rect(view, 150, 60, 130, 10); // разрыв x = 120..149 (30 px)
  const paper = new Uint8Array(W * H).fill(1);
  view.paper = paper;
  // Без заливки по сторонам разрыва — коридор между двумя блоками
  assert.equal(isCorridorGap(view, axis, 119.5, 149.5), true);
  assert.equal(classifyGap(view, axis, 119.5, 149.5, options), null);
  assert.equal(findOpeningsAlongWall(view, axis, options).length, 0);
  // Над стеной залитое помещение (класс 2) — это дверь из помещения в коридор
  for (let y = 0; y < 60; y++) for (let x = 0; x < W; x++) paper[y * W + x] = 2;
  assert.equal(isCorridorGap(view, axis, 119.5, 149.5), false);
  assert.deepEqual(classifyGap(view, axis, 119.5, 149.5, options), { type: 'door', evidence: 'gap' });
  // Без маски листа (чёрно-белый чертёж) признак «коридор» не применяется
  delete view.paper;
  assert.equal(isCorridorGap(view, axis, 119.5, 149.5), false);
});

test('дуга двери не подтверждается сплошной заливкой (пиктограмма, штриховка лестницы)', () => {
  const view = blank();
  rect(view, 20, 60, 100, 10);
  rect(view, 150, 60, 130, 10);
  // Сплошной блок под разрывом: любая «дуга» проходит по чернилам, но внутри неё тоже чернила
  rect(view, 110, 70, 60, 50);
  assert.equal(hasDoorArc(view, axis, 119.5, 149.5), false);
});
