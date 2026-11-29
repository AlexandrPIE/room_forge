import type {
  DetectedWallSegment,
  RecognitionMode,
  RecognitionProposal,
} from '../model/types';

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
}

interface GeneralSegment {
  orientation: 'h' | 'v';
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
      const dist = Math.abs(runCenter - nominalCenter);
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
 * Поиск длинных прямолинейных горизонтальных и вертикальных полос с проверкой сплошности и плотности штриха.
 */
function extractOrthogonalBands(
  mask: Uint8Array,
  w: number,
  h: number,
  minRunLen: number,
  maxWallThicknessPx: number,
  preset: ModePreset,
): RawBand[] {
  const bands: RawBand[] = [];
  const maxGap = preset.maxGapPx;

  // 1. Горизонтальные прогоны
  const hRuns: Array<{ y: number; x1: number; x2: number }> = [];
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let x = 0;
    while (x < w) {
      if (!mask[row + x]) {
        x++;
        continue;
      }
      const start = x;
      let gap = 0;
      let lastInk = x;
      while (x < w) {
        if (mask[row + x]) {
          lastInk = x;
          gap = 0;
        } else {
          gap++;
          if (gap > maxGap) break;
        }
        x++;
      }
      if (lastInk - start + 1 >= minRunLen) {
        hRuns.push({ y, x1: start, x2: lastInk });
      }
    }
  }

  // Кластеризация смежных по Y горизонтальных прогонов
  const usedH = new Uint8Array(hRuns.length);
  for (let i = 0; i < hRuns.length; i++) {
    if (usedH[i]) continue;
    usedH[i] = 1;
    let minX = hRuns[i].x1;
    let maxX = hRuns[i].x2;
    let minY = hRuns[i].y;
    let maxY = hRuns[i].y;
    let expanded = true;

    while (expanded) {
      expanded = false;
      for (let j = i + 1; j < hRuns.length; j++) {
        if (usedH[j]) continue;
        const r = hRuns[j];
        if (r.y > maxY + 2) break;
        if (r.y >= minY - 1 && r.y <= maxY + 2) {
          const overlap = Math.min(maxX, r.x2) - Math.max(minX, r.x1);
          const minSpan = Math.min(maxX - minX, r.x2 - r.x1);
          if (overlap >= minSpan * 0.6 && r.y - minY <= maxWallThicknessPx) {
            usedH[j] = 1;
            minX = Math.min(minX, r.x1);
            maxX = Math.max(maxX, r.x2);
            minY = Math.min(minY, r.y);
            maxY = Math.max(maxY, r.y);
            expanded = true;
          }
        }
      }
    }

    const spanLen = maxX - minX;
    if (spanLen < minRunLen) continue;
    const rawThick = maxY - minY + 1;
    if (rawThick > maxWallThicknessPx) continue;

    const quality = measureBandQuality(
      mask,
      w,
      h,
      'h',
      minX,
      maxX,
      minY,
      maxY,
      maxWallThicknessPx,
    );

    if (
      quality.medianThickness >= 1.5 &&
      quality.medianThickness <= maxWallThicknessPx &&
      quality.medianThickness / spanLen <= 0.3 &&
      quality.coverage >= preset.minCoverage &&
      quality.inkDensity >= preset.minInkDensity
    ) {
      bands.push({
        orientation: 'h',
        startMain: minX,
        endMain: maxX,
        crossCenter: quality.refinedCrossCenter,
        thickness: quality.medianThickness,
        inkDensity: quality.inkDensity,
        coverage: quality.coverage,
        isPairedDoubleLine: false,
      });
    }
  }

  // 2. Вертикальные прогоны
  const vRuns: Array<{ x: number; y1: number; y2: number }> = [];
  for (let x = 0; x < w; x++) {
    let y = 0;
    while (y < h) {
      if (!mask[y * w + x]) {
        y++;
        continue;
      }
      const start = y;
      let gap = 0;
      let lastInk = y;
      while (y < h) {
        if (mask[y * w + x]) {
          lastInk = y;
          gap = 0;
        } else {
          gap++;
          if (gap > maxGap) break;
        }
        y++;
      }
      if (lastInk - start + 1 >= minRunLen) {
        vRuns.push({ x, y1: start, y2: lastInk });
      }
    }
  }

  const usedV = new Uint8Array(vRuns.length);
  for (let i = 0; i < vRuns.length; i++) {
    if (usedV[i]) continue;
    usedV[i] = 1;
    let minY = vRuns[i].y1;
    let maxY = vRuns[i].y2;
    let minX = vRuns[i].x;
    let maxX = vRuns[i].x;
    let expanded = true;

    while (expanded) {
      expanded = false;
      for (let j = i + 1; j < vRuns.length; j++) {
        if (usedV[j]) continue;
        const r = vRuns[j];
        if (r.x > maxX + 2) break;
        if (r.x >= minX - 1 && r.x <= maxX + 2) {
          const overlap = Math.min(maxY, r.y2) - Math.max(minY, r.y1);
          const minSpan = Math.min(maxY - minY, r.y2 - r.y1);
          if (overlap >= minSpan * 0.6 && r.x - minX <= maxWallThicknessPx) {
            usedV[j] = 1;
            minY = Math.min(minY, r.y1);
            maxY = Math.max(maxY, r.y2);
            minX = Math.min(minX, r.x);
            maxX = Math.max(maxX, r.x);
            expanded = true;
          }
        }
      }
    }

    const spanLen = maxY - minY;
    if (spanLen < minRunLen) continue;
    const rawThick = maxX - minX + 1;
    if (rawThick > maxWallThicknessPx) continue;

    const quality = measureBandQuality(
      mask,
      w,
      h,
      'v',
      minY,
      maxY,
      minX,
      maxX,
      maxWallThicknessPx,
    );

    if (
      quality.medianThickness >= 1.5 &&
      quality.medianThickness <= maxWallThicknessPx &&
      quality.medianThickness / spanLen <= 0.3 &&
      quality.coverage >= preset.minCoverage &&
      quality.inkDensity >= preset.minInkDensity
    ) {
      bands.push({
        orientation: 'v',
        startMain: minY,
        endMain: maxY,
        crossCenter: quality.refinedCrossCenter,
        thickness: quality.medianThickness,
        inkDensity: quality.inkDensity,
        coverage: quality.coverage,
        isPairedDoubleLine: false,
      });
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
): GeneralSegment[] {
  const minDim = Math.min(w, h);
  const mergedBands: RawBand[] = [];
  const used = new Uint8Array(bands.length);

  // Шаг 1: Объединение двойных параллельных линий одной полой CAD-стены
  for (let i = 0; i < bands.length; i++) {
    if (used[i]) continue;
    const a = bands[i];
    let bestJ = -1;
    let bestCrossDist = maxParallelGapPx;

    for (let j = i + 1; j < bands.length; j++) {
      if (used[j]) continue;
      const b = bands[j];
      if (a.orientation !== b.orientation) continue;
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
        thickness: Math.max(a.thickness, b.thickness, Math.abs(a.crossCenter - b.crossCenter) + 1),
        inkDensity: (a.inkDensity + b.inkDensity) / 2,
        coverage: Math.max(a.coverage, b.coverage),
        isPairedDoubleLine: true,
      });
    } else {
      used[i] = 1;
      mergedBands.push({ ...a });
    }
  }

  // Шаг 2: Адаптивная фильтрация по доминирующей конструктивной толщине стен
  // Если на чертеже есть выраженные толстые или двойные стены, отсекаем тонкие размерные/мебельные линии.
  const structuralCandidates = mergedBands.filter(
    (b) => b.isPairedDoubleLine || b.thickness >= 3.5,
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

  // Шаг 5: Отсечение рамки чертежа по периметру листа (отступ до 4.5% от края при длине > 75% стороны)
  const marginX = Math.max(6, Math.round(w * 0.045));
  const marginY = Math.max(6, Math.round(h * 0.045));
  const withoutBorders = deduped.filter((b) => {
    const len = b.endMain - b.startMain;
    if (len < minRunLen) return false;
    if (b.orientation === 'h') {
      const nearTopOrBottom = b.crossCenter < marginY || b.crossCenter > h - marginY;
      if (nearTopOrBottom && len > w * 0.75) return false;
    } else {
      const nearLeftOrRight = b.crossCenter < marginX || b.crossCenter > w - marginX;
      if (nearLeftOrRight && len > h * 0.75) return false;
    }
    return true;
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
    if (len < minRunLen) continue;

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
      if (
        cCount <= 6 &&
        (isSmallByLength || isSmallByArea) &&
        !b.isPairedDoubleLine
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

  return kept.map((b) =>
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
}

/**
 * Основная функция распознавания прямолинейных стен по растровому изображению подложки.
 * Выполняет реальную обработку пикселей:
 * 1) подавление цветных аннотаций и адаптивная бинаризация (Оцу + перцентиль тёмного штриха),
 * 2) шумоподавление 3x3,
 * 3) извлечение ортогональных полос с проверкой сплошности (coverage) и плотности штриха (inkDensity),
 * 4) объединение двойных полых стен и адаптивная фильтрация тонких размерных/мебельных линий,
 * 5) отсечение рамки листа, замыкание углов и фильтрация изолированных артефактов по графу стыков,
 * 6) обратное масштабирование координат в исходную подложку.
 */
export function detectWallsFromImageData(
  input: WallDetectionInput,
  options: WallDetectionOptions = {},
): RecognitionProposal {
  const startedAt = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const { rgba, width, height, originalWidthPx, originalHeightPx } = input;
  const mode: RecognitionMode = options.mode ?? input.mode ?? 'balanced';
  const preset = MODE_PRESETS[mode];

  if (width < 16 || height < 16 || rgba.length < width * height * 4) {
    return {
      segments: [],
      processedWidth: width,
      processedHeight: height,
      rawSegmentCount: 0,
      filteredOutCount: 0,
      mode,
      durationMs: 0,
      message: 'Изображение подложки слишком мало для анализа. Используйте ручную обводку стен.',
    };
  }

  const gray = rgbaToGrayscale(rgba, width, height, preset.suppressColorAnnotations);
  const threshold = computeOtsuThreshold(gray, preset);
  const binary = binarizeDarkInk(gray, threshold);

  // Проверяем долю тёмных пикселей: если чертёж пустой или полностью чёрный, не выдаём шум
  let inkCount = 0;
  for (let i = 0; i < binary.length; i++) inkCount += binary[i];
  const inkRatio = inkCount / binary.length;

  if (inkRatio < 0.002) {
    const durationMs = Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt);
    return {
      segments: [],
      processedWidth: width,
      processedHeight: height,
      rawSegmentCount: 0,
      filteredOutCount: 0,
      mode,
      durationMs,
      message: 'На изображении не найдено контрастных линий стен. Попробуйте режим «Подробный» или нарисуйте стены вручную.',
    };
  }
  if (inkRatio > 0.65) {
    const durationMs = Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt);
    return {
      segments: [],
      processedWidth: width,
      processedHeight: height,
      rawSegmentCount: 0,
      filteredOutCount: 0,
      mode,
      durationMs,
      message: 'Изображение слишком тёмное или залито фоном. Автоматическое распознавание невозможно — используйте ручную обводку.',
    };
  }

  const cleanMask = denoiseBinaryMask(binary, width, height);

  const minDim = Math.min(width, height);
  const minRunLen = Math.max(24, Math.round(minDim * (options.minWallLengthRatio ?? preset.minRunRatio)));
  const maxWallThicknessPx = Math.max(12, Math.round(minDim * 0.045));

  const rawBands = extractOrthogonalBands(
    cleanMask,
    width,
    height,
    minRunLen,
    maxWallThicknessPx,
    preset,
  );
  const filtered = mergeAndFilterBands(
    rawBands,
    width,
    height,
    minRunLen,
    Math.max(10, Math.round(minDim * 0.022)),
    Math.max(7, Math.round(minDim * 0.014)),
    preset,
  );

  // Сортируем по длине и ограничиваем разумным числом сегментов
  filtered.sort((a, b) => {
    const la = Math.hypot(a.x2 - a.x1, a.y2 - a.y1);
    const lb = Math.hypot(b.x2 - b.x1, b.y2 - b.y1);
    return lb - la;
  });
  const limit = options.maxSegments ?? 80;
  const topSegments = filtered.slice(0, limit);

  // Точное обратное преобразование координат в пиксели исходной подложки
  const scaleX = originalWidthPx / width;
  const scaleY = originalHeightPx / height;
  const avgScale = (scaleX + scaleY) / 2;

  const segments: DetectedWallSegment[] = topSegments.map((s, idx) => ({
    id: `rec-wall-${idx + 1}`,
    start: {
      x: Math.round(s.x1 * scaleX * 10) / 10,
      y: Math.round(s.y1 * scaleY * 10) / 10,
    },
    end: {
      x: Math.round(s.x2 * scaleX * 10) / 10,
      y: Math.round(s.y2 * scaleY * 10) / 10,
    },
    estimatedThicknessPx: Math.max(2, Math.round(s.thickness * avgScale)),
  }));

  const durationMs = Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - startedAt);
  const filteredOutCount = Math.max(0, rawBands.length - segments.length);

  return {
    segments,
    processedWidth: width,
    processedHeight: height,
    rawSegmentCount: rawBands.length,
    filteredOutCount,
    mode,
    durationMs,
    message:
      segments.length === 0
        ? 'Подходящих прямолинейных стен не найдено. Попробуйте переключить режим фильтрации на «Подробный» или обведите план вручную.'
        : undefined,
  };
}
