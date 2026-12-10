/**
 * Растровые операции для распознавания стен: нормализация контраста, оценка и
 * компенсация перекоса скана, эрозия бинарной маски.
 *
 * Модуль чистый (без DOM), детерминированный и работает с одноканальными массивами
 * яркости (`Uint8Array`, 0 — чёрный, 255 — белый) или бинарными масками (1 — чернила).
 */

/**
 * Перцентиль яркости по гистограмме (`fraction` в диапазоне 0..1).
 */
export function grayPercentile(gray: Uint8Array, fraction: number): number {
  const hist = new Uint32Array(256);
  for (let i = 0; i < gray.length; i++) hist[gray[i]]++;
  const target = Math.max(0, Math.min(1, fraction)) * gray.length;
  let acc = 0;
  for (let t = 0; t < 256; t++) {
    acc += hist[t];
    if (acc >= target) return t;
  }
  return 255;
}

export interface ContrastNormalization {
  /** Нормализованная яркость (тот же массив, если растяжение не требовалось) */
  gray: Uint8Array;
  /** Уровень «чернил» (тёмный перцентиль) до нормализации */
  inkLevel: number;
  /** Уровень фона (медиана) до нормализации */
  paperLevel: number;
  /** Было ли выполнено растяжение контраста */
  stretched: boolean;
}

/**
 * Растягивает контраст выцветших и бледных чертежей (серые линии на белом, тёмный фон скана):
 * тёмный перцентиль переводится в 0, уровень бумаги — в 255. На контрастных чертежах
 * (тёмные линии уже близки к чёрному) изображение не меняется, чтобы не ухудшать результат.
 */
export function normalizeContrast(gray: Uint8Array): ContrastNormalization {
  const inkLevel = grayPercentile(gray, 0.008);
  const paperLevel = grayPercentile(gray, 0.5);
  const range = paperLevel - inkLevel;
  if (inkLevel <= 60 || range < 24) {
    return { gray, inkLevel, paperLevel, stretched: false };
  }
  const out = new Uint8Array(gray.length);
  const k = 255 / range;
  for (let i = 0; i < gray.length; i++) {
    const v = (gray[i] - inkLevel) * k;
    out[i] = v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v);
  }
  return { gray: out, inkLevel, paperLevel, stretched: true };
}

/**
 * Оценивает угол перекоса скана (в градусах) по профилям проекций тёмных пикселей:
 * при правильном угле горизонтальные и вертикальные стены дают максимально «острые»
 * пики в проекциях. Положительный угол — горизонтальные линии опускаются вправо (ось Y вниз).
 * Возвращает 0, если выраженного перекоса нет.
 */
export function estimateSkewDegrees(
  mask: Uint8Array,
  width: number,
  height: number,
  maxDegrees = 4,
): number {
  let inkCount = 0;
  for (let i = 0; i < mask.length; i++) inkCount += mask[i];
  if (inkCount < 200) return 0;

  const stride = Math.max(1, Math.ceil(inkCount / 90000));
  const xs: number[] = [];
  const ys: number[] = [];
  let seen = 0;
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0; x < width; x++) {
      if (!mask[row + x]) continue;
      if (seen++ % stride === 0) {
        xs.push(x - width / 2);
        ys.push(y - height / 2);
      }
    }
  }

  const half = Math.ceil(Math.hypot(width, height) / 2) + 2;
  const size = half * 2 + 1;
  const histA = new Uint32Array(size);
  const histB = new Uint32Array(size);

  const score = (deg: number): number => {
    const rad = (deg * Math.PI) / 180;
    const c = Math.cos(rad);
    const s = Math.sin(rad);
    histA.fill(0);
    histB.fill(0);
    for (let i = 0; i < xs.length; i++) {
      const x = xs[i];
      const y = ys[i];
      histA[Math.round(y * c - x * s) + half]++;
      histB[Math.round(x * c + y * s) + half]++;
    }
    let total = 0;
    for (let i = 0; i < size; i++) total += histA[i] * histA[i] + histB[i] * histB[i];
    return total;
  };

  let bestDeg = 0;
  let bestScore = score(0);
  const zeroScore = bestScore;
  for (let deg = -maxDegrees; deg <= maxDegrees + 1e-9; deg += 0.2) {
    const value = score(deg);
    if (value > bestScore) {
      bestScore = value;
      bestDeg = deg;
    }
  }
  const coarse = bestDeg;
  for (let deg = coarse - 0.2; deg <= coarse + 0.2 + 1e-9; deg += 0.04) {
    const value = score(deg);
    if (value > bestScore) {
      bestScore = value;
      bestDeg = deg;
    }
  }

  if (Math.abs(bestDeg) < 0.15 || bestScore < zeroScore * 1.04) return 0;
  return Math.round(bestDeg * 100) / 100;
}

/**
 * Поворачивает полутоновое изображение вокруг центра так, чтобы линии с наклоном
 * `skewDegrees` стали горизонтальными (билинейная интерполяция, поля заполняются белым).
 */
export function rotateGray(
  gray: Uint8Array,
  width: number,
  height: number,
  skewDegrees: number,
): Uint8Array {
  const rad = (skewDegrees * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const cx = width / 2;
  const cy = height / 2;
  const out = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) {
    const dy = y - cy;
    for (let x = 0; x < width; x++) {
      const dx = x - cx;
      // Исходная точка: p = R(skew) * (p' - c) + c
      const sx = dx * c - dy * s + cx;
      const sy = dx * s + dy * c + cy;
      const x0 = Math.floor(sx);
      const y0 = Math.floor(sy);
      if (x0 < 0 || y0 < 0 || x0 >= width - 1 || y0 >= height - 1) {
        out[y * width + x] = 255;
        continue;
      }
      const fx = sx - x0;
      const fy = sy - y0;
      const i = y0 * width + x0;
      const top = gray[i] * (1 - fx) + gray[i + 1] * fx;
      const bottom = gray[i + width] * (1 - fx) + gray[i + width + 1] * fx;
      out[y * width + x] = Math.round(top * (1 - fy) + bottom * fy);
    }
  }
  return out;
}

/**
 * Переводит точку из системы координат выровненного изображения обратно в исходную.
 */
export function unrotatePoint(
  x: number,
  y: number,
  width: number,
  height: number,
  skewDegrees: number,
): { x: number; y: number } {
  if (skewDegrees === 0) return { x, y };
  const rad = (skewDegrees * Math.PI) / 180;
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const dx = x - width / 2;
  const dy = y - height / 2;
  return { x: dx * c - dy * s + width / 2, y: dx * s + dy * c + height / 2 };
}

/**
 * Эрозия бинарной маски квадратным окном (2r+1)×(2r+1): убирает тонкие линии
 * (дуги дверей, штриховку, размерные линии), оставляя «ядро» толстых штрихов.
 */
export function erodeMask(mask: Uint8Array, width: number, height: number, radius: number): Uint8Array {
  if (radius <= 0) return mask.slice();
  const tmp = new Uint8Array(mask.length);
  const out = new Uint8Array(mask.length);
  // Горизонтальный проход: длина серии чернил слева/справа
  for (let y = 0; y < height; y++) {
    const row = y * width;
    let run = 0;
    for (let x = 0; x < width; x++) {
      run = mask[row + x] ? run + 1 : 0;
      // Пиксель x - radius получает 1, если серия покрывает [x - 2r, x]
      if (x - radius >= 0) tmp[row + x - radius] = run >= 2 * radius + 1 ? 1 : 0;
    }
  }
  for (let x = 0; x < width; x++) {
    let run = 0;
    for (let y = 0; y < height; y++) {
      run = tmp[y * width + x] ? run + 1 : 0;
      if (y - radius >= 0) out[(y - radius) * width + x] = run >= 2 * radius + 1 ? 1 : 0;
    }
  }
  return out;
}
