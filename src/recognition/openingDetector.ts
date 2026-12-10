import type { OpeningEvidence, OpeningType } from '../model/types';

/**
 * Поиск дверей и окон в распознанных стенах по бинарной маске чертежа.
 *
 * Идея: вдоль оси стены строится профиль заполнения (доля «чернил» поперёк толщины стены).
 * Провал профиля правдоподобной ширины — кандидат проёма. Тип определяется признаками растра:
 * - `window-lines` — через провал тянутся минимум две тонкие параллельные линии (остекление);
 * - `door-arc` — у одного из откосов есть четверть окружности радиусом в ширину проёма;
 * - `gap` — чистый разрыв без признаков (считается дверью / проходом); на чертежах с заливкой
 *   помещений разрыв с чистым листом по обе стороны считается коридором и проёмом не является.
 *
 * Модуль чистый (без DOM) и детерминированный; также используется детектором стен,
 * чтобы «перешагивать» проёмы при склейке фрагментов одной стены.
 */

export interface MaskView {
  mask: Uint8Array;
  width: number;
  height: number;
  /**
   * Маска листа: 1 — чистая бумага, 2 — заливка помещения, 0 — линии и текст. Задаётся только
   * для чертежей с заливкой помещений: там разрыв, по обе стороны которого чистый лист, —
   * коридор или проход между помещениями, а не дверь (у двери с одной стороны залитое помещение).
   */
  paper?: Uint8Array;
}

/** Сегмент стены в рабочих пикселях (ось — линия, соединяющая центры торцов). */
export interface WallAxis {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** Толщина стены в рабочих пикселях */
  thickness: number;
}

export interface FoundOpening {
  type: OpeningType;
  evidence: OpeningEvidence;
  /** Начало и конец проёма вдоль оси стены, в пикселях от `(x1, y1)` */
  startAlong: number;
  endAlong: number;
}

export interface OpeningSearchOptions {
  /** Минимальная ширина проёма в рабочих пикселях */
  minWidthPx: number;
  /** Максимальная ширина дверного проёма (и разрыва) в рабочих пикселях */
  maxWidthPx: number;
  /**
   * Максимальная ширина окна с линиями остекления (витрины и ленточное остекление шире дверей);
   * по умолчанию равна `maxWidthPx`
   */
  maxWindowWidthPx?: number;
  /** Максимальная ширина «чистого» разрыва без дуги/остекления */
  maxPlainGapPx: number;
  /** Разрешать ли проёмы без дополнительных признаков (`gap`) */
  allowPlainGaps: boolean;
  /**
   * Максимальная ширина «чистого» разрыва, примыкающего к торцу стены (дверь у угла без дуги).
   * Такой разрыв ограничен перпендикулярной стеной, поэтому допускается шире `maxPlainGapPx`;
   * по умолчанию равна `maxPlainGapPx`
   */
  maxCornerGapPx?: number;
}

export function inkAt(view: MaskView, x: number, y: number): boolean {
  const xi = Math.round(x);
  const yi = Math.round(y);
  if (xi < 0 || yi < 0 || xi >= view.width || yi >= view.height) return false;
  return view.mask[yi * view.width + xi] === 1;
}

export function inkNear(view: MaskView, x: number, y: number, radius: number): boolean {
  const r = Math.max(0, Math.round(radius));
  const xi = Math.round(x);
  const yi = Math.round(y);
  for (let dy = -r; dy <= r; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      if (dx * dx + dy * dy > r * r + r) continue;
      if (inkAt(view, xi + dx, yi + dy)) return true;
    }
  }
  return false;
}

interface Frame {
  ox: number;
  oy: number;
  ux: number;
  uy: number;
  nx: number;
  ny: number;
  length: number;
}

export function axisFrame(axis: WallAxis): Frame {
  const dx = axis.x2 - axis.x1;
  const dy = axis.y2 - axis.y1;
  const length = Math.hypot(dx, dy) || 1;
  const ux = dx / length;
  const uy = dy / length;
  return { ox: axis.x1, oy: axis.y1, ux, uy, nx: -uy, ny: ux, length };
}

function crossOffsets(thickness: number): number[] {
  const half = Math.max(0.5, (thickness - 1) / 2);
  const offsets: number[] = [];
  const steps = Math.max(1, Math.round(half * 2));
  for (let i = 0; i <= steps; i++) offsets.push(-half + (2 * half * i) / steps);
  return offsets;
}

export interface WallProfiles {
  /** Доля тёмных пикселей поперёк толщины стены */
  fill: Float32Array;
  /** Самая длинная непрерывная поперечная серия чернил (в долях толщины) */
  solid: Float32Array;
}

/**
 * Профили стены вдоль оси (шаг 1 px): доля чернил поперёк толщины и длина самой длинной
 * непрерывной поперечной серии. У сплошной (залитой) стены обе величины ≈ 1, у окна в такой
 * стене доля заполнения может оставаться высокой (три линии остекления), а сплошная серия — нет.
 */
export function wallProfiles(view: MaskView, axis: WallAxis): WallProfiles {
  const f = axisFrame(axis);
  const n = Math.max(1, Math.floor(f.length) + 1);
  const offsets = crossOffsets(axis.thickness);
  const fill = new Float32Array(n);
  const solid = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const px = f.ox + f.ux * i;
    const py = f.oy + f.uy * i;
    let ink = 0;
    let run = 0;
    let longest = 0;
    for (const o of offsets) {
      if (inkAt(view, px + f.nx * o, py + f.ny * o)) {
        ink++;
        run++;
        if (run > longest) longest = run;
      } else {
        run = 0;
      }
    }
    fill[i] = ink / offsets.length;
    solid[i] = longest / offsets.length;
  }
  return { fill, solid };
}

/** Профиль заполнения стены (доля тёмных пикселей поперёк толщины, шаг 1 px). */
export function fillProfile(view: MaskView, axis: WallAxis): Float32Array {
  return wallProfiles(view, axis).fill;
}

/**
 * Окна в полых (двойная линия CAD) и заштрихованных стенах: внутри стены, между гранями,
 * появляется длинная прямая линия остекления, которой нет на остальной длине стены.
 */
function findGlazingLines(
  view: MaskView,
  axis: WallAxis,
  from: number,
  to: number,
  options: OpeningSearchOptions,
): Array<{ startAlong: number; endAlong: number }> {
  const f = axisFrame(axis);
  const innerHalf = axis.thickness / 2 - 2.5;
  if (innerHalf < 0.5) return [];
  const maxWindow = Math.max(options.maxWidthPx, options.maxWindowWidthPx ?? 0);
  const spans: Array<{ startAlong: number; endAlong: number }> = [];
  for (let o = -innerHalf; o <= innerHalf + 1e-9; o += 1) {
    let runStart = -1;
    let lastInk = -10;
    const flush = () => {
      if (runStart < 0) return;
      const len = lastInk - runStart + 1;
      if (len >= options.minWidthPx && len <= maxWindow) {
        spans.push({ startAlong: runStart - 0.5, endAlong: lastInk + 0.5 });
      }
      runStart = -1;
    };
    for (let a = from; a <= to; a++) {
      const ink = inkAt(view, f.ox + f.ux * a + f.nx * o, f.oy + f.uy * a + f.ny * o);
      if (ink) {
        if (runStart < 0 || a - lastInk > 2) {
          flush();
          runStart = a;
        }
        lastInk = a;
      }
    }
    flush();
  }
  // Линии остекления на соседних смещениях описывают одно окно — объединяем пересекающиеся
  spans.sort((p, q) => p.startAlong - q.startAlong);
  const merged: Array<{ startAlong: number; endAlong: number }> = [];
  for (const span of spans) {
    const last = merged[merged.length - 1];
    if (last && span.startAlong <= last.endAlong) {
      last.startAlong = Math.min(last.startAlong, span.startAlong);
      last.endAlong = Math.max(last.endAlong, span.endAlong);
    } else {
      merged.push({ ...span });
    }
  }
  return merged.filter((m) => m.endAlong - m.startAlong <= maxWindow);
}

/**
 * Проверяет наличие тонких параллельных линий остекления, проходящих через участок
 * `[startAlong, endAlong]` оси стены (минимум две линии, покрывающие ≥ 75 % длины).
 */
export function hasWindowLines(
  view: MaskView,
  axis: WallAxis,
  startAlong: number,
  endAlong: number,
): boolean {
  const f = axisFrame(axis);
  const from = Math.ceil(startAlong + 1);
  const to = Math.floor(endAlong - 1);
  if (to - from < 2) return false;
  const half = axis.thickness / 2 + 1.5;
  const fractions: number[] = [];
  for (let o = -half; o <= half + 1e-9; o += 1) {
    let hits = 0;
    let total = 0;
    for (let a = from; a <= to; a++) {
      total++;
      if (inkAt(view, f.ox + f.ux * a + f.nx * o, f.oy + f.uy * a + f.ny * o)) hits++;
    }
    fractions.push(total > 0 ? hits / total : 0);
  }
  let lines = 0;
  let inLine = false;
  let lineCount = 0;
  for (const fr of fractions) {
    if (fr >= 0.75) {
      if (!inLine) {
        inLine = true;
        lineCount = 0;
      }
      lineCount++;
    } else if (inLine) {
      inLine = false;
      // Слишком широкая «линия» — это сплошная стена, а не остекление
      if (lineCount <= Math.max(3, axis.thickness * 0.4)) lines++;
    }
  }
  if (inLine && lineCount <= Math.max(3, axis.thickness * 0.4)) lines++;
  return lines >= 2;
}

/**
 * Ищет дугу открывания двери: четверть окружности радиусом ≈ ширине проёма с центром
 * в одном из откосов (на грани стены или на оси), по любую сторону стены.
 */
export function hasDoorArc(
  view: MaskView,
  axis: WallAxis,
  startAlong: number,
  endAlong: number,
): boolean {
  const f = axisFrame(axis);
  const width = endAlong - startAlong;
  if (width < 4) return false;
  const hingeOffsets = [axis.thickness / 2, 0];
  const radii = [width, width * 0.9, width * 1.08, width + axis.thickness / 2];
  const samples = 14;
  for (const hingeAlong of [startAlong, endAlong]) {
    const toward = hingeAlong === startAlong ? 1 : -1;
    for (const side of [-1, 1]) {
      for (const hingeOffset of hingeOffsets) {
        const hx = f.ox + f.ux * hingeAlong + f.nx * hingeOffset * side;
        const hy = f.oy + f.uy * hingeAlong + f.ny * hingeOffset * side;
        for (const r of radii) {
          let hits = 0;
          let inner = 0;
          let outer = 0;
          for (let k = 0; k < samples; k++) {
            const phi = ((10 + (70 * k) / (samples - 1)) * Math.PI) / 180;
            const along = Math.cos(phi) * r * toward;
            const across = Math.sin(phi) * r * side;
            const x = hx + f.ux * along + f.nx * across;
            const y = hy + f.uy * along + f.ny * across;
            if (inkNear(view, x, y, 1.6)) hits++;
            // Внутри дуги — пустая зона открывания (кроме полотна двери); чернила там означают
            // штриховку лестницы, пиктограмму или текст
            for (const k2 of [0.4, 0.6, 0.8]) {
              const ix = hx + (f.ux * along + f.nx * across) * k2;
              const iy = hy + (f.uy * along + f.ny * across) * k2;
              if (inkAt(view, ix, iy)) inner++;
            }
            // Дуга — тонкая линия: сразу за ней снаружи тоже пусто (иначе это текст, стена или значок)
            if (inkAt(view, hx + (f.ux * along + f.nx * across) * 1.2, hy + (f.uy * along + f.ny * across) * 1.2)) {
              outer++;
            }
          }
          if (hits / samples >= 0.72 && inner / (samples * 3) < 0.2 && outer / samples < 0.35) return true;
        }
      }
    }
  }
  return false;
}

/**
 * Разрыв `[startAlong, endAlong]` выглядит как коридор: на чертеже с заливкой помещений по обе
 * стороны стены вдоль разрыва лежит чистый лист (не залитый фон). Без маски листа — всегда `false`.
 */
export function isCorridorGap(view: MaskView, axis: WallAxis, startAlong: number, endAlong: number): boolean {
  const paper = view.paper;
  if (!paper) return false;
  const f = axisFrame(axis);
  const from = Math.ceil(startAlong + 1);
  const to = Math.floor(endAlong - 1);
  if (to < from) return false;
  const half = axis.thickness / 2;
  for (const side of [-1, 1]) {
    let paperCount = 0;
    let fillCount = 0;
    for (let a = from; a <= to; a++) {
      for (let d = half + 2; d <= half + 8 + 1e-9; d += 1.5) {
        const x = Math.round(f.ox + f.ux * a + f.nx * d * side);
        const y = Math.round(f.oy + f.uy * a + f.ny * d * side);
        // За краем листа — тоже чистый лист (наружная сторона контура)
        if (x < 0 || y < 0 || x >= view.width || y >= view.height) {
          paperCount++;
          continue;
        }
        // Линии, надписи и выноски (класс 0) не учитываем
        const cls = paper[y * view.width + x];
        if (cls === 1) paperCount++;
        else if (cls === 2) fillCount++;
      }
    }
    const known = paperCount + fillCount;
    if (known < 4 || paperCount / known < 0.8) return false;
  }
  return true;
}

/**
 * Классифицирует разрыв стены `[startAlong, endAlong]` по признакам растра.
 * Возвращает `null`, если признаков нет и «чистые» разрывы не разрешены (или слишком широки).
 */
export function classifyGap(
  view: MaskView,
  axis: WallAxis,
  startAlong: number,
  endAlong: number,
  options: OpeningSearchOptions,
  atWallEnd = false,
): { type: OpeningType; evidence: OpeningEvidence } | null {
  const width = endAlong - startAlong;
  const maxWindow = Math.max(options.maxWidthPx, options.maxWindowWidthPx ?? 0);
  if (width < options.minWidthPx || width > maxWindow) return null;
  if (hasWindowLines(view, axis, startAlong, endAlong)) {
    return { type: 'window', evidence: 'window-lines' };
  }
  if (width > options.maxWidthPx) return null;
  if (hasDoorArc(view, axis, startAlong, endAlong)) {
    return { type: 'door', evidence: 'door-arc' };
  }
  const plainLimit = atWallEnd
    ? Math.max(options.maxPlainGapPx, options.maxCornerGapPx ?? 0)
    : options.maxPlainGapPx;
  if (options.allowPlainGaps && width <= plainLimit && !isCorridorGap(view, axis, startAlong, endAlong)) {
    return { type: 'door', evidence: 'gap' };
  }
  return null;
}

/**
 * Находит проёмы вдоль одной стены по провалам профиля заполнения.
 * Участки у торцов стены (в пределах её толщины) не рассматриваются: там стоят углы и стыки.
 */
export function findOpeningsAlongWall(
  view: MaskView,
  axis: WallAxis,
  options: OpeningSearchOptions,
): FoundOpening[] {
  const profiles = wallProfiles(view, axis);
  const n = profiles.fill.length;
  const margin = Math.max(2, Math.round(axis.thickness * 0.5));
  if (n < margin * 2 + options.minWidthPx) return [];

  const percentile75 = (values: Float32Array) => {
    const sorted = Array.from(values.subarray(margin, n - margin)).sort((a, b) => a - b);
    return sorted[Math.floor(sorted.length * 0.75)] ?? 0;
  };
  // Сплошная (залитая) стена: работаем по профилю сплошной серии, иначе — по доле заполнения
  const typicalSolid = percentile75(profiles.solid);
  const isSolidWall = typicalSolid >= 0.6;
  const profile = isSolidWall ? profiles.solid : profiles.fill;
  const typicalFill = isSolidWall ? typicalSolid : percentile75(profiles.fill);
  if (typicalFill < 0.2) return [];
  const dipThreshold = typicalFill * 0.5;

  const found: FoundOpening[] = [];
  let i = margin;
  while (i < n - margin) {
    if (profile[i] >= dipThreshold) {
      i++;
      continue;
    }
    let j = i;
    let lastLow = i;
    // Допускаем короткие (≤ 3 px) всплески внутри проёма: створка, засечки
    while (j < n - margin && j - lastLow <= 3) {
      if (profile[j] < dipThreshold) lastLow = j;
      j++;
    }
    const start = i;
    const end = lastLow;
    i = lastLow + 1;
    let sum = 0;
    for (let k = start; k <= end; k++) sum += profile[k];
    const meanFill = sum / Math.max(1, end - start + 1);
    if (meanFill > typicalFill * 0.45) continue;

    // Ширина проёма — между гранями откосов
    const startAlong = start - 0.5;
    const endAlong = end + 0.5;
    // Разрыв, начинающийся сразу за перпендикулярной стеной у торца, — дверь у угла
    const endZone = margin + Math.ceil(axis.thickness) + 1;
    const atWallEnd = start <= endZone || end >= n - 1 - endZone;
    const kind = classifyGap(view, axis, startAlong, endAlong, options, atWallEnd);
    if (!kind) continue;
    // «Чистый» разрыв требует почти пустого участка (иначе это шум, штриховка или текст)
    let fillSum = 0;
    for (let k = start; k <= end; k++) fillSum += profiles.fill[k];
    if (kind.evidence === 'gap' && fillSum / Math.max(1, end - start + 1) > 0.2) continue;
    found.push({ ...kind, startAlong, endAlong });
  }

  if (!isSolidWall) {
    for (const span of findGlazingLines(view, axis, margin, n - 1 - margin, options)) {
      const overlaps = found.some((o) => span.startAlong < o.endAlong && span.endAlong > o.startAlong);
      if (!overlaps) {
        found.push({ type: 'window', evidence: 'window-lines', ...span });
      }
    }
    found.sort((a, b) => a.startAlong - b.startAlong);
  }
  return found;
}
