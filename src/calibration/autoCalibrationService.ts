import type {
  AutoCalibrationResult,
  CalibrationRaster,
  FloorBackground,
  FloorCalibration,
  PdfCalibrationContext,
} from '../model/types';
import { detectAutoCalibration } from './autoCalibration';

/**
 * Браузерная обвязка автокалибровки: декодирует подложку в RGBA в её собственном
 * разрешении (координаты текста PDF заданы в пикселях подложки) и вызывает чистый
 * `detectAutoCalibration`. Всё выполняется локально, без сети.
 */
async function decodeBackground(background: FloorBackground): Promise<CalibrationRaster | null> {
  try {
    const img = new Image();
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('decode'));
      img.src = background.imageDataUrl;
    });
    const width = background.widthPx;
    const height = background.heightPx;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) return null;
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);
    const data = ctx.getImageData(0, 0, width, height).data;
    canvas.width = 0;
    canvas.height = 0;
    return { rgba: data, width, height };
  } catch {
    // Без растра остаётся только надпись масштаба
    return null;
  }
}

export async function runAutoCalibration(
  background: FloorBackground,
  context: PdfCalibrationContext,
): Promise<AutoCalibrationResult> {
  const raster = await decodeBackground(background);
  return detectAutoCalibration(context, raster);
}

/** Калибровка проекта по результату автокалибровки (null, если масштаб не найден) */
export function calibrationFromResult(result: AutoCalibrationResult): FloorCalibration | null {
  const best = result.best;
  if (!best || !Number.isFinite(best.metersPerUnit) || best.metersPerUnit <= 0) return null;
  const calibration: FloorCalibration = { metersPerUnit: best.metersPerUnit };
  // Опорный отрезок сохраняем, только если он сам задаёт итоговый масштаб: при усреднении
  // кластера (до ±3 %) отрезок одного источника не соответствовал бы сохранённому масштабу
  const refPoints = best.referencePoints;
  const refLength = refPoints
    ? Math.hypot(refPoints[1].x - refPoints[0].x, refPoints[1].y - refPoints[0].y)
    : 0;
  const consistent =
    refLength > 0 &&
    best.referenceDistanceMeters !== undefined &&
    Math.abs(best.referenceDistanceMeters / refLength / best.metersPerUnit - 1) < 0.001;
  if (refPoints && best.referenceDistanceMeters && consistent) {
    calibration.referencePoints = [{ ...refPoints[0] }, { ...refPoints[1] }];
    calibration.referenceDistanceMeters = best.referenceDistanceMeters;
  }
  return calibration;
}
