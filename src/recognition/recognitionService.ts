import type { FloorBackground, RecognitionMode, RecognitionProposal } from '../model/types';
import { detectWallsFromImageData, type WallDetectionInput } from './wallDetector';

/**
 * Рабочее разрешение анализа по длинной стороне. 1600 px сохраняет тонкие перегородки
 * и проёмы на листе, растеризованном до 1800 px, и даёт точность концов стен ~1 px подложки.
 */
export const MAX_PROCESSING_DIM_PX = 1600;
export const RECOGNITION_TIMEOUT_MS = 20000;

/**
 * Декодирует растровую подложку в уменьшенный ImageData для быстрого анализа.
 */
async function backgroundToWorkingImageData(
  background: FloorBackground,
  mode: RecognitionMode,
): Promise<WallDetectionInput> {
  const img = new Image();
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error('Не удалось загрузить изображение подложки для анализа.'));
    img.src = background.imageDataUrl;
  });

  const srcW = img.naturalWidth || background.widthPx;
  const srcH = img.naturalHeight || background.heightPx;
  const longest = Math.max(srcW, srcH, 1);
  const scale = longest > MAX_PROCESSING_DIM_PX ? MAX_PROCESSING_DIM_PX / longest : 1;

  const workW = Math.max(16, Math.round(srcW * scale));
  const workH = Math.max(16, Math.round(srcH * scale));

  const canvas = document.createElement('canvas');
  canvas.width = workW;
  canvas.height = workH;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    throw new Error('Не удалось получить 2D-контекст для подготовки изображения.');
  }

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, workW, workH);
  ctx.drawImage(img, 0, 0, workW, workH);
  const imageData = ctx.getImageData(0, 0, workW, workH);

  // Освобождаем временный буфер
  canvas.width = 0;
  canvas.height = 0;

  return {
    rgba: imageData.data,
    width: workW,
    height: workH,
    originalWidthPx: background.widthPx,
    originalHeightPx: background.heightPx,
    mode,
  };
}

/**
 * Запускает распознавание стен в Web Worker (с ограничением времени и откатом в основной поток при недоступности Worker).
 */
export async function runWallRecognition(
  background: FloorBackground,
  signal?: AbortSignal,
  mode: RecognitionMode = 'balanced',
): Promise<RecognitionProposal> {
  const input = await backgroundToWorkingImageData(background, mode);
  if (signal?.aborted) {
    throw new Error('Распознавание отменено пользователем.');
  }

  if (typeof Worker === 'undefined') {
    return detectWallsFromImageData(input);
  }

  return new Promise<RecognitionProposal>((resolve, reject) => {
    let worker: Worker;
    try {
      worker = new Worker(new URL('./recognitionWorker.ts', import.meta.url), {
        type: 'module',
      });
    } catch {
      // Fallback, если окружение запрещает module worker
      resolve(detectWallsFromImageData(input));
      return;
    }

    let settled = false;
    const cleanup = () => {
      clearTimeout(timer);
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
      worker.terminate();
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('Распознавание отменено пользователем.'));
    };

    if (signal) {
      signal.addEventListener('abort', onAbort);
    }

    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(
        new Error(
          'Распознавание заняло слишком много времени. Попробуйте уменьшить изображение или обведите стены вручную.',
        ),
      );
    }, RECOGNITION_TIMEOUT_MS);

    worker.onmessage = (event: MessageEvent<{ ok: boolean; result?: RecognitionProposal; error?: string }>) => {
      if (settled) return;
      settled = true;
      cleanup();
      if (event.data.ok && event.data.result) {
        resolve(event.data.result);
      } else {
        reject(new Error(event.data.error || 'Не удалось выполнить распознавание стен.'));
      }
    };

    worker.onerror = () => {
      if (settled) return;
      settled = true;
      cleanup();
      // Fallback в основном потоке при ошибке инициализации воркера
      try {
        resolve(detectWallsFromImageData(input));
      } catch (err) {
        reject(err);
      }
    };

    // В Worker передаётся копия пикселей: исходный буфер остаётся в основном потоке
    // и нужен для синхронного fallback, если Worker завершится ошибкой.
    const transferable = input.rgba.slice();
    worker.postMessage({ ...input, rgba: transferable }, [transferable.buffer]);
  });
}
