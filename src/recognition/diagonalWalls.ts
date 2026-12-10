import { erodeMask } from './rasterTools';

/**
 * Поиск наклонных (не горизонтальных и не вертикальных) залитых стен преобразованием Хафа.
 *
 * 1) Из маски стираются уже найденные ортогональные стены.
 * 2) Эрозия убирает тонкие линии (дуги дверей, штриховку, размерные линии, текст),
 *    оставляя «ядро» толстых штрихов.
 * 3) По ядру строится аккумулятор Хафа (шаг 1°, без углов около 0° и 90°); пики
 *    последовательно превращаются в отрезки: проход вдоль линии, уточнение методом
 *    наименьших квадратов, измерение толщины по исходной маске.
 * 4) Концы отрезков достраиваются до осей ортогональных стен, к которым они примыкают.
 *
 * Вызывающий код может передать маску только пикселей цвета стен (цветные планы ТЦ) и проверку
 * кандидата `accept`; толщина тогда измеряется по полной маске `measureMask`.
 */

export interface AxisAlignedWall {
  orientation: 'h' | 'v';
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  thickness: number;
}

export interface DiagonalWall {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  thickness: number;
  /** Сколько концов примыкает к ортогональным или другим наклонным стенам (0..2) */
  attachedEnds: number;
  /** Индексы ортогональных стен (в `axisWalls`), к осям которых достроены концы; -1 — нет */
  attachedTo: [number, number];
}

export interface DiagonalSearchOptions {
  minLengthPx: number;
  minThicknessPx: number;
  maxThicknessPx: number;
  maxWalls: number;
  /** Предельное число пиков Хафа, которые проверяются (по умолчанию 40) */
  maxIterations?: number;
  /**
   * Дополнительная проверка кандидата (например, цвет штриха совпадает с цветом стен).
   * Отклонённый кандидат стирается из ядра и не занимает место в `maxWalls`.
   */
  accept?: (wall: { x1: number; y1: number; x2: number; y2: number; thickness: number }) => boolean;
  /** Маска для измерения толщины (по умолчанию — та же, что для поиска) */
  measureMask?: Uint8Array;
}

const ANGLE_STEPS = 180;
const EXCLUDE_NEAR_AXIS_DEG = 4;
/** Предельная доля листа, занятая «ядром» толстых наклонных штрихов */
const MAX_CORE_FRACTION = 0.06;

function eraseAxisWalls(mask: Uint8Array, w: number, h: number, walls: AxisAlignedWall[]): Uint8Array {
  const out = mask.slice();
  for (const wall of walls) {
    const half = wall.thickness / 2 + 2;
    const x0 = Math.max(0, Math.floor(Math.min(wall.x1, wall.x2) - (wall.orientation === 'h' ? half : half)));
    const x1 = Math.min(w - 1, Math.ceil(Math.max(wall.x1, wall.x2) + half));
    const y0 = Math.max(0, Math.floor(Math.min(wall.y1, wall.y2) - half));
    const y1 = Math.min(h - 1, Math.ceil(Math.max(wall.y1, wall.y2) + half));
    for (let y = y0; y <= y1; y++) {
      out.fill(0, y * w + x0, y * w + x1 + 1);
    }
  }
  return out;
}

function measureThickness(
  mask: Uint8Array,
  w: number,
  h: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  maxThickness: number,
): { thickness: number; coverage: number; centerShift: number } {
  const len = Math.hypot(x2 - x1, y2 - y1) || 1;
  const ux = (x2 - x1) / len;
  const uy = (y2 - y1) / len;
  const nx = -uy;
  const ny = ux;
  const stations = Math.max(8, Math.min(30, Math.floor(len / 6)));
  const runs: number[] = [];
  const shifts: number[] = [];
  let hits = 0;
  const limit = Math.ceil(maxThickness * 1.5);
  const ink = (x: number, y: number) => {
    const xi = Math.round(x);
    const yi = Math.round(y);
    return xi >= 0 && yi >= 0 && xi < w && yi < h && mask[yi * w + xi] === 1;
  };
  for (let s = 1; s < stations; s++) {
    const t = (len * s) / stations;
    const cx = x1 + ux * t;
    const cy = y1 + uy * t;
    if (!ink(cx, cy)) continue;
    let lo = 0;
    while (lo < limit && ink(cx - nx * (lo + 0.5), cy - ny * (lo + 0.5))) lo += 0.5;
    let hi = 0;
    while (hi < limit && ink(cx + nx * (hi + 0.5), cy + ny * (hi + 0.5))) hi += 0.5;
    if (lo >= limit || hi >= limit) continue;
    hits++;
    runs.push(lo + hi + 1);
    shifts.push((hi - lo) / 2);
  }
  if (runs.length === 0) return { thickness: 0, coverage: 0, centerShift: 0 };
  runs.sort((a, b) => a - b);
  shifts.sort((a, b) => a - b);
  return {
    thickness: runs[Math.floor(runs.length / 2)],
    coverage: hits / (stations - 1),
    centerShift: shifts[Math.floor(shifts.length / 2)],
  };
}

/** Пересечение двух прямых (p1 + t·d1, p2 + s·d2); null при параллельности. */
function intersectLines(
  ax: number,
  ay: number,
  adx: number,
  ady: number,
  bx: number,
  by: number,
  bdx: number,
  bdy: number,
): { x: number; y: number } | null {
  const det = adx * bdy - ady * bdx;
  if (Math.abs(det) < 1e-9) return null;
  const t = ((bx - ax) * bdy - (by - ay) * bdx) / det;
  return { x: ax + adx * t, y: ay + ady * t };
}

export function detectDiagonalWalls(
  mask: Uint8Array,
  w: number,
  h: number,
  axisWalls: AxisAlignedWall[],
  options: DiagonalSearchOptions,
): DiagonalWall[] {
  const residual = eraseAxisWalls(mask, w, h, axisWalls);
  const erosion = options.minThicknessPx >= 7 ? 2 : 1;
  const core = erodeMask(residual, w, h, erosion);

  const cos = new Float64Array(ANGLE_STEPS);
  const sin = new Float64Array(ANGLE_STEPS);
  const allowed = new Uint8Array(ANGLE_STEPS);
  for (let a = 0; a < ANGLE_STEPS; a++) {
    const rad = (a * Math.PI) / ANGLE_STEPS;
    cos[a] = Math.cos(rad);
    sin[a] = Math.sin(rad);
    const mod = a % 90;
    allowed[a] = mod >= EXCLUDE_NEAR_AXIS_DEG && mod <= 90 - EXCLUDE_NEAR_AXIS_DEG ? 1 : 0;
  }
  const diag = Math.ceil(Math.hypot(w, h));
  const rhoSize = diag * 2 + 1;

  const result: DiagonalWall[] = [];
  const suppressed = new Uint8Array(ANGLE_STEPS * rhoSize);

  // Аккумулятор строится один раз; при стирании найденной стены из ядра голоса её пикселей
  // вычитаются. Так стоимость не растёт с числом итераций (раньше аккумулятор пересчитывался
  // на каждой итерации — на штрихованных растрах это давало десятки секунд).
  const acc = new Uint32Array(ANGLE_STEPS * rhoSize);
  const vote = (x: number, y: number, delta: 1 | -1) => {
    for (let a = 0; a < ANGLE_STEPS; a++) {
      if (!allowed[a]) continue;
      const r = Math.round(x * cos[a] + y * sin[a]) + diag;
      acc[a * rhoSize + r] += delta;
    }
  };
  let corePixels = 0;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      if (core[row + x]) corePixels++;
    }
  }
  // Ядро, занимающее заметную долю листа, — это заливка, штриховка или шум, а не стены:
  // ограничиваем объём голосования, чтобы этап укладывался в таймаут Worker.
  if (corePixels > MAX_CORE_FRACTION * w * h) return [];
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      if (core[row + x]) vote(x, y, 1);
    }
  }

  const maxIterations = options.maxIterations ?? 40;
  for (let iteration = 0; iteration < maxIterations && result.length < options.maxWalls; iteration++) {
    if (corePixels < options.minLengthPx) break;

    let best = 0;
    let bestIdx = -1;
    for (let i = 0; i < acc.length; i++) {
      if (suppressed[i]) continue;
      if (acc[i] > best) {
        best = acc[i];
        bestIdx = i;
      }
    }
    if (bestIdx < 0 || best < options.minLengthPx * 0.6) break;

    const angleIdx = Math.floor(bestIdx / rhoSize);
    const rho = (bestIdx % rhoSize) - diag;
    const nx = cos[angleIdx];
    const ny = sin[angleIdx];
    const ux = -ny;
    const uy = nx;

    // Проход вдоль прямой: ищем самую длинную серию ядра (допуская малые разрывы)
    const coreAt = (x: number, y: number) => {
      const xi = Math.round(x);
      const yi = Math.round(y);
      return xi >= 0 && yi >= 0 && xi < w && yi < h && core[yi * w + xi] === 1;
    };
    const gapTolerance = Math.max(3, erosion * 2 + 2);
    let bestRunStart = 0;
    let bestRunEnd = -1;
    let runStart = Number.NaN;
    let lastHit = Number.NaN;
    for (let s = -diag; s <= diag; s++) {
      const px = rho * nx + s * ux;
      const py = rho * ny + s * uy;
      const hit = coreAt(px, py) || coreAt(px + nx, py + ny) || coreAt(px - nx, py - ny);
      if (hit) {
        if (Number.isNaN(runStart) || s - lastHit > gapTolerance) runStart = s;
        lastHit = s;
        if (lastHit - runStart > bestRunEnd - bestRunStart) {
          bestRunStart = runStart;
          bestRunEnd = lastHit;
        }
      }
    }

    const markSuppressed = () => {
      for (let da = -2; da <= 2; da++) {
        const a = (angleIdx + da + ANGLE_STEPS) % ANGLE_STEPS;
        for (let dr = -4; dr <= 4; dr++) {
          const r = rho + diag + dr;
          if (r >= 0 && r < rhoSize) suppressed[a * rhoSize + r] = 1;
        }
      }
    };

    if (bestRunEnd - bestRunStart < options.minLengthPx * 0.7) {
      markSuppressed();
      continue;
    }

    // Уточнение прямой методом наименьших квадратов по пикселям ядра рядом с найденной серией.
    // Несколько итераций: окно отбора следует за уточнённой прямой, снимая квантование угла Хафа.
    let mx = rho * nx + ((bestRunStart + bestRunEnd) / 2) * ux;
    let my = rho * ny + ((bestRunStart + bestRunEnd) / 2) * uy;
    let dirX = ux;
    let dirY = uy;
    let halfLen = (bestRunEnd - bestRunStart) / 2;
    let fitOk = true;
    for (let pass = 0; pass < 4; pass++) {
      let sx = 0;
      let sy = 0;
      let sxx = 0;
      let syy = 0;
      let sxy = 0;
      let count = 0;
      let minProj = Infinity;
      let maxProj = -Infinity;
      const window = pass === 0 ? 3 : 5;
      for (let t = -halfLen - 2; t <= halfLen + 2; t += 1) {
        for (let o = -window; o <= window; o++) {
          const px = Math.round(mx + t * dirX - o * dirY);
          const py = Math.round(my + t * dirY + o * dirX);
          if (px < 0 || py < 0 || px >= w || py >= h || !core[py * w + px]) continue;
          sx += px;
          sy += py;
          sxx += px * px;
          syy += py * py;
          sxy += px * py;
          count++;
          const proj = (px - mx) * dirX + (py - my) * dirY;
          if (proj < minProj) minProj = proj;
          if (proj > maxProj) maxProj = proj;
        }
      }
      if (count < 10) {
        fitOk = false;
        break;
      }
      const cx = sx / count;
      const cy = sy / count;
      const cxx = sxx / count - cx * cx;
      const cyy = syy / count - cy * cy;
      const cxy = sxy / count - cx * cy;
      const theta = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
      let ndx = Math.cos(theta);
      let ndy = Math.sin(theta);
      if (ndx * dirX + ndy * dirY < 0) {
        ndx = -ndx;
        ndy = -ndy;
      }
      // Середина серии на новой прямой
      const midProj = (minProj + maxProj) / 2;
      const midX = mx + dirX * midProj;
      const midY = my + dirY * midProj;
      const along = (midX - cx) * ndx + (midY - cy) * ndy;
      mx = cx + ndx * along;
      my = cy + ndy * along;
      dirX = ndx;
      dirY = ndy;
      halfLen = (maxProj - minProj) / 2;
    }
    // После уточнения прямая оказалась почти горизонтальной/вертикальной: это ортогональный
    // элемент, сознательно отброшенный фильтрами (штамп, рамка, мебель), а не наклонная стена
    const refinedDeg = ((Math.atan2(dirY, dirX) * 180) / Math.PI + 180) % 90;
    if (!fitOk || refinedDeg < EXCLUDE_NEAR_AXIS_DEG || refinedDeg > 90 - EXCLUDE_NEAR_AXIS_DEG) {
      markSuppressed();
      continue;
    }
    // Концы серии с удлинением на радиус эрозии
    const extend = erosion + 0.5;
    let x1 = mx - dirX * (halfLen + extend);
    let y1 = my - dirY * (halfLen + extend);
    let x2 = mx + dirX * (halfLen + extend);
    let y2 = my + dirY * (halfLen + extend);

    const measured = measureThickness(options.measureMask ?? mask, w, h, x1, y1, x2, y2, options.maxThicknessPx);
    if (
      measured.coverage < 0.7 ||
      measured.thickness < options.minThicknessPx ||
      measured.thickness > options.maxThicknessPx
    ) {
      markSuppressed();
      continue;
    }
    // Центрирование оси по фактическому штриху
    const perpX = -dirY;
    const perpY = dirX;
    x1 += perpX * measured.centerShift;
    y1 += perpY * measured.centerShift;
    x2 += perpX * measured.centerShift;
    y2 += perpY * measured.centerShift;

    const accepted = options.accept ? options.accept({ x1, y1, x2, y2, thickness: measured.thickness }) : true;

    // Стираем найденную линию из ядра, чтобы следующий пик Хафа был другой стеной
    const eraseHalf = measured.thickness / 2 + erosion + 2;
    const segLen = Math.hypot(x2 - x1, y2 - y1);
    for (let s = -eraseHalf; s <= segLen + eraseHalf; s += 0.5) {
      for (let o = -eraseHalf; o <= eraseHalf; o += 0.5) {
        const px = Math.round(x1 + dirX * s + perpX * o);
        const py = Math.round(y1 + dirY * s + perpY * o);
        if (px >= 0 && py >= 0 && px < w && py < h && core[py * w + px]) {
          core[py * w + px] = 0;
          corePixels--;
          vote(px, py, -1);
        }
      }
    }

    if (!accepted) {
      markSuppressed();
      continue;
    }

    // Достраиваем концы до осей ортогональных стен, к которым примыкает наклонная стена
    let attachedEnds = 0;
    const attachedTo: [number, number] = [-1, -1];
    const ends: Array<[number, number]> = [
      [x1, y1],
      [x2, y2],
    ];
    for (let e = 0; e < 2; e++) {
      const [ex, ey] = ends[e];
      let bestPoint: { x: number; y: number } | null = null;
      let bestDist = Infinity;
      let bestWall = -1;
      for (let wi = 0; wi < axisWalls.length; wi++) {
        const wall = axisWalls[wi];
        const wdx = wall.x2 - wall.x1;
        const wdy = wall.y2 - wall.y1;
        const point = intersectLines(x1, y1, dirX, dirY, wall.x1, wall.y1, wdx, wdy);
        if (!point) continue;
        const dist = Math.hypot(point.x - ex, point.y - ey);
        const reach = wall.thickness / 2 + measured.thickness + 6;
        if (dist > reach) continue;
        const tol = wall.thickness;
        const inside =
          wall.orientation === 'h'
            ? point.x >= Math.min(wall.x1, wall.x2) - tol && point.x <= Math.max(wall.x1, wall.x2) + tol
            : point.y >= Math.min(wall.y1, wall.y2) - tol && point.y <= Math.max(wall.y1, wall.y2) + tol;
        if (inside && dist < bestDist) {
          bestDist = dist;
          bestPoint = point;
          bestWall = wi;
        }
      }
      if (bestPoint) {
        ends[e] = [bestPoint.x, bestPoint.y];
        attachedTo[e] = bestWall;
        attachedEnds++;
      }
    }

    result.push({
      x1: ends[0][0],
      y1: ends[0][1],
      x2: ends[1][0],
      y2: ends[1][1],
      thickness: measured.thickness,
      attachedEnds,
      attachedTo,
    });
  }

  // Наклонные стены, сходящиеся друг с другом, замыкаем в общей точке пересечения осей
  for (let i = 0; i < result.length; i++) {
    for (let j = i + 1; j < result.length; j++) {
      const a = result[i];
      const b = result[j];
      const p = intersectLines(a.x1, a.y1, a.x2 - a.x1, a.y2 - a.y1, b.x1, b.y1, b.x2 - b.x1, b.y2 - b.y1);
      if (!p) continue;
      const reach = (a.thickness + b.thickness) / 2 + 6;
      const aKey = Math.hypot(a.x1 - p.x, a.y1 - p.y) <= reach ? 1 : Math.hypot(a.x2 - p.x, a.y2 - p.y) <= reach ? 2 : 0;
      const bKey = Math.hypot(b.x1 - p.x, b.y1 - p.y) <= reach ? 1 : Math.hypot(b.x2 - p.x, b.y2 - p.y) <= reach ? 2 : 0;
      if (!aKey || !bKey) continue;
      if (aKey === 1) [a.x1, a.y1] = [p.x, p.y];
      else [a.x2, a.y2] = [p.x, p.y];
      if (bKey === 1) [b.x1, b.y1] = [p.x, p.y];
      else [b.x2, b.y2] = [p.x, p.y];
      a.attachedEnds = Math.min(2, a.attachedEnds + 1);
      b.attachedEnds = Math.min(2, b.attachedEnds + 1);
    }
  }

  return result;
}
