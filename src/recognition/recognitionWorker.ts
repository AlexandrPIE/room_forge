import { detectWallsFromImageData, type WallDetectionInput } from './wallDetector';

self.onmessage = (event: MessageEvent<WallDetectionInput>) => {
  try {
    const result = detectWallsFromImageData(event.data);
    self.postMessage({ ok: true, result });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Ошибка при обработке изображения.';
    self.postMessage({ ok: false, error: message });
  }
};
