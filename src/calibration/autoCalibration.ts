/**
 * Автокалибровка масштаба PDF-чертежа по текстовому слою и растру подложки.
 *
 * Чистый детерминированный модуль (без DOM и зависимостей, кроме типов). Вход — текстовые
 * фрагменты страницы в пикселях подложки (X вправо, Y вниз) и, по возможности, RGBA-растр
 * подложки того же размера. Источники масштаба:
 *
 * - `scale-notation` — надпись «М 1:100», «M1:50», «Масштаб 1:200», «Scale 1:100», отдельное «1:100».
 *   Масштаб считается по размеру листа в пунктах PDF (предполагается, что лист сохранён 1:1):
 *   `metersPerUnit = denominator * POINTS_TO_METERS / pxPerPt`.
 * - `scale-bar` — число с явной единицей длины («10.00 m», «6,00 м», «500 см», «6000 мм»)
 *   над/под/рядом с тонким отрезком на растре (масштабная линейка или размерная линия).
 * - `dimension-label` — целое число без единицы (архитектурные миллиметры «6000», «4 200»)
 *   рядом с тонкой размерной линией.
 *
 * Консенсус: кандидаты группируются в кластеры ±`CALIBRATION_CLUSTER_TOLERANCE` по `log(metersPerUnit)`;
 * побеждает кластер с наибольшим числом независимых источников. Флаг `confident` — логическое правило
 * (см. `isConfident`), а не процент уверенности: одиночная надпись масштаба, отдельное «1:N»,
 * одиночный размер без единицы и подпись у отрезка без концевых маркеров не применяются автоматически.
 */

import type {
  AutoCalibrationCandidate,
  AutoCalibrationMethod,
  AutoCalibrationResult,
  CalibrationRaster,
  PdfCalibrationContext,
  PdfTextItem,
  Point2D,
} from '../model/types';

/** Метров в одном пункте PDF (1 pt = 1/72 дюйма) */
export const POINTS_TO_METERS = 0.0254 / 72;

/** Относительный допуск согласия источников масштаба (±3 %) */
export const CALIBRATION_CLUSTER_TOLERANCE = 0.03;

// ---------------------------------------------------------------------------
// Нормализация и склейка текста
// ---------------------------------------------------------------------------

type Orientation = 'h' | 'v' | 'other';

/** Подпись после склейки соседних фрагментов одной строки */
export interface MergedTextLabel {
  /** Нормализованный текст (одиночные пробелы, «:» вместо экзотических двоеточий) */
  text: string;
  /** Осевая рамка на подложке, px */
  x: number;
  y: number;
  width: number;
  height: number;
  /** Угол строки, нормализованный в (−180; 180] */
  angleDeg: number;
}

interface LabelGeom extends MergedTextLabel {
  orientation: Orientation;
  /** +1 — текст читается по возрастанию координаты вдоль строки, −1 — по убыванию */
  sign: 1 | -1;
  /** Кегль, px */
  fontPx: number;
}

const NBSP_RE = /[\u00A0\u2007\u2009\u200A\u202F\u3000]/g;
const ZERO_WIDTH_RE = /[\u200B\u200C\u200D\uFEFF]/g;

function normalizeText(raw: string): string {
  return raw
    .replace(ZERO_WIDTH_RE, '')
    .replace(NBSP_RE, ' ')
    .replace(/[\u2236\uFF1A]/g, ':')
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeAngle(angleDeg: number): number {
  if (!Number.isFinite(angleDeg)) return 0;
  let a = angleDeg % 360;
  if (a <= -180) a += 360;
  if (a > 180) a -= 360;
  return a;
}

const ANGLE_TOLERANCE_DEG = 5;

function classifyAngle(angleDeg: number): { orientation: Orientation; sign: 1 | -1 } {
  const a = normalizeAngle(angleDeg);
  if (Math.abs(a) <= ANGLE_TOLERANCE_DEG) return { orientation: 'h', sign: 1 };
  if (Math.abs(a) >= 180 - ANGLE_TOLERANCE_DEG) return { orientation: 'h', sign: -1 };
  if (Math.abs(a - 90) <= ANGLE_TOLERANCE_DEG) return { orientation: 'v', sign: 1 };
  if (Math.abs(a + 90) <= ANGLE_TOLERANCE_DEG) return { orientation: 'v', sign: -1 };
  return { orientation: 'other', sign: 1 };
}

function toGeom(label: MergedTextLabel): LabelGeom {
  const { orientation, sign } = classifyAngle(label.angleDeg);
  // Контракт PdfTextItem: для вертикального текста width — кегль, height — длина строки
  const fontPx = orientation === 'v' ? label.width : label.height;
  return { ...label, orientation, sign, fontPx };
}

/** Интервал вдоль строки и центр поперёк строки */
function alongInterval(g: LabelGeom): [number, number] {
  return g.orientation === 'v' ? [g.y, g.y + g.height] : [g.x, g.x + g.width];
}

function perpCenter(g: LabelGeom): number {
  return g.orientation === 'v' ? g.x + g.width / 2 : g.y + g.height / 2;
}

/**
 * Склеивает соседние фрагменты одной строки (одинаковый угол, общая базовая линия, зазор ≤ 0.6 кегля):
 * PDF.js часто режет «10.00» и «m», «М» и «1:100» на разные фрагменты.
 */
export function mergeTextFragments(items: readonly PdfTextItem[]): MergedTextLabel[] {
  const geoms: LabelGeom[] = [];
  for (const item of items) {
    if (!item || typeof item.text !== 'string') continue;
    const text = normalizeText(item.text);
    if (!text) continue;
    const { x, y, width, height } = item;
    if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) continue;
    geoms.push(toGeom({ text, x, y, width, height, angleDeg: normalizeAngle(item.angleDeg) }));
  }

  const groups = new Map<string, LabelGeom[]>();
  const result: MergedTextLabel[] = [];
  for (const g of geoms) {
    if (g.orientation === 'other') {
      result.push(stripGeom(g));
      continue;
    }
    const key = `${g.orientation}${g.sign}`;
    const list = groups.get(key);
    if (list) list.push(g);
    else groups.set(key, [g]);
  }

  for (const key of [...groups.keys()].sort()) {
    const list = groups.get(key)!;
    // Сортировка по положению строки, затем по началу вдоль строки (в порядке чтения)
    const startOf = (g: LabelGeom) => {
      const [a0, a1] = alongInterval(g);
      return g.sign > 0 ? a0 : -a1;
    };
    const endOf = (g: LabelGeom) => {
      const [a0, a1] = alongInterval(g);
      return g.sign > 0 ? a1 : -a0;
    };
    list.sort((a, b) => perpCenter(a) - perpCenter(b) || startOf(a) - startOf(b));

    // Разбиение на строки: центры поперёк строки в пределах 0.3 кегля
    const lines: LabelGeom[][] = [];
    let current: LabelGeom[] = [];
    let currentCenter = 0;
    let currentFont = 0;
    for (const g of list) {
      const pc = perpCenter(g);
      if (current.length > 0 && Math.abs(pc - currentCenter) <= 0.3 * Math.min(currentFont, g.fontPx)) {
        current.push(g);
        continue;
      }
      if (current.length > 0) lines.push(current);
      current = [g];
      currentCenter = pc;
      currentFont = g.fontPx;
    }
    if (current.length > 0) lines.push(current);

    for (const line of lines) {
      line.sort((a, b) => startOf(a) - startOf(b));
      let acc: LabelGeom | null = null;
      for (const g of line) {
        if (!acc) {
          acc = g;
          continue;
        }
        const gap: number = startOf(g) - endOf(acc);
        const font = Math.max(acc.fontPx, g.fontPx);
        const fontRatio = Math.max(acc.fontPx, g.fontPx) / Math.min(acc.fontPx, g.fontPx);
        if (gap <= 0.6 * font && gap >= -0.5 * font && fontRatio <= 1.5) {
          const joiner: string = gap > 0.12 * font ? ' ' : '';
          const x0 = Math.min(acc.x, g.x);
          const y0 = Math.min(acc.y, g.y);
          const x1 = Math.max(acc.x + acc.width, g.x + g.width);
          const y1 = Math.max(acc.y + acc.height, g.y + g.height);
          acc = {
            text: normalizeText(acc.text + joiner + g.text),
            x: x0,
            y: y0,
            width: x1 - x0,
            height: y1 - y0,
            angleDeg: acc.angleDeg,
            orientation: acc.orientation,
            sign: acc.sign,
            fontPx: font,
          };
        } else {
          result.push(stripGeom(acc));
          acc = g;
        }
      }
      if (acc) result.push(stripGeom(acc));
    }
  }

  // Детерминированный порядок: сверху вниз, слева направо
  result.sort((a, b) => a.y - b.y || a.x - b.x || (a.text < b.text ? -1 : a.text > b.text ? 1 : 0));
  return result;
}

function stripGeom(g: MergedTextLabel): MergedTextLabel {
  return { text: g.text, x: g.x, y: g.y, width: g.width, height: g.height, angleDeg: g.angleDeg };
}

// ---------------------------------------------------------------------------
// Разбор подписей
// ---------------------------------------------------------------------------

const TYPICAL_DENOMINATORS = new Set([1, 2, 5, 10, 20, 25, 50, 75, 100, 200, 250, 500, 1000, 2000, 5000]);
const MAX_DENOMINATOR = 5000;

/** «М 1:100», «M1:50», «Масштаб: 1:200», «Scale 1:100», «мсш 1:500» */
const KEYWORD_SCALE_RE =
  /(?<![\p{L}\p{N}])(масштаб|мсш|scale|м|m)\.?\s*:?\s*1\s*:\s*([1-9]\d{0,3})(?![\d:]|[.,]\d)/giu;
/** Отдельное «1:100» (не время «12:30», не «1:2:3», не часть даты/длинного числа) */
const BARE_SCALE_RE = /(?<![\p{L}\p{N}:.,/])1\s*:\s*([1-9]\d{0,3})(?![\d:]|[.,]\d)/gu;

interface ScaleNotationMatch {
  denominator: number;
  sourceText: string;
  /** Отдельное «1:N» без слова «М/Масштаб/Scale» — только подтверждающий источник */
  bare: boolean;
}

/**
 * Отношение рядом с этими словами — не масштаб листа: уклон пандуса «уклон 1:20», «i = 1:50»,
 * масштаб узла/детали/фрагмента «Узел 1 (1:10)», ссылки на лист.
 */
const NON_SHEET_RATIO_RE =
  /(уклон|укл\.|(?<![\p{L}\p{N}])i\s*=|slope|ramp|gradient|пандус|узел|узла|деталь|детали|detail|фрагмент|fragment|разрез|сечение|section|(?<!\p{L})лист|sheet)/iu;

function parseScaleNotations(text: string): ScaleNotationMatch[] {
  const found: ScaleNotationMatch[] = [];
  const covered: Array<[number, number]> = [];
  for (const m of text.matchAll(KEYWORD_SCALE_RE)) {
    const denominator = Number(m[2]);
    const start = m.index ?? 0;
    covered.push([start, start + m[0].length]);
    if (!(denominator >= 1 && denominator <= MAX_DENOMINATOR)) continue;
    found.push({ denominator, sourceText: m[0].trim(), bare: false });
  }
  for (const m of text.matchAll(BARE_SCALE_RE)) {
    const start = m.index ?? 0;
    if (covered.some(([a, b]) => start >= a && start < b)) continue;
    const denominator = Number(m[1]);
    // Без слова «М/Масштаб/Scale» — только типичные знаменатели и не крупнее деталей 1:5
    if (!TYPICAL_DENOMINATORS.has(denominator) || denominator < 5) continue;
    found.push({ denominator, sourceText: m[0].trim(), bare: true });
  }
  return found;
}

/** Расстояние вдоль строки между рамками двух подписей одной ориентации (0 — перекрываются) */
function alongGap(a: LabelGeom, b: LabelGeom): number {
  const [a0, a1] = alongInterval(a);
  const [b0, b1] = alongInterval(b);
  return Math.max(0, b0 - a1, a0 - b1);
}

/** Подписи той же строки (та же ориентация, центр поперёк строки в пределах 0.5 кегля) в пределах `reachFonts` кеглей */
function sameLineNeighbors(label: LabelGeom, geoms: readonly LabelGeom[], reachFonts: number): LabelGeom[] {
  if (label.orientation === 'other') return [];
  const out: LabelGeom[] = [];
  for (const g of geoms) {
    if (g === label || g.orientation !== label.orientation || g.sign !== label.sign) continue;
    if (Math.abs(perpCenter(g) - perpCenter(label)) > 0.5 * Math.max(label.fontPx, g.fontPx)) continue;
    if (alongGap(label, g) > reachFonts * label.fontPx) continue;
    out.push(g);
  }
  return out;
}

/** То же без «лист/sheet»: в штампе «Лист 2 | Масштаб 1:100» соседняя графа «Лист» не отменяет масштаб */
const NON_SHEET_RATIO_NEIGHBOR_RE =
  /(уклон|укл\.|(?<![\p{L}\p{N}])i\s*=|slope|ramp|gradient|пандус|узел|узла|деталь|детали|detail|фрагмент|fragment|разрез|сечение|section)/iu;

/**
 * Отношение в подписи или рядом на той же строке (≤ 3 кеглей) описывает уклон, узел, деталь или лист.
 * Для надписи со словом «М/Масштаб/Scale» соседняя графа штампа «Лист N» не считается помехой.
 */
function isNonSheetRatio(label: LabelGeom, geoms: readonly LabelGeom[], hasScaleKeyword: boolean): boolean {
  if (NON_SHEET_RATIO_RE.test(label.text)) return true;
  const neighborRe = hasScaleKeyword ? NON_SHEET_RATIO_NEIGHBOR_RE : NON_SHEET_RATIO_RE;
  return sameLineNeighbors(label, geoms, 3).some((g) => neighborRe.test(g.text));
}

/** Координата базовой линии вдоль направления «вверх» текста (больше — выше) */
function baselineUp(g: LabelGeom): number {
  if (g.orientation === 'h') return g.sign > 0 ? -(g.y + g.height) : g.y;
  // Вертикальный текст: +90° — «вверх» = +X, −90° — «вверх» = −X (см. pdfImporter)
  return g.sign > 0 ? g.x : -(g.x + g.width);
}

/**
 * Сразу после подписи (зазор ≤ 0.6 кегля) стоит надстрочный индекс «2», «²», «3», «³»
 * меньшим кеглем или выше базовой линии — это площадь/объём («15,4 м²»), а не длина.
 */
function hasSuperscriptIndex(label: LabelGeom, geoms: readonly LabelGeom[]): boolean {
  if (label.orientation === 'other') return false;
  const [a0, a1] = alongInterval(label);
  const end = label.sign > 0 ? a1 : -a0;
  for (const g of geoms) {
    if (g === label || g.orientation !== label.orientation || g.sign !== label.sign) continue;
    if (!/^[23²³]$/.test(g.text)) continue;
    const [b0, b1] = alongInterval(g);
    const start = g.sign > 0 ? b0 : -b1;
    const gap = start - end;
    if (gap > 0.6 * label.fontPx || gap < -0.5 * label.fontPx) continue;
    // Индекс должен лежать в пределах высоты строки подписи
    if (Math.abs(perpCenter(g) - perpCenter(label)) > label.fontPx) continue;
    const smaller = g.fontPx < 0.85 * label.fontPx;
    const raised = baselineUp(g) - baselineUp(label) > 0.15 * label.fontPx;
    if (smaller || raised) return true;
  }
  return false;
}

interface LinearLabelValue {
  method: 'scale-bar' | 'dimension-label';
  meters: number;
  /** Число в миллиметрах для `dimension-label` (для годов) */
  integerValue?: number;
}

const NUMBER_PART = '(\\d{1,3}(?: \\d{3})+|\\d+)(?:[.,](\\d+))?';
const UNIT_LABEL_RE = new RegExp(
  `^${NUMBER_PART}\\s*(mm|мм|cm|см|m|м|метр(?:а|ов)?|meters?|metres?)\\.?$`,
  'iu',
);
const DIMENSION_RE = /^(\d{1,3}(?: \d{3})+|\d{3,6})$/;

const UNIT_FACTORS: Record<string, number> = { mm: 0.001, cm: 0.01, m: 1 };

function unitFactor(unitRaw: string): number {
  const u = unitRaw.toLowerCase().replace(/м/g, 'm').replace(/с/g, 'c');
  if (u === 'mm') return UNIT_FACTORS.mm;
  if (u === 'cm') return UNIT_FACTORS.cm;
  return UNIT_FACTORS.m; // m, метр(а/ов), meter(s), metre(s)
}

function parseLinearLabel(text: string): LinearLabelValue | null {
  const unitMatch = UNIT_LABEL_RE.exec(text);
  if (unitMatch) {
    const intPart = unitMatch[1].replace(/ /g, '');
    if (intPart.length > 1 && intPart.startsWith('0')) return null;
    const value = Number(`${intPart}${unitMatch[2] ? `.${unitMatch[2]}` : ''}`);
    const meters = value * unitFactor(unitMatch[3]);
    if (!Number.isFinite(meters) || meters < 0.05 || meters > 5000) return null;
    return { method: 'scale-bar', meters };
  }
  const dimMatch = DIMENSION_RE.exec(text);
  if (dimMatch) {
    const digits = dimMatch[1].replace(/ /g, '');
    if (digits.startsWith('0')) return null;
    const value = Number(digits);
    if (value < 300 || value > 100000) return null;
    return { method: 'dimension-label', meters: value / 1000, integerValue: value };
  }
  return null;
}

const DATE_CONTEXT_RE =
  /(дата|date|год|year|(?<!\p{L})г\.|\d{1,2}[./]\d{1,2}[./]\d{2,4}|январ|феврал|март|апрел|мая|июн|июл|август|сентябр|октябр|ноябр|декабр|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b|©|\(c\))/iu;

function boxDistance(a: MergedTextLabel, b: MergedTextLabel): number {
  const dx = Math.max(0, a.x - (b.x + b.width), b.x - (a.x + a.width));
  const dy = Math.max(0, a.y - (b.y + b.height), b.y - (a.y + a.height));
  return Math.hypot(dx, dy);
}

/** Год 1900–2100 рядом со словами даты — это не размер */
function isYearInDateContext(label: LabelGeom, value: number, labels: readonly MergedTextLabel[]): boolean {
  if (value < 1900 || value > 2100) return false;
  const reach = 6 * label.fontPx;
  for (const other of labels) {
    if (other === label) continue;
    if (boxDistance(label, other) > reach) continue;
    if (DATE_CONTEXT_RE.test(other.text)) return true;
  }
  return false;
}

// ---------------------------------------------------------------------------
// Растр: бинаризация и поиск отрезков рядом с подписями
// ---------------------------------------------------------------------------

/** Допустимый разрыв в сплошном отрезке, px */
const RUN_GAP_PX = 2;
const DARK_THRESHOLD = 128;

type Axis = 'row' | 'col';

class DarkRaster {
  readonly width: number;
  readonly height: number;
  private readonly mask: Uint8Array;
  private readonly rowRuns: Array<Int32Array | undefined>;
  private readonly colRuns: Array<Int32Array | undefined>;

  constructor(raster: CalibrationRaster) {
    this.width = raster.width;
    this.height = raster.height;
    const n = this.width * this.height;
    const rgba = raster.rgba;
    const mask = new Uint8Array(n);
    for (let i = 0, p = 0; i < n; i++, p += 4) {
      const lum = (rgba[p] * 299 + rgba[p + 1] * 587 + rgba[p + 2] * 114) / 1000;
      // Прозрачные пиксели считаем белой бумагой
      const composite = 255 - ((255 - lum) * rgba[p + 3]) / 255;
      mask[i] = composite < DARK_THRESHOLD ? 1 : 0;
    }
    this.mask = mask;
    this.rowRuns = new Array(this.height);
    this.colRuns = new Array(this.width);
  }

  lineCount(axis: Axis): number {
    return axis === 'row' ? this.height : this.width;
  }

  lineLength(axis: Axis): number {
    return axis === 'row' ? this.width : this.height;
  }

  /** Тёмный ли пиксель: `line` — номер строки (row) или столбца (col), `pos` — позиция вдоль неё */
  dark(axis: Axis, line: number, pos: number): boolean {
    if (axis === 'row') {
      if (line < 0 || line >= this.height || pos < 0 || pos >= this.width) return false;
      return this.mask[line * this.width + pos] === 1;
    }
    if (line < 0 || line >= this.width || pos < 0 || pos >= this.height) return false;
    return this.mask[pos * this.width + line] === 1;
  }

  /** Сплошные тёмные отрезки линии (тройки start, end, darkCount), разрывы ≤ RUN_GAP_PX склеены; кэшируются */
  runs(axis: Axis, line: number): Int32Array {
    const cache = axis === 'row' ? this.rowRuns : this.colRuns;
    const cached = cache[line];
    if (cached) return cached;
    const n = this.lineLength(axis);
    const out: number[] = [];
    let p = 0;
    while (p < n) {
      if (!this.dark(axis, line, p)) {
        p++;
        continue;
      }
      const start = p;
      let last = p;
      let count = 0;
      let q = p;
      while (q < n) {
        if (this.dark(axis, line, q)) {
          last = q;
          count++;
          q++;
        } else if (q - last <= RUN_GAP_PX) {
          q++;
        } else {
          break;
        }
      }
      out.push(start, last, count);
      p = q;
    }
    const arr = Int32Array.from(out);
    cache[line] = arr;
    return arr;
  }

  /** Отрезок линии, покрывающий позицию `pos` (с допуском ±2 px), или null */
  runCovering(axis: Axis, line: number, pos: number): { start: number; end: number; count: number } | null {
    if (line < 0 || line >= this.lineCount(axis)) return null;
    const runs = this.runs(axis, line);
    let best: { start: number; end: number; count: number } | null = null;
    let bestDist = Infinity;
    for (let i = 0; i < runs.length; i += 3) {
      const start = runs[i];
      const end = runs[i + 1];
      if (start > pos + 2) break;
      const dist = pos < start ? start - pos : pos > end ? pos - end : 0;
      if (dist <= 2 && dist < bestDist) {
        best = { start, end, count: runs[i + 2] };
        bestDist = dist;
      }
    }
    return best;
  }
}

interface FoundSegment {
  /** Концы отрезка в координатах растра */
  a: Point2D;
  b: Point2D;
  /** На обоих концах есть концевые маркеры: засечки, наклонные засечки, стрелки, выносные линии насквозь */
  endMarkers: boolean;
}

function median(values: number[]): number {
  const sorted = [...values].sort((x, y) => x - y);
  const mid = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/**
 * Уточнение конца отрезка: если у конца есть поперечные засечки / выносные линии,
 * конец — центр засечки; иначе — край крайнего тёмного пикселя.
 */
function refineEnd(
  dr: DarkRaster,
  axis: Axis,
  centerLine: number,
  lineTop: number,
  lineBottom: number,
  runStart: number,
  runEnd: number,
  atStart: boolean,
  fontPx: number,
): number {
  const thickness = lineBottom - lineTop + 1;
  const window = Math.max(4, Math.ceil(3 * thickness), Math.ceil(fontPx));
  const extraNeeded = Math.max(2, thickness);
  const from = atStart ? runStart : Math.max(runStart, runEnd - window);
  const to = atStart ? Math.min(runEnd, runStart + window) : runEnd;
  const cross: number[] = [];
  for (let p = from; p <= to; p++) {
    if (!dr.dark(axis, centerLine, p)) continue;
    let top = centerLine;
    while (top - 1 >= lineTop - extraNeeded - 1 && dr.dark(axis, top - 1, p)) top--;
    let bottom = centerLine;
    while (bottom + 1 <= lineBottom + extraNeeded + 1 && dr.dark(axis, bottom + 1, p)) bottom++;
    if (lineTop - top >= extraNeeded || bottom - lineBottom >= extraNeeded) cross.push(p);
  }
  if (cross.length === 0) return atStart ? runStart : runEnd + 1;
  // Группа засечки, ближайшая к концу отрезка (допускаем разрыв в 1 столбец)
  const ordered = atStart ? cross : [...cross].reverse();
  const group = [ordered[0]];
  for (let i = 1; i < ordered.length; i++) {
    if (Math.abs(ordered[i] - group[group.length - 1]) <= 2) group.push(ordered[i]);
    else break;
  }
  const mean = group.reduce((s, v) => s + v, 0) / group.length;
  return mean + 0.5;
}

/**
 * Концевой маркер размерной линии: у конца отрезка тёмные пиксели непрерывно продолжаются
 * поперёк линии в ОБЕ стороны (засечка, наклонная засечка, стрелка, точка, выносная линия насквозь).
 * Угол прямоугольника (стол, рамка) продолжается только в одну сторону — это не маркер.
 */
function hasEndMarker(
  dr: DarkRaster,
  axis: Axis,
  lineTop: number,
  lineBottom: number,
  endPos: number,
  fontPx: number,
): boolean {
  const thickness = lineBottom - lineTop + 1;
  const need = Math.max(2, thickness);
  const half = Math.max(3, Math.ceil(1.5 * thickness), Math.ceil(0.4 * fontPx));
  const p0 = Math.floor(endPos) - half;
  const p1 = Math.floor(endPos) + half;
  const lineHasDark = (line: number): boolean => {
    for (let p = p0; p <= p1; p++) if (dr.dark(axis, line, p)) return true;
    return false;
  };
  let above = 0;
  while (above < need && lineHasDark(lineTop - 1 - above)) above++;
  let below = 0;
  while (below < need && lineHasDark(lineBottom + 1 + below)) below++;
  return above >= need && below >= need;
}

/**
 * Внутренние концевые маркеры вдоль отрезка (цепочка размеров «3000 | 4500» на одной линии с общими
 * засечками / выносными линиями). Кандидаты — столбцы, где тёмное продолжается поперёк линии хотя бы
 * на 2 px; группа кандидатов принимается тем же критерием, что и концевой маркер (`hasEndMarker`).
 * Возвращает позиции маркеров по возрастанию (центр группы, в той же системе, что `refineEnd`).
 */
function findInternalMarkers(
  dr: DarkRaster,
  axis: Axis,
  lineTop: number,
  lineBottom: number,
  from: number,
  to: number,
  fontPx: number,
): number[] {
  const cols: number[] = [];
  for (let p = Math.ceil(from); p <= Math.floor(to) - 1; p++) {
    const up = dr.dark(axis, lineTop - 1, p) && dr.dark(axis, lineTop - 2, p);
    const down = dr.dark(axis, lineBottom + 1, p) && dr.dark(axis, lineBottom + 2, p);
    if (up || down) cols.push(p);
  }
  const markers: number[] = [];
  let group: number[] = [];
  const flush = () => {
    if (group.length === 0) return;
    const mean = group.reduce((s, v) => s + v, 0) / group.length;
    if (hasEndMarker(dr, axis, lineTop, lineBottom, mean, fontPx)) markers.push(mean + 0.5);
    group = [];
  };
  for (const p of cols) {
    if (group.length > 0 && p - group[group.length - 1] > 2) flush();
    group.push(p);
  }
  flush();
  return markers;
}

/** Двойная CAD-стена: по другую сторону от текста в 3–20 px параллельно идёт отрезок той же длины (±5 %) */
function hasParallelTwin(
  dr: DarkRaster,
  axis: Axis,
  lineTop: number,
  lineBottom: number,
  direction: 1 | -1,
  uc: number,
  runStart: number,
  runEnd: number,
): boolean {
  const len = runEnd - runStart + 1;
  for (let d = 3; d <= 20; d++) {
    const line = direction > 0 ? lineBottom + d : lineTop - d;
    const run = dr.runCovering(axis, line, uc);
    if (!run) continue;
    const len2 = run.end - run.start + 1;
    if (Math.abs(len2 - len) <= 0.05 * len && Math.abs(run.start - runStart) <= 0.05 * len) return true;
  }
  return false;
}

/**
 * Ищет тонкий отрезок, параллельный подписи, в полосе ±2.5 кегля от рамки текста (не заходя в неё).
 * Возвращает ближайший к тексту подходящий отрезок или null.
 */
function findSegmentNearLabel(dr: DarkRaster, label: LabelGeom, sx: number, sy: number): FoundSegment | null {
  if (label.orientation === 'other') return null;
  const axis: Axis = label.orientation === 'h' ? 'row' : 'col';
  // Рамка подписи в координатах растра: u — вдоль строки, v — поперёк
  const bx0 = label.x * sx;
  const by0 = label.y * sy;
  const bx1 = (label.x + label.width) * sx;
  const by1 = (label.y + label.height) * sy;
  const [u0, u1, v0, v1] = axis === 'row' ? [bx0, bx1, by0, by1] : [by0, by1, bx0, bx1];
  const fontPx = v1 - v0;
  const textLen = u1 - u0;
  if (!(fontPx > 0) || !(textLen > 0)) return null;
  const uc = Math.floor((u0 + u1) / 2);
  const minLen = Math.max(20, 1.2 * textLen);
  const maxThickness = Math.max(3, Math.min(0.35 * fontPx, 8));
  const scanCap = Math.ceil(3 * maxThickness) + 2;
  const reach = Math.ceil(2.5 * fontPx);
  const firstAbove = Math.floor(v0) - 1;
  const firstBelow = Math.ceil(v1);
  const lineCount = dr.lineCount(axis);
  const lineLength = dr.lineLength(axis);
  const skip = new Set<number>();

  const order: number[] = [];
  for (let d = 0; d < reach; d++) {
    order.push(firstAbove - d, firstBelow + d);
  }

  // Проверка всей линии (центрирование подписи проверяется позже — на участке цепочки)
  const runPasses = (run: { start: number; end: number; count: number }): boolean => {
    const len = run.end - run.start + 1;
    if (len < minLen) return false;
    if (run.count / len < 0.85) return false;
    // Линия почти во всю ширину/высоту листа (рамка, обрез) — не размер
    if (len >= 0.95 * lineLength) return false;
    return true;
  };
  // Проверка измеряемого участка: подпись по центру участка, участок не уходит далеко за подпись
  const piecePasses = (start: number, end: number): boolean => {
    const len = end - start;
    if (len < minLen) return false;
    const offset = Math.abs((start + end) / 2 - (u0 + u1) / 2);
    if (offset > 0.25 * len) return false;
    if (len > 12 * textLen && offset > 0.1 * len) return false;
    return true;
  };

  for (const line of order) {
    if (line < 0 || line >= lineCount || skip.has(line)) continue;
    const run = dr.runCovering(axis, line, uc);
    if (!run || !runPasses(run)) continue;

    // Толщина линии по выборке поперечных сечений
    const len = run.end - run.start + 1;
    const samples = 15;
    const tops: number[] = [];
    const bottoms: number[] = [];
    for (let k = 0; k < samples; k++) {
      const p = Math.round(run.start + len * (0.1 + (0.8 * k) / (samples - 1)));
      if (!dr.dark(axis, line, p)) continue;
      let top = line;
      while (line - top < scanCap && dr.dark(axis, top - 1, p)) top--;
      let bottom = line;
      while (bottom - line < scanCap && dr.dark(axis, bottom + 1, p)) bottom++;
      tops.push(top);
      bottoms.push(bottom);
    }
    if (tops.length < Math.ceil(samples * 0.6)) continue;
    const lineTop = Math.round(median(tops));
    const lineBottom = Math.round(median(bottoms));
    const thickness = lineBottom - lineTop + 1;
    const rejectStructure = () => {
      for (let l = lineTop; l <= lineBottom; l++) skip.add(l);
    };
    if (thickness > maxThickness) {
      // Толстая полоса (стена, заливка) — пропускаем её строки и ищем дальше
      rejectStructure();
      continue;
    }

    const centerLine = Math.floor((lineTop + lineBottom) / 2);
    const centerRun = dr.runCovering(axis, centerLine, uc) ?? run;
    if (!runPasses(centerRun)) {
      rejectStructure();
      continue;
    }
    // Вторая параллельная линия той же длины по другую сторону от текста — контур двойной стены
    const direction: 1 | -1 = line < v0 ? -1 : 1;
    if (hasParallelTwin(dr, axis, lineTop, lineBottom, direction, uc, centerRun.start, centerRun.end)) {
      rejectStructure();
      for (let d = 3; d <= 20; d++) skip.add(direction > 0 ? lineBottom + d : lineTop - d);
      continue;
    }
    let uStart = refineEnd(dr, axis, centerLine, lineTop, lineBottom, centerRun.start, centerRun.end, true, fontPx);
    let uEnd = refineEnd(dr, axis, centerLine, lineTop, lineBottom, centerRun.start, centerRun.end, false, fontPx);
    // Цепочка размеров: делим линию по внутренним маркерам и берём участок, содержащий центр подписи
    const markerHalf = Math.max(3, Math.ceil(1.5 * thickness), Math.ceil(0.4 * fontPx));
    const labelCenter = (u0 + u1) / 2;
    let startIsMarker = false;
    let endIsMarker = false;
    for (const m of findInternalMarkers(dr, axis, lineTop, lineBottom, uStart, uEnd, fontPx)) {
      if (m - uStart <= markerHalf || uEnd - m <= markerHalf) continue; // это засечки на концах линии
      if (m <= labelCenter) {
        uStart = m;
        startIsMarker = true;
      } else {
        uEnd = m;
        endIsMarker = true;
        break;
      }
    }
    if (!piecePasses(uStart, uEnd)) {
      rejectStructure();
      continue;
    }
    const endMarkers =
      (startIsMarker || hasEndMarker(dr, axis, lineTop, lineBottom, uStart, fontPx)) &&
      (endIsMarker || hasEndMarker(dr, axis, lineTop, lineBottom, uEnd, fontPx));
    const vc = (lineTop + lineBottom + 1) / 2;
    if (axis === 'row') {
      return { a: { x: uStart, y: vc }, b: { x: uEnd, y: vc }, endMarkers };
    }
    return { a: { x: vc, y: uStart }, b: { x: vc, y: uEnd }, endMarkers };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Консенсус
// ---------------------------------------------------------------------------

const METHOD_PRIORITY: Record<AutoCalibrationMethod, number> = {
  'scale-notation': 3,
  'scale-bar': 2,
  'dimension-label': 1,
};

const LOG_TOLERANCE = Math.log(1 + CALIBRATION_CLUSTER_TOLERANCE);

/** Внутренние признаки кандидата, не входящие в общий контракт `AutoCalibrationCandidate` */
interface CandidateMeta {
  /** Отдельное «1:N» без слова «М/Масштаб/Scale» — только подтверждающий источник */
  bare: boolean;
  /** Линейный источник закреплён: концевые маркеры на обоих концах отрезка или подпись «0» у конца */
  anchored: boolean;
  /** Длина отрезка, px подложки (0 для надписей масштаба) */
  lengthPx: number;
}

interface Cluster {
  members: number[];
  /** Число независимых источников (повторы «то же значение + та же длина» считаются один раз) */
  support: number;
  metersPerUnit: number;
}

/**
 * Независимые источники кластера: линейные кандидаты с тем же значением подписи и той же длиной
 * отрезка (±2 px) — это, скорее всего, одинаковые предметы (столы, ячейки), а не два измерения.
 */
function independentMembers(
  members: readonly number[],
  candidates: readonly AutoCalibrationCandidate[],
  metas: readonly CandidateMeta[],
): number[] {
  const kept: number[] = [];
  for (const i of members) {
    const c = candidates[i];
    const duplicate =
      c.method !== 'scale-notation' &&
      kept.some((j) => {
        const k = candidates[j];
        if (k.method === 'scale-notation' || k.referenceDistanceMeters === undefined) return false;
        const sameValue =
          Math.abs(k.referenceDistanceMeters - (c.referenceDistanceMeters ?? NaN)) <= 1e-6 * k.referenceDistanceMeters;
        return sameValue && Math.abs(metas[j].lengthPx - metas[i].lengthPx) <= 2;
      });
    if (!duplicate) kept.push(i);
  }
  return kept;
}

function buildClusters(candidates: readonly AutoCalibrationCandidate[], metas: readonly CandidateMeta[]): Cluster[] {
  const logs = candidates.map((c) => Math.log(c.metersPerUnit));
  let remaining = candidates.map((_, i) => i);
  const clusters: Cluster[] = [];
  while (remaining.length > 0) {
    let bestMembers: number[] = [];
    let bestSupport = 0;
    let bestKey: number[] | null = null;
    for (const seed of remaining) {
      const members = remaining.filter((i) => Math.abs(logs[i] - logs[seed]) <= LOG_TOLERANCE);
      const support = independentMembers(members, candidates, metas).length;
      const maxPriority = Math.max(...members.map((i) => METHOD_PRIORITY[candidates[i].method]));
      const sumPriority = members.reduce((s, i) => s + METHOD_PRIORITY[candidates[i].method], 0);
      const meanLog = members.reduce((s, i) => s + logs[i], 0) / members.length;
      const spread = members.reduce((s, i) => s + Math.abs(logs[i] - meanLog), 0);
      // Больше независимых источников, затем надёжнее метод, затем сумма приоритетов, затем плотнее кластер
      const key = [support, maxPriority, sumPriority, -spread, -seed];
      if (!bestKey || compareKeys(key, bestKey) > 0) {
        bestKey = key;
        bestMembers = members;
        bestSupport = support;
      }
    }
    const meanLog = bestMembers.reduce((s, i) => s + logs[i], 0) / bestMembers.length;
    clusters.push({ members: bestMembers, support: bestSupport, metersPerUnit: Math.exp(meanLog) });
    const taken = new Set(bestMembers);
    remaining = remaining.filter((i) => !taken.has(i));
  }
  return clusters;
}

function compareKeys(a: number[], b: number[]): number {
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1;
  }
  return 0;
}

/**
 * Правило подтверждённости (логическое, не процент). `confident` = нет другого кластера с той же
 * поддержкой независимых источников И выполнено одно из условий:
 *  A) в кластере есть надпись масштаба со словом «М/Масштаб/Scale» и ≥ 1 линейный источник
 *     (`scale-bar` или `dimension-label`), и кластер преобладает (см. ниже);
 *  C) в кластере ≥ 2 НЕЗАВИСИМЫХ линейных источника (одинаковые значение и длина отрезка ±2 px
 *     считаются одним источником), и кластер преобладает;
 *  D) кластер единственный и в нём есть `scale-bar` (подпись с единицей длины), у отрезка которого
 *     концевые маркеры на обоих концах (засечки, наклонные засечки, стрелки, выносные линии насквозь)
 *     или подпись «0» у конца.
 * «Преобладает» — в лучшем кластере ≥ половины всех независимых линейных кандидатов страницы
 * ИЛИ его поддержка ≥ 2 × поддержки следующего кластера (защита от случайных совпадений в шуме).
 * Не подтверждены: одиночная надпись масштаба (лист мог быть напечатан «по размеру страницы»),
 * отдельное «1:N» без слова масштаба (только подтверждающий источник), одиночный размер без единицы,
 * одиночная подпись с единицей у отрезка без концевых маркеров.
 * `dimension-label` вообще становится кандидатом только при концевых маркерах на обоих концах.
 */
function isConfident(
  candidates: readonly AutoCalibrationCandidate[],
  metas: readonly CandidateMeta[],
  clusters: readonly Cluster[],
  conflicting: boolean,
): boolean {
  if (conflicting || clusters.length === 0) return false;
  const top = clusters[0];
  const independent = independentMembers(top.members, candidates, metas);
  const hasKeywordNotation = top.members.some((i) => candidates[i].method === 'scale-notation' && !metas[i].bare);
  const linearCount = independent.filter((i) => candidates[i].method !== 'scale-notation').length;
  const anchoredBar = top.members.some((i) => candidates[i].method === 'scale-bar' && metas[i].anchored);
  const noOtherClusters = clusters.length === 1;
  // Преобладание над шумом: кластер содержит ≥ половины всех независимых линейных кандидатов
  // или поддержан ≥ 2 раз сильнее следующего кластера (иначе совпадение могло быть случайным)
  const totalLinear = clusters.reduce(
    (sum, c) =>
      sum + independentMembers(c.members, candidates, metas).filter((i) => candidates[i].method !== 'scale-notation').length,
    0,
  );
  const nextSupport = clusters.length > 1 ? clusters[1].support : 0;
  const dominant = 2 * linearCount >= totalLinear || top.support >= 2 * nextSupport;
  return (
    (hasKeywordNotation && linearCount >= 1 && dominant) ||
    (linearCount >= 2 && dominant) ||
    (anchoredBar && noOtherClusters)
  );
}

// ---------------------------------------------------------------------------
// Тексты для пользователя
// ---------------------------------------------------------------------------

function pluralRu(n: number, one: string, few: string, many: string): string {
  const mod10 = n % 10;
  const mod100 = n % 100;
  if (mod10 === 1 && mod100 !== 11) return one;
  if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
  return many;
}

function joinRu(parts: string[]): string {
  if (parts.length <= 1) return parts.join('');
  return `${parts.slice(0, -1).join(', ')} и ${parts[parts.length - 1]}`;
}

function groupByMethod(members: readonly AutoCalibrationCandidate[]) {
  return {
    notations: members.filter((c) => c.method === 'scale-notation'),
    bars: members.filter((c) => c.method === 'scale-bar'),
    dims: members.filter((c) => c.method === 'dimension-label'),
  };
}

/** Описание группы источников в именительном падеже: «надпись «М 1:100» и 2 размера согласуются» */
function describeClusterNominative(members: readonly AutoCalibrationCandidate[]): string {
  if (members.length === 1) return members[0].descriptionRu;
  const { notations, bars, dims } = groupByMethod(members);
  const parts: string[] = notations.map((c) => `надпись «${c.sourceText}»`);
  if (bars.length === 1) parts.push(`подпись «${bars[0].sourceText}»`);
  else if (bars.length > 1)
    parts.push(`${bars.length} ${pluralRu(bars.length, 'подпись', 'подписи', 'подписей')} с единицами длины`);
  if (dims.length === 1) parts.push(`размер «${dims[0].sourceText}»`);
  else if (dims.length > 1) parts.push(`${dims.length} ${pluralRu(dims.length, 'размер', 'размера', 'размеров')}`);
  return `${joinRu(parts)} согласуются`;
}

/** Описание группы источников в дательном падеже после «по»: «надписи «М 1:100» и 2 размерным подписям» */
function describeClusterDative(members: readonly AutoCalibrationCandidate[]): string {
  const { notations, bars, dims } = groupByMethod(members);
  const parts: string[] = notations.map((c) => `надписи «${c.sourceText}»`);
  if (bars.length === 1) {
    const len = bars[0].referencePoints ? Math.round(segmentLength(bars[0].referencePoints)) : null;
    parts.push(len !== null ? `подписи «${bars[0].sourceText}» у отрезка ${len} px` : `подписи «${bars[0].sourceText}»`);
  } else if (bars.length > 1) {
    parts.push(`${bars.length} подписям с единицами длины`);
  }
  if (dims.length === 1) parts.push(`размерной подписи «${dims[0].sourceText}»`);
  else if (dims.length > 1) parts.push(`${dims.length} размерным подписям`);
  return joinRu(parts);
}

function segmentLength(points: [Point2D, Point2D]): number {
  return Math.hypot(points[1].x - points[0].x, points[1].y - points[0].y);
}

function formatMmPerPx(metersPerUnit: number): string {
  return `≈ ${(metersPerUnit * 1000).toPrecision(3).replace('.', ',')} мм на пиксель`;
}

const NO_TEXT_SUMMARY =
  'Подписи масштаба и размеров в тексте PDF не найдены (у сканов без текстового слоя автокалибровка недоступна).';

// ---------------------------------------------------------------------------
// Главная функция
// ---------------------------------------------------------------------------

function isUsableRaster(raster: CalibrationRaster | null | undefined): raster is CalibrationRaster {
  return (
    !!raster &&
    Number.isInteger(raster.width) &&
    Number.isInteger(raster.height) &&
    raster.width > 0 &&
    raster.height > 0 &&
    raster.rgba instanceof Uint8ClampedArray &&
    raster.rgba.length >= raster.width * raster.height * 4
  );
}

const ZERO_LABEL_RE = /^0(?:[.,]0+)?(?:\s*(?:m|м))?$/iu;

function pointToBoxDistance(p: Point2D, b: MergedTextLabel): number {
  const dx = Math.max(0, b.x - p.x, p.x - (b.x + b.width));
  const dy = Math.max(0, b.y - p.y, p.y - (b.y + b.height));
  return Math.hypot(dx, dy);
}

/** У одного из концов отрезка стоит подпись «0» (начало масштабной линейки) */
function hasZeroLabelAtEnd(a: Point2D, b: Point2D, label: LabelGeom, geoms: readonly LabelGeom[]): boolean {
  const reach = 2.5 * label.fontPx;
  return geoms.some(
    (g) =>
      g !== label &&
      ZERO_LABEL_RE.test(g.text) &&
      (pointToBoxDistance(a, g) <= reach || pointToBoxDistance(b, g) <= reach),
  );
}

/**
 * Ищет масштаб страницы PDF по надписям масштаба и подписям размеров рядом с отрезками на растре.
 * Без растра линейные источники (`scale-bar`, `dimension-label`) не ищутся.
 */
export function detectAutoCalibration(
  context: PdfCalibrationContext,
  raster?: CalibrationRaster | null,
): AutoCalibrationResult {
  const labels = mergeTextFragments(Array.isArray(context.textItems) ? context.textItems : []);
  const geoms = labels.map(toGeom);

  let pxPerPt = context.pxPerPt;
  if (!(Number.isFinite(pxPerPt) && pxPerPt > 0) && context.pageWidthPt > 0 && context.widthPx > 0) {
    pxPerPt = context.widthPx / context.pageWidthPt;
  }

  // 1. Надписи масштаба: одинаковые знаменатели — один источник (дубликаты штампа).
  //    Отношения рядом со словами «уклон», «i =», «узел», «деталь», «лист» … — не масштаб листа.
  const notationCandidates: AutoCalibrationCandidate[] = [];
  const notationMetas: CandidateMeta[] = [];
  if (Number.isFinite(pxPerPt) && pxPerPt > 0) {
    const byDenominator = new Map<number, number>();
    for (const label of geoms) {
      const matches = parseScaleNotations(label.text);
      if (matches.length === 0 || isNonSheetRatio(label, geoms, matches.some((m) => !m.bare))) continue;
      for (const match of matches) {
        const existing = byDenominator.get(match.denominator);
        const candidate: AutoCalibrationCandidate = {
          method: 'scale-notation',
          metersPerUnit: (match.denominator * POINTS_TO_METERS) / pxPerPt,
          sourceText: match.sourceText,
          descriptionRu: match.bare
            ? `отношение «${match.sourceText}» без слова «Масштаб»`
            : `надпись «${match.sourceText}»`,
        };
        if (existing === undefined) {
          byDenominator.set(match.denominator, notationCandidates.length);
          notationCandidates.push(candidate);
          notationMetas.push({ bare: match.bare, anchored: false, lengthPx: 0 });
        } else if (notationMetas[existing].bare && !match.bare) {
          // Та же надпись со словом «Масштаб» надёжнее отдельного «1:N»
          notationCandidates[existing] = candidate;
          notationMetas[existing] = { bare: false, anchored: false, lengthPx: 0 };
        }
      }
    }
  }

  // 2. Линейные источники: подпись-число рядом с тонким отрезком на растре
  const linearCandidates: AutoCalibrationCandidate[] = [];
  const linearMetas: CandidateMeta[] = [];
  if (isUsableRaster(raster)) {
    const pending: Array<{ label: LabelGeom; value: LinearLabelValue }> = [];
    for (const label of geoms) {
      if (label.orientation === 'other') continue;
      const value = parseLinearLabel(label.text);
      if (!value) continue;
      if (value.integerValue !== undefined && isYearInDateContext(label, value.integerValue, geoms)) continue;
      // «15,4 м» + надстрочное «²» — площадь, а не длина
      if (hasSuperscriptIndex(label, geoms)) continue;
      pending.push({ label, value });
    }
    if (pending.length > 0) {
      const dr = new DarkRaster(raster);
      const sx = context.widthPx > 0 ? raster.width / context.widthPx : 1;
      const sy = context.heightPx > 0 ? raster.height / context.heightPx : 1;
      const usedSegments: FoundSegment[] = [];
      for (const { label, value } of pending) {
        const seg = findSegmentNearLabel(dr, label, sx, sy);
        if (!seg) continue;
        // Размер без единицы принимается только у размерной линии с концевыми маркерами на обоих концах
        if (value.method === 'dimension-label' && !seg.endMarkers) continue;
        // Один и тот же отрезок не считается двумя источниками
        const duplicate = usedSegments.some(
          (s) =>
            Math.hypot(s.a.x - seg.a.x, s.a.y - seg.a.y) <= 2 && Math.hypot(s.b.x - seg.b.x, s.b.y - seg.b.y) <= 2,
        );
        if (duplicate) continue;
        usedSegments.push(seg);
        const a: Point2D = { x: seg.a.x / sx, y: seg.a.y / sy };
        const b: Point2D = { x: seg.b.x / sx, y: seg.b.y / sy };
        const lengthPx = Math.hypot(b.x - a.x, b.y - a.y);
        if (!(lengthPx > 0)) continue;
        const anchored = seg.endMarkers || hasZeroLabelAtEnd(a, b, label, geoms);
        const shownLen = Math.round(lengthPx);
        linearCandidates.push({
          method: value.method,
          metersPerUnit: value.meters / lengthPx,
          sourceText: label.text,
          descriptionRu:
            value.method === 'scale-bar'
              ? `подпись «${label.text}» и отрезок ${shownLen} px${anchored ? '' : ' без засечек на концах'}`
              : `размер «${label.text}» мм и размерная линия ${shownLen} px`,
          referencePoints: [a, b],
          referenceDistanceMeters: value.meters,
        });
        linearMetas.push({ bare: false, anchored, lengthPx });
      }
    }
  }

  const allCandidates = [...notationCandidates, ...linearCandidates];
  const allMetas = [...notationMetas, ...linearMetas];
  const candidates: AutoCalibrationCandidate[] = [];
  const metas: CandidateMeta[] = [];
  allCandidates.forEach((c, i) => {
    if (Number.isFinite(c.metersPerUnit) && c.metersPerUnit > 0) {
      candidates.push(c);
      metas.push(allMetas[i]);
    }
  });

  if (candidates.length === 0) {
    let summaryRu = NO_TEXT_SUMMARY;
    if (labels.length > 0) {
      summaryRu = isUsableRaster(raster)
        ? 'В тексте PDF не найдено надписи масштаба или подписей размеров рядом с размерными линиями — задайте масштаб вручную.'
        : 'Надпись масштаба в тексте PDF не найдена, а растр для поиска размерных линий недоступен — задайте масштаб вручную.';
    }
    return { best: null, candidates: [], supportCount: 0, conflicting: false, confident: false, summaryRu };
  }

  // 3. Консенсус
  const clusters = buildClusters(candidates, metas);
  const top = clusters[0];
  const members = top.members.map((i) => candidates[i]);
  const conflicting = clusters.length > 1 && clusters[1].support === top.support;
  const confident = isConfident(candidates, metas, clusters, conflicting);

  // Представитель — самый надёжный метод, затем ближайший к среднему кластера
  const representativeIndex = [...top.members].sort(
    (i, j) =>
      METHOD_PRIORITY[candidates[j].method] - METHOD_PRIORITY[candidates[i].method] ||
      Number(metas[i].bare) - Number(metas[j].bare) ||
      Math.abs(Math.log(candidates[i].metersPerUnit / top.metersPerUnit)) -
        Math.abs(Math.log(candidates[j].metersPerUnit / top.metersPerUnit)),
  )[0];
  const representative = candidates[representativeIndex];
  const best: AutoCalibrationCandidate = {
    method: representative.method,
    metersPerUnit: top.metersPerUnit,
    sourceText: representative.sourceText,
    descriptionRu: describeClusterNominative(members),
  };
  if (representative.referencePoints) best.referencePoints = representative.referencePoints;
  if (representative.referenceDistanceMeters !== undefined)
    best.referenceDistanceMeters = representative.referenceDistanceMeters;

  // 4. Пояснение (без процентов)
  let summaryRu: string;
  if (conflicting) {
    const rivals = clusters
      .filter((c) => c.support === top.support)
      .map((c) => `${describeClusterNominative(c.members.map((i) => candidates[i]))} (${formatMmPerPx(c.metersPerUnit)})`);
    summaryRu = `Источники масштаба противоречат друг другу: ${rivals.join('; ')}. Проверьте и задайте масштаб вручную.`;
  } else if (confident) {
    const agreement = top.support > 1 ? ' (источники согласуются между собой)' : '';
    summaryRu = `Масштаб найден по ${describeClusterDative(members)}${agreement}.`;
    if (clusters.length > 1) {
      const rejected = clusters
        .slice(1)
        .flatMap((c) => c.members.map((i) => candidates[i].descriptionRu))
        .join('; ');
      summaryRu += ` Не согласуется и не учтено: ${rejected} — возможно, лист напечатан не в масштабе.`;
    }
  } else if (top.support === 1 && representative.method === 'dimension-label') {
    summaryRu = `Найден только размер «${representative.sourceText}» без подтверждения — проверьте и примените вручную.`;
  } else if (top.support === 1 && representative.method === 'scale-notation') {
    summaryRu = metas[representativeIndex].bare
      ? `Найдено только отношение «${representative.sourceText}» без слова «Масштаб» и без размерной линии — проверьте и примените вручную.`
      : `Найдена только надпись «${representative.sourceText}» без подтверждения размерной линией — проверьте и примените вручную: если лист печатался не в масштабе («по размеру страницы»), надпись неверна.`;
  } else if (top.support === 1 && representative.method === 'scale-bar') {
    const len = representative.referencePoints ? Math.round(segmentLength(representative.referencePoints)) : 0;
    summaryRu = `Найдена только подпись «${representative.sourceText}» у отрезка ${len} px без засечек на концах — проверьте и примените вручную.`;
  } else {
    summaryRu = `Масштаб найден только по ${describeClusterDative(members)} без подтверждения — проверьте и примените вручную.`;
  }

  return {
    best,
    candidates,
    supportCount: top.support,
    conflicting,
    confident,
    summaryRu,
  };
}
