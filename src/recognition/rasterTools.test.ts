import test from 'node:test';
import assert from 'node:assert/strict';
import { erodeMask, estimateSkewDegrees, normalizeContrast, rotateGray, unrotatePoint } from './rasterTools';

test('normalizeContrast растягивает выцветший чертёж и не трогает контрастный', () => {
  const faded = new Uint8Array(1000).fill(250);
  faded.fill(190, 0, 60); // 6 % «бледных чернил»
  const out = normalizeContrast(faded);
  assert.equal(out.stretched, true);
  assert.equal(out.gray[0], 0);
  assert.equal(out.gray[999], 255);

  const crisp = new Uint8Array(1000).fill(250);
  crisp.fill(20, 0, 60);
  const same = normalizeContrast(crisp);
  assert.equal(same.stretched, false);
  assert.equal(same.gray, crisp);
});

test('estimateSkewDegrees находит наклон линий, unrotatePoint возвращает точки в исходные координаты', () => {
  const w = 400;
  const h = 300;
  const mask = new Uint8Array(w * h);
  const skew = 1.5;
  const t = Math.tan((skew * Math.PI) / 180);
  for (const y0 of [60, 150, 240]) {
    for (let x = 30; x < 370; x++) {
      for (let dy = 0; dy < 6; dy++) mask[Math.round(y0 + dy + (x - 200) * t) * w + x] = 1;
    }
  }
  const est = estimateSkewDegrees(mask, w, h);
  assert.ok(Math.abs(est - skew) < 0.1, `Оценка ${est}`);

  // Ровный чертёж не поворачивается
  const flat = new Uint8Array(w * h);
  for (let x = 30; x < 370; x++) for (let dy = 0; dy < 6; dy++) flat[(100 + dy) * w + x] = 1;
  assert.equal(estimateSkewDegrees(flat, w, h), 0);

  // После выравнивания линия горизонтальна; обратный пересчёт концов попадает на исходную линию
  const gray = new Uint8Array(w * h).fill(255);
  for (let i = 0; i < mask.length; i++) if (mask[i]) gray[i] = 0;
  const rotated = rotateGray(gray, w, h, est);
  const rowInk = (y: number) => {
    let n = 0;
    for (let x = 60; x < 340; x++) if (rotated[y * w + x] < 128) n++;
    return n;
  };
  let bestRow = 0;
  for (let y = 0; y < h; y++) if (rowInk(y) > rowInk(bestRow)) bestRow = y;
  assert.ok(rowInk(bestRow) > 260, 'Строка выровненной линии почти сплошная');
  const p = unrotatePoint(60, bestRow, w, h, est);
  const expectedY = p.x * 0 + (p.x - 200) * t;
  assert.ok([60, 150, 240].some((y0) => Math.abs(p.y - (y0 + expectedY)) < 7));
});

test('erodeMask удаляет тонкие линии и сохраняет ядро толстых', () => {
  const w = 60;
  const h = 40;
  const mask = new Uint8Array(w * h);
  for (let x = 5; x < 55; x++) {
    mask[5 * w + x] = 1; // линия 1 px
    for (let y = 20; y < 28; y++) mask[y * w + x] = 1; // полоса 8 px
  }
  const out = erodeMask(mask, w, h, 2);
  let thin = 0;
  let thick = 0;
  for (let x = 0; x < w; x++) {
    thin += out[5 * w + x];
    thick += out[24 * w + x];
  }
  assert.equal(thin, 0);
  assert.ok(thick >= 40);
});
