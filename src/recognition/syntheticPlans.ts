/**
 * Синтетические растровые планы с эталонной разметкой стен и проёмов.
 *
 * Используются бенчмарком распознавания (`scripts/recognition-benchmark.ts`) и unit-тестами.
 * Модуль чистый: без DOM и Node API, полностью детерминированный (только сидированный ГПСЧ).
 *
 * Соглашения эталонной разметки:
 * - стена задаётся осевой линией; в углах концы лежат в точке пересечения осей;
 *   стена, примыкающая к другой (T-узел), заканчивается на оси несущей стены;
 *   свободный конец — по нарисованному торцу;
 * - стена, прерванная проёмами, — одна эталонная стена через все проёмы;
 *   длинная стена с несколькими T-примыканиями — тоже одна стена;
 * - центр проёма лежит на оси стены, `widthPx` — длина чистого разрыва вдоль стены.
 *
 * Отрисовка без сглаживания: пиксель закрашивается, если его центр попадает в многоугольник.
 */
import type { OpeningType, Point2D } from '../model/types';

export interface SyntheticWallTruth {
  start: Point2D;
  end: Point2D;
  thicknessPx: number;
}

export interface SyntheticOpeningTruth {
  type: OpeningType;
  center: Point2D;
  widthPx: number;
  wallIndex: number;
}

export interface SyntheticPlan {
  /** Идентификатор в kebab-case */
  id: string;
  titleRu: string;
  width: number;
  height: number;
  /** RGBA, непрозрачный, белый фон */
  rgba: Uint8ClampedArray;
  walls: SyntheticWallTruth[];
  openings: SyntheticOpeningTruth[];
}

// ---------------------------------------------------------------------------
// Векторная арифметика и ГПСЧ
// ---------------------------------------------------------------------------

type Rgb = readonly [number, number, number];
type Transform = (p: Point2D) => Point2D;
type Rng = () => number;

const IDENTITY: Transform = (p) => ({ x: p.x, y: p.y });

const P = (x: number, y: number): Point2D => ({ x, y });
const add = (a: Point2D, b: Point2D): Point2D => P(a.x + b.x, a.y + b.y);
const sub = (a: Point2D, b: Point2D): Point2D => P(a.x - b.x, a.y - b.y);
const mul = (a: Point2D, k: number): Point2D => P(a.x * k, a.y * k);
const dot = (a: Point2D, b: Point2D): number => a.x * b.x + a.y * b.y;
const dist = (a: Point2D, b: Point2D): number => Math.hypot(a.x - b.x, a.y - b.y);
const unit = (a: Point2D): Point2D => {
  const l = Math.hypot(a.x, a.y) || 1;
  return P(a.x / l, a.y / l);
};
/** Нормаль (поворот на +90° в экранных координатах) */
const perp = (u: Point2D): Point2D => P(-u.y, u.x);
const gray = (v: number): Rgb => {
  const g = Math.max(0, Math.min(255, Math.round(v)));
  return [g, g, g];
};

/** Сидированный ГПСЧ mulberry32: значения в [0, 1) */
function createRng(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function rotationAbout(center: Point2D, degrees: number): Transform {
  const a = (degrees * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  return (p) => {
    const dx = p.x - center.x;
    const dy = p.y - center.y;
    return P(center.x + dx * c - dy * s, center.y + dx * s + dy * c);
  };
}

// ---------------------------------------------------------------------------
// Растеризатор
// ---------------------------------------------------------------------------

/** Заливка многоугольника (правило чёт-нечет) по центрам пикселей */
function scanPolygon(
  poly: Point2D[],
  width: number,
  height: number,
  visit: (x: number, y: number) => void,
): void {
  if (poly.length < 3) return;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of poly) {
    minY = Math.min(minY, p.y);
    maxY = Math.max(maxY, p.y);
  }
  const y0 = Math.max(0, Math.ceil(minY - 0.5));
  const y1 = Math.min(height - 1, Math.floor(maxY - 0.5));
  const xs: number[] = [];
  for (let y = y0; y <= y1; y++) {
    const yc = y + 0.5;
    xs.length = 0;
    for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
      const a = poly[j];
      const b = poly[i];
      if ((a.y <= yc && yc < b.y) || (b.y <= yc && yc < a.y)) {
        xs.push(a.x + ((yc - a.y) * (b.x - a.x)) / (b.y - a.y));
      }
    }
    xs.sort((m, n) => m - n);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const xa = Math.max(0, Math.ceil(xs[k] - 0.5));
      const xb = Math.min(width - 1, Math.ceil(xs[k + 1] - 0.5) - 1);
      for (let x = xa; x <= xb; x++) visit(x, y);
    }
  }
}

/** Четырёхугольник толстой линии от a до b с удлинением концов на capA / capB */
function lineQuad(a: Point2D, b: Point2D, w: number, capA = 0, capB = capA): Point2D[] {
  const u = unit(sub(b, a));
  const n = mul(perp(u), w / 2);
  const a2 = sub(a, mul(u, capA));
  const b2 = add(b, mul(u, capB));
  return [add(a2, n), add(b2, n), sub(b2, n), sub(a2, n)];
}

/**
 * Простейшие штриховые глифы (сетка 4 x 6) для цифр, кириллицы и знаков —
 * имитация надписей чертежа без шрифтов.
 */
const GLYPHS: Record<string, number[][][]> = {
  '0': [[[0, 0], [4, 0], [4, 6], [0, 6], [0, 0]]],
  '1': [[[1, 1], [2, 0], [2, 6]], [[1, 6], [3, 6]]],
  '2': [[[0, 1], [1, 0], [3, 0], [4, 1], [4, 2], [0, 6], [4, 6]]],
  '3': [[[0, 0], [4, 0], [2, 2.5], [4, 3.5], [4, 5], [3, 6], [1, 6], [0, 5]]],
  '4': [[[3, 6], [3, 0], [0, 4], [4, 4]]],
  '5': [[[4, 0], [0, 0], [0, 3], [3, 3], [4, 4], [4, 5], [3, 6], [0, 6]]],
  '6': [[[4, 0], [1, 0], [0, 1], [0, 6], [4, 6], [4, 3], [0, 3]]],
  '7': [[[0, 0], [4, 0], [1, 6]]],
  '8': [[[0, 0], [4, 0], [4, 6], [0, 6], [0, 0]], [[0, 3], [4, 3]]],
  '9': [[[4, 3], [0, 3], [0, 0], [4, 0], [4, 5], [3, 6], [0, 6]]],
  '.': [[[2, 5.4], [2, 6]]],
  ',': [[[2, 5], [1.5, 6.5]]],
  ':': [[[2, 1.5], [2, 2.1]], [[2, 4.5], [2, 5.1]]],
  '-': [[[0.5, 3], [3.5, 3]]],
  'x': [[[0.5, 2], [3.5, 5]], [[3.5, 2], [0.5, 5]]],
  'м': [[[0, 6], [0, 2], [2, 4], [4, 2], [4, 6]]],
  '²': [[[0, 0], [2, 0], [2, 1], [0, 2.5], [2, 2.5]]],
  'А': [[[0, 6], [2, 0], [4, 6]], [[1, 4], [3, 4]]],
  'Б': [[[4, 0], [0, 0], [0, 6], [3, 6], [4, 5], [4, 4], [3, 3], [0, 3]]],
  'В': [[[0, 3], [3, 3], [4, 2], [4, 1], [3, 0], [0, 0], [0, 6], [3, 6], [4, 5], [4, 4], [3, 3]]],
  'Г': [[[4, 0], [0, 0], [0, 6]]],
  'Д': [[[0, 6.5], [0, 5], [4, 5], [4, 6.5]], [[0.5, 5], [1.5, 0], [3.5, 0], [3.5, 5]]],
  'Е': [[[4, 0], [0, 0], [0, 6], [4, 6]], [[0, 3], [3, 3]]],
  'Ж': [[[2, 0], [2, 6]], [[0, 0], [2, 3], [4, 0]], [[0, 6], [2, 3], [4, 6]]],
  'З': [[[0, 0], [4, 0], [2, 3], [4, 4], [4, 5], [3, 6], [0, 6]]],
  'И': [[[0, 0], [0, 6], [4, 0], [4, 6]]],
  'К': [[[0, 0], [0, 6]], [[4, 0], [0, 3], [4, 6]]],
  'Л': [[[0, 6], [1.5, 0], [4, 0], [4, 6]]],
  'М': [[[0, 6], [0, 0], [2, 3], [4, 0], [4, 6]]],
  'Н': [[[0, 0], [0, 6]], [[4, 0], [4, 6]], [[0, 3], [4, 3]]],
  'О': [[[0, 0], [4, 0], [4, 6], [0, 6], [0, 0]]],
  'П': [[[0, 6], [0, 0], [4, 0], [4, 6]]],
  'Р': [[[0, 6], [0, 0], [4, 0], [4, 3], [0, 3]]],
  'С': [[[4, 0], [0, 0], [0, 6], [4, 6]]],
  'Т': [[[0, 0], [4, 0]], [[2, 0], [2, 6]]],
  'У': [[[0, 0], [2, 3.5]], [[4, 0], [1, 6]]],
  'Ф': [[[2, 0], [2, 6]], [[0, 1], [4, 1], [4, 4], [0, 4], [0, 1]]],
  'Х': [[[0, 0], [4, 6]], [[4, 0], [0, 6]]],
  'Ш': [[[0, 0], [0, 6], [4, 6], [4, 0]], [[2, 0], [2, 6]]],
  'Ы': [[[0, 0], [0, 6], [2.5, 6], [2.5, 3], [0, 3]], [[4, 0], [4, 6]]],
  'Ь': [[[0, 0], [0, 6], [4, 6], [4, 3], [0, 3]]],
  'Э': [[[0, 0], [4, 0], [4, 6], [0, 6]], [[1, 3], [4, 3]]],
  'Я': [[[4, 6], [4, 0], [0, 0], [0, 3], [4, 3]], [[2, 3], [0, 6]]],
  'Ц': [[[0, 0], [0, 6], [4, 6], [4, 0]], [[4, 6], [4.5, 7]]],
  'Ч': [[[0, 0], [0, 3], [4, 3]], [[4, 0], [4, 6]]],
  'Ю': [[[0, 0], [0, 6]], [[0, 3], [1.5, 3]], [[1.5, 0], [4, 0], [4, 6], [1.5, 6], [1.5, 0]]],
};

class Canvas {
  readonly rgba: Uint8ClampedArray;

  constructor(
    readonly width: number,
    readonly height: number,
    readonly tf: Transform,
    background: Rgb | ((x: number, y: number) => number) = [255, 255, 255],
  ) {
    this.rgba = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const o = (y * width + x) * 4;
        if (typeof background === 'function') {
          const g = background(x, y);
          this.rgba[o] = g;
          this.rgba[o + 1] = g;
          this.rgba[o + 2] = g;
        } else {
          this.rgba[o] = background[0];
          this.rgba[o + 1] = background[1];
          this.rgba[o + 2] = background[2];
        }
        this.rgba[o + 3] = 255;
      }
    }
  }

  setPx(x: number, y: number, c: Rgb): void {
    if (x < 0 || y < 0 || x >= this.width || y >= this.height) return;
    const o = (y * this.width + x) * 4;
    this.rgba[o] = c[0];
    this.rgba[o + 1] = c[1];
    this.rgba[o + 2] = c[2];
  }

  /** Заливка многоугольника, заданного в координатах плана (до преобразования) */
  fill(poly: Point2D[], c: Rgb): void {
    scanPolygon(poly.map(this.tf), this.width, this.height, (x, y) => this.setPx(x, y, c));
  }

  line(a: Point2D, b: Point2D, w: number, c: Rgb, cap = 0): void {
    if (dist(a, b) < 1e-6) return;
    this.fill(lineQuad(a, b, w, cap), c);
  }

  polyline(points: Point2D[], w: number, c: Rgb, closed = false): void {
    const n = points.length;
    const last = closed ? n : n - 1;
    for (let i = 0; i < last; i++) {
      this.line(points[i], points[(i + 1) % n], w, c, w / 2);
    }
  }

  arc(center: Point2D, r: number, a0: number, a1: number, w: number, c: Rgb): void {
    const steps = Math.max(6, Math.ceil((Math.abs(a1 - a0) * r) / 3));
    const pts: Point2D[] = [];
    for (let i = 0; i <= steps; i++) {
      const a = a0 + ((a1 - a0) * i) / steps;
      pts.push(P(center.x + Math.cos(a) * r, center.y + Math.sin(a) * r));
    }
    this.polyline(pts, w, c);
  }

  circle(center: Point2D, r: number, w: number, c: Rgb): void {
    this.arc(center, r, 0, Math.PI * 2, w, c);
  }

  rect(x0: number, y0: number, x1: number, y1: number, w: number, c: Rgb): void {
    this.polyline([P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)], w, c, true);
  }

  /** Штриховая надпись; (x, y) — левый верхний угол, size — высота символа */
  text(s: string, x: number, y: number, size: number, w: number, c: Rgb): void {
    const k = size / 6;
    let cx = x;
    for (const ch of s) {
      const glyph = GLYPHS[ch];
      if (glyph) {
        for (const stroke of glyph) {
          this.polyline(stroke.map(([gx, gy]) => P(cx + gx * k, y + gy * k)), w, c);
        }
      }
      cx += 6 * k;
    }
  }

  textCentered(s: string, cx: number, cy: number, size: number, w: number, c: Rgb): void {
    const width = [...s].length * size - size / 3;
    this.text(s, cx - width / 2, cy - size / 2, size, w, c);
  }
}

/** Размытие 3x3 (box blur) по RGB-каналам */
function boxBlur3(rgba: Uint8ClampedArray, width: number, height: number): void {
  const src = new Uint8ClampedArray(rgba);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      for (let ch = 0; ch < 3; ch++) {
        let sum = 0;
        let count = 0;
        for (let dy = -1; dy <= 1; dy++) {
          const yy = y + dy;
          if (yy < 0 || yy >= height) continue;
          for (let dx = -1; dx <= 1; dx++) {
            const xx = x + dx;
            if (xx < 0 || xx >= width) continue;
            sum += src[(yy * width + xx) * 4 + ch];
            count++;
          }
        }
        rgba[(y * width + x) * 4 + ch] = Math.round(sum / count);
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Описание плана: стены (осевые линии) и проёмы
// ---------------------------------------------------------------------------

interface WallSpec {
  a: Point2D;
  b: Point2D;
  t: number;
}

interface OpeningSpec {
  wall: number;
  type: OpeningType;
  /** Расстояние от начала стены до центра проёма вдоль оси */
  at: number;
  width: number;
  /** Сторона открывания двери относительно нормали стены perp(b - a) */
  swing?: 1 | -1;
  /** Петли у дальнего от начала стены косяка */
  hingeAtEnd?: boolean;
}

interface Layout {
  walls: WallSpec[];
  openings: OpeningSpec[];
}

type WallStyle = 'solid' | 'hollow' | 'hatched';

interface RenderOptions {
  style: WallStyle;
  wallColor: (wallIndex: number) => Rgb;
  symbolColor: Rgb;
  /** Случайное отклонение толщины стены при отрисовке (px), эталон не меняется */
  thicknessJitter?: () => number;
  /** Рисовать ли полотно и дугу двери (по умолчанию да); без них дверь — чистый разрыв стены */
  doorSymbols?: boolean;
}

const W = (x0: number, y0: number, x1: number, y1: number, t: number): WallSpec => ({
  a: P(x0, y0),
  b: P(x1, y1),
  t,
});

/** Прямоугольный контур: 0 — верх, 1 — право, 2 — низ (слева направо), 3 — лево (сверху вниз) */
function rectWalls(x0: number, y0: number, x1: number, y1: number, t: number): WallSpec[] {
  return [W(x0, y0, x1, y0, t), W(x1, y0, x1, y1, t), W(x0, y1, x1, y1, t), W(x0, y0, x0, y1, t)];
}

/**
 * Удлинение торца стены в углу (L-узел), чтобы угол был залит без выемок (скос «на ус»).
 * Для T-узла (конец на оси другой стены) и свободного конца удлинение не нужно.
 */
function endExtension(walls: WallSpec[], index: number, atEnd: boolean): number {
  const wall = walls[index];
  const p = atEnd ? wall.b : wall.a;
  const away = unit(atEnd ? sub(wall.a, wall.b) : sub(wall.b, wall.a));
  let maxT = wall.t;
  let minAlpha = Infinity;
  walls.forEach((other, j) => {
    if (j === index) return;
    for (const [q, r] of [
      [other.a, other.b],
      [other.b, other.a],
    ] as const) {
      if (dist(p, q) < 0.5) {
        maxT = Math.max(maxT, other.t);
        const alpha = Math.acos(Math.max(-1, Math.min(1, dot(away, unit(sub(r, q))))));
        minAlpha = Math.min(minAlpha, alpha);
      }
    }
  });
  if (!Number.isFinite(minAlpha)) return 0;
  const half = maxT / 2;
  if (minAlpha < 1e-3) return half;
  return Math.min(half, half / Math.tan(minAlpha / 2));
}

function openingFrame(layout: Layout, o: OpeningSpec) {
  const wall = layout.walls[o.wall];
  const u = unit(sub(wall.b, wall.a));
  const n = perp(u);
  const center = add(wall.a, mul(u, o.at));
  const j0 = sub(center, mul(u, o.width / 2));
  const j1 = add(center, mul(u, o.width / 2));
  return { wall, u, n, center, j0, j1 };
}

function renderLayout(canvas: Canvas, layout: Layout, opts: RenderOptions): void {
  const { width, height } = canvas;
  // 1. Маска стен: индекс стены + 1
  const mask = new Int16Array(width * height);
  layout.walls.forEach((wall, i) => {
    const t = Math.max(2, wall.t + (opts.thicknessJitter ? opts.thicknessJitter() : 0));
    const poly = lineQuad(wall.a, wall.b, t, endExtension(layout.walls, i, false), endExtension(layout.walls, i, true));
    scanPolygon(poly.map(canvas.tf), width, height, (x, y) => {
      mask[y * width + x] = i + 1;
    });
  });
  // 2. Разрывы проёмов
  for (const o of layout.openings) {
    const f = openingFrame(layout, o);
    const half = mul(f.n, f.wall.t / 2 + 3);
    const poly = [add(f.j0, half), add(f.j1, half), sub(f.j1, half), sub(f.j0, half)];
    scanPolygon(poly.map(canvas.tf), width, height, (x, y) => {
      mask[y * width + x] = 0;
    });
  }
  // 3. Отрисовка стен в выбранном стиле
  const inside = (x: number, y: number) =>
    x >= 0 && y >= 0 && x < width && y < height && mask[y * width + x] > 0;
  const nearOutside = (x: number, y: number, r: number) => {
    for (let dy = -r; dy <= r; dy++) {
      for (let dx = -r; dx <= r; dx++) {
        if (!inside(x + dx, y + dy)) return true;
      }
    }
    return false;
  };
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const m = mask[y * width + x];
      if (m === 0) continue;
      const color = opts.wallColor(m - 1);
      if (opts.style === 'solid') {
        canvas.setPx(x, y, color);
      } else if (nearOutside(x, y, 2)) {
        // Контур грани толщиной 2 px
        canvas.setPx(x, y, color);
      } else if (opts.style === 'hatched' && (x + y) % 5 === 0) {
        canvas.setPx(x, y, color);
      }
    }
  }
  // 4. Условные обозначения проёмов
  for (const o of layout.openings) {
    const f = openingFrame(layout, o);
    const halfT = f.wall.t / 2;
    if (o.type === 'door') {
      if (opts.doorSymbols === false) continue;
      const s = o.swing ?? 1;
      const side = mul(f.n, s);
      const hingeJamb = o.hingeAtEnd ? f.j1 : f.j0;
      const otherJamb = o.hingeAtEnd ? f.j0 : f.j1;
      const hinge = add(hingeJamb, mul(side, halfT));
      const tip = add(hinge, mul(side, o.width));
      // Полотно двери (2 px) перпендикулярно стене
      canvas.line(hinge, tip, 2, opts.symbolColor);
      // Дуга открывания от конца полотна до второго косяка
      const target = add(otherJamb, mul(side, halfT));
      const tipT = canvas.tf(tip);
      const hingeT = canvas.tf(hinge);
      const targetT = canvas.tf(target);
      const a0 = Math.atan2(tipT.y - hingeT.y, tipT.x - hingeT.x);
      let a1 = Math.atan2(targetT.y - hingeT.y, targetT.x - hingeT.x);
      while (a1 - a0 > Math.PI) a1 -= Math.PI * 2;
      while (a1 - a0 < -Math.PI) a1 += Math.PI * 2;
      // Дугу строим уже в координатах изображения
      const steps = Math.max(8, Math.ceil((Math.abs(a1 - a0) * o.width) / 3));
      const pts: Point2D[] = [];
      for (let i = 0; i <= steps; i++) {
        const a = a0 + ((a1 - a0) * i) / steps;
        pts.push(P(hingeT.x + Math.cos(a) * o.width, hingeT.y + Math.sin(a) * o.width));
      }
      for (let i = 0; i < steps; i++) {
        scanPolygon(lineQuad(pts[i], pts[i + 1], 1.5, 0.75), width, height, (x, y) =>
          canvas.setPx(x, y, opts.symbolColor),
        );
      }
    } else {
      // Окно: обе грани + средняя линия остекления и торцевые линии косяков
      const off = Math.max(0, halfT - 0.75);
      for (const k of [-off, 0, off]) {
        canvas.line(add(f.j0, mul(f.n, k)), add(f.j1, mul(f.n, k)), 1.5, opts.symbolColor);
      }
      for (const j of [f.j0, f.j1]) {
        canvas.line(sub(j, mul(f.n, halfT)), add(j, mul(f.n, halfT)), 1.5, opts.symbolColor);
      }
    }
  }
}

function truthOf(layout: Layout, tf: Transform): Pick<SyntheticPlan, 'walls' | 'openings'> {
  return {
    walls: layout.walls.map((w) => ({ start: tf(w.a), end: tf(w.b), thicknessPx: w.t })),
    openings: layout.openings.map((o) => {
      const f = openingFrame(layout, o);
      return { type: o.type, center: tf(f.center), widthPx: o.width, wallIndex: o.wall };
    }),
  };
}

// ---------------------------------------------------------------------------
// Аннотации чертежа
// ---------------------------------------------------------------------------

const INK: Rgb = [28, 28, 32];
const DIM_INK: Rgb = [70, 70, 76];
const AXIS_BLUE: Rgb = [40, 110, 230];
const MARK_RED: Rgb = [215, 45, 45];

/** Горизонтальная размерная линия с засечками, выносными линиями и подписью */
function dimH(c: Canvas, xs: number[], y: number, fromY: number, size: number, label: (a: number, b: number) => string): void {
  const dir = Math.sign(fromY - y) || 1;
  c.line(P(xs[0] - 6, y), P(xs[xs.length - 1] + 6, y), 1, DIM_INK);
  for (const x of xs) {
    c.line(P(x, fromY - dir * 6), P(x, y - dir * 4), 1, DIM_INK);
    c.line(P(x - 4, y + 4), P(x + 4, y - 4), 1.5, DIM_INK);
  }
  for (let i = 0; i + 1 < xs.length; i++) {
    c.textCentered(label(xs[i], xs[i + 1]), (xs[i] + xs[i + 1]) / 2, y - size, size, 1, DIM_INK);
  }
}

/** Вертикальная размерная линия (подпись горизонтальная, слева от линии) */
function dimV(c: Canvas, ys: number[], x: number, fromX: number, size: number, label: (a: number, b: number) => string): void {
  const dir = Math.sign(fromX - x) || 1;
  c.line(P(x, ys[0] - 6), P(x, ys[ys.length - 1] + 6), 1, DIM_INK);
  for (const y of ys) {
    c.line(P(fromX - dir * 6, y), P(x - dir * 4, y), 1, DIM_INK);
    c.line(P(x - 4, y + 4), P(x + 4, y - 4), 1.5, DIM_INK);
  }
  for (let i = 0; i + 1 < ys.length; i++) {
    const s = label(ys[i], ys[i + 1]);
    const w = [...s].length * size;
    c.text(s, x - w - 6, (ys[i] + ys[i + 1]) / 2 - size / 2, size, 1, DIM_INK);
  }
}

/** Синяя координационная ось с кружком-маркой */
function axisLine(c: Canvas, a: Point2D, b: Point2D, mark: string, size: number): void {
  c.line(a, b, 1, AXIS_BLUE);
  const r = size;
  const u = unit(sub(a, b));
  const center = add(a, mul(u, r));
  c.circle(center, r, 1.2, AXIS_BLUE);
  c.textCentered(mark, center.x, center.y, size, 1, AXIS_BLUE);
}

function sheetFrame(c: Canvas, inset: number): void {
  c.rect(inset, inset, c.width - 1 - inset, c.height - 1 - inset, 2, INK);
}

function titleBlock(c: Canvas, x0: number, y0: number, x1: number, y1: number, size: number): void {
  c.rect(x0, y0, x1, y1, 2, INK);
  const midY = y0 + (y1 - y0) * 0.4;
  const midX = x0 + (x1 - x0) * 0.35;
  c.line(P(x0, midY), P(x1, midY), 1, INK);
  c.line(P(midX, midY), P(midX, y1), 1, INK);
  c.text('ПЛАН ЭТАЖА', x0 + 8, y0 + (midY - y0 - size) / 2, size, 1.2, INK);
  c.text('М 1:100', x0 + 6, midY + (y1 - midY - size) / 2, size * 0.8, 1, INK);
  c.text('ЛИСТ 1', midX + 8, midY + (y1 - midY - size) / 2, size * 0.8, 1, INK);
}

/** Тонкий (2 px) прямоугольник предмета мебели, опционально с внутренней линией */
function furniture(c: Canvas, x0: number, y0: number, x1: number, y1: number, inner?: 'h' | 'v'): void {
  c.rect(x0, y0, x1, y1, 2, INK);
  if (inner === 'h') c.line(P(x0, y0 + (y1 - y0) * 0.25), P(x1, y0 + (y1 - y0) * 0.25), 1, INK);
  if (inner === 'v') c.line(P(x0 + (x1 - x0) * 0.25, y0), P(x0 + (x1 - x0) * 0.25, y1), 1, INK);
}

/** Масштаб синтетических чертежей: 50 px = 1 м -> подписи размеров в мм */
const mmLabel = (a: number, b: number) => String(Math.round(Math.abs(b - a) * 20));

// ---------------------------------------------------------------------------
// Компоновки планов
// ---------------------------------------------------------------------------

function layoutSimpleRoom(): Layout {
  return { walls: rectWalls(150, 120, 650, 440, 10), openings: [] };
}

function layoutPartitions(): Layout {
  return {
    walls: [
      ...rectWalls(100, 80, 700, 480, 12),
      W(330, 80, 330, 480, 6), // перегородка с T-узлами сверху и снизу
      W(100, 280, 700, 280, 6), // перегородка, пересекающая первую (крестовой узел)
    ],
    openings: [],
  };
}

function layoutDoors(): Layout {
  return {
    walls: [...rectWalls(100, 80, 700, 480, 10), W(380, 80, 380, 480, 6), W(380, 300, 700, 300, 6)],
    openings: [
      { wall: 2, type: 'door', at: 120, width: 50, swing: -1 }, // входная дверь в наружной стене
      { wall: 4, type: 'door', at: 100, width: 46, swing: 1, hingeAtEnd: true },
      { wall: 5, type: 'door', at: 180, width: 46, swing: -1 },
    ],
  };
}

function layoutWindows(): Layout {
  return {
    walls: [...rectWalls(120, 100, 680, 460, 12), W(420, 100, 420, 460, 6)],
    openings: [
      { wall: 0, type: 'window', at: 110, width: 70 },
      { wall: 0, type: 'window', at: 440, width: 80 },
      { wall: 3, type: 'window', at: 180, width: 70 },
      { wall: 2, type: 'window', at: 440, width: 70 },
      { wall: 4, type: 'door', at: 280, width: 44, swing: 1, hingeAtEnd: true },
    ],
  };
}

function layoutAnnotations(): Layout {
  return {
    walls: [...rectWalls(140, 110, 660, 440, 10), W(400, 110, 400, 440, 6), W(400, 280, 660, 280, 6)],
    openings: [
      { wall: 4, type: 'door', at: 90, width: 44, swing: 1 },
      { wall: 5, type: 'door', at: 150, width: 44, swing: -1 },
      { wall: 0, type: 'window', at: 130, width: 70 },
      { wall: 2, type: 'window', at: 390, width: 70 },
    ],
  };
}

function layoutCadHollow(): Layout {
  return {
    walls: [...rectWalls(110, 90, 690, 470, 14), W(400, 90, 400, 470, 10), W(400, 280, 690, 280, 10)],
    openings: [
      { wall: 4, type: 'door', at: 290, width: 50, swing: 1 },
      { wall: 0, type: 'window', at: 140, width: 80 },
      { wall: 5, type: 'door', at: 150, width: 48, swing: -1 },
    ],
  };
}

function layoutDiagonal(): Layout {
  const tan30 = Math.tan(Math.PI / 6);
  return {
    walls: [
      W(120, 100, 600, 100, 10),
      W(600, 100, 700, 200, 10), // скошенный угол 45°
      W(700, 200, 700, 460, 10),
      W(120, 460, 700, 460, 10),
      W(120, 100, 120, 460, 10),
      W(380, 460, 700, 460 - 320 * tan30, 8), // диагональная перегородка ~30°
    ],
    openings: [{ wall: 0, type: 'window', at: 200, width: 70 }],
  };
}

function layoutScan(): Layout {
  return {
    walls: [...rectWalls(110, 90, 690, 470, 12), W(360, 90, 360, 470, 8), W(360, 300, 690, 300, 8)],
    openings: [
      { wall: 4, type: 'door', at: 110, width: 46, swing: 1 },
      { wall: 0, type: 'window', at: 430, width: 80 },
      { wall: 5, type: 'door', at: 170, width: 46, swing: -1 },
    ],
  };
}

function layoutFaded(): Layout {
  return {
    walls: [...rectWalls(130, 100, 670, 460, 10), W(130, 270, 670, 270, 6), W(400, 270, 400, 460, 6)],
    openings: [
      { wall: 4, type: 'door', at: 120, width: 44, swing: 1 },
      { wall: 0, type: 'window', at: 270, width: 80 },
    ],
  };
}

function layoutHatched(): Layout {
  return {
    walls: [...rectWalls(110, 90, 690, 470, 14), W(400, 90, 400, 470, 10)],
    openings: [
      { wall: 0, type: 'window', at: 140, width: 80 },
      { wall: 4, type: 'door', at: 280, width: 50, swing: -1 },
    ],
  };
}

function layoutDenseLarge(): Layout {
  const walls: WallSpec[] = [
    ...rectWalls(120, 110, 1480, 1010, 12),
    W(120, 520, 1480, 520, 8), // 4: верхняя стена коридора
    W(120, 620, 1480, 620, 8), // 5: нижняя стена коридора
  ];
  for (const x of [400, 700, 1000, 1250]) walls.push(W(x, 110, x, 520, 8)); // 6..9
  for (const x of [450, 800, 1150]) walls.push(W(x, 620, x, 1010, 8)); // 10..12
  const openings: OpeningSpec[] = [];
  for (const at of [130, 430, 730, 1000, 1240]) openings.push({ wall: 4, type: 'door', at, width: 50, swing: -1 });
  for (const at of [180, 500, 850, 1200]) openings.push({ wall: 5, type: 'door', at, width: 50, swing: 1, hingeAtEnd: true });
  for (const at of [140, 430, 730, 1005, 1245]) openings.push({ wall: 0, type: 'window', at, width: 80 });
  for (const at of [165, 505, 855, 1195]) openings.push({ wall: 2, type: 'window', at, width: 90 });
  openings.push({ wall: 3, type: 'window', at: 190, width: 80 });
  openings.push({ wall: 1, type: 'window', at: 690, width: 80 });
  return { walls, openings };
}

/**
 * Поэтажный план ТЦ (как на реальных планах арендаторов): тонкие тёмно-бордовые стены,
 * контур по краю листа (верх, лево, право), «пунктирная» витрина с частыми дверями-разрывами,
 * коридор шириной с дверь между коллинеарными стенами двух блоков, наклонная стена.
 */
function layoutMallEdge(): Layout {
  const t = 5;
  const e = t / 2;
  return {
    walls: [
      W(e, e, 1200 - e, e, t), // 0: наружная стена по верхнему краю листа
      W(e, e, e, 300, t), // 1: по левому краю листа (угловой магазин)
      W(1200 - e, e, 1200 - e, 200, t), // 2: по правому краю листа
      W(220, e, 220, 300, t), // 3: стена углового магазина, T-узел с витриной
      W(440, e, 440, 200, t), // 4..6: перегородки между магазинами
      W(660, e, 660, 200, t),
      W(880, e, 880, 200, t),
      W(220, 200, 1200 - e, 200, t), // 7: витрина верхнего ряда — «пунктир» из дверей
      W(e, 300, 220, 300, t), // 8: низ углового магазина
      W(120, 330, 560, 330, t), // 9: блок L — верх (коллинеарен 15 через коридор)
      W(120, 330, 120, 700, t), // 10
      W(560, 330, 560, 700, t), // 11: витрина блока L вдоль коридора
      W(120, 520, 560, 520, t), // 12
      W(340, 330, 340, 520, t), // 13
      W(120, 700, 560, 700, t), // 14: низ блока L (коллинеарен 18 через коридор)
      W(590, 330, 1100, 330, t), // 15: блок R — верх
      W(590, 330, 590, 700, t), // 16: витрина блока R вдоль коридора
      W(1100, 330, 1100, 700, t), // 17
      W(590, 700, 1100, 700, t), // 18
      W(590, 520, 900, 520, t), // 19
      W(900, 520, 1100, 400, t), // 20: наклонная стена ~31°
    ],
    openings: [
      ...[
        [110, 28],
        [280, 26],
        [380, 26],
        [550, 30],
        [740, 28],
        [820, 28],
        [900, 28],
      ].map(([at, width]) => ({ wall: 7, type: 'door' as const, at, width })),
      { wall: 3, type: 'door', at: 250 - e, width: 28 },
      { wall: 9, type: 'door', at: 110, width: 28 },
      { wall: 9, type: 'door', at: 330, width: 28 },
      ...[60, 130, 250, 320].map((at) => ({ wall: 11, type: 'door' as const, at, width: 26 })),
      { wall: 12, type: 'door', at: 80, width: 28 },
      { wall: 15, type: 'door', at: 110, width: 30 },
      { wall: 16, type: 'door', at: 90, width: 28 },
      { wall: 16, type: 'door', at: 280, width: 28 },
    ],
  };
}

/**
 * План ТЦ в другой цветовой схеме: синие стены, жёлтая заливка, контур по нижнему и правому
 * краю листа, витрина нижнего ряда с четырьмя дверями, два блока верхнего ряда, разделённые
 * узким коридором (коллинеарные верхние и нижние стены), скошенный угол 45°.
 */
function layoutMallStrip(): Layout {
  const t = 6;
  const e = t / 2;
  return {
    walls: [
      W(e, 700 - e, 1000 - e, 700 - e, t), // 0: по нижнему краю листа
      W(1000 - e, 250, 1000 - e, 700 - e, t), // 1: по правому краю листа
      W(e, 480, e, 700 - e, t), // 2: по левому краю листа
      W(e, 480, 820, 480, t), // 3: витрина нижнего ряда
      W(820, 250, 820, 700 - e, t), // 4: высокий магазин справа — витрина вдоль коридора
      W(820, 250, 1000 - e, 250, t), // 5
      W(230, 480, 230, 700 - e, t), // 6..8: перегородки нижнего ряда
      W(470, 480, 470, 700 - e, t),
      W(650, 480, 650, 700 - e, t),
      W(60, 120, 400, 120, t), // 9: блок T1 — верх (коллинеарен 14 через коридор)
      W(60, 120, 60, 380, t), // 10
      W(400, 120, 400, 380, t), // 11: витрина T1 вдоль узкого коридора
      W(60, 380, 400, 380, t), // 12: витрина T1 вдоль главного коридора
      W(230, 120, 230, 380, t), // 13
      W(430, 120, 680, 120, t), // 14: блок T2 — верх
      W(680, 120, 760, 200, t), // 15: скошенный угол 45°
      W(760, 200, 760, 380, t), // 16
      W(430, 120, 430, 380, t), // 17: витрина T2 вдоль узкого коридора
      W(430, 380, 760, 380, t), // 18: витрина T2 (коллинеарна 12 через коридор)
    ],
    openings: [
      ...[117, 347, 557, 737].map((at) => ({ wall: 3, type: 'door' as const, at, width: 26 })),
      { wall: 4, type: 'door', at: 80, width: 26 },
      { wall: 4, type: 'door', at: 310, width: 26 },
      { wall: 11, type: 'door', at: 80, width: 26 },
      { wall: 11, type: 'door', at: 180, width: 26 },
      { wall: 12, type: 'door', at: 90, width: 26 },
      { wall: 12, type: 'door', at: 240, width: 26 },
      { wall: 17, type: 'door', at: 130, width: 26 },
      { wall: 18, type: 'door', at: 90, width: 26 },
      { wall: 18, type: 'door', at: 250, width: 26 },
    ],
  };
}

// ---------------------------------------------------------------------------
// Сборка планов
// ---------------------------------------------------------------------------

const SOLID: RenderOptions = { style: 'solid', wallColor: () => gray(30), symbolColor: INK };

function finish(id: string, titleRu: string, canvas: Canvas, layout: Layout): SyntheticPlan {
  return {
    id,
    titleRu,
    width: canvas.width,
    height: canvas.height,
    rgba: canvas.rgba,
    ...truthOf(layout, canvas.tf),
  };
}

function solidColors(seed: number, lo: number, hi: number): (i: number) => Rgb {
  const rng = createRng(seed);
  const cache: Rgb[] = [];
  return (i) => {
    while (cache.length <= i) cache.push(gray(lo + rng() * (hi - lo)));
    return cache[i];
  };
}

function buildSimpleRoom(): SyntheticPlan {
  const c = new Canvas(800, 560, IDENTITY);
  const layout = layoutSimpleRoom();
  renderLayout(c, layout, SOLID);
  return finish('simple-room', 'Одна прямоугольная комната', c, layout);
}

function buildPartitions(): SyntheticPlan {
  const c = new Canvas(800, 560, IDENTITY);
  const layout = layoutPartitions();
  renderLayout(c, layout, { ...SOLID, wallColor: solidColors(102, 15, 40) });
  return finish('partitions', 'Перегородки: T-узлы и крестовой узел', c, layout);
}

function renderDoorsPlan(tf: Transform): { canvas: Canvas; layout: Layout } {
  const c = new Canvas(800, 560, tf);
  const layout = layoutDoors();
  renderLayout(c, layout, { ...SOLID, wallColor: solidColors(103, 15, 40) });
  return { canvas: c, layout };
}

function buildDoors(): SyntheticPlan {
  const { canvas, layout } = renderDoorsPlan(IDENTITY);
  return finish('doors', 'Двери с дугами открывания', canvas, layout);
}

function buildWindows(): SyntheticPlan {
  const c = new Canvas(800, 560, IDENTITY);
  const layout = layoutWindows();
  renderLayout(c, layout, { ...SOLID, wallColor: solidColors(104, 15, 40) });
  return finish('windows', 'Окна в наружных стенах', c, layout);
}

function buildAnnotations(): SyntheticPlan {
  const c = new Canvas(800, 560, IDENTITY);
  const layout = layoutAnnotations();
  // Координационные оси под стенами
  for (const x of [140, 400, 660]) axisLine(c, P(x, 48), P(x, 455), String((x - 140) / 260 + 1), 9);
  renderLayout(c, layout, { ...SOLID, wallColor: solidColors(105, 15, 40) });
  sheetFrame(c, 12);
  // Размеры
  dimH(c, [140, 400, 660], 88, 105, 9, mmLabel);
  dimH(c, [140, 660], 70, 105, 9, mmLabel);
  dimV(c, [110, 280, 440], 100, 135, 9, mmLabel);
  // Подписи помещений
  c.textCentered('ГОСТИНАЯ', 270, 262, 10, 1.2, INK);
  c.textCentered('24.5 м²', 270, 282, 9, 1, INK);
  c.textCentered('КУХНЯ', 530, 160, 10, 1.2, INK);
  c.textCentered('СПАЛЬНЯ', 530, 300, 10, 1.2, INK);
  // Мебель
  furniture(c, 170, 360, 290, 410, 'h');
  furniture(c, 180, 150, 250, 195);
  c.circle(P(330, 380), 18, 2, INK);
  furniture(c, 575, 320, 635, 410, 'h');
  furniture(c, 600, 130, 645, 240, 'v');
  // Цветные отметки: красные знаки разреза
  c.line(P(40, 230), P(110, 230), 2, MARK_RED);
  c.fill([P(40, 230), P(52, 222), P(52, 238)], MARK_RED);
  c.line(P(690, 230), P(760, 230), 2, MARK_RED);
  c.fill([P(760, 230), P(748, 222), P(748, 238)], MARK_RED);
  c.text('1-1', 58, 240, 9, 1, MARK_RED);
  titleBlock(c, 560, 470, 787, 547, 11);
  return finish('annotations', 'План с размерами, надписями, осями, мебелью и штампом', c, layout);
}

function buildCadHollow(): SyntheticPlan {
  const c = new Canvas(800, 560, IDENTITY);
  const layout = layoutCadHollow();
  renderLayout(c, layout, { style: 'hollow', wallColor: () => gray(25), symbolColor: INK });
  return finish('cad-hollow', 'CAD: полые стены двумя линиями', c, layout);
}

function buildDiagonal(): SyntheticPlan {
  const c = new Canvas(800, 560, IDENTITY);
  const layout = layoutDiagonal();
  renderLayout(c, layout, { ...SOLID, wallColor: solidColors(107, 15, 40) });
  return finish('diagonal', 'Скошенный угол 45° и диагональная стена ~30°', c, layout);
}

function buildScan(): SyntheticPlan {
  const rng = createRng(108);
  const c = new Canvas(800, 560, IDENTITY, () => 225 + Math.floor(rng() * 21));
  const layout = layoutScan();
  const symbol = gray(110 + rng() * 30);
  renderLayout(c, layout, {
    style: 'solid',
    wallColor: solidColors(1108, 120, 160),
    symbolColor: symbol,
    thicknessJitter: () => Math.round(rng() * 2 - 1),
  });
  boxBlur3(c.rgba, c.width, c.height);
  // «Соль и перец» и мелкие пятна
  const total = c.width * c.height;
  for (let i = 0; i < total * 0.002; i++) {
    const x = Math.floor(rng() * c.width);
    const y = Math.floor(rng() * c.height);
    c.setPx(x, y, rng() < 0.5 ? gray(40 + rng() * 60) : gray(255));
  }
  for (let i = 0; i < 40; i++) {
    const x = Math.floor(rng() * c.width);
    const y = Math.floor(rng() * c.height);
    const g = gray(60 + rng() * 60);
    c.setPx(x, y, g);
    c.setPx(x + 1, y, g);
    c.setPx(x, y + 1, g);
    c.setPx(x + 1, y + 1, g);
  }
  return finish('scan', 'Скан: серые стены, шум, размытие, пятна', c, layout);
}

function buildFaded(): SyntheticPlan {
  const c = new Canvas(800, 560, IDENTITY);
  const layout = layoutFaded();
  renderLayout(c, layout, { style: 'solid', wallColor: solidColors(109, 185, 195), symbolColor: gray(190) });
  return finish('faded', 'Выцветшая печать: низкий контраст', c, layout);
}

function buildHatched(): SyntheticPlan {
  const c = new Canvas(800, 560, IDENTITY);
  const layout = layoutHatched();
  renderLayout(c, layout, { style: 'hatched', wallColor: () => gray(25), symbolColor: INK });
  return finish('hatched', 'ГОСТ: стены с штриховкой 45°', c, layout);
}

function buildSkewed(): SyntheticPlan {
  const { canvas, layout } = renderDoorsPlan(rotationAbout(P(400, 280), 1.2));
  return finish('skewed', 'План «doors», повёрнутый на 1.2°', canvas, layout);
}

function buildDenseLarge(): SyntheticPlan {
  const c = new Canvas(1600, 1130, IDENTITY);
  const layout = layoutDenseLarge();
  const axesX = [120, 400, 700, 1000, 1250, 1480];
  axesX.forEach((x, i) => axisLine(c, P(x, 40), P(x, 1028), String(i + 1), 12));
  renderLayout(c, layout, { ...SOLID, wallColor: solidColors(112, 15, 40) });
  sheetFrame(c, 14);
  dimH(c, axesX, 92, 104, 12, mmLabel);
  dimH(c, [120, 1480], 72, 104, 12, mmLabel);
  dimV(c, [110, 520, 620, 1010], 90, 114, 12, mmLabel);
  const upper = [120, 400, 700, 1000, 1250, 1480];
  const upperNames = ['ОФИС', 'ОФИС', 'ПЕРЕГОВОРНАЯ', 'КУХНЯ', 'СКЛАД'];
  for (let i = 0; i < 5; i++) {
    const cx = (upper[i] + upper[i + 1]) / 2;
    const lx = i === 4 ? 1330 : cx;
    c.textCentered(upperNames[i], lx, 360, 14, 1.4, INK);
    c.textCentered(`${(((upper[i + 1] - upper[i]) * 410) / 2500).toFixed(1)} м²`, lx, 386, 11, 1, INK);
  }
  const lower = [120, 450, 800, 1150, 1480];
  const lowerNames = ['ХОЛЛ', 'ОФИС', 'САНУЗЕЛ', 'АРХИВ'];
  for (let i = 0; i < 4; i++) {
    const cx = (lower[i] + lower[i + 1]) / 2;
    c.textCentered(lowerNames[i], cx, i === 3 ? 960 : 820, 14, 1.4, INK);
  }
  c.textCentered('КОРИДОР', 800, 570, 14, 1.4, INK);
  // Мебель
  furniture(c, 170, 170, 290, 230, 'h');
  furniture(c, 460, 170, 600, 230, 'h');
  furniture(c, 760, 180, 940, 260);
  for (const x of [775, 835, 895]) c.circle(P(x + 10, 290), 12, 2, INK);
  furniture(c, 1060, 140, 1200, 175);
  for (const y of [150, 240, 330]) furniture(c, 1405, y, 1460, y + 70, 'h');
  furniture(c, 180, 700, 300, 760, 'h');
  furniture(c, 520, 900, 700, 960, 'h');
  furniture(c, 860, 700, 940, 760);
  for (const y of [690, 780, 870]) furniture(c, 1200, y, 1430, y + 40, 'v');
  c.line(P(36, 900), P(105, 900), 2, MARK_RED);
  c.fill([P(36, 900), P(50, 891), P(50, 909)], MARK_RED);
  titleBlock(c, 1150, 1040, 1585, 1115, 16);
  return finish('dense-large', 'Крупный план: ~10 помещений, коридор, проёмы, аннотации', c, layout);
}

/** Серая штриховка лестницы (полосы по 7 px) с чёрной стрелкой подъёма */
function stairsIcon(c: Canvas, x0: number, y0: number, x1: number, y1: number, vertical: boolean): void {
  const bar = gray(140);
  if (vertical) {
    for (let x = x0 + 3.5; x <= x1 - 3.5; x += 12) c.line(P(x, y0), P(x, y1), 7, bar);
  } else {
    for (let y = y0 + 3.5; y <= y1 - 3.5; y += 12) c.line(P(x0, y), P(x1, y), 7, bar);
  }
  c.polyline([P(x0 + 6, y1 - 6), P(x1 - 8, y0 + 8)], 3, INK);
  c.fill([P(x1 - 4, y0 + 4), P(x1 - 16, y0 + 7), P(x1 - 7, y0 + 16)], INK);
}

/** Пиктограмма «выход»: чёрная рамка и бегущая фигура */
function exitIcon(c: Canvas, x: number, y: number, w: number, h: number): void {
  c.rect(x + 1.25, y + 1.25, x + w - 1.25, y + h - 1.25, 2.5, INK);
  const cx = x + w / 2;
  c.circle(P(cx + 2, y + h * 0.25), 2.5, 2, INK);
  c.polyline([P(cx - 5, y + h * 0.45), P(cx + 1, y + h * 0.38), P(cx + 6, y + h * 0.5)], 2.5, INK);
  c.polyline([P(cx + 1, y + h * 0.38), P(cx - 1, y + h * 0.62), P(cx - 7, y + h * 0.82)], 2.5, INK);
  c.polyline([P(cx - 1, y + h * 0.62), P(cx + 6, y + h * 0.84)], 2.5, INK);
}

/** Выноска: тонкая серая линия со стрелкой у конца `to` */
function leader(c: Canvas, from: Point2D, to: Point2D, color: Rgb): void {
  c.line(from, to, 1.2, color);
  const u = unit(sub(to, from));
  const n = perp(u);
  c.fill([to, add(sub(to, mul(u, 7)), mul(n, 3)), sub(sub(to, mul(u, 7)), mul(n, 3))], color);
}

const MALL_TEXT: Rgb = [75, 75, 75];

function mallLabel(c: Canvas, num: string, name: string, x: number, y: number, nameDx = 0): void {
  c.text(num, x, y, 16, 2.4, MALL_TEXT);
  c.text(name, x + nameDx, y + 34, 8, 1.1, MALL_TEXT);
}

function buildMallEdge(): SyntheticPlan {
  const c = new Canvas(1200, 800, IDENTITY);
  const layout = layoutMallEdge();
  const fill: Rgb = [205, 239, 200];
  const rect = (x0: number, y0: number, x1: number, y1: number) => [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)];
  for (const poly of [
    rect(2.5, 2.5, 220, 300),
    rect(220, 2.5, 440, 200),
    rect(440, 2.5, 660, 200),
    rect(660, 2.5, 880, 200),
    rect(880, 2.5, 1197.5, 200),
    rect(120, 330, 340, 520),
    rect(340, 330, 560, 520),
    rect(120, 520, 560, 700),
    [P(590, 330), P(1100, 330), P(1100, 400), P(900, 520), P(590, 520)],
    [P(590, 520), P(900, 520), P(1100, 400), P(1100, 700), P(590, 700)],
  ]) {
    c.fill(poly, fill);
  }
  renderLayout(c, layout, { style: 'solid', wallColor: () => [123, 30, 30], symbolColor: INK, doorSymbols: false });
  mallLabel(c, '116', 'ЛЮСТРЫ', 22, 20);
  mallLabel(c, '115', 'ДЕКОР', 240, 20);
  mallLabel(c, '114', 'ОБОИ', 460, 20);
  mallLabel(c, '113', 'ПОЛЫ', 680, 20);
  mallLabel(c, '112', 'СВЕТ', 900, 20);
  mallLabel(c, '117', 'САНТЕХНИКА', 140, 350);
  mallLabel(c, '123', 'АРЕНДА', 360, 350);
  mallLabel(c, '120', 'ЦЕНТР', 140, 545);
  mallLabel(c, '106', 'ТЕКСТИЛЬ', 620, 350);
  mallLabel(c, '104', 'ПЛИТКА', 620, 560);
  // Подписи арендаторов в коридоре с выносками
  c.text('ЛЮСТРЫ И СВЕТ', 300, 245, 8, 1.1, MALL_TEXT);
  leader(c, P(330, 240), P(350, 212), MALL_TEXT);
  c.text('ПОРОГИ', 760, 250, 8, 1.1, MALL_TEXT);
  leader(c, P(790, 246), P(800, 214), MALL_TEXT);
  c.text('КАРНИЗЫ', 1112, 600, 8, 1.1, MALL_TEXT);
  leader(c, P(1120, 596), P(1106, 560), MALL_TEXT);
  // Лестница вплотную к стене блока R и пиктограмма выхода у витрины
  stairsIcon(c, 1104, 420, 1140, 520, false);
  exitIcon(c, 1140, 203, 24, 28);
  exitIcon(c, 60, 760, 24, 28);
  return finish('mall-edge', 'План ТЦ: цветные тонкие стены, контур по краю листа, витрины, коридоры', c, layout);
}

function buildMallStrip(): SyntheticPlan {
  const c = new Canvas(1000, 700, IDENTITY);
  const layout = layoutMallStrip();
  const fill: Rgb = [250, 240, 190];
  const rect = (x0: number, y0: number, x1: number, y1: number) => [P(x0, y0), P(x1, y0), P(x1, y1), P(x0, y1)];
  for (const poly of [
    rect(3, 480, 230, 697),
    rect(230, 480, 470, 697),
    rect(470, 480, 650, 697),
    rect(650, 480, 820, 697),
    rect(820, 250, 997, 697),
    rect(60, 120, 230, 380),
    rect(230, 120, 400, 380),
    [P(430, 120), P(680, 120), P(760, 200), P(760, 380), P(430, 380)],
  ]) {
    c.fill(poly, fill);
  }
  renderLayout(c, layout, { style: 'solid', wallColor: () => [40, 70, 160], symbolColor: INK, doorSymbols: false });
  mallLabel(c, '201', 'ОБУВЬ', 20, 500);
  mallLabel(c, '202', 'СУМКИ', 250, 500);
  mallLabel(c, '203', 'ЧАСЫ', 490, 500);
  mallLabel(c, '204', 'ОПТИКА', 670, 500);
  mallLabel(c, '205', 'ПРОДУКТЫ', 840, 270);
  mallLabel(c, '210', 'КАФЕ', 80, 140);
  mallLabel(c, '211', 'КНИГИ', 250, 140);
  mallLabel(c, '212', 'ИГРУШКИ', 450, 140);
  c.text('ПОДАРКИ', 470, 420, 8, 1.1, MALL_TEXT);
  leader(c, P(500, 416), P(520, 388), MALL_TEXT);
  // Лестница в коридоре с зазором от стены (как на реальных планах ТЦ)
  stairsIcon(c, 856, 206, 940, 240, true);
  exitIcon(c, 790, 60, 24, 28);
  return finish('mall-strip', 'План ТЦ: синие стены, жёлтая заливка, контур по нижнему и правому краю', c, layout);
}

const BUILDERS: ReadonlyArray<readonly [string, () => SyntheticPlan]> = [
  ['simple-room', buildSimpleRoom],
  ['partitions', buildPartitions],
  ['doors', buildDoors],
  ['windows', buildWindows],
  ['annotations', buildAnnotations],
  ['cad-hollow', buildCadHollow],
  ['diagonal', buildDiagonal],
  ['scan', buildScan],
  ['faded', buildFaded],
  ['hatched', buildHatched],
  ['skewed', buildSkewed],
  ['dense-large', buildDenseLarge],
  ['mall-edge', buildMallEdge],
  ['mall-strip', buildMallStrip],
];

/** Все 14 синтетических планов в фиксированном порядке (детерминированно) */
export function buildSyntheticPlans(): SyntheticPlan[] {
  return BUILDERS.map(([, build]) => build());
}

/** Один синтетический план по идентификатору (undefined, если такого нет) */
export function buildSyntheticPlan(id: string): SyntheticPlan | undefined {
  const entry = BUILDERS.find(([key]) => key === id);
  return entry ? entry[1]() : undefined;
}
