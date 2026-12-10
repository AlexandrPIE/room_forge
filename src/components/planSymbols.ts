import type { FurnitureKind } from '../model/types';

/**
 * Условные 2D-обозначения мебели и оборудования (вид сверху, как на
 * архитектурных планах).
 *
 * Обозначение рисуется в локальных координатах предмета: центр в (0, 0),
 * прямоугольник `[-w/2, w/2] × [-d/2, d/2]` в экранных пикселях, лицевая
 * сторона — `+Y` (в 3D это `+Z`). Вызывающий код заранее выполняет
 * `ctx.translate(center)` и `ctx.rotate(rotationRadians)`.
 *
 * Модуль чистый: не обращается к DOM и глобальному состоянию, работает только
 * с переданным контекстом и детерминирован. Детали масштабируются от размеров
 * предмета, толщины линий фиксированы в пикселях.
 */

export interface PlanSymbolStyle {
  /** Основная заливка корпуса (`spec.planFill`) */
  fill: string;
  /** Контур корпуса (`spec.planStroke`) */
  stroke: string;
  /** Цвет акцентных деталей (`spec.modelColor`) */
  accent: string;
  /** Толщина внешнего контура, px */
  lineWidth: number;
}

/** Ниже этого размера (px) по любой стороне обозначение рисуется упрощённо */
export const PLAN_SYMBOL_MIN_DETAIL_PX = 14;

/** Толщина вспомогательных линий деталей, px */
const DETAIL_LW = 1;
/** Толщина тонких линий (стекло, швы), px */
const THIN_LW = 0.75;
/** Толщина акцентных линий, px */
const ACCENT_LW = 1.4;
/** Светлая заливка внутренних деталей (матрас, стекло, чаша) */
const LIGHT = 'rgba(255, 255, 255, 0.78)';
/** Заливка стекла */
const GLASS = 'rgba(186, 230, 253, 0.55)';

interface Pen {
  ctx: CanvasRenderingContext2D;
  w: number;
  d: number;
  hw: number;
  hd: number;
  /** Меньшая сторона */
  m: number;
  s: PlanSymbolStyle;
}

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

/** Переводит `#RRGGBB` в `rgba(...)` с заданной прозрачностью; иные строки возвращает как есть */
export function withAlpha(color: string, alpha: number): string {
  const match = /^#([0-9a-f]{6})$/i.exec(color.trim());
  if (!match) return color;
  const n = parseInt(match[1], 16);
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`;
}

/** Путь скруглённого прямоугольника; при отсутствии `roundRect` — обычный `rect` */
function pathRoundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const width = Math.max(0, w);
  const height = Math.max(0, h);
  const radius = clamp(r, 0, Math.min(width, height) / 2);
  if (radius > 0 && typeof ctx.roundRect === 'function') {
    ctx.roundRect(x, y, width, height, radius);
  } else {
    ctx.rect(x, y, width, height);
  }
}

function setDash(ctx: CanvasRenderingContext2D, dash: number[]): void {
  if (typeof ctx.setLineDash === 'function') ctx.setLineDash(dash);
}

function paint(ctx: CanvasRenderingContext2D, fill: string | null, stroke: string | null, lw: number): void {
  if (fill) {
    ctx.fillStyle = fill;
    ctx.fill();
  }
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = lw;
    ctx.stroke();
  }
}

function box(
  p: Pen,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  fill: string | null,
  stroke: string | null,
  lw = DETAIL_LW,
): void {
  if (w <= 0 || h <= 0) return;
  p.ctx.beginPath();
  pathRoundRect(p.ctx, x, y, w, h, r);
  paint(p.ctx, fill, stroke, lw);
}

/** Прямоугольник, заданный центром */
function boxC(
  p: Pen,
  cx: number,
  cy: number,
  w: number,
  h: number,
  r: number,
  fill: string | null,
  stroke: string | null,
  lw = DETAIL_LW,
): void {
  box(p, cx - w / 2, cy - h / 2, w, h, r, fill, stroke, lw);
}

function line(p: Pen, x1: number, y1: number, x2: number, y2: number, color: string, lw = DETAIL_LW): void {
  p.ctx.beginPath();
  p.ctx.moveTo(x1, y1);
  p.ctx.lineTo(x2, y2);
  p.ctx.strokeStyle = color;
  p.ctx.lineWidth = lw;
  p.ctx.stroke();
}

function dashedLine(
  p: Pen,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  color: string,
  dash: number[],
  lw = THIN_LW,
): void {
  setDash(p.ctx, dash);
  line(p, x1, y1, x2, y2, color, lw);
  setDash(p.ctx, []);
}

function circle(p: Pen, cx: number, cy: number, r: number, fill: string | null, stroke: string | null, lw = DETAIL_LW): void {
  if (r <= 0) return;
  p.ctx.beginPath();
  p.ctx.arc(cx, cy, r, 0, Math.PI * 2);
  paint(p.ctx, fill, stroke, lw);
}

function oval(
  p: Pen,
  cx: number,
  cy: number,
  rx: number,
  ry: number,
  fill: string | null,
  stroke: string | null,
  lw = DETAIL_LW,
): void {
  if (rx <= 0 || ry <= 0) return;
  p.ctx.beginPath();
  if (typeof p.ctx.ellipse === 'function') {
    p.ctx.ellipse(cx, cy, rx, ry, 0, 0, Math.PI * 2);
  } else {
    p.ctx.rect(cx - rx, cy - ry, rx * 2, ry * 2);
  }
  paint(p.ctx, fill, stroke, lw);
}

function polygon(p: Pen, pts: Array<[number, number]>, fill: string | null, stroke: string | null, lw = DETAIL_LW): void {
  if (pts.length < 2) return;
  p.ctx.beginPath();
  p.ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i += 1) p.ctx.lineTo(pts[i][0], pts[i][1]);
  p.ctx.closePath();
  paint(p.ctx, fill, stroke, lw);
}

/** Корпус предмета: заливка + внешний контур */
function body(p: Pen, radius = 0): void {
  box(p, -p.hw, -p.hd, p.w, p.d, radius, p.s.fill, p.s.stroke, p.s.lineWidth);
}

/** Число секций вдоль ширины по соотношению сторон */
function sectionsAlong(length: number, pitch: number, min: number, max: number): number {
  if (pitch <= 0) return min;
  return clamp(Math.round(length / pitch), min, max);
}

// --- Обозначения -----------------------------------------------------------

/** Диван / кресло: спинка у -Y, подлокотники, подушки сиденья */
function drawSeating(p: Pen, cushions: number): void {
  const { hw, hd, w, d, s } = p;
  body(p, Math.min(4, p.m * 0.12));
  const back = clamp(d * 0.24, 3, d * 0.4);
  const arm = clamp(Math.min(w * 0.13, d * 0.22), 2.5, w * 0.25);
  // Спинка
  box(p, -hw + 1, -hd + 1, p.w - 2, back - 1, Math.min(3, back / 2), withAlpha(s.accent, 0.35), s.stroke, DETAIL_LW);
  // Подлокотники
  box(p, -hw + 1, -hd + back, arm - 1, d - back - 1, Math.min(3, arm / 2), withAlpha(s.accent, 0.25), s.stroke, DETAIL_LW);
  box(p, hw - arm, -hd + back, arm - 1, d - back - 1, Math.min(3, arm / 2), withAlpha(s.accent, 0.25), s.stroke, DETAIL_LW);
  // Подушки сиденья
  const seatX = -hw + arm + 1;
  const seatW = w - 2 * arm - 2;
  const seatY = -hd + back + 1;
  const seatH = d - back - 3;
  const n = Math.max(1, cushions);
  const gap = 1.5;
  const cw = (seatW - gap * (n - 1)) / n;
  for (let i = 0; i < n; i += 1) {
    box(p, seatX + i * (cw + gap), seatY, cw, seatH, Math.min(3, cw / 4), LIGHT, s.stroke, THIN_LW);
  }
}

function drawChair(p: Pen): void {
  const { hw, hd, w, d, s } = p;
  body(p, Math.min(3, p.m * 0.12));
  const back = clamp(d * 0.2, 2.5, d * 0.35);
  box(p, -hw + 1, -hd + 1, w - 2, back, Math.min(2, back / 2), s.accent, null);
  // Сиденье
  const inset = clamp(p.m * 0.1, 1.5, 5);
  box(p, -hw + inset, -hd + back + inset * 0.6, w - 2 * inset, d - back - inset * 1.6, Math.min(3, p.m * 0.15), LIGHT, s.stroke, THIN_LW);
}

function drawTable(p: Pen, round = false): void {
  const { hw, hd, w, d, s } = p;
  body(p, round ? p.m * 0.3 : Math.min(2, p.m * 0.05));
  const inset = clamp(p.m * 0.07, 2, 5);
  box(p, -hw + inset, -hd + inset, w - 2 * inset, d - 2 * inset, round ? p.m * 0.25 : 1, round ? GLASS : null, s.stroke, THIN_LW);
  if (!round) {
    const leg = clamp(p.m * 0.08, 2, 6);
    const lx = hw - inset - leg / 2 - 1;
    const ly = hd - inset - leg / 2 - 1;
    for (const [sx, sy] of [[-1, -1], [1, -1], [-1, 1], [1, 1]] as const) {
      boxC(p, sx * lx, sy * ly, leg, leg, 0.5, s.accent, null);
    }
  } else {
    // Блик на стекле
    line(p, -hw + inset * 2, -hd + inset * 3, -hw + inset * 3, -hd + inset * 2, withAlpha(s.accent, 0.6), THIN_LW);
  }
}

function drawBench(p: Pen): void {
  const { hw, hd, w, d, s } = p;
  body(p, 1.5);
  // Доски сиденья
  const planks = clamp(Math.round(d / 7), 2, 5);
  for (let i = 1; i < planks; i += 1) {
    const y = -hd + (d * i) / planks;
    line(p, -hw + 2, y, hw - 2, y, withAlpha(s.stroke, 0.7), THIN_LW);
  }
  // Опоры на торцах
  const leg = clamp(w * 0.04, 2, 5);
  const off = clamp(w * 0.08, 3, w * 0.2);
  box(p, -hw + off, -hd + 1, leg, d - 2, 0, withAlpha(s.accent, 0.6), null);
  box(p, hw - off - leg, -hd + 1, leg, d - 2, 0, withAlpha(s.accent, 0.6), null);
}

/** Стеллаж: задняя стенка, стойки секций, полки-линии */
function drawShelf(p: Pen): void {
  const { hw, hd, w, d, s } = p;
  body(p);
  const backT = clamp(d * 0.08, 1.5, 4);
  box(p, -hw, -hd, w, backT, 0, s.accent, null);
  const n = sectionsAlong(w, d * 1.5, 1, 6);
  for (let i = 1; i < n; i += 1) {
    const x = -hw + (w * i) / n;
    line(p, x, -hd + backT, x, hd, s.stroke, DETAIL_LW);
  }
  // Полки, видимые сверху ступенями
  for (const k of [0.4, 0.7]) {
    const y = -hd + backT + (d - backT) * k;
    line(p, -hw + 1.5, y, hw - 1.5, y, withAlpha(s.stroke, 0.55), THIN_LW);
  }
  // Кромка лицевой стороны
  line(p, -hw + 1, hd - 1.5, hw - 1, hd - 1.5, s.accent, THIN_LW);
}

/** Книжный шкаф: задняя стенка, секции, корешки книг */
function drawBookcase(p: Pen): void {
  const { hw, hd, w, d, s } = p;
  body(p);
  const backT = clamp(d * 0.1, 1.5, 4);
  box(p, -hw, -hd, w, backT, 0, s.stroke, null);
  const n = sectionsAlong(w, Math.max(d * 2, 20), 1, 5);
  const secW = w / n;
  const bookDepth = (d - backT) * 0.7;
  const pattern = [0.09, 0.06, 0.11, 0.07, 0.08, 0.05, 0.1];
  for (let i = 0; i < n; i += 1) {
    const x0 = -hw + i * secW;
    if (i > 0) line(p, x0, -hd + backT, x0, hd, s.stroke, DETAIL_LW);
    let x = x0 + 1.5;
    let k = i;
    while (true) {
      const bw = Math.max(1.5, secW * pattern[k % pattern.length]);
      if (x + bw > x0 + secW - 1.5) break;
      const bh = bookDepth * (0.75 + 0.25 * ((k * 7) % 4) / 3);
      box(p, x, -hd + backT + 0.5, bw - 0.5, Math.min(bh, d - backT - 2), 0, withAlpha(s.accent, 0.3 + 0.15 * (k % 3)), null);
      x += bw;
      k += 1;
    }
  }
}

/** Витрина: рама, стекло, блики, усиленная лицевая грань */
function drawShowcase(p: Pen): void {
  const { hw, hd, w, d, s } = p;
  body(p, 1.5);
  const inset = clamp(p.m * 0.1, 2, 5);
  box(p, -hw + inset, -hd + inset, w - 2 * inset, d - 2 * inset, 1, GLASS, s.accent, THIN_LW);
  // Блики стекла
  const iw = w - 2 * inset;
  const ih = d - 2 * inset;
  const glare = Math.min(iw, ih) * 0.3;
  const gx = -hw + inset + iw * 0.12;
  const gy = -hd + inset + ih * 0.15 + glare;
  line(p, gx, gy, gx + glare, gy - glare, withAlpha(s.accent, 0.55), THIN_LW);
  line(p, gx + 3, gy + 2, gx + 3 + glare, gy + 2 - glare, withAlpha(s.accent, 0.55), THIN_LW);
  // Лицевое стекло
  line(p, -hw + 1, hd - 1, hw - 1, hd - 1, s.accent, ACCENT_LW);
}

/** Кассовая стойка: лента транспортёра, терминал с экраном, место кассира */
function drawCheckout(p: Pen): void {
  const { hw, hd, w, d, s } = p;
  body(p, 2);
  // Лента вдоль лицевой стороны (+Y)
  const beltH = clamp(d * 0.38, 4, d * 0.5);
  const beltX = -hw + 2;
  const beltW = w * 0.62;
  const beltY = hd - beltH - 2;
  box(p, beltX, beltY, beltW, beltH, 1.5, withAlpha(s.accent, 0.25), s.stroke, DETAIL_LW);
  const rollers = clamp(Math.round(beltW / 6), 2, 14);
  for (let i = 1; i < rollers; i += 1) {
    const x = beltX + (beltW * i) / rollers;
    line(p, x, beltY + 1, x, beltY + beltH - 1, withAlpha(s.stroke, 0.5), THIN_LW);
  }
  // Терминал и экран
  const termW = clamp(w * 0.16, 4, w * 0.25);
  const termH = clamp(d * 0.3, 3, d * 0.4);
  const termX = beltX + beltW + (hw - (beltX + beltW)) / 2;
  boxC(p, termX, -hd + termH / 2 + 2, termW, termH, 1, s.accent, null);
  box(p, termX - termW / 2 + 1, -hd + 3, termW - 2, Math.max(1, termH * 0.35), 0, LIGHT, null);
  // Сканер
  boxC(p, termX, hd - beltH / 2 - 2, termW * 0.8, Math.min(beltH * 0.6, termW * 0.8), 1, null, s.accent, DETAIL_LW);
  // Место кассира (дуга у задней стороны)
  const seatR = clamp(Math.min(w * 0.08, d * 0.18), 2, 8);
  circle(p, -hw + beltW * 0.5, -hd + seatR + 2, seatR, LIGHT, s.stroke, THIN_LW);
}

/** Торговый остров: двусторонний прилавок с ячейками */
function drawIsland(p: Pen): void {
  const { hw, hd, w, d, s } = p;
  body(p, Math.min(4, p.m * 0.1));
  const inset = clamp(p.m * 0.08, 2, 5);
  box(p, -hw + inset, -hd + inset, w - 2 * inset, d - 2 * inset, 2, null, s.stroke, THIN_LW);
  line(p, -hw + inset, 0, hw - inset, 0, s.accent, ACCENT_LW);
  const n = sectionsAlong(w, d * 0.6, 2, 6);
  for (let i = 1; i < n; i += 1) {
    const x = -hw + inset + ((w - 2 * inset) * i) / n;
    line(p, x, -hd + inset, x, hd - inset, withAlpha(s.stroke, 0.6), THIN_LW);
  }
}

/** Гондола: центральная перегородка, полки с двух сторон, торцы */
function drawGondola(p: Pen): void {
  const { hw, hd, w, d, s } = p;
  body(p, 1);
  const wallT = clamp(d * 0.08, 2, 5);
  box(p, -hw + 1, -wallT / 2, w - 2, wallT, 0, s.accent, null);
  for (const k of [-0.55, 0.55]) {
    const y = k * hd;
    line(p, -hw + 2, y, hw - 2, y, withAlpha(s.stroke, 0.6), THIN_LW);
  }
  const n = sectionsAlong(w, d * 1.2, 1, 6);
  for (let i = 1; i < n; i += 1) {
    const x = -hw + (w * i) / n;
    line(p, x, -hd, x, hd, s.stroke, THIN_LW);
  }
  // Торцы
  const capW = clamp(w * 0.04, 1.5, 4);
  box(p, -hw, -hd, capW, d, 0, withAlpha(s.accent, 0.5), null);
  box(p, hw - capW, -hd, capW, d, 0, withAlpha(s.accent, 0.5), null);
}

/** Торговый холодильник: стеклянные двери у +Y, полки, агрегат у -Y */
function drawFridge(p: Pen): void {
  const { hw, hd, w, d, s } = p;
  body(p, 1.5);
  const unitH = clamp(d * 0.14, 2, 6);
  box(p, -hw + 1, -hd + 1, w - 2, unitH, 0, s.accent, null);
  // Вентиляционные прорези агрегата
  const vents = clamp(Math.round(w / 8), 2, 12);
  for (let i = 1; i < vents; i += 1) {
    const x = -hw + (w * i) / vents;
    line(p, x, -hd + 1.5, x, -hd + unitH, LIGHT, THIN_LW);
  }
  // Полки
  for (const k of [0.4, 0.62]) {
    const y = -hd + d * k;
    line(p, -hw + 2, y, hw - 2, y, withAlpha(s.stroke, 0.45), THIN_LW);
  }
  // Стеклянные двери
  const doorH = clamp(d * 0.18, 3, d * 0.3);
  const doorY = hd - doorH - 1;
  box(p, -hw + 1, doorY, w - 2, doorH, 0, GLASS, s.stroke, DETAIL_LW);
  const doors = sectionsAlong(w, d * 0.9, 1, 5);
  for (let i = 0; i < doors; i += 1) {
    const x0 = -hw + 1 + ((w - 2) * i) / doors;
    const x1 = -hw + 1 + ((w - 2) * (i + 1)) / doors;
    if (i > 0) line(p, x0, doorY, x0, hd - 1, s.stroke, DETAIL_LW);
    // Ручка
    const hx = i % 2 === 0 ? x1 - 2.5 : x0 + 2.5;
    line(p, hx, doorY + doorH * 0.25, hx, doorY + doorH * 0.75, s.accent, ACCENT_LW);
  }
}

/** Морозильный ларь: две раздвижные стеклянные крышки */
function drawFreezer(p: Pen): void {
  const { hw, hd, w, d, s } = p;
  body(p, Math.min(4, p.m * 0.12));
  const inset = clamp(p.m * 0.1, 2, 5);
  const iw = w - 2 * inset;
  const ih = d - 2 * inset;
  const lidW = iw * 0.55;
  box(p, -hw + inset, -hd + inset, lidW, ih, 1, GLASS, s.accent, DETAIL_LW);
  box(p, hw - inset - lidW, -hd + inset, lidW, ih, 1, GLASS, s.accent, DETAIL_LW);
  // Ручки крышек
  const hl = ih * 0.3;
  line(p, -hw + inset + 2.5, -hl / 2, -hw + inset + 2.5, hl / 2, s.stroke, ACCENT_LW);
  line(p, hw - inset - 2.5, -hl / 2, hw - inset - 2.5, hl / 2, s.stroke, ACCENT_LW);
  // Блики
  line(p, -hw + inset + lidW * 0.3, -hd + inset + ih * 0.7, -hw + inset + lidW * 0.55, -hd + inset + ih * 0.3, withAlpha(s.accent, 0.5), THIN_LW);
  line(p, hw - inset - lidW * 0.5, -hd + inset + ih * 0.7, hw - inset - lidW * 0.25, -hd + inset + ih * 0.3, withAlpha(s.accent, 0.5), THIN_LW);
}

/** Вешало: рейка, стойки на торцах, плечики */
function drawClothesRail(p: Pen): void {
  const { hw, hd, w, d, s } = p;
  box(p, -hw, -hd, w, d, 2, withAlpha(s.fill, 0.6), s.stroke, p.s.lineWidth);
  const postR = clamp(p.m * 0.14, 1.5, 5);
  const px = hw - postR - 1.5;
  line(p, -px, 0, px, 0, s.accent, ACCENT_LW + 0.4);
  circle(p, -px, 0, postR, s.accent, null);
  circle(p, px, 0, postR, s.accent, null);
  // Плечики
  const span = 2 * (px - postR) - 4;
  const n = clamp(Math.floor(span / 5), 0, 40);
  const hh = (d / 2) * 0.72;
  for (let i = 0; i < n; i += 1) {
    const x = -px + postR + 2 + (span * (i + 0.5)) / n;
    const skew = Math.min(1.5, (span / n) * 0.25);
    line(p, x - skew, -hh, x + skew, hh, withAlpha(s.stroke, 0.8), THIN_LW);
  }
}

/** Манекен: основание, плечи, грудь к +Y, голова */
function drawMannequin(p: Pen): void {
  const { hw, hd, w, d, s } = p;
  oval(p, 0, 0, hw, hd, withAlpha(s.fill, 0.7), s.stroke, p.s.lineWidth);
  // Плечи
  const shRx = w * 0.42;
  const shRy = d * 0.2;
  oval(p, 0, 0, shRx, shRy, withAlpha(s.accent, 0.35), s.accent, DETAIL_LW);
  // Грудь, обращённая к лицевой стороне
  oval(p, 0, shRy * 0.45, shRx * 0.55, shRy * 0.75, withAlpha(s.accent, 0.25), s.accent, THIN_LW);
  // Голова и нос
  const headR = clamp(p.m * 0.14, 2, p.m * 0.2);
  circle(p, 0, -shRy * 0.2, headR, LIGHT, s.accent, DETAIL_LW);
  polygon(p, [[-headR * 0.4, -shRy * 0.2 + headR * 0.8], [headR * 0.4, -shRy * 0.2 + headR * 0.8], [0, -shRy * 0.2 + headR * 1.5]], s.accent, null);
}

/** Подиум: ступенчатые уровни */
function drawPodium(p: Pen): void {
  const { hw, hd, w, d, s } = p;
  body(p, 1.5);
  const step = clamp(p.m * 0.12, 2.5, 8);
  box(p, -hw + step, -hd + step, w - 2 * step, d - 2 * step, 1, withAlpha(s.accent, 0.12), s.stroke, DETAIL_LW);
  box(p, -hw + 2 * step, -hd + 2 * step, w - 4 * step, d - 4 * step, 1, withAlpha(s.accent, 0.22), s.stroke, THIN_LW);
}

/** Паллетный стеллаж: балки, стойки, ячейки с крестом */
function drawPalletRack(p: Pen): void {
  const { hw, hd, w, d, s } = p;
  body(p);
  const beamT = clamp(d * 0.06, 1.5, 4);
  box(p, -hw, -hd, w, beamT, 0, s.accent, null);
  box(p, -hw, hd - beamT, w, beamT, 0, s.accent, null);
  const bays = sectionsAlong(w, d * 1.1, 1, 8);
  const postW = clamp(w * 0.02, 1.5, 4);
  for (let i = 0; i <= bays; i += 1) {
    const x = -hw + (w * i) / bays;
    const px = clamp(x - postW / 2, -hw, hw - postW);
    box(p, px, -hd, postW, d, 0, s.stroke, null);
  }
  for (let i = 0; i < bays; i += 1) {
    const x0 = -hw + (w * i) / bays + postW / 2 + 2;
    const x1 = -hw + (w * (i + 1)) / bays - postW / 2 - 2;
    const y0 = -hd + beamT + 2;
    const y1 = hd - beamT - 2;
    if (x1 - x0 < 3 || y1 - y0 < 3) continue;
    box(p, x0, y0, x1 - x0, y1 - y0, 0, withAlpha(s.accent, 0.12), withAlpha(s.stroke, 0.7), THIN_LW);
    line(p, x0, y0, x1, y1, withAlpha(s.stroke, 0.6), THIN_LW);
    line(p, x1, y0, x0, y1, withAlpha(s.stroke, 0.6), THIN_LW);
  }
}

/** Касса самообслуживания: экран у задней стороны, сканер, зона упаковки */
function drawSelfCheckout(p: Pen): void {
  const { hw, hd, w, d, s } = p;
  body(p, Math.min(4, p.m * 0.1));
  // Экран (под наклоном к покупателю)
  const scrW = w * 0.42;
  const scrH = clamp(d * 0.16, 2.5, 7);
  box(p, -scrW / 2, -hd + 2, scrW, scrH, 1, s.accent, null);
  box(p, -scrW / 2 + 1.2, -hd + 3, scrW - 2.4, Math.max(0.8, scrH - 2), 0.5, GLASS, null);
  // Сканер
  const scanW = w * 0.3;
  const scanH = clamp(d * 0.3, 3, d * 0.4);
  box(p, -scanW / 2, -hd + scrH + 4, scanW, scanH, 1, LIGHT, s.stroke, DETAIL_LW);
  line(p, -scanW / 2 + 2, -hd + scrH + 4 + scanH / 2, scanW / 2 - 2, -hd + scrH + 4 + scanH / 2, '#DC2626', THIN_LW);
  // Зона упаковки (весы) сбоку
  const bagW = clamp(w * 0.2, 3, w * 0.28);
  box(p, hw - bagW - 2, -hd + 2, bagW, d - 4, 1, null, withAlpha(s.stroke, 0.7), THIN_LW);
  dashedLine(p, hw - bagW - 2 + 2, hd - 4, hw - 4, -hd + 4, withAlpha(s.stroke, 0.6), [2, 2]);
  // Платёжный терминал
  const termR = clamp(p.m * 0.07, 1.5, 4);
  circle(p, -hw + termR + 3, -hd + d * 0.35, termR, s.accent, null);
}

/** Антикражные ворота: две стойки и проход */
function drawSecurityGate(p: Pen): void {
  const { hw, hd, w, d, s } = p;
  // Зона прохода
  setDash(p.ctx, [3, 3]);
  box(p, -hw, -hd, w, d, 0, withAlpha(s.fill, 0.45), withAlpha(s.stroke, 0.7), THIN_LW);
  setDash(p.ctx, []);
  const postW = clamp(w * 0.12, 3, w * 0.3);
  box(p, -hw, -hd, postW, d, Math.min(2, postW / 2), s.accent, s.stroke, p.s.lineWidth);
  box(p, hw - postW, -hd, postW, d, Math.min(2, postW / 2), s.accent, s.stroke, p.s.lineWidth);
  // Антенны внутри стоек
  line(p, -hw + postW / 2, -hd + 2, -hw + postW / 2, hd - 2, LIGHT, THIN_LW);
  line(p, hw - postW / 2, -hd + 2, hw - postW / 2, hd - 2, LIGHT, THIN_LW);
  // Направление прохода
  dashedLine(p, 0, -hd + 2, 0, hd - 2, withAlpha(s.stroke, 0.6), [2, 3]);
}

/** Примерочная: кабина, скамья у задней стенки, занавеска волной у +Y */
function drawFittingRoom(p: Pen): void {
  const { hw, hd, w, d, s } = p;
  body(p);
  const wallT = clamp(p.m * 0.05, 1.5, 4);
  // Стенки с трёх сторон (лицевая открыта)
  box(p, -hw, -hd, w, wallT, 0, s.stroke, null);
  box(p, -hw, -hd, wallT, d, 0, s.stroke, null);
  box(p, hw - wallT, -hd, wallT, d, 0, s.stroke, null);
  // Скамья и зеркало
  const benchH = clamp(d * 0.16, 2.5, 10);
  box(p, -hw + wallT + 2, -hd + wallT + 1, (w - 2 * wallT) * 0.5, benchH, 1, withAlpha(s.accent, 0.3), s.stroke, THIN_LW);
  line(p, hw - wallT - 1.5, -hd + d * 0.25, hw - wallT - 1.5, -hd + d * 0.6, GLASS, ACCENT_LW + 0.6);
  // Занавеска волной
  const span = w - 2 * wallT - 2;
  const waves = clamp(Math.round(span / 7), 2, 24);
  const r = span / waves / 2;
  const y = hd - r - 1;
  p.ctx.beginPath();
  for (let i = 0; i < waves; i += 1) {
    const cx = -hw + wallT + 1 + r * (2 * i + 1);
    const top = i % 2 === 0;
    p.ctx.arc(cx, y, r, Math.PI, 0, !top);
  }
  p.ctx.strokeStyle = s.accent;
  p.ctx.lineWidth = DETAIL_LW + 0.2;
  p.ctx.stroke();
}

/** ТВ-тумба: телевизор у -Y, ящики */
function drawTvStand(p: Pen): void {
  const { hw, hd, w, d, s } = p;
  body(p, 1);
  const tvW = w * 0.75;
  const tvT = clamp(d * 0.12, 2, 5);
  box(p, -tvW / 2, -hd + 2, tvW, tvT, 1, '#1E293B', null);
  // Подставка ТВ
  boxC(p, 0, -hd + 2 + tvT + 1.5, Math.max(4, tvW * 0.2), 3, 0.5, s.accent, null);
  // Секции ящиков у лицевой стороны
  const n = sectionsAlong(w, d * 1.2, 2, 4);
  for (let i = 1; i < n; i += 1) {
    const x = -hw + (w * i) / n;
    line(p, x, hd * 0.1, x, hd - 1, withAlpha(s.stroke, 0.7), THIN_LW);
  }
  for (let i = 0; i < n; i += 1) {
    const cx = -hw + (w * (i + 0.5)) / n;
    line(p, cx - 3, hd - 2.5, cx + 3, hd - 2.5, s.accent, ACCENT_LW);
  }
}

/** Письменный стол: столешница, тумба с ящиками, монитор и клавиатура */
function drawDesk(p: Pen): void {
  const { hw, hd, w, d, s } = p;
  body(p, 1);
  // Тумба
  const pedW = clamp(w * 0.28, 5, w * 0.35);
  box(p, hw - pedW - 1.5, -hd + 1.5, pedW, d - 3, 0, withAlpha(s.accent, 0.15), withAlpha(s.stroke, 0.7), THIN_LW);
  for (const k of [0.33, 0.66]) {
    const y = -hd + d * k;
    line(p, hw - pedW - 1.5, y, hw - 1.5, y, withAlpha(s.stroke, 0.6), THIN_LW);
  }
  // Монитор
  const monW = clamp(w * 0.3, 5, w * 0.45);
  const cx = -pedW / 2;
  box(p, cx - monW / 2, -hd + 2.5, monW, clamp(d * 0.07, 1.5, 4), 0.5, '#1E293B', null);
  // Клавиатура
  const kbW = monW * 0.8;
  const kbH = clamp(d * 0.14, 2, 7);
  box(p, cx - kbW / 2, hd * 0.15, kbW, kbH, 1, LIGHT, s.stroke, THIN_LW);
}

/** Кровать: изголовье у -Y, подушки, одеяло с отогнутым углом */
function drawBed(p: Pen, pillows: number): void {
  const { hw, hd, w, d, s } = p;
  body(p, Math.min(3, p.m * 0.05));
  const head = clamp(d * 0.05, 2, 6);
  box(p, -hw, -hd, w, head, 1, s.accent, null);
  const inset = clamp(p.m * 0.04, 1.5, 4);
  // Матрас
  const mx = -hw + inset;
  const mw = w - 2 * inset;
  const my = -hd + head + 1;
  const mh = d - head - 1 - inset;
  box(p, mx, my, mw, mh, 2, LIGHT, withAlpha(s.stroke, 0.7), THIN_LW);
  // Подушки
  const pillowH = clamp(mh * 0.16, 2.5, mh * 0.25);
  const gap = clamp(mw * 0.04, 1.5, 5);
  const n = Math.max(1, pillows);
  const pw = (mw - gap * (n + 1)) / n;
  for (let i = 0; i < n; i += 1) {
    box(p, mx + gap + i * (pw + gap), my + gap * 0.7, pw, pillowH, Math.min(4, pillowH / 2), '#FFFFFF', s.stroke, THIN_LW);
  }
  // Одеяло с отогнутым углом
  const yB = my + pillowH + gap * 0.7 + clamp(mh * 0.08, 1.5, 8);
  const yF = my + mh;
  const xL = mx;
  const xR = mx + mw;
  const f = clamp(Math.min(mw, yF - yB) * 0.3, 2, 40);
  polygon(
    p,
    [
      [xL, yB],
      [xR - f, yB],
      [xR, yB + f],
      [xR, yF],
      [xL, yF],
    ],
    withAlpha(s.accent, 0.3),
    s.stroke,
    THIN_LW,
  );
  // Отогнутый клапан
  polygon(
    p,
    [
      [xR - f, yB],
      [xR, yB + f],
      [xR - f, yB + f],
    ],
    '#FFFFFF',
    s.stroke,
    THIN_LW,
  );
}

/** Шкаф: двери у +Y, штанга с плечиками, диагональ «купе» */
function drawWardrobe(p: Pen): void {
  const { hw, hd, w, d, s } = p;
  body(p);
  const doorT = clamp(d * 0.08, 2, 4);
  // Диагональ корпуса
  line(p, -hw + 1, -hd + 1, hw - 1, hd - doorT - 1, withAlpha(s.stroke, 0.35), THIN_LW);
  // Штанга и плечики
  const railY = -hd + (d - doorT) * 0.45;
  line(p, -hw + 3, railY, hw - 3, railY, s.accent, DETAIL_LW);
  const n = clamp(Math.floor((w - 8) / 6), 0, 40);
  const hh = (d - doorT) * 0.3;
  for (let i = 0; i < n; i += 1) {
    const x = -hw + 4 + ((w - 8) * (i + 0.5)) / n;
    line(p, x, railY - hh, x, railY + hh, withAlpha(s.stroke, 0.5), THIN_LW);
  }
  // Двери-купе (две створки со смещением)
  const doorY = hd - doorT;
  box(p, -hw + 1, doorY - 1, w / 2, doorT, 0, withAlpha(s.accent, 0.35), s.stroke, THIN_LW);
  box(p, -1 + 1, doorY, w / 2 - 1, doorT - 0.5, 0, withAlpha(s.accent, 0.35), s.stroke, THIN_LW);
}

/** Прикроватная тумба: лампа, ручка ящика */
function drawNightstand(p: Pen): void {
  const { hd, s } = p;
  body(p, 1.5);
  circle(p, 0, -hd * 0.15, p.m * 0.24, LIGHT, s.accent, DETAIL_LW);
  circle(p, 0, -hd * 0.15, Math.max(1, p.m * 0.07), s.accent, null);
  line(p, -p.w * 0.18, hd - 2.5, p.w * 0.18, hd - 2.5, s.accent, ACCENT_LW);
}

/** Комод: ряд ящиков с ручками у лицевой стороны */
function drawDresser(p: Pen): void {
  const { hw, hd, w, d, s } = p;
  body(p, 1);
  const inset = clamp(p.m * 0.08, 2, 4);
  box(p, -hw + inset, -hd + inset, w - 2 * inset, d - 2 * inset, 1, null, withAlpha(s.stroke, 0.5), THIN_LW);
  const n = sectionsAlong(w, d * 1.1, 2, 5);
  for (let i = 1; i < n; i += 1) {
    const x = -hw + (w * i) / n;
    line(p, x, -hd + inset, x, hd, withAlpha(s.stroke, 0.7), THIN_LW);
  }
  for (let i = 0; i < n; i += 1) {
    const cx = -hw + (w * (i + 0.5)) / n;
    const hl = Math.min(6, w / n / 4);
    line(p, cx - hl, hd - 2.5, cx + hl, hd - 2.5, s.accent, ACCENT_LW);
  }
}

/** Кухонная столешница: фартук у -Y, кант лицевой кромки, модули */
function drawKitchenCounter(p: Pen): void {
  const { hw, hd, w, d, s } = p;
  body(p);
  line(p, -hw + 1, -hd + 2, hw - 1, -hd + 2, s.accent, ACCENT_LW);
  line(p, -hw + 1, hd - 3, hw - 1, hd - 3, withAlpha(s.stroke, 0.7), THIN_LW);
  const n = sectionsAlong(w, d, 1, 8);
  for (let i = 1; i < n; i += 1) {
    const x = -hw + (w * i) / n;
    dashedLine(p, x, -hd + 3, x, hd - 3, withAlpha(s.stroke, 0.45), [2, 2]);
  }
}

/** Кухонная мойка: чаша, слив, смеситель у -Y, сушилка сбоку */
function drawKitchenSink(p: Pen): void {
  const { hw, hd, w, d, s } = p;
  body(p);
  line(p, -hw + 1, -hd + 2, hw - 1, -hd + 2, s.accent, ACCENT_LW);
  const wide = w > d * 1.5;
  const bowlW = wide ? w * 0.42 : w * 0.62;
  const bowlH = d * 0.56;
  const bowlCx = wide ? -hw + w * 0.06 + bowlW / 2 : 0;
  const bowlCy = hd * 0.15;
  boxC(p, bowlCx, bowlCy, bowlW, bowlH, Math.min(bowlW, bowlH) * 0.25, LIGHT, s.stroke, DETAIL_LW);
  circle(p, bowlCx, bowlCy, clamp(p.m * 0.05, 1, 3), s.stroke, null);
  // Смеситель
  const tapR = clamp(p.m * 0.05, 1.2, 3);
  const tapY = bowlCy - bowlH / 2 - tapR - 1;
  circle(p, bowlCx, tapY, tapR, s.accent, null);
  line(p, bowlCx, tapY, bowlCx, bowlCy - bowlH * 0.2, s.accent, ACCENT_LW);
  if (wide) {
    // Рифлёная сушилка
    const x0 = bowlCx + bowlW / 2 + 3;
    const x1 = hw - 3;
    const ribs = clamp(Math.round((x1 - x0) / 5), 2, 12);
    for (let i = 0; i < ribs; i += 1) {
      const x = x0 + ((x1 - x0) * (i + 0.5)) / ribs;
      line(p, x, bowlCy - bowlH * 0.4, x, bowlCy + bowlH * 0.4, withAlpha(s.stroke, 0.5), THIN_LW);
    }
  }
}

/** Плита: четыре конфорки и ручки управления у лицевой стороны */
function drawStove(p: Pen): void {
  const { hw, hd, w, d, s } = p;
  body(p, 1.5);
  const panelH = clamp(d * 0.14, 2.5, 8);
  const topH = d - panelH;
  const cellW = w / 2;
  const cellH = topH / 2;
  const sizes = [0.36, 0.28, 0.3, 0.38];
  let idx = 0;
  for (const row of [0, 1]) {
    for (const col of [0, 1]) {
      const cx = -hw + cellW * (col + 0.5);
      const cy = -hd + cellH * (row + 0.5);
      const r = Math.min(cellW, cellH) * sizes[idx];
      circle(p, cx, cy, r, withAlpha(s.accent, 0.12), s.stroke, DETAIL_LW);
      circle(p, cx, cy, r * 0.55, null, withAlpha(s.stroke, 0.6), THIN_LW);
      idx += 1;
    }
  }
  // Панель управления
  line(p, -hw + 1, hd - panelH, hw - 1, hd - panelH, withAlpha(s.stroke, 0.7), THIN_LW);
  const knobR = clamp(panelH * 0.3, 0.8, 2.5);
  for (let i = 0; i < 4; i += 1) {
    const cx = -hw + (w * (i + 1)) / 5;
    circle(p, cx, hd - panelH / 2, knobR, s.accent, null);
  }
}

/** Бытовой холодильник: дверь у +Y с ручкой, решётка у -Y */
function drawHomeFridge(p: Pen): void {
  const { hw, hd, w, d, s } = p;
  body(p, 2);
  const doorT = clamp(d * 0.12, 2, 6);
  box(p, -hw + 1, hd - doorT - 1, w - 2, doorT, 1, withAlpha(s.accent, 0.35), s.stroke, THIN_LW);
  line(p, hw - 4, hd - doorT - 1, hw - 4, hd - 1, s.accent, ACCENT_LW + 0.4);
  // Решётка компрессора
  const vents = clamp(Math.round(w / 6), 2, 10);
  for (let i = 1; i < vents; i += 1) {
    const x = -hw + (w * i) / vents;
    line(p, x, -hd + 1.5, x, -hd + clamp(d * 0.1, 2, 5), withAlpha(s.stroke, 0.6), THIN_LW);
  }
  // Диагональ — условное обозначение бытового прибора
  line(p, -hw + 2, -hd + clamp(d * 0.1, 2, 5) + 1, hw - 2, hd - doorT - 2, withAlpha(s.stroke, 0.3), THIN_LW);
}

/** Ванна: скруглённая чаша, слив и смеситель у торца */
function drawBathtub(p: Pen): void {
  const { hw, hd, w, d, s } = p;
  body(p, Math.min(4, p.m * 0.08));
  const inset = clamp(p.m * 0.1, 2, 7);
  const endInset = inset * 1.6;
  const bx = -hw + endInset;
  const bw = w - endInset - inset;
  const by = -hd + inset;
  const bh = d - 2 * inset;
  box(p, bx, by, bw, bh, Math.min(bw, bh) * 0.45, LIGHT, s.stroke, DETAIL_LW);
  // Слив
  circle(p, bx + Math.min(bw, bh) * 0.25, 0, clamp(p.m * 0.05, 1, 3), s.stroke, null);
  // Смеситель на борту
  const tapR = clamp(p.m * 0.05, 1, 3);
  circle(p, -hw + endInset / 2, 0, tapR, s.accent, null);
  line(p, -hw + endInset / 2, 0, bx + 2, 0, s.accent, ACCENT_LW);
}

/** Душевой поддон: диагонали к сливу */
function drawShower(p: Pen): void {
  const { hw, hd, w, d, s } = p;
  body(p, 1.5);
  const inset = clamp(p.m * 0.06, 2, 5);
  const x0 = -hw + inset;
  const y0 = -hd + inset;
  const x1 = hw - inset;
  const y1 = hd - inset;
  box(p, x0, y0, w - 2 * inset, d - 2 * inset, 2, LIGHT, s.stroke, THIN_LW);
  const drainR = clamp(p.m * 0.06, 1.2, 4);
  for (const [x, y] of [[x0, y0], [x1, y0], [x0, y1], [x1, y1]] as const) {
    line(p, x, y, x * 0.15, y * 0.15, withAlpha(s.stroke, 0.55), THIN_LW);
  }
  circle(p, 0, 0, drainR, s.accent, s.stroke, THIN_LW);
  // Лейка у задней стенки
  circle(p, 0, y0 + Math.min(4, d * 0.08) + 1, clamp(p.m * 0.05, 1, 3), null, s.accent, DETAIL_LW);
}

/** Унитаз: бачок у -Y, овальная чаша */
function drawToilet(p: Pen): void {
  const { hd, w, d, s } = p;
  const tankH = clamp(d * 0.28, 3, d * 0.35);
  const tankW = w * 0.9;
  box(p, -tankW / 2, -hd, tankW, tankH, Math.min(2, tankH / 3), s.fill, s.stroke, p.s.lineWidth);
  // Кнопка смыва
  circle(p, 0, -hd + tankH / 2, clamp(p.m * 0.05, 1, 2.5), s.accent, null);
  const bowlTop = -hd + tankH;
  const bowlH = d - tankH;
  const rx = w * 0.4;
  const ry = bowlH / 2 - 0.5;
  const cy = bowlTop + bowlH / 2;
  oval(p, 0, cy, rx, ry, s.fill, s.stroke, p.s.lineWidth);
  oval(p, 0, cy + ry * 0.1, rx * 0.68, ry * 0.68, LIGHT, s.stroke, THIN_LW);
}

/** Раковина: столешница, овальная чаша, смеситель у -Y */
function drawWashbasin(p: Pen): void {
  const { hd, w, d, s } = p;
  body(p, Math.min(4, p.m * 0.12));
  const cy = hd * 0.12;
  const rx = w * 0.37;
  const ry = d * 0.33;
  oval(p, 0, cy, rx, ry, LIGHT, s.stroke, DETAIL_LW);
  circle(p, 0, cy + ry * 0.1, clamp(p.m * 0.05, 1, 2.5), s.stroke, null);
  const tapR = clamp(p.m * 0.06, 1.2, 3);
  const tapY = -hd + tapR + 2;
  circle(p, 0, tapY, tapR, s.accent, null);
  line(p, 0, tapY, 0, cy - ry * 0.55, s.accent, ACCENT_LW);
}

/** Стиральная машина: люк и панель управления у -Y */
function drawWashingMachine(p: Pen): void {
  const { hw, hd, w, d, s } = p;
  body(p, 2);
  const panelH = clamp(d * 0.16, 2.5, 8);
  box(p, -hw + 1, -hd + 1, w - 2, panelH, 1, withAlpha(s.accent, 0.25), null);
  circle(p, hw - 1 - panelH * 0.7, -hd + 1 + panelH / 2, Math.max(0.8, panelH * 0.3), s.accent, null);
  line(p, -hw + 3, -hd + 1 + panelH / 2, -hw + 3 + w * 0.3, -hd + 1 + panelH / 2, withAlpha(s.stroke, 0.6), THIN_LW);
  const cy = (-hd + 1 + panelH + hd) / 2;
  const r = Math.min(w, d - panelH - 1) * 0.36;
  circle(p, 0, cy, r, GLASS, s.stroke, DETAIL_LW + 0.2);
  circle(p, 0, cy, r * 0.68, null, withAlpha(s.stroke, 0.55), THIN_LW);
}

/**
 * Рисует условное обозначение предмета вида `kind` в локальных координатах.
 *
 * @returns `true`, если обозначение само показывает лицевую сторону (`+Y`)
 *   — тогда отдельная метка не нужна; `false` для симметричных обозначений
 *   и для упрощённого рисования мелких предметов.
 */
export function drawPlanSymbol(
  ctx: CanvasRenderingContext2D,
  kind: FurnitureKind,
  wPx: number,
  dPx: number,
  style: PlanSymbolStyle,
): boolean {
  if (!Number.isFinite(wPx) || !Number.isFinite(dPx) || wPx <= 0 || dPx <= 0) return false;
  const p: Pen = { ctx, w: wPx, d: dPx, hw: wPx / 2, hd: dPx / 2, m: Math.min(wPx, dPx), s: style };

  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  setDash(ctx, []);

  if (p.m < PLAN_SYMBOL_MIN_DETAIL_PX) {
    body(p);
    ctx.restore();
    return false;
  }

  let showsFront = true;
  switch (kind) {
    case 'table':
      drawTable(p);
      showsFront = false;
      break;
    case 'coffee-table':
      drawTable(p, true);
      showsFront = false;
      break;
    case 'chair':
      drawChair(p);
      break;
    case 'sofa':
      drawSeating(p, p.w > p.d * 2.4 ? 3 : 2);
      break;
    case 'armchair':
      drawSeating(p, 1);
      break;
    case 'bench':
      drawBench(p);
      showsFront = false;
      break;
    case 'shelf':
      drawShelf(p);
      break;
    case 'bookcase':
      drawBookcase(p);
      break;
    case 'showcase':
      drawShowcase(p);
      break;
    case 'checkout':
      drawCheckout(p);
      break;
    case 'rack':
      drawIsland(p);
      showsFront = false;
      break;
    case 'gondola':
      drawGondola(p);
      showsFront = false;
      break;
    case 'fridge':
      drawFridge(p);
      break;
    case 'freezer':
      drawFreezer(p);
      showsFront = false;
      break;
    case 'clothes-rail':
      drawClothesRail(p);
      showsFront = false;
      break;
    case 'mannequin':
      drawMannequin(p);
      break;
    case 'podium':
      drawPodium(p);
      showsFront = false;
      break;
    case 'pallet-rack':
      drawPalletRack(p);
      showsFront = false;
      break;
    case 'self-checkout':
      drawSelfCheckout(p);
      break;
    case 'security-gate':
      drawSecurityGate(p);
      showsFront = false;
      break;
    case 'fitting-room':
      drawFittingRoom(p);
      break;
    case 'tv-stand':
      drawTvStand(p);
      break;
    case 'desk':
      drawDesk(p);
      break;
    case 'bed-double':
      drawBed(p, 2);
      break;
    case 'bed-single':
      drawBed(p, 1);
      break;
    case 'wardrobe':
      drawWardrobe(p);
      break;
    case 'nightstand':
      drawNightstand(p);
      break;
    case 'dresser':
      drawDresser(p);
      break;
    case 'kitchen-counter':
      drawKitchenCounter(p);
      break;
    case 'kitchen-sink':
      drawKitchenSink(p);
      break;
    case 'stove':
      drawStove(p);
      break;
    case 'home-fridge':
      drawHomeFridge(p);
      break;
    case 'bathtub':
      drawBathtub(p);
      showsFront = false;
      break;
    case 'shower':
      drawShower(p);
      break;
    case 'toilet':
      drawToilet(p);
      break;
    case 'washbasin':
      drawWashbasin(p);
      break;
    case 'washing-machine':
      drawWashingMachine(p);
      break;
    default: {
      const _exhaustive: never = kind;
      void _exhaustive;
      body(p);
      showsFront = false;
    }
  }

  ctx.restore();
  return showsFront;
}
