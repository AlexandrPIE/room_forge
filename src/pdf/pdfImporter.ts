import * as pdfjsLib from 'pdfjs-dist';
import workerSrc from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { MAX_PDF_FILE_SIZE_BYTES } from '../model/defaults';
import type { FloorBackground, PdfCalibrationContext, PdfTextItem } from '../model/types';

// Настройка локального воркера PDF.js без внешних CDN
pdfjsLib.GlobalWorkerOptions.workerSrc = workerSrc;

export interface LoadedPdfSession {
  fileName: string;
  numPages: number;
  renderThumbnail: (pageNumber: number, maxWidthPx?: number) => Promise<string>;
  rasterizePage: (pageNumber: number, maxDimensionPx?: number) => Promise<FloorBackground>;
  /**
   * Текстовый слой страницы в пикселях подложки — для автокалибровки масштаба.
   * Вызывать до `dispose()`, с размерами уже растеризованной подложки.
   */
  extractCalibrationContext: (pageNumber: number, widthPx: number, heightPx: number) => Promise<PdfCalibrationContext>;
  dispose: () => Promise<void>;
}

/**
 * Загружает локальный PDF в памяти браузера (без отправки на сервер),
 * проверяет тип, размер и валидность документа.
 */
export async function loadPdfFromBuffer(
  buffer: ArrayBuffer,
  fileName: string,
): Promise<LoadedPdfSession> {
  if (buffer.byteLength === 0) {
    throw new Error('Выбранный PDF-файл пуст. Проверьте файл и попробуйте снова.');
  }
  if (buffer.byteLength > MAX_PDF_FILE_SIZE_BYTES) {
    const limitMb = Math.round(MAX_PDF_FILE_SIZE_BYTES / (1024 * 1024));
    throw new Error(
      `Размер PDF-файла превышает лимит ${limitMb} МБ. Сожмите файл или выберите одну страницу чертежа.`,
    );
  }

  // Проверка сигнатуры %PDF-
  const headerBytes = new Uint8Array(buffer.slice(0, 16));
  const headerText = new TextDecoder('ascii').decode(headerBytes);
  if (!headerText.includes('%PDF-')) {
    throw new Error(
      'Файл не является корректным PDF-документом. Выберите файл с расширением .pdf.',
    );
  }

  let loadingTask: pdfjsLib.PDFDocumentLoadingTask;
  let pdfDoc: pdfjsLib.PDFDocumentProxy;
  try {
    loadingTask = pdfjsLib.getDocument({
      data: new Uint8Array(buffer),
      useSystemFonts: true,
    });
    pdfDoc = await loadingTask.promise;
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    const name = err instanceof Error ? err.name : '';
    if (name === 'PasswordException' || /password/i.test(msg)) {
      throw new Error(
        'PDF-документ защищён паролем. Снимите защиту с файла и загрузите его снова.',
      );
    }
    throw new Error(
      'Не удалось прочитать PDF-файл: документ повреждён или имеет неподдерживаемый формат.',
    );
  }

  if (pdfDoc.numPages < 1) {
    await loadingTask.destroy();
    throw new Error('В PDF-документе не найдено ни одной страницы.');
  }

  async function renderPageToCanvas(
    pageNumber: number,
    maxDimensionPx: number,
  ): Promise<{ dataUrl: string; widthPx: number; heightPx: number }> {
    const safePage = Math.max(1, Math.min(pdfDoc.numPages, pageNumber));
    const page = await pdfDoc.getPage(safePage);
    try {
      const baseViewport = page.getViewport({ scale: 1 });
      const longest = Math.max(baseViewport.width, baseViewport.height, 1);
      const scale = Math.min(2.5, maxDimensionPx / longest);
      const viewport = page.getViewport({ scale });

      const widthPx = Math.max(16, Math.round(viewport.width));
      const heightPx = Math.max(16, Math.round(viewport.height));

      const canvas = document.createElement('canvas');
      canvas.width = widthPx;
      canvas.height = heightPx;
      const ctx = canvas.getContext('2d');
      if (!ctx) {
        throw new Error('Не удалось создать 2D-контекст для растеризации страницы PDF.');
      }

      // Белый фон для сканов с прозрачностью
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, widthPx, heightPx);

      await page.render({
        canvasContext: ctx,
        canvas,
        viewport,
      }).promise;

      const dataUrl = canvas.toDataURL('image/png');
      canvas.width = 0;
      canvas.height = 0;
      return { dataUrl, widthPx, heightPx };
    } finally {
      page.cleanup();
    }
  }

  return {
    fileName,
    numPages: pdfDoc.numPages,
    async renderThumbnail(pageNumber: number, maxWidthPx = 280): Promise<string> {
      const { dataUrl } = await renderPageToCanvas(pageNumber, maxWidthPx);
      return dataUrl;
    },
    async rasterizePage(pageNumber: number, maxDimensionPx = 1800): Promise<FloorBackground> {
      const { dataUrl, widthPx, heightPx } = await renderPageToCanvas(pageNumber, maxDimensionPx);
      return {
        imageDataUrl: dataUrl,
        sourcePage: pageNumber,
        widthPx,
        heightPx,
      };
    },
    async extractCalibrationContext(
      pageNumber: number,
      widthPx: number,
      heightPx: number,
    ): Promise<PdfCalibrationContext> {
      const safePage = Math.max(1, Math.min(pdfDoc.numPages, pageNumber));
      const page = await pdfDoc.getPage(safePage);
      try {
        const baseViewport = page.getViewport({ scale: 1 });
        // Тот же масштаб, что при растеризации: координаты текста совпадают с пикселями подложки
        const pxPerPt = widthPx / Math.max(1, baseViewport.width);
        const viewport = page.getViewport({ scale: pxPerPt });
        const content = await page.getTextContent();
        const textItems: PdfTextItem[] = [];
        for (const raw of content.items) {
          if (!('str' in raw)) continue;
          const text = raw.str;
          if (!text || !text.trim()) continue;
          // Матрица текста в координатах подложки (Y вниз); начало — точка на базовой линии
          const m = pdfjsLib.Util.transform(viewport.transform, raw.transform) as number[];
          const fontHeight = Math.hypot(m[2], m[3]);
          if (!Number.isFinite(fontHeight) || fontHeight <= 0) continue;
          const angleRad = Math.atan2(m[1], m[0]);
          const ux = Math.cos(angleRad);
          const uy = Math.sin(angleRad);
          const length = raw.width * pxPerPt;
          // «Вверх» от базовой линии в системе с осью Y вниз
          const upX = uy;
          const upY = -ux;
          const ox = m[4];
          const oy = m[5];
          const xs = [ox, ox + ux * length, ox + upX * fontHeight, ox + ux * length + upX * fontHeight];
          const ys = [oy, oy + uy * length, oy + upY * fontHeight, oy + uy * length + upY * fontHeight];
          const minX = Math.min(...xs);
          const minY = Math.min(...ys);
          textItems.push({
            text,
            x: minX,
            y: minY,
            width: Math.abs(ux) >= Math.abs(uy) ? length : fontHeight,
            height: Math.abs(ux) >= Math.abs(uy) ? fontHeight : length,
            angleDeg: Math.round((angleRad * 180) / Math.PI),
          });
        }
        return {
          pageNumber: safePage,
          pageWidthPt: baseViewport.width,
          pageHeightPt: baseViewport.height,
          widthPx,
          heightPx,
          pxPerPt,
          textItems,
        };
      } finally {
        page.cleanup();
      }
    },
    async dispose(): Promise<void> {
      await pdfDoc.cleanup();
      await loadingTask.destroy();
    },
  };
}

export async function loadPdfFromFile(file: File): Promise<LoadedPdfSession> {
  if (
    file.type &&
    file.type !== 'application/pdf' &&
    !file.name.toLowerCase().endsWith('.pdf')
  ) {
    throw new Error('Поддерживаются только файлы формата PDF (.pdf).');
  }
  if (file.size > MAX_PDF_FILE_SIZE_BYTES) {
    const limitMb = Math.round(MAX_PDF_FILE_SIZE_BYTES / (1024 * 1024));
    throw new Error(
      `Файл «${file.name}» слишком велик (более ${limitMb} МБ). Выберите меньший PDF-файл.`,
    );
  }
  const buffer = await file.arrayBuffer();
  return loadPdfFromBuffer(buffer, file.name);
}
