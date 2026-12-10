import type {
  DetectedOpening,
  DetectedWallSegment,
  RecognitionMode,
  RecognitionProposal,
} from '../model/types';
import { detectDiagonalWalls } from './diagonalWalls';
import {
  classifyGap,
  findOpeningsAlongWall,
  type FoundOpening,
  type MaskView,
  type OpeningSearchOptions,
  wallProfiles,
} from './openingDetector';
import { estimateSkewDegrees, normalizeContrast, rotateGray, unrotatePoint } from './rasterTools';

export interface WallDetectionInput {
  /** RGBA-буфер уменьшенной рабочей копии изображения */
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  /** Исходные размеры подложки в пикселях (для обратного пересчёта координат) */
  originalWidthPx: number;
  originalHeightPx: number;
  /** Режим строгости фильтрации лишних линий */
  mode?: RecognitionMode;
}

export interface WallDetectionOptions {
  /** Режим фильтрации: strict — минимум лишних линий, balanced — по умолчанию, detailed — включая тонкие перегородки */
  mode?: RecognitionMode;
  /** Минимальная длина сегмента стены в долях от меньшей стороны изображения */
  minWallLengthRatio?: number;
  /** Максимальное число возвращаемых сегментов */
  maxSegments?: number;
}

interface RawBand {
  orientation: 'h' | 'v';
  /** Координата по главной оси (начало и конец) в рабочих пикселях */
  startMain: number;
  endMain: number;
  /** Поперечная координата центра стены */
  crossCenter: number;
  /** Оценка поперечной толщины (медиана реального штриха) в рабочих пикселях */
  thickness: number;
  /** Плотность тёмных пикселей внутри полосы [0..1] */
  inkDensity: number;
  /** Доля выборочных сечений вдоль полосы, где присутствует непрерывный штрих [0..1] */
  coverage: number;
  /** Признак объединённой двойной (полой) линии стены */
  isPairedDoubleLine: boolean;
  /** Короткий фрагмент (короче минимальной длины стены): принимается только при склейке или примыкании */
  isShort?: boolean;
  /** Средний цвет штриха вдоль оси (RGB), если удалось измерить */
  color?: Rgb;
}

type Rgb = [number, number, number];

interface GeneralSegment {
  /** h — горизонтальная, v — вертикальная, d — наклонная стена */
  orientation: 'h' | 'v' | 'd';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  thickness: number;
  inkDensity: number;
  isPairedDoubleLine: boolean;
}

interface ModePreset {
  suppressColorAnnotations: boolean;
  maxThresholdCap: number;
  darkP80Margin: number;
  minRunRatio: number;
  maxGapPx: number;
  minInkDensity: number;
  minCoverage: number;
  dominantThicknessFactor: number;
  minStructuralThicknessFloor: number;
  detachedIslandLengthRatio: number;
  pruneDanglingStubs: boolean;
  /** Признавать проёмом «чистый» разрыв стены без дуги и линий остекления */
  allowPlainGapOpenings: boolean;
  /** Максимальная ширина «чистого» разрыва в долях доминирующей толщины стен */
  plainGapThicknessFactor: number;
  /** Искать наклонные стены преобразованием Хафа */
  detectDiagonals: boolean;
}

const MODE_PRESETS: Record<RecognitionMode, ModePreset> = {
  strict: {
    suppressColorAnnotations: true,
    maxThresholdCap: 155,
    darkP80Margin: 26,
    minRunRatio: 0.068,
    maxGapPx: 1,
    minInkDensity: 0.72,
    minCoverage: 0.82,
    dominantThicknessFactor: 0.56,
    minStructuralThicknessFloor: 3.2,
    detachedIslandLengthRatio: 0.16,
    pruneDanglingStubs: true,
    allowPlainGapOpenings: true,
    plainGapThicknessFactor: 3.5,
    detectDiagonals: true,
  },
  balanced: {
    suppressColorAnnotations: true,
    maxThresholdCap: 172,
    darkP80Margin: 38,
    minRunRatio: 0.055,
    maxGapPx: 1,
    minInkDensity: 0.64,
    minCoverage: 0.76,
    dominantThicknessFactor: 0.44,
    minStructuralThicknessFloor: 2.6,
    detachedIslandLengthRatio: 0.1,
    pruneDanglingStubs: true,
    allowPlainGapOpenings: true,
    plainGapThicknessFactor: 4.5,
    detectDiagonals: true,
  },
  detailed: {
    suppressColorAnnotations: false,
    maxThresholdCap: 205,
    darkP80Margin: 58,
    minRunRatio: 0.045,
    maxGapPx: 2,
    minInkDensity: 0.52,
    minCoverage: 0.66,
    dominantThicknessFactor: 0.28,
    minStructuralThicknessFloor: 1.8,
    detachedIslandLengthRatio: 0.04,
    pruneDanglingStubs: false,
    allowPlainGapOpenings: true,
    plainGapThicknessFactor: 5,
    detectDiagonals: true,
  },
};

/**
 * Преобразование RGBA -> полутоновой массив яркости [0..255].
 * При suppressColorAnnotations = true ослабляет цветные аннотации (синие/красные размерные линии,
 * масштабные линейки, разметку коммуникаций), оставляя чёрные/графитовые линии стен контрастными.
 */
export function rgbaToGrayscale(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  suppressColorAnnotations = false,
): Uint8Array {
  const n = width * height;
  const gray = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const a = rgba[o + 3] / 255;
    // Прозрачные пиксели считаем белым фоном (255)
    const r = rgba[o] * a + 255 * (1 - a);
    const g = rgba[o + 1] * a + 255 * (1 - a);
    const b = rgba[o + 2] * a + 255 * (1 - a);
    let lum = 0.299 * r + 0.587 * g + 0.114 * b;
    if (suppressColorAnnotations) {
      const maxC = Math.max(r, g, b);
      const minC = Math.min(r, g, b);
      const chroma = maxC - minC;
      if (chroma > 38) {
        lum = Math.min(255, lum + (chroma - 38) * 1.25);
      }
    }
    gray[i] = Math.round(lum);
  }
  return gray;
}

/**
 * Автоматический порог бинаризации методом Оцу (с адаптивным ограничением для отсечения
 * светло-серых размерных линий, сеток и заливок мебели).
 */
export function computeOtsuThreshold(gray: Uint8Array, preset?: ModePreset): number {
  const hist = new Uint32Array(256);
  for (let i = 0; i < gray.length; i++) {
    hist[gray[i]]++;
  }
  const total = gray.length;
  let sum = 0;
  for (let t = 0; t < 256; t++) sum += t * hist[t];

  let sumB = 0;
  let wB = 0;
  let maxVar = -1;
  let threshold = 175;

  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (wB === 0) continue;
    const wF = total - wB;
    if (wF === 0) break;
    sumB += t * hist[t];
    const mB = sumB / wB;
    const mF = (sum - sumB) / wF;
    const betweenVar = wB * wF * (mB - mF) * (mB - mF);
    if (betweenVar > maxVar) {
      maxVar = betweenVar;
      threshold = t;
    }
  }

  if (!preset) {
    return Math.max(70, Math.min(205, threshold));
  }

  // Находим 80-й перцентиль яркости среди тёмных пикселей (< threshold),
  // чтобы не забирать светло-серые сетки и размерные линии на контрастных CAD-чертежах.
  let darkTotal = 0;
  for (let t = 0; t < threshold; t++) darkTotal += hist[t];
  let darkP80 = threshold;
  if (darkTotal > 0) {
    const target = darkTotal * 0.8;
    let acc = 0;
    for (let t = 0; t < threshold; t++) {
      acc += hist[t];
      if (acc >= target) {
        darkP80 = t;
        break;
      }
    }
  }

  const adaptiveCap = Math.min(
    preset.maxThresholdCap,
    Math.max(100, darkP80 + preset.darkP80Margin),
  );
  return Math.max(70, Math.min(adaptiveCap, threshold));
}

/**
 * Бинаризация: 1 = тёмный пиксель чертежа (возможная стена), 0 = фон.
 */
export function binarizeDarkInk(gray: Uint8Array, threshold: number): Uint8Array {
  const mask = new Uint8Array(gray.length);
  for (let i = 0; i < gray.length; i++) {
    mask[i] = gray[i] <= threshold ? 1 : 0;
  }
  return mask;
}

/** Класс пикселя в маске листа: чистая бумага */
export const PAPER_CLASS = 1;
/** Класс пикселя в маске листа: заливка помещения (ровный светлый тон или цвет) */
export const FILL_CLASS = 2;

/**
 * Маска листа для чертежей с заливкой помещений: `PAPER_CLASS` — светлый нецветной фон бумаги,
 * `FILL_CLASS` — ровная светлая или цветная заливка, 0 — линии, текст и их сглаженные края.
 * Возвращает `undefined`, если заметной заливки нет (обычный чертёж, скан с серым фоном):
 * тогда признак «коридор» не используется.
 */
export function buildPaperMask(
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  ink: Uint8Array,
): Uint8Array | undefined {
  const n = width * height;
  const lum = new Uint8Array(n);
  const chroma = new Uint8Array(n);
  const hist = new Uint32Array(256);
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    const a = rgba[o + 3] / 255;
    const r = rgba[o] * a + 255 * (1 - a);
    const g = rgba[o + 1] * a + 255 * (1 - a);
    const b = rgba[o + 2] * a + 255 * (1 - a);
    const l = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
    lum[i] = l;
    hist[l]++;
    chroma[i] = Math.round(Math.max(r, g, b) - Math.min(r, g, b));
  }
  // Уровень бумаги — светлый перцентиль (заливка темнее бумаги)
  let acc = 0;
  let paperLevel = 255;
  for (let t = 0; t < 256; t++) {
    acc += hist[t];
    if (acc >= n * 0.97) {
      paperLevel = t;
      break;
    }
  }
  if (paperLevel < 200) return undefined;
  const minPaper = paperLevel - 14;
  const raw = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    if (ink[i]) continue;
    const neutral = chroma[i] <= 24;
    if (neutral && lum[i] >= minPaper) raw[i] = PAPER_CLASS;
    else if (neutral ? lum[i] >= paperLevel - 60 : lum[i] >= 140) raw[i] = FILL_CLASS;
  }
  // Заливка — ровные области: пиксель без заливки у всех четырёх соседей (сглаженный край
  // букв и линий) заливкой не считаем
  const classes = new Uint8Array(n);
  let fill = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      if (raw[i] !== FILL_CLASS) {
        classes[i] = raw[i];
        continue;
      }
      if (
        x > 0 && x < width - 1 && y > 0 && y < height - 1 &&
        raw[i - 1] === FILL_CLASS && raw[i + 1] === FILL_CLASS &&
        raw[i - width] === FILL_CLASS && raw[i + width] === FILL_CLASS
      ) {
        classes[i] = FILL_CLASS;
        fill++;
      }
    }
  }
  return fill >= n * 0.12 ? classes : undefined;
}

/**
 * Морфологическое удаление одиночного шума (3x3 neighbor-count фильтр).
 */
function denoiseBinaryMask(mask: Uint8Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(mask.length);
  for (let y = 1; y < h - 1; y++) {
    const row = y * w;
    for (let x = 1; x < w - 1; x++) {
      const idx = row + x;
      if (!mask[idx]) continue;
      const neighbors =
        mask[idx - w - 1] +
        mask[idx - w] +
        mask[idx - w + 1] +
        mask[idx - 1] +
        mask[idx + 1] +
        mask[idx + w - 1] +
        mask[idx + w] +
        mask[idx + w + 1];
      if (neighbors >= 2) {
        out[idx] = 1;
      }
    }
  }
  return out;
}

/**
 * Измеряет истинную поперечную толщину, сплошность (coverage) и плотность штриха (inkDensity)
 * вдоль кандидатной полосы, игнорируя локальные утолщения в местах стыка перпендикулярных стен.
 */
function measureBandQuality(
  mask: Uint8Array,
  w: number,
  h: number,
  orientation: 'h' | 'v',
  startMain: number,
  endMain: number,
  minCross: number,
  maxCross: number,
  maxWallThicknessPx: number,
): { medianThickness: number; inkDensity: number; coverage: number; refinedCrossCenter: number } {
  const len = Math.max(1, endMain - startMain + 1);
  const sampleCount = Math.min(28, Math.max(12, Math.floor(len / 5)));
  const crossRuns: number[] = [];
  const crossCenters: number[] = [];
  let hitStations = 0;

  const nominalCenter = Math.round((minCross + maxCross) / 2);
  const searchRadius = Math.max(3, Math.ceil((maxCross - minCross) / 2) + 2);

  for (let s = 0; s < sampleCount; s++) {
    const t = sampleCount === 1 ? 0.5 : s / (sampleCount - 1);
    const mainPos = Math.round(startMain + t * (endMain - startMain));

    // Ищем непрерывный поперечный отрезок тёмных пикселей, ближайший к nominalCenter
    const cMin = Math.max(0, nominalCenter - searchRadius);
    const cMax = Math.min((orientation === 'h' ? h : w) - 1, nominalCenter + searchRadius);

    let bestRunLen = 0;
    let bestRunCenter = nominalCenter;
    let bestDistToCenter = Infinity;

    let c = cMin;
    while (c <= cMax) {
      const isInk =
        orientation === 'h' ? mask[c * w + mainPos] === 1 : mask[mainPos * w + c] === 1;
      if (!isInk) {
        c++;
        continue;
      }
      // Расширяем отрезок наружу, если он продолжается за searchRadius (но в пределах maxWallThicknessPx * 1.5)
      let rStart = c;
      while (rStart > 0 && c - rStart < maxWallThicknessPx * 1.5) {
        const prev = rStart - 1;
        const prevInk =
          orientation === 'h' ? mask[prev * w + mainPos] === 1 : mask[mainPos * w + prev] === 1;
        if (!prevInk) break;
        rStart = prev;
      }
      let rEnd = c;
      const limitCross = (orientation === 'h' ? h : w) - 1;
      while (rEnd < limitCross && rEnd - rStart < maxWallThicknessPx * 1.5) {
        const next = rEnd + 1;
        const nextInk =
          orientation === 'h' ? mask[next * w + mainPos] === 1 : mask[mainPos * w + next] === 1;
        if (!nextInk) break;
        rEnd = next;
      }

      const runLen = rEnd - rStart + 1;
      const runCenter = (rStart + rEnd) / 2;
      // Сечение через стык с перпендикулярной или наклонной стеной даёт длинный поперечный отрезок
      // со смещённым центром: если отрезок накрывает ось полосы, штрих в этом сечении есть
      const dist =
        rStart <= nominalCenter && rEnd >= nominalCenter ? 0 : Math.abs(runCenter - nominalCenter);
      if (dist < bestDistToCenter) {
        bestDistToCenter = dist;
        bestRunLen = runLen;
        bestRunCenter = runCenter;
      }
      c = Math.max(c + 1, rEnd + 1);
    }

    if (bestRunLen > 0 && bestDistToCenter <= Math.max(3, (maxCross - minCross) / 2 + 1.5)) {
      hitStations++;
      // Слишком длинный поперечный отрезок — это место стыка с перпендикулярной стеной; не даём ему искажать медиану
      if (bestRunLen <= maxWallThicknessPx * 1.15) {
        crossRuns.push(bestRunLen);
        crossCenters.push(bestRunCenter);
      }
    }
  }

  const coverage = hitStations / sampleCount;
  if (crossRuns.length === 0) {
    return {
      medianThickness: maxCross - minCross + 1,
      inkDensity: 0,
      coverage,
      refinedCrossCenter: (minCross + maxCross) / 2,
    };
  }

  crossRuns.sort((a, b) => a - b);
  crossCenters.sort((a, b) => a - b);
  const medianThickness = crossRuns[Math.floor(crossRuns.length / 2)];
  const refinedCrossCenter = crossCenters[Math.floor(crossCenters.length / 2)];

  // Вычисляем точную плотность тёмных пикселей в коридоре [refinedCrossCenter ± medianThickness/2]
  const halfT = Math.max(0.5, (medianThickness - 1) / 2);
  const cFrom = Math.max(0, Math.floor(refinedCrossCenter - halfT));
  const cTo = Math.min(
    (orientation === 'h' ? h : w) - 1,
    Math.ceil(refinedCrossCenter + halfT),
  );

  let ink = 0;
  let total = 0;
  const step = Math.max(1, Math.floor(len / 90));
  for (let m = startMain; m <= endMain; m += step) {
    for (let c = cFrom; c <= cTo; c++) {
      total++;
      const val = orientation === 'h' ? mask[c * w + m] : mask[m * w + c];
      if (val) ink++;
    }
  }
  const inkDensity = total > 0 ? ink / total : 0;

  return { medianThickness, inkDensity, coverage, refinedCrossCenter };
}

/**
 * Ядро кластера прогонов: прогоны длиной не меньше половины полосы.
 */
function coreOfCluster(
  runs: Run[],
  spanLen: number,
): { minMain: number; maxMain: number; minCross: number; maxCross: number } | null {
  let minMain = Infinity;
  let maxMain = -Infinity;
  let minCross = Infinity;
  let maxCross = -Infinity;
  for (const r of runs) {
    if (r.b - r.a < spanLen * 0.5) continue;
    minMain = Math.min(minMain, r.a);
    maxMain = Math.max(maxMain, r.b);
    minCross = Math.min(minCross, r.cross);
    maxCross = Math.max(maxCross, r.cross);
  }
  return minCross <= maxCross ? { minMain, maxMain, minCross, maxCross } : null;
}

interface Run {
  /** Поперечная координата строки/столбца прогона */
  cross: number;
  /** Начало и конец прогона по главной оси */
  a: number;
  b: number;
}

/**
 * Прогоны тёмных пикселей вдоль строк (`h`) или столбцов (`v`) длиной не меньше `minLen`,
 * упорядоченные по поперечной координате, затем по началу.
 */
function collectRuns(mask: Uint8Array, w: number, h: number, orientation: 'h' | 'v', minLen: number, maxGap: number): Run[] {
  const runs: Run[] = [];
  const lines = orientation === 'h' ? h : w;
  const length = orientation === 'h' ? w : h;
  const stride = orientation === 'h' ? 1 : w;
  for (let c = 0; c < lines; c++) {
    const base = orientation === 'h' ? c * w : c;
    let m = 0;
    while (m < length) {
      if (!mask[base + m * stride]) {
        m++;
        continue;
      }
      const start = m;
      let gap = 0;
      let lastInk = m;
      while (m < length) {
        if (mask[base + m * stride]) {
          lastInk = m;
          gap = 0;
        } else {
          gap++;
          if (gap > maxGap) break;
        }
        m++;
      }
      if (lastInk - start + 1 >= minLen) {
        runs.push({ cross: c, a: start, b: lastInk });
      }
    }
  }
  return runs;
}

/**
 * Кластеризация смежных параллельных прогонов в полосы с проверкой сплошности и плотности штриха.
 */
function clusterRunsIntoBands(
  mask: Uint8Array,
  w: number,
  h: number,
  orientation: 'h' | 'v',
  runs: Run[],
  minSpan: number,
  maxWallThicknessPx: number,
  preset: ModePreset,
  bands: RawBand[],
  maxThicknessToLength = 0.3,
): void {
  const used = new Uint8Array(runs.length);
  for (let i = 0; i < runs.length; i++) {
    if (used[i]) continue;
    used[i] = 1;
    let minMain = runs[i].a;
    let maxMain = runs[i].b;
    let minCross = runs[i].cross;
    let maxCross = runs[i].cross;
    const members: number[] = [i];
    let expanded = true;

    while (expanded) {
      expanded = false;
      for (let j = i + 1; j < runs.length; j++) {
        if (used[j]) continue;
        const r = runs[j];
        if (r.cross > maxCross + 2) break;
        if (r.cross >= minCross - 1 && r.cross <= maxCross + 2) {
          const overlap = Math.min(maxMain, r.b) - Math.max(minMain, r.a);
          const minRunSpan = Math.min(maxMain - minMain, r.b - r.a);
          if (overlap >= minRunSpan * 0.6 && r.cross - minCross <= maxWallThicknessPx) {
            used[j] = 1;
            members.push(j);
            minMain = Math.min(minMain, r.a);
            maxMain = Math.max(maxMain, r.b);
            minCross = Math.min(minCross, r.cross);
            maxCross = Math.max(maxCross, r.cross);
            expanded = true;
          }
        }
      }
    }

    let spanLen = maxMain - minMain;
    if (spanLen < minSpan) continue;
    let rawThick = maxCross - minCross + 1;
    if (rawThick > maxWallThicknessPx) {
      // Кластер «затянул» хвосты примыкающих наклонных или поперечных штрихов:
      // оставляем ядро — прогоны, покрывающие не меньше половины длины полосы
      const core = coreOfCluster(members.map((m) => runs[m]), spanLen);
      if (!core) continue;
      ({ minMain, maxMain, minCross, maxCross } = core);
      spanLen = maxMain - minMain;
      rawThick = maxCross - minCross + 1;
      if (spanLen < minSpan || rawThick > maxWallThicknessPx) continue;
    }

    const quality = measureBandQuality(
      mask,
      w,
      h,
      orientation,
      minMain,
      maxMain,
      minCross,
      maxCross,
      maxWallThicknessPx,
    );

    if (
      quality.medianThickness >= 1.5 &&
      quality.medianThickness <= maxWallThicknessPx &&
      quality.medianThickness / spanLen <= maxThicknessToLength &&
      quality.coverage >= preset.minCoverage &&
      quality.inkDensity >= preset.minInkDensity
    ) {
      bands.push({
        orientation,
        startMain: minMain,
        endMain: maxMain,
        crossCenter: quality.refinedCrossCenter,
        thickness: quality.medianThickness,
        inkDensity: quality.inkDensity,
        coverage: quality.coverage,
        isPairedDoubleLine: false,
      });
    }
  }
}

/**
 * Наибольшая (по двум сторонам) доля чернил на линиях, идущих параллельно полосе сразу за её гранями,
 * вдоль средних 60 % длины. У отрезка стены там фон; у куска наклонной линии или буквы — соседний штрих.
 */
function sideInkFraction(mask: Uint8Array, w: number, h: number, band: RawBand): number {
  const len = band.endMain - band.startMain;
  const from = Math.round(band.startMain + len * 0.2);
  const to = Math.round(band.endMain - len * 0.2);
  let worst = 0;
  for (const side of [-1, 1]) {
    const cross = Math.round(band.crossCenter + side * (band.thickness / 2 + 2));
    let ink = 0;
    let total = 0;
    for (let m = from; m <= to; m++) {
      const x = band.orientation === 'h' ? m : cross;
      const y = band.orientation === 'h' ? cross : m;
      if (x < 0 || y < 0 || x >= w || y >= h) continue;
      total++;
      if (mask[y * w + x]) ink++;
    }
    if (total > 0) worst = Math.max(worst, ink / total);
  }
  return worst;
}

/**
 * Поиск прямолинейных горизонтальных и вертикальных полос с проверкой сплошности и плотности штриха.
 * Длинные полосы (от `minRunLen`) — кандидаты стен; короткие (от `minShortLen`) собираются отдельно
 * и помечаются `isShort`: это простенки «пунктирных» витрин и короткие участки стен у проходов,
 * которые принимаются позже, только если склеиваются в стену или примыкают к найденной стене.
 */
function extractOrthogonalBands(
  mask: Uint8Array,
  w: number,
  h: number,
  minRunLen: number,
  maxWallThicknessPx: number,
  preset: ModePreset,
  minShortLen = minRunLen,
): RawBand[] {
  const bands: RawBand[] = [];
  for (const orientation of ['h', 'v'] as const) {
    const runs = collectRuns(mask, w, h, orientation, Math.min(minShortLen, minRunLen), preset.maxGapPx);
    const longRuns = runs.filter((r) => r.b - r.a + 1 >= minRunLen);
    // Граница по длине кластера (b - a) и прогона (b - a + 1) различается на 1 px: прогон длиной
    // ровно minRunLen попадает в оба списка, дубль отсеивается проверкой «внутри длинной»
    const longBands: RawBand[] = [];
    clusterRunsIntoBands(mask, w, h, orientation, longRuns, minRunLen, maxWallThicknessPx, preset, longBands);
    bands.push(...longBands);
    if (minShortLen >= minRunLen) continue;
    // Короткие прогоны кластеризуются отдельно, чтобы не искажать толщину и ось длинных стен
    const shortRuns = runs.filter((r) => r.b - r.a < minRunLen);
    const shortBands: RawBand[] = [];
    // Простенок у двери может быть всего в 2.5–3 толщины стены
    clusterRunsIntoBands(mask, w, h, orientation, shortRuns, minShortLen, maxWallThicknessPx, preset, shortBands, 0.4);
    for (const band of shortBands) {
      // Участок наклонного штриха или буквы: рядом с полосой (вдоль её средней части) тоже чернила
      if (sideInkFraction(mask, w, h, band) > 0.35) continue;
      // Короткая полоса внутри длинной (неровный край той же стены) — не отдельный кандидат
      const inside = longBands.some(
        (long) =>
          Math.abs(long.crossCenter - band.crossCenter) <= Math.max(3, long.thickness) &&
          band.startMain >= long.startMain - 2 &&
          band.endMain <= long.endMain + 2,
      );
      if (!inside) bands.push({ ...band, isShort: true });
    }
  }
  return bands;
}

/**
 * Слияние двойных (полых) контуров стен, адаптивная фильтрация тонких размерных/мебельных линий,
 * коллинеарная склейка, удаление дублей и очистка изолированных артефактов по графу стыков.
 */
function mergeAndFilterBands(
  bands: RawBand[],
  w: number,
  h: number,
  minRunLen: number,
  maxParallelGapPx: number,
  maxCollinearGapPx: number,
  preset: ModePreset,
  view: MaskView,
  maxOpeningGapPx: number,
  minShortLen: number = minRunLen,
  wallColor?: Rgb,
): { segments: GeneralSegment[]; dominantThickness: number } {
  const minDim = Math.min(w, h);
  const scaleGapPx = planScaleGapPx(w, h);
  const mergedBands: RawBand[] = [];
  const used = new Uint8Array(bands.length);

  // Шаг 1: Объединение двойных параллельных линий одной полой CAD-стены
  for (let i = 0; i < bands.length; i++) {
    if (used[i]) continue;
    const a = bands[i];
    let bestJ = -1;
    let bestCrossDist = maxParallelGapPx;

    // Короткие фрагменты в двойные линии не объединяем (буквы, пиктограммы)
    for (let j = i + 1; j < bands.length && !a.isShort; j++) {
      if (used[j]) continue;
      const b = bands[j];
      if (a.orientation !== b.orientation || b.isShort) continue;
      const crossDist = Math.abs(a.crossCenter - b.crossCenter);
      if (crossDist < 3 || crossDist > bestCrossDist) continue;
      // Двойные линии одной стены имеют схожую толщину штриха
      const thickRatio = Math.max(a.thickness, b.thickness) / Math.max(1, Math.min(a.thickness, b.thickness));
      if (thickRatio > 2.2) continue;

      const overlap = Math.min(a.endMain, b.endMain) - Math.max(a.startMain, b.startMain);
      const minLen = Math.min(a.endMain - a.startMain, b.endMain - b.startMain);
      const maxLen = Math.max(a.endMain - a.startMain, b.endMain - b.startMain);
      if (overlap >= minLen * 0.65 && overlap >= maxLen * 0.45) {
        bestCrossDist = crossDist;
        bestJ = j;
      }
    }

    if (bestJ >= 0) {
      const b = bands[bestJ];
      used[i] = 1;
      used[bestJ] = 1;
      mergedBands.push({
        orientation: a.orientation,
        startMain: Math.min(a.startMain, b.startMain),
        endMain: Math.max(a.endMain, b.endMain),
        crossCenter: (a.crossCenter + b.crossCenter) / 2,
        // Толщина полой стены — между внешними гранями двух линий
        thickness: Math.max(
          a.thickness,
          b.thickness,
          Math.abs(a.crossCenter - b.crossCenter) + (a.thickness + b.thickness) / 2,
        ),
        inkDensity: (a.inkDensity + b.inkDensity) / 2,
        coverage: Math.max(a.coverage, b.coverage),
        isPairedDoubleLine: true,
        color: a.color,
      });
    } else {
      used[i] = 1;
      mergedBands.push({ ...a });
    }
  }

  // Шаг 2: Адаптивная фильтрация по доминирующей конструктивной толщине стен
  // Если на чертеже есть выраженные толстые или двойные стены, отсекаем тонкие размерные/мебельные линии.
  const structuralCandidates = mergedBands.filter(
    (b) => !b.isShort && (b.isPairedDoubleLine || b.thickness >= 3.5),
  );
  const totalStructuralLen = structuralCandidates.reduce(
    (sum, b) => sum + (b.endMain - b.startMain),
    0,
  );

  let dominantThickness = 0;
  let thicknessFiltered = mergedBands;

  if (structuralCandidates.length >= 3 && totalStructuralLen >= minDim * 0.6) {
    // Взвешенная по длине медианная толщина конструктивных стен
    const sortedByThick = [...structuralCandidates].sort((a, b) => a.thickness - b.thickness);
    let accLen = 0;
    for (const b of sortedByThick) {
      accLen += b.endMain - b.startMain;
      if (accLen >= totalStructuralLen * 0.5) {
        dominantThickness = b.thickness;
        break;
      }
    }
    const minSingleThickness = Math.max(
      preset.minStructuralThicknessFloor,
      dominantThickness * preset.dominantThicknessFactor,
    );
    thicknessFiltered = mergedBands.filter(
      (b) => b.isPairedDoubleLine || b.thickness >= minSingleThickness,
    );
  }

  // Короткие фрагменты допускаются только с толщиной типичной стены этого чертежа. На чертеже
  // с цветными стенами короткие и средние (до двух минимальных длин) полосы другого цвета — строки
  // текста, пиктограммы, штриховка лестниц — не стены; длинные полосы по цвету не отсеиваем
  // (несущие стены могут быть другого цвета, чем перегородки)
  {
    const longBands = thicknessFiltered.filter((b) => !b.isShort);
    const refThickness = dominantThickness > 0 ? dominantThickness : weightedMedianThickness(longBands);
    thicknessFiltered = thicknessFiltered.filter((b) => {
      if (b.endMain - b.startMain < minRunLen * 2 && !matchesWallColor(b.color, wallColor)) return false;
      if (!b.isShort) return true;
      return refThickness > 0 && b.thickness >= refThickness * 0.65 && b.thickness <= refThickness * 1.6;
    });
  }

  // Шаг 3: Объединение коллинеарных фрагментов с малым разрывом
  const consolidated: RawBand[] = [];
  const sorted = thicknessFiltered.sort((a, b) => {
    if (a.orientation !== b.orientation) return a.orientation < b.orientation ? -1 : 1;
    if (Math.abs(a.crossCenter - b.crossCenter) > 4) return a.crossCenter - b.crossCenter;
    return a.startMain - b.startMain;
  });

  for (const band of sorted) {
    let absorbed = false;
    for (const existing of consolidated) {
      if (existing.orientation !== band.orientation) continue;
      if (
        Math.abs(existing.crossCenter - band.crossCenter) <=
        Math.max(4, Math.min(existing.thickness, band.thickness) * 0.75)
      ) {
        const gap = Math.max(band.startMain - existing.endMain, existing.startMain - band.endMain);
        if (gap <= maxCollinearGapPx) {
          const lenA = existing.endMain - existing.startMain;
          const lenB = band.endMain - band.startMain;
          existing.crossCenter =
            (existing.crossCenter * lenA + band.crossCenter * lenB) / Math.max(1, lenA + lenB);
          existing.startMain = Math.min(existing.startMain, band.startMain);
          existing.endMain = Math.max(existing.endMain, band.endMain);
          existing.thickness = Math.max(existing.thickness, band.thickness);
          existing.inkDensity = (existing.inkDensity * lenA + band.inkDensity * lenB) / Math.max(1, lenA + lenB);
          existing.isPairedDoubleLine = existing.isPairedDoubleLine || band.isPairedDoubleLine;
          absorbed = true;
          break;
        }
      }
    }
    if (!absorbed) {
      consolidated.push({ ...band });
    }
  }

  // Доминирующая толщина нужна и для оценки ширины проёмов; если конструктивных стен мало,
  // берём взвешенную по длине медиану всех полос.
  if (dominantThickness === 0 && consolidated.length > 0) {
    dominantThickness = weightedMedianThickness(consolidated);
  }

  // Шаг 3б: «Перешагивание» проёмов — склейка коллинеарных фрагментов одной стены через двери и окна.
  // Разрыв склеивается, только если в нём найдены признаки проёма (дуга двери, линии остекления)
  // или это «чистый» разрыв правдоподобной ширины между двумя конструктивными фрагментами.
  bridgeOpenings(consolidated, view, preset, dominantThickness, maxCollinearGapPx, maxOpeningGapPx, scaleGapPx);
  for (const band of consolidated) {
    band.isShort = band.endMain - band.startMain < minRunLen;
  }

  // Шаг 4: Подавление близких параллельных «теневых» дублей (например, смежная размерная линия рядом со стеной)
  const deduped: RawBand[] = [];
  const byStrength = [...consolidated].sort((a, b) => {
    const scoreA = (a.isPairedDoubleLine ? 2 : 1) * a.thickness * (a.endMain - a.startMain);
    const scoreB = (b.isPairedDoubleLine ? 2 : 1) * b.thickness * (b.endMain - b.startMain);
    return scoreB - scoreA;
  });
  for (const cand of byStrength) {
    const isDuplicate = deduped.some((kept) => {
      if (kept.orientation !== cand.orientation) return false;
      const crossDist = Math.abs(kept.crossCenter - cand.crossCenter);
      if (crossDist > Math.max(6, Math.max(kept.thickness, cand.thickness) * 1.15)) return false;
      const overlap = Math.min(kept.endMain, cand.endMain) - Math.max(kept.startMain, cand.startMain);
      const candLen = cand.endMain - cand.startMain;
      return overlap >= candLen * 0.72;
    });
    if (!isDuplicate) {
      deduped.push(cand);
    }
  }

  // Шаг 4б: Короткие фрагменты, так и не склеившиеся в стену, остаются, только если примыкают торцом
  // к найденной стене (простенок у прохода, короткая стена между дверями); иначе это буквы и значки
  const anchored = anchorShortBands(deduped);

  // Шаг 5: Отсечение рамки чертежа по периметру листа (отступ до 4.5% от края при длине > 75% стороны).
  // Рамкой считаются такие линии, только если они есть хотя бы у трёх краёв листа: у плана,
  // контур которого идёт прямо по краю листа, наружная стена вдоль края — стена, а не рамка.
  const marginX = Math.max(6, Math.round(w * 0.045));
  const marginY = Math.max(6, Math.round(h * 0.045));
  const borderSide = (b: RawBand): number => {
    const len = b.endMain - b.startMain;
    if (b.orientation === 'h') {
      if (len <= w * 0.75) return -1;
      if (b.crossCenter < marginY) return 0;
      if (b.crossCenter > h - marginY) return 2;
    } else {
      if (len <= h * 0.75) return -1;
      if (b.crossCenter < marginX) return 3;
      if (b.crossCenter > w - marginX) return 1;
    }
    return -1;
  };
  const frameSides = new Set(anchored.map(borderSide).filter((side) => side >= 0));
  const lengthOk = (b: RawBand) => b.endMain - b.startMain >= (b.isShort ? minShortLen : minRunLen);
  const withoutBorders = anchored.filter((b) => {
    if (!lengthOk(b)) return false;
    const side = borderSide(b);
    if (side < 0) return true;
    if (frameSides.size >= 3) return false;
    // Одиночная длинная линия у края: стена, если к ней примыкают хотя бы две перпендикулярные стены
    return countPerpendicularTouches(b, anchored) >= 2;
  });

  // Шаг 6: Привязка концов перпендикулярных стен в углах (замыкание контура)
  const cornerSnap = Math.max(10, Math.round(minDim * 0.018));
  const hSegs = withoutBorders.filter((b) => b.orientation === 'h');
  const vSegs = withoutBorders.filter((b) => b.orientation === 'v');

  for (const hs of hSegs) {
    for (const vs of vSegs) {
      if (hs.crossCenter >= vs.startMain - cornerSnap && hs.crossCenter <= vs.endMain + cornerSnap) {
        if (Math.abs(hs.startMain - vs.crossCenter) <= cornerSnap) {
          hs.startMain = vs.crossCenter;
        }
        if (Math.abs(hs.endMain - vs.crossCenter) <= cornerSnap) {
          hs.endMain = vs.crossCenter;
        }
      }
      if (vs.crossCenter >= hs.startMain - cornerSnap && vs.crossCenter <= hs.endMain + cornerSnap) {
        if (Math.abs(vs.startMain - hs.crossCenter) <= cornerSnap) {
          vs.startMain = hs.crossCenter;
        }
        if (Math.abs(vs.endMain - hs.crossCenter) <= cornerSnap) {
          vs.endMain = hs.crossCenter;
        }
      }
    }
  }

  // Шаг 6б: Свободный конец стены, упирающийся через проём в перпендикулярную стену,
  // достраивается до её оси (дверь у самого угла комнаты отрывает короткий простенок).
  extendEndsAcrossOpenings(withoutBorders, view, preset, dominantThickness, cornerSnap, maxOpeningGapPx, scaleGapPx);
  // Фрагменты одной стены, достроенные через проёмы с разных сторон, перекрываются: объединяем
  mergeOverlappingCollinear(withoutBorders);

  // Шаг 7: Анализ графа стыков — удаление одиночных несвязанных отрезков (масштабных линеек,
  // размерных линий, штампов и мелких отдельно стоящих рамок)
  const n = withoutBorders.length;
  const junctionTol = cornerSnap * 1.25;
  const adj: number[][] = Array.from({ length: n }, () => []);
  const startConnected = new Uint8Array(n);
  const endConnected = new Uint8Array(n);

  for (let i = 0; i < n; i++) {
    const a = withoutBorders[i];
    for (let j = i + 1; j < n; j++) {
      const b = withoutBorders[j];
      if (a.orientation === b.orientation) continue;
      const hs = a.orientation === 'h' ? a : b;
      const vs = a.orientation === 'v' ? a : b;
      const hIdx = a.orientation === 'h' ? i : j;
      const vIdx = a.orientation === 'v' ? i : j;

      const xInH = vs.crossCenter >= hs.startMain - junctionTol && vs.crossCenter <= hs.endMain + junctionTol;
      const yInV = hs.crossCenter >= vs.startMain - junctionTol && hs.crossCenter <= vs.endMain + junctionTol;
      if (xInH && yInV) {
        adj[i].push(j);
        adj[j].push(i);
        if (Math.abs(hs.startMain - vs.crossCenter) <= junctionTol) startConnected[hIdx] = 1;
        if (Math.abs(hs.endMain - vs.crossCenter) <= junctionTol) endConnected[hIdx] = 1;
        if (Math.abs(vs.startMain - hs.crossCenter) <= junctionTol) startConnected[vIdx] = 1;
        if (Math.abs(vs.endMain - hs.crossCenter) <= junctionTol) endConnected[vIdx] = 1;
      }
    }
  }

  // Поиск компонент связности с расчётом суммарной длины и площади охватывающего прямоугольника
  const compId = new Int32Array(n).fill(-1);
  const compLengths: number[] = [];
  const compCounts: number[] = [];
  const compAreas: number[] = [];
  let compIdx = 0;

  for (let i = 0; i < n; i++) {
    if (compId[i] !== -1) continue;
    const queue = [i];
    compId[i] = compIdx;
    let totalLen = 0;
    let count = 0;
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;

    while (queue.length > 0) {
      const cur = queue.shift()!;
      const seg = withoutBorders[cur];
      count++;
      totalLen += Math.max(0, seg.endMain - seg.startMain);
      if (seg.orientation === 'h') {
        minX = Math.min(minX, seg.startMain);
        maxX = Math.max(maxX, seg.endMain);
        minY = Math.min(minY, seg.crossCenter);
        maxY = Math.max(maxY, seg.crossCenter);
      } else {
        minX = Math.min(minX, seg.crossCenter);
        maxX = Math.max(maxX, seg.crossCenter);
        minY = Math.min(minY, seg.startMain);
        maxY = Math.max(maxY, seg.endMain);
      }
      for (const next of adj[cur]) {
        if (compId[next] === -1) {
          compId[next] = compIdx;
          queue.push(next);
        }
      }
    }
    compLengths.push(totalLen);
    compCounts.push(count);
    compAreas.push(Math.max(0, maxX - minX) * Math.max(0, maxY - minY));
    compIdx++;
  }

  const maxCompLen = compLengths.length > 0 ? Math.max(...compLengths) : 0;
  const maxCompArea = compAreas.length > 0 ? Math.max(...compAreas) : 0;
  const maxCompCount = compCounts.length > 0 ? Math.max(...compCounts) : 0;
  const hasMainPlanComponent = maxCompCount >= 3 && maxCompLen >= minDim * 0.7;

  const kept: RawBand[] = [];
  for (let i = 0; i < n; i++) {
    const b = withoutBorders[i];
    const len = b.endMain - b.startMain;
    // Привязка углов могла укоротить стену; стена со стыками остаётся, если не стала короче фрагмента
    if (len < (b.isShort || adj[i].length > 0 ? minShortLen * 0.6 : minRunLen)) continue;

    if (hasMainPlanComponent) {
      const cid = compId[i];
      const cCount = compCounts[cid];
      const cLen = compLengths[cid];
      const cArea = compAreas[cid];

      // 1. Одиночная линия без единого стыка с перпендикулярными стенами (масштабная линейка, выносная линия)
      if (cCount === 1 && adj[i].length === 0) {
        continue;
      }
      // 2. Мелкий оторванный островок (штамп чертежа, легенда, отдельно стоящий стол/рамка)
      const isSmallByLength = cLen < maxCompLen * preset.detachedIslandLengthRatio;
      const isSmallByArea = maxCompArea > 0 && cArea < maxCompArea * preset.detachedIslandLengthRatio;
      // На чертеже с цветными стенами отдельный блок помещений того же цвета (магазин у края листа,
      // отделённый проходом) — часть плана, а не штамп или легенда
      const isWallColored = wallColor !== undefined && matchesWallColor(b.color, wallColor);
      if (
        cCount <= 6 &&
        (isSmallByLength || isSmallByArea) &&
        !b.isPairedDoubleLine &&
        !isWallColored
      ) {
        continue;
      }
      // 3. Короткий тонкий «хвост» (выносная засечка размера, примыкающая к стене одним концом)
      if (
        preset.pruneDanglingStubs &&
        adj[i].length === 1 &&
        startConnected[i] + endConnected[i] <= 1 &&
        len < minRunLen * 1.35 &&
        dominantThickness > 0 &&
        b.thickness < dominantThickness * 0.75
      ) {
        continue;
      }
    }

    kept.push(b);
  }

  const segments: GeneralSegment[] = kept.map((b) =>
    b.orientation === 'h'
      ? {
          orientation: 'h',
          x1: b.startMain,
          y1: b.crossCenter,
          x2: b.endMain,
          y2: b.crossCenter,
          thickness: b.thickness,
          inkDensity: b.inkDensity,
          isPairedDoubleLine: b.isPairedDoubleLine,
        }
      : {
          orientation: 'v',
          x1: b.crossCenter,
          y1: b.startMain,
          x2: b.crossCenter,
          y2: b.endMain,
          thickness: b.thickness,
          inkDensity: b.inkDensity,
          isPairedDoubleLine: b.isPairedDoubleLine,
        },
  );
  return { segments, dominantThickness };
}

function weightedMedianThickness(bands: RawBand[]): number {
  const sorted = [...bands].sort((a, b) => a.thickness - b.thickness);
  const total = sorted.reduce((sum, b) => sum + (b.endMain - b.startMain), 0);
  let acc = 0;
  for (const b of sorted) {
    acc += b.endMain - b.startMain;
    if (acc >= total * 0.5) return b.thickness;
  }
  return sorted.length > 0 ? sorted[sorted.length - 1].thickness : 0;
}

/**
 * Средний цвет чернил вдоль отрезка (в рабочих координатах; при выравнивании перекоса точки
 * переводятся обратно в исходный растр). `undefined`, если чернил на оси почти нет.
 */
function sampleInkColor(
  rgba: Uint8ClampedArray,
  mask: Uint8Array,
  w: number,
  h: number,
  deskewDegrees: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
): Rgb | undefined {
  const len = Math.hypot(x2 - x1, y2 - y1);
  const n = Math.max(8, Math.min(48, Math.floor(len / 3)));
  let r = 0;
  let g = 0;
  let b = 0;
  let count = 0;
  for (let i = 0; i < n; i++) {
    const t = (i + 0.5) / n;
    const x = Math.round(x1 + (x2 - x1) * t);
    const y = Math.round(y1 + (y2 - y1) * t);
    if (x < 0 || y < 0 || x >= w || y >= h || !mask[y * w + x]) continue;
    const p = unrotatePoint(x, y, w, h, deskewDegrees);
    const sx = Math.min(w - 1, Math.max(0, Math.round(p.x)));
    const sy = Math.min(h - 1, Math.max(0, Math.round(p.y)));
    const o = (sy * w + sx) * 4;
    r += rgba[o];
    g += rgba[o + 1];
    b += rgba[o + 2];
    count++;
  }
  return count >= 3 ? [r / count, g / count, b / count] : undefined;
}

/**
 * Преобладающий (по суммарной длине) цвет длинных полос, если он заметно цветной
 * (тёмно-бордовые, синие стены); для чёрно-белых и серых чертежей — `undefined`.
 */
function dominantWallColor(bands: RawBand[]): Rgb | undefined {
  const bins = new Map<number, { len: number; r: number; g: number; b: number }>();
  for (const band of bands) {
    if (!band.color) continue;
    const [r, g, b] = band.color;
    const key = (Math.floor(r / 32) << 6) | (Math.floor(g / 32) << 3) | Math.floor(b / 32);
    const len = band.endMain - band.startMain;
    const bin = bins.get(key) ?? { len: 0, r: 0, g: 0, b: 0 };
    bin.len += len;
    bin.r += r * len;
    bin.g += g * len;
    bin.b += b * len;
    bins.set(key, bin);
  }
  let best: { len: number; r: number; g: number; b: number } | undefined;
  for (const bin of bins.values()) {
    if (!best || bin.len > best.len) best = bin;
  }
  if (!best || best.len <= 0) return undefined;
  const color: Rgb = [best.r / best.len, best.g / best.len, best.b / best.len];
  return Math.max(...color) - Math.min(...color) >= 60 ? color : undefined;
}

/**
 * Допуск (евклидово расстояние в RGB) среднего цвета полосы до цвета стен: на реальном плане ТЦ
 * стены отличаются от преобладающего цвета не более чем на 30, серый текст и чёрные значки — на 90+
 */
const WALL_COLOR_TOLERANCE = 55;
/** Допуск для отдельного пикселя (сглаженные края штриха заметно светлее) */
const WALL_PIXEL_COLOR_TOLERANCE = 80;

/** Пиксели маски, цвет которых близок к цвету стен (для поиска наклонных стен на цветных планах) */
function wallColorMask(
  rgba: Uint8ClampedArray,
  mask: Uint8Array,
  w: number,
  h: number,
  deskewDegrees: number,
  wallColor: Rgb,
): Uint8Array {
  const out = new Uint8Array(mask.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!mask[i]) continue;
      let o = i * 4;
      if (deskewDegrees !== 0) {
        const p = unrotatePoint(x, y, w, h, deskewDegrees);
        const sx = Math.min(w - 1, Math.max(0, Math.round(p.x)));
        const sy = Math.min(h - 1, Math.max(0, Math.round(p.y)));
        o = (sy * w + sx) * 4;
      }
      const dr = rgba[o] - wallColor[0];
      const dg = rgba[o + 1] - wallColor[1];
      const db = rgba[o + 2] - wallColor[2];
      if (dr * dr + dg * dg + db * db <= WALL_PIXEL_COLOR_TOLERANCE ** 2) out[i] = 1;
    }
  }
  return out;
}

/** Цвет штриха близок к цвету стен чертежа (или цвет стен не выделен) */
function matchesWallColor(color: Rgb | undefined, wallColor: Rgb | undefined): boolean {
  if (!wallColor) return true;
  if (!color) return false;
  return Math.hypot(color[0] - wallColor[0], color[1] - wallColor[1], color[2] - wallColor[2]) <= WALL_COLOR_TOLERANCE;
}

/** Объединяет (на месте) перекрывающиеся коллинеарные полосы — дубли одной стены */
function mergeOverlappingCollinear(bands: RawBand[]): void {
  for (let i = 0; i < bands.length; i++) {
    for (let j = bands.length - 1; j > i; j--) {
      const a = bands[i];
      const b = bands[j];
      if (a.orientation !== b.orientation) continue;
      if (Math.abs(a.crossCenter - b.crossCenter) > Math.max(2, Math.min(a.thickness, b.thickness) / 2)) continue;
      const overlap = Math.min(a.endMain, b.endMain) - Math.max(a.startMain, b.startMain);
      if (overlap < 0) continue;
      const lenA = a.endMain - a.startMain;
      const lenB = b.endMain - b.startMain;
      a.crossCenter = (a.crossCenter * lenA + b.crossCenter * lenB) / Math.max(1, lenA + lenB);
      a.startMain = Math.min(a.startMain, b.startMain);
      a.endMain = Math.max(a.endMain, b.endMain);
      a.thickness = Math.max(a.thickness, b.thickness);
      a.isPairedDoubleLine = a.isPairedDoubleLine || b.isPairedDoubleLine;
      a.isShort = a.isShort && b.isShort;
      bands.splice(j, 1);
    }
  }
}

/** Ширина «чистого» разрыва, правдоподобная для двери при любой толщине стен: 4 % меньшей стороны листа */
function planScaleGapPx(w: number, h: number): number {
  return Math.round(Math.min(w, h) * 0.04);
}

/** Торец полосы `band` примыкает к оси перпендикулярной полосы `p` (L- или T-узел) */
function endTouches(band: RawBand, p: RawBand): boolean {
  if (band.orientation === p.orientation) return false;
  const alongTol = band.thickness / 2 + 3;
  if (band.crossCenter < p.startMain - alongTol || band.crossCenter > p.endMain + alongTol) return false;
  const reach = p.thickness / 2 + band.thickness / 2 + 3;
  return Math.abs(band.startMain - p.crossCenter) <= reach || Math.abs(band.endMain - p.crossCenter) <= reach;
}

/** Оставляет длинные полосы и короткие, цепочкой примыкающие торцом к принятым */
function anchorShortBands(bands: RawBand[]): RawBand[] {
  const accepted = bands.filter((b) => !b.isShort);
  let pending = bands.filter((b) => b.isShort);
  let changed = true;
  while (changed && pending.length > 0) {
    changed = false;
    pending = pending.filter((b) => {
      if (!accepted.some((p) => endTouches(b, p))) return true;
      accepted.push(b);
      changed = true;
      return false;
    });
  }
  return accepted;
}

/** Сколько перпендикулярных полос примыкает к полосе `band` торцом (T- или L-узел) */
function countPerpendicularTouches(band: RawBand, bands: RawBand[]): number {
  return bands.filter((p) => p !== band && endTouches(p, band)).length;
}

function bandAxis(orientation: 'h' | 'v', crossCenter: number, fromMain: number, toMain: number, thickness: number) {
  return orientation === 'h'
    ? { x1: fromMain, y1: crossCenter, x2: toMain, y2: crossCenter, thickness }
    : { x1: crossCenter, y1: fromMain, x2: crossCenter, y2: toMain, thickness };
}

function openingSearchOptions(
  preset: ModePreset,
  wallThickness: number,
  dominantThickness: number,
  maxOpeningGapPx: number,
  scaleGapPx = 0,
): OpeningSearchOptions {
  const refThickness = Math.max(wallThickness, dominantThickness, 3);
  return {
    minWidthPx: Math.max(6, Math.round(wallThickness * 1.2)),
    maxWidthPx: maxOpeningGapPx,
    // Окна (витрины, ленточное остекление) могут быть в 2.5 раза шире дверей
    maxWindowWidthPx: Math.round(maxOpeningGapPx * 2.5),
    // Тонкие стены (план ТЦ в мелком масштабе): дверь во много раз шире стены, поэтому предел
    // «чистого» разрыва не меньше доли листа
    maxPlainGapPx: Math.min(maxOpeningGapPx, Math.max(12, refThickness * preset.plainGapThicknessFactor, scaleGapPx)),
    // Дверь у угла ограничена перпендикулярной стеной: допускаем ширину до ≈ 9.5 толщин стены
    // (дверь 0.9 м в стене 0.1 м), но не шире общего предела проёма
    maxCornerGapPx: Math.min(maxOpeningGapPx, Math.max(12, refThickness * 9.5)),
    allowPlainGaps: preset.allowPlainGapOpenings,
  };
}

/**
 * Склеивает коллинеарные фрагменты одной стены, разделённые проёмом (на месте, в массиве `bands`).
 */
function bridgeOpenings(
  bands: RawBand[],
  view: MaskView,
  preset: ModePreset,
  dominantThickness: number,
  maxCollinearGapPx: number,
  maxOpeningGapPx: number,
  scaleGapPx = 0,
): void {
  // Пары, разрыв между которыми уже признан «не проёмом»: после каждой склейки перебор
  // начинается заново, а неизменённые полосы повторно проверять незачем
  const rejected = new Set<string>();
  const bandKey = (b: RawBand) => `${b.orientation}:${b.crossCenter}:${b.startMain}:${b.endMain}:${b.thickness}`;
  let changed = true;
  while (changed) {
    changed = false;
    bands.sort((a, b) => {
      if (a.orientation !== b.orientation) return a.orientation < b.orientation ? -1 : 1;
      return a.startMain - b.startMain;
    });
    outer: for (let i = 0; i < bands.length; i++) {
      const a = bands[i];
      for (let j = 0; j < bands.length; j++) {
        if (i === j) continue;
        const b = bands[j];
        if (a.orientation !== b.orientation || b.startMain <= a.endMain) continue;
        const crossTol = Math.max(3, Math.min(a.thickness, b.thickness) * 0.5);
        if (Math.abs(a.crossCenter - b.crossCenter) > crossTol) continue;
        const thickRatio = Math.max(a.thickness, b.thickness) / Math.max(1, Math.min(a.thickness, b.thickness));
        if (thickRatio > 1.8) continue;
        const gap = b.startMain - a.endMain - 1;
        if (gap <= maxCollinearGapPx * 0.5 || gap > maxOpeningGapPx * 2.5) continue;

        const pairKey = `${bandKey(a)}|${bandKey(b)}`;
        if (rejected.has(pairKey)) continue;
        const thickness = Math.max(a.thickness, b.thickness);
        const lenA = a.endMain - a.startMain;
        const lenB = b.endMain - b.startMain;
        const cross = (a.crossCenter * lenA + b.crossCenter * lenB) / Math.max(1, lenA + lenB);
        const axis = bandAxis(a.orientation, cross, a.startMain, b.endMain, thickness);
        const options = openingSearchOptions(preset, thickness, dominantThickness, maxOpeningGapPx, scaleGapPx);
        options.minWidthPx = 1;
        // Для «чистого» разрыва оба фрагмента должны быть конструктивными стенами
        const structural =
          dominantThickness <= 0 || Math.min(a.thickness, b.thickness) >= dominantThickness * 0.55;
        options.allowPlainGaps = options.allowPlainGaps && structural;
        const kind = classifyGap(
          view,
          axis,
          a.endMain - a.startMain + 0.5,
          b.startMain - a.startMain - 0.5,
          options,
        );
        if (!kind) {
          rejected.add(pairKey);
          continue;
        }

        a.crossCenter = cross;
        a.endMain = b.endMain;
        a.thickness = thickness;
        a.inkDensity = (a.inkDensity * lenA + b.inkDensity * lenB) / Math.max(1, lenA + lenB);
        a.coverage = Math.max(a.coverage, b.coverage);
        a.isPairedDoubleLine = a.isPairedDoubleLine || b.isPairedDoubleLine;
        bands.splice(j, 1);
        changed = true;
        break outer;
      }
    }
  }
}

/**
 * Достраивает свободные концы стен через проём до оси перпендикулярной стены впереди.
 */
function extendEndsAcrossOpenings(
  bands: RawBand[],
  view: MaskView,
  preset: ModePreset,
  dominantThickness: number,
  junctionTol: number,
  maxOpeningGapPx: number,
  scaleGapPx = 0,
): void {
  for (const band of bands) {
    const perpendicular = bands.filter((other) => other.orientation !== band.orientation);
    const isConnected = (endMain: number) =>
      perpendicular.some(
        (p) =>
          Math.abs(p.crossCenter - endMain) <= junctionTol &&
          band.crossCenter >= p.startMain - junctionTol &&
          band.crossCenter <= p.endMain + junctionTol,
      );

    for (const which of ['start', 'end'] as const) {
      const endMain = which === 'start' ? band.startMain : band.endMain;
      if (isConnected(endMain)) continue;
      const direction = which === 'start' ? -1 : 1;
      let best: RawBand | null = null;
      let bestDist = Infinity;
      for (const p of perpendicular) {
        const dist = (p.crossCenter - endMain) * direction;
        if (dist <= 0 || dist > maxOpeningGapPx * 2 + p.thickness) continue;
        const tol = p.thickness / 2 + 2;
        if (band.crossCenter < p.startMain - tol || band.crossCenter > p.endMain + tol) continue;
        if (dist < bestDist) {
          bestDist = dist;
          best = p;
        }
      }
      if (!best) continue;

      const faceMain = best.crossCenter - direction * (best.thickness / 2);
      const fromMain = Math.min(endMain, faceMain);
      const toMain = Math.max(endMain, faceMain);
      if (toMain - fromMain < 2) continue;
      // Участок между концом стены и гранью перпендикулярной стены может состоять из проёмов
      // и коротких простенков: каждый пустой участок обязан быть проёмом, остальное — сплошной стеной
      const pad = Math.max(2, Math.round(band.thickness));
      const axis = bandAxis(band.orientation, band.crossCenter, fromMain - pad, toMain + pad, band.thickness);
      const options = openingSearchOptions(preset, band.thickness, dominantThickness, maxOpeningGapPx, scaleGapPx);
      options.minWidthPx = Math.max(4, band.thickness);
      const structural = dominantThickness <= 0 || band.thickness >= dominantThickness * 0.55;
      options.allowPlainGaps = options.allowPlainGaps && structural;
      // Широкий разрыв у угла допускаем только для стен типичной толщины: аномально толстые
      // полосы (лестницы, мебель, заливки) не должны дотягиваться до соседних стен
      if (dominantThickness > 0 && band.thickness > dominantThickness * 1.5) {
        options.maxCornerGapPx = options.maxPlainGapPx;
      }
      const { solid, fill } = wallProfiles(view, axis);
      const isInk = (k: number) => solid[k] >= 0.5 || (band.isPairedDoubleLine && fill[k] >= 0.25);
      let ok = true;
      let openingsFound = 0;
      let k = pad + 1;
      const last = pad + Math.round(toMain - fromMain) - 1;
      while (k <= last && ok) {
        if (isInk(k)) {
          k++;
          continue;
        }
        let e = k;
        while (e + 1 <= last && !isInk(e + 1)) e++;
        // Пустой участок, доходящий до грани перпендикулярной стены, — дверь у угла
        // (грань — в начале участка для начала стены и в конце участка для её конца)
        const touchesFace = which === 'start' ? k <= pad + 1 : e >= last;
        let kind = classifyGap(view, axis, k - 0.5, e + 0.5, options, touchesFace);
        // Дуга у торца стены не шире двери у угла: дальше — уже не проём, а соседний узел плана
        if (kind?.evidence === 'door-arc' && e - k + 1 > (options.maxCornerGapPx ?? options.maxPlainGapPx)) {
          kind = null;
        }
        if (!kind) ok = false;
        else openingsFound++;
        k = e + 1;
      }
      if (!ok || openingsFound === 0) continue;
      if (which === 'start') band.startMain = best.crossCenter;
      else band.endMain = best.crossCenter;
    }
  }
}

/**
 * Основная функция распознавания стен и проёмов по растровому изображению подложки.
 * Выполняет реальную обработку пикселей:
 * 1) подавление цветных аннотаций, растяжение контраста выцветших/бледных чертежей,
 *    адаптивная бинаризация (Оцу + перцентиль тёмного штриха), шумоподавление 3x3,
 * 2) оценка и компенсация перекоса скана (профили проекций, ±4°); для чертежей с заливкой помещений —
 *    маска чистого листа (коридор отличается от дверного проёма), преобладающий цвет стен,
 * 3) извлечение ортогональных полос с проверкой сплошности (coverage) и плотности штриха (inkDensity):
 *    длинные полосы и короткие фрагменты (простенки «пунктирных» витрин, участки у проходов),
 * 4) объединение двойных полых стен, адаптивная фильтрация тонких размерных/мебельных линий и (на цветных
 *    планах) полос не того цвета, склейка фрагментов стены через двери и окна, но не через коридоры,
 * 5) короткие фрагменты остаются, только если примыкают к стенам; отсечение рамки листа (только если линии
 *    есть у трёх краёв — контур плана по краю листа сохраняется), замыкание углов и T-стыков,
 *    фильтрация изолированных артефактов по графу стыков,
 * 6) поиск наклонных стен преобразованием Хафа (на цветных планах — по пикселям цвета стен, включая короткие скосы),
 * 7) поиск дверей и окон по провалам профиля заполнения стен (признаки: дуга, остекление, разрыв),
 * 8) обратный поворот и масштабирование координат в исходную подложку.
 */
export function detectWallsFromImageData(
  input: WallDetectionInput,
  options: WallDetectionOptions = {},
): RecognitionProposal {
  const now = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const startedAt = now();
  const { rgba, width, height, originalWidthPx, originalHeightPx } = input;
  const mode: RecognitionMode = options.mode ?? input.mode ?? 'balanced';
  const preset = MODE_PRESETS[mode];

  const emptyResult = (message: string, durationMs = 0): RecognitionProposal => ({
    segments: [],
    openings: [],
    processedWidth: width,
    processedHeight: height,
    rawSegmentCount: 0,
    filteredOutCount: 0,
    mode,
    durationMs,
    deskewDegrees: 0,
    message,
  });

  if (width < 16 || height < 16 || rgba.length < width * height * 4) {
    return emptyResult('Изображение подложки слишком мало для анализа. Используйте ручную обводку стен.');
  }

  const rawGray = rgbaToGrayscale(rgba, width, height, preset.suppressColorAnnotations);
  // Выцветшие печати и бледные сканы: растягиваем контраст до бинаризации
  let gray = normalizeContrast(rawGray).gray;
  const threshold = computeOtsuThreshold(gray, preset);
  let binary = binarizeDarkInk(gray, threshold);

  // Проверяем долю тёмных пикселей: если чертёж пустой или полностью чёрный, не выдаём шум
  let inkCount = 0;
  for (let i = 0; i < binary.length; i++) inkCount += binary[i];
  const inkRatio = inkCount / binary.length;

  if (inkRatio < 0.002) {
    return emptyResult(
      'На изображении не найдено контрастных линий стен. Попробуйте режим «Подробный» или нарисуйте стены вручную.',
      Math.round(now() - startedAt),
    );
  }
  if (inkRatio > 0.65) {
    return emptyResult(
      'Изображение слишком тёмное или залито фоном. Автоматическое распознавание невозможно — используйте ручную обводку.',
      Math.round(now() - startedAt),
    );
  }

  // Перекос скана: оцениваем по очищенной маске и при необходимости выравниваем изображение
  const deskewDegrees = estimateSkewDegrees(denoiseBinaryMask(binary, width, height), width, height);
  if (deskewDegrees !== 0) {
    gray = rotateGray(gray, width, height, deskewDegrees);
    binary = binarizeDarkInk(gray, threshold);
  }

  const cleanMask = denoiseBinaryMask(binary, width, height);
  // Заливка помещений: маска чистого листа отличает коридор от дверного проёма
  let paper = buildPaperMask(rgba, width, height, binary);
  if (paper && deskewDegrees !== 0) {
    // Классы кодируются уровнями 0 (линии) / 127 (заливка) / 254 (бумага); поля после поворота
    // заполняются белым (255) и становятся бумагой
    const encoded = paper.map((v) => (v === PAPER_CLASS ? 254 : v === FILL_CLASS ? 127 : 0));
    const rotated = rotateGray(encoded, width, height, deskewDegrees);
    paper = rotated.map((v) => (v >= 191 ? PAPER_CLASS : v >= 64 ? FILL_CLASS : 0));
  }
  const view: MaskView = { mask: cleanMask, width, height, paper };

  const minDim = Math.min(width, height);
  const minRunLen = Math.max(24, Math.round(minDim * (options.minWallLengthRatio ?? preset.minRunRatio)));
  // Короткие фрагменты стен (простенки витрин, участки у проходов)
  const minShortLen = Math.max(14, Math.round(minRunLen * 0.3));
  const maxWallThicknessPx = Math.max(12, Math.round(minDim * 0.045));
  const maxOpeningGapPx = Math.max(40, Math.round(minDim * 0.16));

  const rawBands = extractOrthogonalBands(
    cleanMask,
    width,
    height,
    minRunLen,
    maxWallThicknessPx,
    preset,
    minShortLen,
  );
  for (const band of rawBands) {
    const axis = bandAxis(band.orientation, band.crossCenter, band.startMain, band.endMain, band.thickness);
    band.color = sampleInkColor(rgba, cleanMask, width, height, deskewDegrees, axis.x1, axis.y1, axis.x2, axis.y2);
  }
  const wallColor = dominantWallColor(rawBands.filter((b) => !b.isShort));
  const { segments: orthogonal, dominantThickness } = mergeAndFilterBands(
    rawBands,
    width,
    height,
    minRunLen,
    Math.max(10, Math.round(minDim * 0.022)),
    Math.max(7, Math.round(minDim * 0.014)),
    preset,
    view,
    maxOpeningGapPx,
    minShortLen,
    wallColor,
  );

  // Наклонные стены (залитые): ищем по остатку маски после ортогональных стен
  const filtered: GeneralSegment[] = [...orthogonal];
  if (preset.detectDiagonals && orthogonal.length > 0) {
    const axisWalls = orthogonal.map((seg) => ({
      orientation: seg.orientation as 'h' | 'v',
      x1: seg.x1,
      y1: seg.y1,
      x2: seg.x2,
      y2: seg.y2,
      thickness: seg.thickness,
    }));
    const inWallColor = (x1: number, y1: number, x2: number, y2: number) =>
      matchesWallColor(sampleInkColor(rgba, cleanMask, width, height, deskewDegrees, x1, y1, x2, y2), wallColor);
    // На чертеже с цветными стенами наклонные стены ищем только среди пикселей цвета стен:
    // текст, пиктограммы и штриховка лестниц не создают ложных пиков Хафа
    const diagonalMask = wallColor
      ? wallColorMask(rgba, cleanMask, width, height, deskewDegrees, wallColor)
      : cleanMask;
    const diagonals = detectDiagonalWalls(diagonalMask, width, height, axisWalls, {
      // На чертеже с цветными стенами цвет надёжно отсекает стрелки и пиктограммы, поэтому
      // ищем и короткие скосы (примыкающие к стенам — проверяется ниже)
      minLengthPx: wallColor ? minShortLen : minRunLen,
      maxIterations: wallColor ? 80 : 40,
      measureMask: cleanMask,
      accept: wallColor ? (c) => inWallColor(c.x1, c.y1, c.x2, c.y2) : undefined,
      minThicknessPx: Math.max(
        preset.minStructuralThicknessFloor,
        dominantThickness > 0 ? dominantThickness * preset.dominantThicknessFactor : 3,
      ),
      maxThicknessPx: maxWallThicknessPx,
      maxWalls: 16,
    });
    for (const d of diagonals) {
      const len = Math.hypot(d.x2 - d.x1, d.y2 - d.y1);
      // Отдельно стоящий наклонный штрих (мебель, стрелка, условный знак) стеной не считаем;
      // короткий скос остаётся, только если примыкает к ортогональной стене
      const attachedToAxisWalls = d.attachedTo.filter((index) => index >= 0).length;
      if (attachedToAxisWalls === 0 && len < minRunLen * 3) continue;
      // Стрелки лестниц и пиктограммы другого цвета, чем стены, — не наклонные стены
      if (!inWallColor(d.x1, d.y1, d.x2, d.y2)) continue;
      // Подтягиваем концы ортогональных стен к точке примыкания наклонной стены
      d.attachedTo.forEach((wallIndex, endIndex) => {
        if (wallIndex < 0) return;
        const wall = orthogonal[wallIndex];
        const px = endIndex === 0 ? d.x1 : d.x2;
        const py = endIndex === 0 ? d.y1 : d.y2;
        const reach = wall.thickness + d.thickness + 6;
        if (Math.hypot(wall.x1 - px, wall.y1 - py) <= reach) {
          wall.x1 = px;
          wall.y1 = py;
        } else if (Math.hypot(wall.x2 - px, wall.y2 - py) <= reach) {
          wall.x2 = px;
          wall.y2 = py;
        }
      });
      filtered.push({
        orientation: 'd',
        x1: d.x1,
        y1: d.y1,
        x2: d.x2,
        y2: d.y2,
        thickness: d.thickness,
        inkDensity: 1,
        isPairedDoubleLine: false,
      });
    }
  }

  // Сортируем по длине и ограничиваем разумным числом сегментов
  filtered.sort((a, b) => {
    const la = Math.hypot(a.x2 - a.x1, a.y2 - a.y1);
    const lb = Math.hypot(b.x2 - b.x1, b.y2 - b.y1);
    return lb - la;
  });
  // Поэтажный план ТЦ содержит сотню и больше стен: предел — только защита от «шумовых» растров
  const limit = options.maxSegments ?? 200;
  const topSegments = filtered.slice(0, limit);

  // Проёмы: провалы профиля заполнения каждой итоговой стены
  const openingsBySegment: FoundOpening[][] = topSegments.map((s) =>
    findOpeningsAlongWall(
      view,
      { x1: s.x1, y1: s.y1, x2: s.x2, y2: s.y2, thickness: s.thickness },
      openingSearchOptions(preset, s.thickness, dominantThickness, maxOpeningGapPx, planScaleGapPx(width, height)),
    ),
  );

  // Точное обратное преобразование координат: снимаем выравнивание перекоса, затем масштаб подложки
  const scaleX = originalWidthPx / width;
  const scaleY = originalHeightPx / height;
  // Масштаб вдоль и поперёк направления стены: при неравных scaleX / scaleY толщина
  // горизонтальной стены масштабируется по Y, вертикальной — по X, наклонной — по проекции.
  const directionalScales = (s: GeneralSegment) => {
    const len = Math.hypot(s.x2 - s.x1, s.y2 - s.y1) || 1;
    const ux = (s.x2 - s.x1) / len;
    const uy = (s.y2 - s.y1) / len;
    return { along: Math.hypot(ux * scaleX, uy * scaleY), across: Math.hypot(uy * scaleX, ux * scaleY) };
  };
  const toOriginal = (x: number, y: number) => {
    const p = unrotatePoint(x, y, width, height, deskewDegrees);
    // Индекс рабочего пикселя i покрывает отрезок [i, i + 1) — переходим к его центру
    return {
      x: Math.round((p.x + 0.5) * scaleX * 10) / 10,
      y: Math.round((p.y + 0.5) * scaleY * 10) / 10,
    };
  };

  const segments: DetectedWallSegment[] = topSegments.map((s, idx) => ({
    id: `rec-wall-${idx + 1}`,
    start: toOriginal(s.x1, s.y1),
    end: toOriginal(s.x2, s.y2),
    estimatedThicknessPx: Math.max(2, Math.round(s.thickness * directionalScales(s).across * 10) / 10),
  }));

  const openings: DetectedOpening[] = [];
  topSegments.forEach((s, idx) => {
    const length = Math.hypot(s.x2 - s.x1, s.y2 - s.y1);
    if (length <= 0) return;
    const alongScale = directionalScales(s).along;
    for (const found of openingsBySegment[idx]) {
      const center = (found.startAlong + found.endAlong) / 2;
      const ratio = center / length;
      if (ratio <= 0 || ratio >= 1) continue;
      openings.push({
        id: `rec-opening-${openings.length + 1}`,
        segmentId: segments[idx].id,
        type: found.type,
        positionRatio: Math.round(ratio * 10000) / 10000,
        widthPx: Math.round((found.endAlong - found.startAlong) * alongScale * 10) / 10,
        evidence: found.evidence,
      });
    }
  });

  const durationMs = Math.round(now() - startedAt);
  const filteredOutCount = Math.max(0, rawBands.length - segments.length);

  return {
    segments,
    openings,
    processedWidth: width,
    processedHeight: height,
    rawSegmentCount: rawBands.length,
    filteredOutCount,
    mode,
    durationMs,
    deskewDegrees,
    message:
      segments.length === 0
        ? 'Подходящих стен не найдено. Попробуйте переключить режим фильтрации на «Подробный» или обведите план вручную.'
        : undefined,
  };
}
