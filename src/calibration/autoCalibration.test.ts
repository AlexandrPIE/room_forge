import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CALIBRATION_CLUSTER_TOLERANCE,
  POINTS_TO_METERS,
  detectAutoCalibration,
  mergeTextFragments,
} from './autoCalibration';
import type { CalibrationRaster, PdfCalibrationContext, PdfTextItem } from '../model/types';

// --- Синтетический лист A4 landscape, как в scripts/generate-demo-pdf.ts и pdfImporter.ts ---

const PAGE_W_PT = 842;
const PAGE_H_PT = 595;
const S = Math.min(2.5, 1800 / Math.max(PAGE_W_PT, PAGE_H_PT));
const W_PX = Math.round(PAGE_W_PT * S);
const H_PX = Math.round(PAGE_H_PT * S);

type Rgb = [number, number, number];
const INK: Rgb = [20, 26, 36];
const WALL: Rgb = [20, 26, 36];
const BLUE: Rgb = [51, 89, 166];

function makeRaster(width = W_PX, height = H_PX): CalibrationRaster {
  const rgba = new Uint8ClampedArray(width * height * 4);
  rgba.fill(255);
  return { rgba, width, height };
}

/** Заливка прямоугольника в px: пиксель закрашивается, если его центр внутри [x0, x1) × [y0, y1) */
function fillPx(r: CalibrationRaster, x0: number, y0: number, x1: number, y1: number, rgb: Rgb = INK): void {
  const ix0 = Math.max(0, Math.ceil(Math.min(x0, x1) - 0.5));
  const ix1 = Math.min(r.width - 1, Math.ceil(Math.max(x0, x1) - 0.5) - 1);
  const iy0 = Math.max(0, Math.ceil(Math.min(y0, y1) - 0.5));
  const iy1 = Math.min(r.height - 1, Math.ceil(Math.max(y0, y1) - 0.5) - 1);
  for (let y = iy0; y <= iy1; y++) {
    for (let x = ix0; x <= ix1; x++) {
      const p = (y * r.width + x) * 4;
      r.rgba[p] = rgb[0];
      r.rgba[p + 1] = rgb[1];
      r.rgba[p + 2] = rgb[2];
      r.rgba[p + 3] = 255;
    }
  }
}

/** Прямоугольник PDF `x y w h re f` (Y снизу вверх) → подложка */
function rectPt(r: CalibrationRaster, x: number, y: number, w: number, h: number, rgb: Rgb = WALL): void {
  fillPx(r, x * S, (PAGE_H_PT - (y + h)) * S, (x + w) * S, (PAGE_H_PT - y) * S, rgb);
}

/** Осевая линия PDF `x1 y1 m x2 y2 l S` толщиной lw pt (торцы butt) */
function strokePt(r: CalibrationRaster, x1: number, y1: number, x2: number, y2: number, lw: number, rgb: Rgb): void {
  if (y1 === y2) rectPt(r, Math.min(x1, x2), y1 - lw / 2, Math.abs(x2 - x1), lw, rgb);
  else rectPt(r, x1 - lw / 2, Math.min(y1, y2), lw, Math.abs(y2 - y1), rgb);
}

/** Приблизительные ширины Helvetica (доли кегля) */
function charAdvance(ch: string): number {
  if (/[0-9]/.test(ch)) return 0.556;
  if (ch === '.' || ch === ' ' || ch === ',' || ch === ':') return 0.278;
  if (ch === 'm' || ch === 'M' || ch === 'м' || ch === 'М') return 0.833;
  return 0.55;
}

function textWidth(text: string, font: number): number {
  return [...text].reduce((s, ch) => s + charAdvance(ch) * font, 0);
}

/** Текстовый фрагмент `BT /F1 font Tf x y Td (text) Tj ET` → PdfTextItem в px подложки */
function textPt(text: string, xPt: number, baselinePt: number, fontPt: number): PdfTextItem {
  return {
    text,
    x: xPt * S,
    y: (PAGE_H_PT - baselinePt - fontPt) * S,
    width: textWidth(text, fontPt) * S,
    height: fontPt * S,
    angleDeg: 0,
  };
}

/** «Глифы» горизонтальной подписи: тёмные блоки на месте букв (чтобы растр был похож на настоящий) */
function drawGlyphs(r: CalibrationRaster, item: PdfTextItem, rgb: Rgb = INK): void {
  if (Math.abs(item.angleDeg) > 1) return;
  const font = item.height;
  let x = item.x;
  for (const ch of item.text) {
    const adv = charAdvance(ch) * font;
    if (ch !== ' ') fillPx(r, x + adv * 0.15, item.y + font * 0.28, x + adv * 0.75, item.y + font, rgb);
    x += adv;
  }
}

function makeContext(textItems: PdfTextItem[], pxPerPt = S): PdfCalibrationContext {
  return {
    pageNumber: 1,
    pageWidthPt: PAGE_W_PT,
    pageHeightPt: PAGE_H_PT,
    widthPx: W_PX,
    heightPx: H_PX,
    pxPerPt,
    textItems,
  };
}

function assertClose(actual: number, expected: number, relTol: number, message?: string): void {
  const rel = Math.abs(actual - expected) / expected;
  assert.ok(rel <= relTol, `${message ?? ''} ожидалось ≈ ${expected}, получено ${actual} (отклонение ${(rel * 100).toFixed(2)} %)`);
}

/** Метров на px подложки для масштаба 1:N при pxPerPt = S */
function notationMpu(denominator: number): number {
  return (denominator * POINTS_TO_METERS) / S;
}

// --- Синтетические размерные линии в px ---

/** Горизонтальная размерная линия с засечками и подписью над ней; возвращает текстовый фрагмент */
function horizontalDimension(
  r: CalibrationRaster,
  text: string,
  cx: number,
  cy: number,
  lengthPx: number,
  fontPx = 18,
): PdfTextItem {
  const x0 = cx - lengthPx / 2;
  const x1 = cx + lengthPx / 2;
  fillPx(r, x0, cy - 1, x1, cy + 1); // линия 2 px
  fillPx(r, x0 - 1, cy - 8, x0 + 1, cy + 8); // засечки / выносные
  fillPx(r, x1 - 1, cy - 8, x1 + 1, cy + 8);
  const width = textWidth(text, fontPx);
  const item: PdfTextItem = { text, x: cx - width / 2, y: cy - 6 - fontPx, width, height: fontPx, angleDeg: 0 };
  drawGlyphs(r, item);
  return item;
}

/** Вертикальная размерная линия с подписью слева (текст повёрнут на −90°: width — кегль, height — длина) */
function verticalDimension(
  r: CalibrationRaster,
  text: string,
  cx: number,
  cy: number,
  lengthPx: number,
  fontPx = 18,
): PdfTextItem {
  const y0 = cy - lengthPx / 2;
  const y1 = cy + lengthPx / 2;
  fillPx(r, cx - 1, y0, cx + 1, y1);
  fillPx(r, cx - 8, y0 - 1, cx + 8, y0 + 1);
  fillPx(r, cx - 8, y1 - 1, cx + 8, y1 + 1);
  const len = textWidth(text, fontPx);
  const item: PdfTextItem = { text, x: cx - 6 - fontPx, y: cy - len / 2, width: fontPx, height: len, angleDeg: -90 };
  // Глифы повёрнутого текста — блоки вдоль столбца
  let y = item.y + len;
  for (const ch of text) {
    const adv = charAdvance(ch) * fontPx;
    if (ch !== ' ') fillPx(r, item.x + fontPx * 0.28, y - adv * 0.75, item.x + fontPx, y - adv * 0.15);
    y -= adv;
  }
  return item;
}

// --- Демо-страницы ---

function demoPage1(splitLabel = false): { context: PdfCalibrationContext; raster: CalibrationRaster } {
  const r = makeRaster();
  rectPt(r, 18, 18, 806, 559, [191, 199, 209]); // светлая рамка листа (заливкой — достаточно для яркости)
  fillPx(r, 19 * S, 19 * S, (842 - 19) * S, (595 - 19) * S, [255, 255, 255]);
  rectPt(r, 140, 492, 560, 12);
  rectPt(r, 140, 96, 560, 12);
  rectPt(r, 140, 96, 12, 408);
  rectPt(r, 688, 96, 12, 408);
  rectPt(r, 476, 220, 9, 278);
  rectPt(r, 146, 216, 548, 9);
  rectPt(r, 316, 360, 9, 138);
  rectPt(r, 146, 356, 179, 9);
  strokePt(r, 140, 56, 540, 56, 1.5, BLUE);
  strokePt(r, 140, 50, 140, 62, 1.5, BLUE);
  strokePt(r, 540, 50, 540, 62, 1.5, BLUE);
  const items = [
    textPt('RoomForge Demo Plan - Page 1: Retail Floor 14m x 10m', 140, 545, 14),
    textPt('Scale reference bar below: 10.00 m = 400 pt', 140, 526, 10),
  ];
  if (splitLabel) {
    items.push(textPt('10.00', 315, 64, 10), textPt('m', 315 + textWidth('10.00 ', 10), 64, 10));
  } else {
    items.push(textPt('10.00 m', 315, 64, 10));
  }
  for (const it of items) drawGlyphs(r, it);
  return { context: makeContext(items), raster: r };
}

function demoPage2(): { context: PdfCalibrationContext; raster: CalibrationRaster } {
  const r = makeRaster();
  rectPt(r, 180, 452, 240, 12);
  rectPt(r, 540, 452, 120, 12);
  rectPt(r, 180, 136, 300, 12);
  rectPt(r, 552, 136, 108, 12);
  rectPt(r, 180, 136, 12, 328);
  rectPt(r, 648, 136, 12, 328);
  rectPt(r, 336, 142, 9, 58);
  rectPt(r, 336, 272, 9, 186);
  strokePt(r, 420, 452.75, 540, 452.75, 1.5, INK);
  strokePt(r, 420, 458, 540, 458, 1.5, INK);
  strokePt(r, 420, 463.25, 540, 463.25, 1.5, INK);
  strokePt(r, 480, 148, 480, 220, 1.5, INK);
  strokePt(r, 345, 272, 417, 272, 1.5, INK);
  strokePt(r, 180, 76, 660, 76, 1.5, BLUE);
  strokePt(r, 180, 70, 180, 82, 1.5, BLUE);
  strokePt(r, 660, 70, 660, 82, 1.5, BLUE);
  const items = [
    textPt('RoomForge Demo Plan - Page 2: Studio Room 6m x 4m', 180, 545, 14),
    textPt('Outer contour: 6.00 m x 4.00 m = 24.0 m2', 180, 526, 10),
    textPt('6.00 m', 400, 84, 10),
  ];
  for (const it of items) drawGlyphs(r, it);
  return { context: makeContext(items), raster: r };
}

// --- Тесты ---

test('демо-страница 1: масштабная линейка «10.00 m» над отрезком 400 pt → 40 pt/м, confident', () => {
  const { context, raster } = demoPage1();
  const result = detectAutoCalibration(context, raster);
  assert.ok(result.best, result.summaryRu);
  assert.equal(result.best.method, 'scale-bar');
  assert.equal(result.candidates.length, 1, 'заголовки с «14m», «10.00 m = 400 pt» не должны давать кандидатов');
  assertClose(result.best.metersPerUnit, 1 / (40 * S), 0.01);
  assert.equal(result.confident, true);
  assert.equal(result.conflicting, false);
  assert.equal(result.supportCount, 1);
  assert.equal(result.best.referenceDistanceMeters, 10);
  const [a, b] = result.best.referencePoints!;
  assertClose(a.x, 140 * S, 0.01, 'левый конец');
  assertClose(b.x, 540 * S, 0.005, 'правый конец');
  assert.ok(Math.abs(a.y - (PAGE_H_PT - 56) * S) <= 1.5);
  assert.match(result.summaryRu, /10\.00 m/);
  assert.doesNotMatch(result.summaryRu, /%/);
});

test('демо-страница 2: подпись «6.00 m» над линейкой 480 pt → 80 pt/м, confident', () => {
  const { context, raster } = demoPage2();
  const result = detectAutoCalibration(context, raster);
  assert.ok(result.best, result.summaryRu);
  assert.equal(result.best.method, 'scale-bar');
  assert.equal(result.candidates.length, 1, 'площадь «24.0 m2» и «6.00 m x 4.00 m» в заголовке — не источники');
  assertClose(result.best.metersPerUnit, 1 / (80 * S), 0.01);
  assert.equal(result.confident, true);
});

test('разбитый на фрагменты текст «10.00» + «m» склеивается в одну подпись', () => {
  const merged = mergeTextFragments([
    textPt('10.00', 315, 64, 10),
    textPt('m', 315 + textWidth('10.00 ', 10), 64, 10),
    textPt('М', 600, 80, 10),
    textPt('1:100', 600 + textWidth('М ', 10), 80, 10),
    textPt('далеко', 600, 200, 10),
  ]);
  const texts = merged.map((m) => m.text);
  assert.ok(texts.includes('10.00 m'), texts.join(' | '));
  assert.ok(texts.includes('М 1:100'), texts.join(' | '));
  assert.ok(texts.includes('далеко'));

  const { context, raster } = demoPage1(true);
  const result = detectAutoCalibration(context, raster);
  assert.equal(result.best?.method, 'scale-bar');
  assert.equal(result.best?.sourceText, '10.00 m');
  assertClose(result.best!.metersPerUnit, 1 / (40 * S), 0.01);
});

test('надписи масштаба: варианты записи, масштаб по размеру листа; одиночная надпись — не confident', () => {
  const variants: Array<[string, number]> = [
    ['М 1:100', 100],
    ['M1:50', 50],
    ['Масштаб 1:200', 200],
    ['Масштаб: 1:250', 250],
    ['Scale 1:100', 100],
    ['SCALE 1 : 20', 20],
    ['1:100', 100],
    ['План 1 этажа (1:50)', 50],
    ['М\u00A01:75', 75],
    ['м 1:37', 37],
  ];
  for (const [text, denominator] of variants) {
    const result = detectAutoCalibration(makeContext([textPt(text, 100, 100, 10)]));
    assert.equal(result.candidates.length, 1, `«${text}»: ${result.summaryRu}`);
    assert.equal(result.best?.method, 'scale-notation');
    assertClose(result.best!.metersPerUnit, notationMpu(denominator), 1e-9, text);
    // Лист мог быть напечатан «по размеру страницы»: одиночная надпись только предлагается пользователю
    assert.equal(result.confident, false, `«${text}» без подтверждения размерной линией`);
    assert.match(result.summaryRu, /без подтверждения|без размерной линии/);
  }

  const dup = detectAutoCalibration(
    makeContext([textPt('М 1:100', 100, 100, 10), textPt('М 1:100', 600, 40, 8), textPt('Масштаб 1:100', 300, 300, 10)]),
  );
  assert.equal(dup.candidates.length, 1);
  assert.equal(dup.supportCount, 1);
  assert.equal(dup.confident, false);
  assert.match(dup.summaryRu, /1:100/);
});

test('не надписи масштаба: время, отношения, нетипичный знаменатель без слова, даты, номера', () => {
  for (const text of ['12:30', '1:2:3', '10:00', '1:37', '1:00', '21:50', '12.03.2024', 'A1:100', 'Лист 2/1:10:5', '2024']) {
    const result = detectAutoCalibration(makeContext([textPt(text, 100, 100, 10)]));
    assert.equal(result.candidates.length, 0, `«${text}» не должно давать кандидатов`);
    assert.equal(result.best, null);
  }
});

test('отрицательные линейные подписи над тонкой линией: даты, площади, номера помещений, проценты', () => {
  const bad = ['12.03.2024', '24.0 m2', '15,4 м²', '20 кв.м', '101', '12', '50 %', '12 шт', '№ 1200', '12-500', '1/2000', 'Ось 6000'];
  for (const text of bad) {
    const r = makeRaster();
    const item = horizontalDimension(r, text, 900, 600, 360);
    const result = detectAutoCalibration(makeContext([item]), r);
    assert.equal(result.candidates.length, 0, `«${text}» не размер`);
  }
  // Год рядом со словом «Дата» — не размер, даже над линией
  {
    const r = makeRaster();
    const item = horizontalDimension(r, '2024', 900, 600, 360);
    const dateWord: PdfTextItem = { ...item, text: 'Дата', x: item.x - 80, width: 50 };
    const result = detectAutoCalibration(makeContext([item, dateWord]), r);
    assert.equal(result.candidates.length, 0, 'год в штампе');
  }
  // Контроль: «2000» без контекста даты над той же линией — нормальный размер 2 м
  {
    const r = makeRaster();
    const item = horizontalDimension(r, '2000', 900, 600, 360);
    const result = detectAutoCalibration(makeContext([item]), r);
    assert.equal(result.candidates.length, 1);
    assert.equal(result.best?.method, 'dimension-label');
    assertClose(result.best!.metersPerUnit, 2 / 360, 0.01);
  }
});

test('толстая стена под подписью «6000» — не размерная линия', () => {
  const r = makeRaster();
  const fontPx = 18;
  const width = textWidth('6000', fontPx);
  const item: PdfTextItem = { text: '6000', x: 900 - width / 2, y: 560, width, height: fontPx, angleDeg: 0 };
  drawGlyphs(r, item);
  fillPx(r, 600, 585, 1200, 615, WALL); // стена 30 px
  const result = detectAutoCalibration(makeContext([item]), r);
  assert.equal(result.candidates.length, 0);
  assert.equal(result.best, null);
});

test('подпись без линии рядом — нет линейного кандидата; без растра линейные источники не ищутся', () => {
  const r = makeRaster();
  const a: PdfTextItem = { text: '6000', x: 400, y: 400, width: 40, height: 18, angleDeg: 0 };
  const b: PdfTextItem = { text: '5.00 m', x: 800, y: 400, width: 55, height: 18, angleDeg: 0 };
  drawGlyphs(r, a);
  drawGlyphs(r, b);
  // Короткая чёрточка под подписью (подчёркивание) — тоже не размерная линия
  fillPx(r, a.x, 422, a.x + a.width, 424);
  const result = detectAutoCalibration(makeContext([a, b]), r);
  assert.equal(result.candidates.length, 0);
  assert.doesNotMatch(result.summaryRu, /текстового слоя/);

  const r2 = makeRaster();
  const item = horizontalDimension(r2, '6000', 900, 600, 360);
  assert.equal(detectAutoCalibration(makeContext([item]), null).candidates.length, 0);
  assert.equal(detectAutoCalibration(makeContext([item])).candidates.length, 0);
});

test('одиночный размер без единицы — не confident, пояснение просит проверить', () => {
  const r = makeRaster();
  const item = horizontalDimension(r, '6000', 900, 600, 360);
  const result = detectAutoCalibration(makeContext([item]), r);
  assert.equal(result.best?.method, 'dimension-label');
  assertClose(result.best!.metersPerUnit, 6 / 360, 0.01);
  assert.equal(result.best?.referenceDistanceMeters, 6);
  assert.equal(result.confident, false);
  assert.equal(result.conflicting, false);
  assert.match(result.summaryRu, /Найден только размер «6000» без подтверждения/);
});

test('надпись «М 1:100» и 2 согласованных размера (горизонтальный и вертикальный) → confident, supportCount 3', () => {
  const mpu = notationMpu(100);
  const r = makeRaster();
  const d1 = horizontalDimension(r, '6000', 900, 700, 6 / mpu);
  const d2 = verticalDimension(r, '3 000', 300, 600, 3 / mpu);
  const stamp = textPt('М 1:100', 700, 40, 10);
  drawGlyphs(r, stamp);
  const result = detectAutoCalibration(makeContext([d1, d2, stamp]), r);
  assert.equal(result.candidates.length, 3, result.summaryRu);
  assert.equal(result.supportCount, 3);
  assert.equal(result.confident, true);
  assert.equal(result.conflicting, false);
  assert.equal(result.best?.method, 'scale-notation');
  assertClose(result.best!.metersPerUnit, mpu, CALIBRATION_CLUSTER_TOLERANCE);
  assert.match(result.summaryRu, /надписи «М 1:100» и 2 размерным подписям/);
  assert.match(result.summaryRu, /согласуются/);
  assert.doesNotMatch(result.summaryRu, /%/);
});

test('вертикальная размерная подпись (угол −90° и 90°) измеряется по столбцам', () => {
  for (const angle of [-90, 90, 270]) {
    const r = makeRaster();
    const item = verticalDimension(r, '4200', 500, 600, 420);
    item.angleDeg = angle;
    const result = detectAutoCalibration(makeContext([item]), r);
    assert.equal(result.best?.method, 'dimension-label', `угол ${angle}`);
    assertClose(result.best!.metersPerUnit, 4.2 / 420, 0.01);
    const [a, b] = result.best!.referencePoints!;
    assert.ok(Math.abs(a.x - 500) <= 1 && Math.abs(b.x - 500) <= 1);
    assertClose(Math.abs(b.y - a.y), 420, 0.01);
  }
});

test('противоречие двух источников с равной поддержкой → conflicting, не confident', () => {
  const r = makeRaster();
  // Линейка «5.00 m» соответствует 1:50, надпись говорит 1:100
  const bar = horizontalDimension(r, '5.00 m', 900, 700, 5 / notationMpu(50));
  const stamp = textPt('М 1:100', 700, 40, 10);
  const result = detectAutoCalibration(makeContext([bar, stamp]), r);
  assert.equal(result.candidates.length, 2);
  assert.equal(result.conflicting, true);
  assert.equal(result.confident, false);
  assert.equal(result.supportCount, 1);
  assert.match(result.summaryRu, /противоречат/);
  assert.doesNotMatch(result.summaryRu, /\d+\s*%/);
});

test('надпись масштаба противоречит двум согласованным размерам → побеждают размеры', () => {
  const r = makeRaster();
  const mpu = notationMpu(100);
  const d1 = horizontalDimension(r, '6000', 900, 700, 6 / mpu);
  const d2 = horizontalDimension(r, '4500', 900, 300, 4.5 / mpu);
  const stamp = textPt('М 1:50', 700, 40, 10); // лист распечатан «по размеру страницы»
  const result = detectAutoCalibration(makeContext([d1, d2, stamp]), r);
  assert.equal(result.candidates.length, 3);
  assert.equal(result.best?.method, 'dimension-label');
  assertClose(result.best!.metersPerUnit, mpu, 0.02);
  assert.equal(result.supportCount, 2);
  assert.equal(result.conflicting, false);
  assert.equal(result.confident, true);
  assert.match(result.summaryRu, /Не согласуется/);
});

test('две разные надписи масштаба без других источников → противоречие', () => {
  const result = detectAutoCalibration(makeContext([textPt('М 1:100', 100, 100, 10), textPt('М 1:50', 400, 100, 10)]));
  assert.equal(result.candidates.length, 2);
  assert.equal(result.conflicting, true);
  assert.equal(result.confident, false);
  assert.equal(result.best?.method, 'scale-notation');
});

test('единицы длины: см и мм переводятся в метры', () => {
  for (const [text, meters] of [
    ['500 cm', 5],
    ['500 см', 5],
    ['6000 мм', 6],
    ['6000mm', 6],
    ['6,00 м', 6],
    ['10 м', 10],
  ] as Array<[string, number]>) {
    const r = makeRaster();
    const item = horizontalDimension(r, text, 900, 600, 400);
    const result = detectAutoCalibration(makeContext([item]), r);
    assert.equal(result.best?.method, 'scale-bar', text);
    assertClose(result.best!.metersPerUnit, meters / 400, 0.01, text);
    assert.equal(result.confident, true, text);
  }
});

test('пустой контекст → best null, пояснение про отсутствие текстового слоя', () => {
  const result = detectAutoCalibration(makeContext([]), makeRaster(50, 40));
  assert.equal(result.best, null);
  assert.deepEqual(result.candidates, []);
  assert.equal(result.supportCount, 0);
  assert.equal(result.confident, false);
  assert.equal(result.conflicting, false);
  assert.match(result.summaryRu, /текстового слоя/);
});

test('детерминированность: повторный запуск даёт тот же результат', () => {
  const { context, raster } = demoPage2();
  assert.deepEqual(detectAutoCalibration(context, raster), detectAutoCalibration(context, raster));
});

test('производительность: растр 1800×1300 и 1500 фрагментов-шумов < 1000 мс', () => {
  const width = 1800;
  const height = 1300;
  const r = makeRaster(width, height);
  let seed = 12345;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  // Шум: стены, тонкие линии, штриховка
  for (let i = 0; i < 400; i++) {
    const x = rand() * width;
    const y = rand() * height;
    const len = 50 + rand() * 600;
    const thick = rand() < 0.3 ? 12 : 2;
    if (rand() < 0.5) fillPx(r, x, y, x + len, y + thick);
    else fillPx(r, x, y, x + thick, y + len);
  }
  const words = ['Кухня', '101', '12', '6000', '4 200', '3.50 m', '24.0 m2', 'Дата', '2024', 'М 1:100', '12:30', 'Ось А'];
  const items: PdfTextItem[] = [];
  for (let i = 0; i < 1500; i++) {
    const text = words[Math.floor(rand() * words.length)];
    const font = 10 + rand() * 14;
    const vertical = rand() < 0.2;
    const len = textWidth(text, font);
    items.push(
      vertical
        ? { text, x: rand() * width, y: rand() * height, width: font, height: len, angleDeg: -90 }
        : { text, x: rand() * width, y: rand() * height, width: len, height: font, angleDeg: 0 },
    );
  }
  const context: PdfCalibrationContext = {
    pageNumber: 1,
    pageWidthPt: 842,
    pageHeightPt: 608,
    widthPx: width,
    heightPx: height,
    pxPerPt: width / 842,
    textItems: items,
  };
  const t0 = performance.now();
  const result = detectAutoCalibration(context, r);
  const elapsed = performance.now() - t0;
  assert.ok(elapsed < 1000, `заняло ${elapsed.toFixed(0)} мс`);
  assert.ok(result.best, 'надпись «М 1:100» среди шума должна найтись');
});

// --- Приёмка QA: ложные масштабы не должны становиться confident ---

/** Подпись над тонкой линией БЕЗ концевых маркеров (просто отрезок) */
function plainLineWithLabel(r: CalibrationRaster, text: string, cx: number, cy: number, lengthPx: number, fontPx = 18): PdfTextItem {
  fillPx(r, cx - lengthPx / 2, cy - 1, cx + lengthPx / 2, cy + 1);
  const width = textWidth(text, fontPx);
  const item: PdfTextItem = { text, x: cx - width / 2, y: cy - 6 - fontPx, width, height: fontPx, angleDeg: 0 };
  drawGlyphs(r, item);
  return item;
}

test('QA-1: уклон, «i =», узел, деталь, лист — не масштаб листа; отдельное «1:N» только подтверждает', () => {
  for (const text of ['Пандус, уклон 1:20', 'i = 1:50', 'i=1:50', 'Узел 1 (1:10)', 'Деталь А М 1:5', 'Slope 1:12', 'Лист 3 (1:100)']) {
    const result = detectAutoCalibration(makeContext([textPt(text, 100, 100, 10)]));
    assert.equal(result.candidates.length, 0, `«${text}» не масштаб листа`);
  }
  // Слово «уклон» отдельным фрагментом на той же строке (дальше зазора склейки, ближе 3 кеглей)
  const slopeWord = textPt('уклон', 100, 100, 10);
  const ratio = textPt('1:20', 100 + textWidth('уклон', 10) + 20, 100, 10);
  assert.equal(detectAutoCalibration(makeContext([slopeWord, ratio])).candidates.length, 0);
  // Штамп: соседняя графа «Лист 2» не отменяет надпись со словом «Масштаб», но отменяет голое «1:100»
  const sheetCell = textPt('Лист 2', 100, 100, 10);
  const scaleCell = textPt('Масштаб 1:100', 100 + textWidth('Лист 2', 10) + 20, 100, 10);
  assert.equal(detectAutoCalibration(makeContext([sheetCell, scaleCell])).candidates.length, 1);
  const bareCell = textPt('1:100', 100 + textWidth('Лист 2', 10) + 20, 100, 10);
  assert.equal(detectAutoCalibration(makeContext([sheetCell, bareCell])).candidates.length, 0);

  const mpu = notationMpu(100);
  // Отдельное «1:100» + один согласованный размер — источник подтверждающий, но не основание для confident
  {
    const r = makeRaster();
    const dim = horizontalDimension(r, '6000', 900, 700, 6 / mpu);
    const bare = textPt('1:100', 700, 40, 10);
    const result = detectAutoCalibration(makeContext([dim, bare]), r);
    assert.equal(result.supportCount, 2);
    assert.equal(result.confident, false, result.summaryRu);
  }
  // Та же пара с надписью «М 1:100» — правило A
  {
    const r = makeRaster();
    const dim = horizontalDimension(r, '6000', 900, 700, 6 / mpu);
    const stamp = textPt('М 1:100', 700, 40, 10);
    const result = detectAutoCalibration(makeContext([dim, stamp]), r);
    assert.equal(result.supportCount, 2);
    assert.equal(result.confident, true, result.summaryRu);
  }
});

test('QA-2: номера помещений 301/302/303 над одинаковыми столами — не размеры', () => {
  const r = makeRaster();
  const items: PdfTextItem[] = [];
  ['301', '302', '303'].forEach((num, k) => {
    const cx = 400 + k * 400;
    // Стол — контур прямоугольника 150 × 80 px, линия 2 px
    fillPx(r, cx - 75, 600, cx + 75, 602);
    fillPx(r, cx - 75, 678, cx + 75, 680);
    fillPx(r, cx - 75, 600, cx - 73, 680);
    fillPx(r, cx + 73, 600, cx + 75, 680);
    const width = textWidth(num, 18);
    const item: PdfTextItem = { text: num, x: cx - width / 2, y: 576, width, height: 18, angleDeg: 0 };
    drawGlyphs(r, item);
    items.push(item);
  });
  const result = detectAutoCalibration(makeContext(items), r);
  assert.equal(result.candidates.length, 0, result.summaryRu);
  assert.equal(result.confident, false);
});

test('QA-2: одинаковые размеры у одинаковых отрезков — один независимый источник', () => {
  const r = makeRaster();
  const items = [300, 700, 1100].map((cy) => horizontalDimension(r, '6000', 900, cy, 360));
  const result = detectAutoCalibration(makeContext(items), r);
  assert.equal(result.candidates.length, 3);
  assert.equal(result.supportCount, 1);
  assert.equal(result.confident, false, result.summaryRu);

  // Разные значения и длины в одном масштабе — независимые источники (правило C)
  const r2 = makeRaster();
  const a = horizontalDimension(r2, '6000', 900, 300, 360);
  const b = horizontalDimension(r2, '4500', 900, 700, 270);
  const ok = detectAutoCalibration(makeContext([a, b]), r2);
  assert.equal(ok.supportCount, 2);
  assert.equal(ok.confident, true);
});

test('QA-2: размер без единицы у линии без концевых маркеров — не кандидат', () => {
  const r = makeRaster();
  const item = plainLineWithLabel(r, '6000', 900, 600, 360);
  assert.equal(detectAutoCalibration(makeContext([item]), r).candidates.length, 0);
});

test('QA-3: «15,4 м» с надстрочным «²» — площадь; «2,70 м» у отрезка без засечек — не confident', () => {
  {
    const r = makeRaster();
    const item = horizontalDimension(r, '15,4 м', 900, 600, 360);
    // Надстрочный индекс: меньший кегль, выше базовой линии, сразу справа
    const sup: PdfTextItem = { text: '²', x: item.x + item.width + 1, y: item.y - 3, width: 7, height: 11, angleDeg: 0 };
    assert.equal(detectAutoCalibration(makeContext([item, sup]), r).candidates.length, 0);
    // Обычная цифра «2» тем же кеглем на той же базовой линии далеко справа — не индекс, подпись остаётся
    const far: PdfTextItem = { text: '2', x: item.x + item.width + 60, y: item.y, width: 10, height: 18, angleDeg: 0 };
    assert.equal(detectAutoCalibration(makeContext([item, far]), r).candidates.length, 1);
  }
  {
    const r = makeRaster();
    const item = plainLineWithLabel(r, '2,70 м', 900, 600, 300);
    const result = detectAutoCalibration(makeContext([item]), r);
    assert.equal(result.candidates.length, 1);
    assert.equal(result.best?.method, 'scale-bar');
    assert.equal(result.confident, false, result.summaryRu);
    assert.match(result.summaryRu, /без засечек/);
  }
  {
    // Та же линейка с подписью «0» у начала — масштабная линейка, confident
    const r = makeRaster();
    const item = plainLineWithLabel(r, '2,70 м', 900, 600, 300);
    const zero: PdfTextItem = { text: '0', x: 900 - 150 - 5, y: 574, width: 10, height: 18, angleDeg: 0 };
    drawGlyphs(r, zero);
    const result = detectAutoCalibration(makeContext([item, zero]), r);
    assert.equal(result.best?.method, 'scale-bar');
    assert.equal(result.confident, true, result.summaryRu);
  }
});

test('QA-4: одиночная «М 1:100» без линейных источников — не confident (только предложение)', () => {
  const result = detectAutoCalibration(makeContext([textPt('М 1:100', 600, 40, 10)]), makeRaster());
  assert.equal(result.best?.method, 'scale-notation');
  assertClose(result.best!.metersPerUnit, notationMpu(100), 1e-9);
  assert.equal(result.confident, false);
  assert.equal(result.conflicting, false);
  assert.match(result.summaryRu, /без подтверждения размерной линией/);
  assert.doesNotMatch(result.summaryRu, /%/);
});

test('QA-5: «6000» над двойной CAD-стеной (две тонкие линии с зазором 12 px) — не размерная линия', () => {
  for (const text of ['6000', '6.00 m']) {
    const r = makeRaster();
    fillPx(r, 550, 600, 1250, 602); // наружная линия стены
    fillPx(r, 550, 614, 1250, 616); // внутренняя линия стены
    // Торцы стены — поперечные линии, как у CAD-контура
    fillPx(r, 550, 600, 552, 616);
    fillPx(r, 1248, 600, 1250, 616);
    const width = textWidth(text, 18);
    const item: PdfTextItem = { text, x: 900 - width / 2, y: 576, width, height: 18, angleDeg: 0 };
    drawGlyphs(r, item);
    const result = detectAutoCalibration(makeContext([item]), r);
    assert.equal(result.candidates.length, 0, `«${text}»: ${result.summaryRu}`);
  }
});

// --- Повторная приёмка QA: цепочки размеров, шум, рамка листа ---

/**
 * Цепочка размеров на одной непрерывной линии: общие промежуточные засечки, подписи над участками.
 * Возвращает подписи участков.
 */
function chainDimension(
  r: CalibrationRaster,
  texts: string[],
  lengthsPx: number[],
  x0: number,
  cy: number,
  fontPx = 18,
): PdfTextItem[] {
  const total = lengthsPx.reduce((s, v) => s + v, 0);
  fillPx(r, x0, cy - 1, x0 + total, cy + 1);
  const items: PdfTextItem[] = [];
  let x = x0;
  fillPx(r, x - 1, cy - 8, x + 1, cy + 8);
  lengthsPx.forEach((len, k) => {
    const width = textWidth(texts[k], fontPx);
    const item: PdfTextItem = { text: texts[k], x: x + len / 2 - width / 2, y: cy - 6 - fontPx, width, height: fontPx, angleDeg: 0 };
    drawGlyphs(r, item);
    items.push(item);
    x += len;
    fillPx(r, x - 1, cy - 8, x + 1, cy + 8);
  });
  return items;
}

test('цепочка «3000 | 3000»: каждая подпись измеряет свой участок; одинаковые участки — один источник', () => {
  const mpu = notationMpu(100);
  const r = makeRaster();
  const items = chainDimension(r, ['3000', '3000'], [3 / mpu, 3 / mpu], 500, 600);
  const result = detectAutoCalibration(makeContext(items), r);
  assert.equal(result.candidates.length, 2, result.summaryRu);
  for (const c of result.candidates) {
    assert.equal(c.method, 'dimension-label');
    assertClose(segmentLengthOf(c.referencePoints!), 3 / mpu, 0.01, 'участок цепочки');
    assertClose(c.metersPerUnit, mpu, 0.01);
  }
  assert.equal(result.supportCount, 1);
  assert.equal(result.confident, false, 'одинаковые значение и длина — один независимый источник');
});

test('цепочка «3000 | 4500» и габарит «7500» под ней — три согласованных источника, confident', () => {
  const mpu = notationMpu(100);
  const r = makeRaster();
  const chain = chainDimension(r, ['3000', '4500'], [3 / mpu, 4.5 / mpu], 500, 600);
  const overall = horizontalDimension(r, '7500', 500 + 7.5 / mpu / 2, 660, 7.5 / mpu);
  const result = detectAutoCalibration(makeContext([...chain, overall]), r);
  assert.equal(result.candidates.length, 3, result.candidates.map((c) => c.descriptionRu).join('; '));
  for (const c of result.candidates) assertClose(c.metersPerUnit, mpu, 0.01, c.sourceText);
  const byText = new Map(result.candidates.map((c) => [c.sourceText, segmentLengthOf(c.referencePoints!)]));
  assertClose(byText.get('4500')!, 4.5 / mpu, 0.01, '«4500» — свой участок, а не вся линия');
  assertClose(byText.get('7500')!, 7.5 / mpu, 0.01);
  assert.equal(result.supportCount, 3);
  assert.equal(result.confident, true, result.summaryRu);
  assertClose(result.best!.metersPerUnit, mpu, 0.01);
});

test('шум: много ложных размеров с разбросом масштабов и небольшой совпавший кластер — не confident', () => {
  const width = 1800;
  const height = 1300;
  const r = makeRaster(width, height);
  let seed = 987654;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  // 10 «ложных» масштабов (шаг 15 %, далеко от истинного 0.0172 м/px), по 3 случайных размера на каждый
  const noiseScales = Array.from({ length: 10 }, (_, k) => 0.008 * 1.15 ** k);
  const trueScale = 0.0172;
  const specs: Array<{ scale: number }> = [];
  for (let i = 0; i < 30; i++) specs.push({ scale: noiseScales[i % 10] });
  for (let i = 0; i < 4; i++) specs.push({ scale: trueScale });
  const items: PdfTextItem[] = [];
  specs.forEach(({ scale }, i) => {
    const col = i % 6;
    const row = Math.floor(i / 6);
    const len = Math.round(120 + rand() * 130);
    const mm = Math.round(scale * len * 1000);
    const cx = 150 + col * 300;
    const cy = 80 + row * 210;
    items.push(horizontalDimension(r, String(mm), cx, cy, len));
  });
  const result = detectAutoCalibration(
    { pageNumber: 1, pageWidthPt: 842, pageHeightPt: 608, widthPx: width, heightPx: height, pxPerPt: width / 842, textItems: items },
    r,
  );
  assert.ok(result.candidates.length >= 30, `кандидатов ${result.candidates.length}`);
  assert.ok(result.supportCount >= 3, `лучший кластер ${result.supportCount}`);
  assertClose(result.best!.metersPerUnit, trueScale, 0.02);
  assert.equal(result.confident, false, result.summaryRu);
});

test('линия почти во всю ширину листа (рамка) — не размер', () => {
  const r = makeRaster();
  // Рамка от 20 px до W−20 px: длина ≥ 95 % ширины
  fillPx(r, 20, 600, W_PX - 20, 602);
  fillPx(r, 19, 590, 21, 612);
  fillPx(r, W_PX - 21, 590, W_PX - 19, 612);
  const width = textWidth('6000', 18);
  const item: PdfTextItem = { text: '6000', x: W_PX / 2 - width / 2, y: 576, width, height: 18, angleDeg: 0 };
  drawGlyphs(r, item);
  assert.equal(detectAutoCalibration(makeContext([item]), r).candidates.length, 0);
});

function segmentLengthOf(points: [{ x: number; y: number }, { x: number; y: number }]): number {
  return Math.hypot(points[1].x - points[0].x, points[1].y - points[0].y);
}
