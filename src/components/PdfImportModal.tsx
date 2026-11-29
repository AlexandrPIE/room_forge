import React, { useEffect, useState } from 'react';
import { FileText, X } from 'lucide-react';
import type { LoadedPdfSession } from '../pdf/pdfImporter';

interface PdfImportModalProps {
  session: LoadedPdfSession;
  onConfirmPage: (pageNumber: number) => void;
  onCancel: () => void;
  isRasterizing: boolean;
}

export const PdfImportModal: React.FC<PdfImportModalProps> = ({
  session,
  onConfirmPage,
  onCancel,
  isRasterizing,
}) => {
  const [selectedPage, setSelectedPage] = useState(1);
  const [thumbnails, setThumbnails] = useState<Record<number, string>>({});
  const [previewError, setPreviewError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setSelectedPage(1);
    setThumbnails({});
    setPreviewError(null);

    const pagesToPreview = Math.min(session.numPages, 24);
    (async () => {
      for (let p = 1; p <= pagesToPreview; p++) {
        if (cancelled) return;
        try {
          const url = await session.renderThumbnail(p, 260);
          if (!cancelled) {
            setThumbnails((prev) => ({ ...prev, [p]: url }));
          }
        } catch {
          if (!cancelled && p === 1) {
            setPreviewError('Не удалось построить миниатюру страницы, но вы можете продолжить выбор.');
          }
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [session]);

  const pageNumbers = Array.from({ length: session.numPages }, (_, i) => i + 1);

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/45 flex items-center justify-center p-6"
      role="dialog"
      aria-modal="true"
      aria-labelledby="pdf-modal-title"
    >
      <div className="bg-white border border-[#E2E8F0] rounded-lg w-full max-w-3xl max-h-[85vh] flex flex-col overflow-hidden shadow-xl">
        <div className="px-6 py-4 border-b border-[#E2E8F0] flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <FileText className="w-5 h-5 text-[#2563EB] shrink-0" />
            <div className="min-w-0">
              <h2 id="pdf-modal-title" className="text-base font-semibold text-[#0F172A] truncate">
                Выбор страницы PDF — {session.fileName}
              </h2>
              <p className="text-xs text-[#64748B] tabular-nums">
                Страница {selectedPage} из {session.numPages} · В проект сохраняется только выбранная страница
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onCancel}
            disabled={isRasterizing}
            aria-label="Закрыть окно выбора страницы"
            className="p-1.5 rounded-md text-[#64748B] hover:text-[#0F172A] hover:bg-[#F1F5F9]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-6 overflow-y-auto rf-scroll flex-1 space-y-4">
          {previewError && (
            <div className="text-xs text-[#B45309] bg-[#FFFBEB] border border-[#FDE68A] rounded-md px-3 py-2">
              {previewError}
            </div>
          )}

          <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-4">
            {pageNumbers.map((pageNum) => {
              const isSelected = pageNum === selectedPage;
              const thumb = thumbnails[pageNum];
              return (
                <button
                  key={pageNum}
                  type="button"
                  onClick={() => setSelectedPage(pageNum)}
                  disabled={isRasterizing}
                  aria-pressed={isSelected}
                  className={`text-left rounded-md border p-2.5 transition-colors flex flex-col gap-2 ${
                    isSelected
                      ? 'border-[#2563EB] bg-[#EFF6FF] ring-2 ring-[#2563EB]/25'
                      : 'border-[#E2E8F0] bg-[#F8FAFC] hover:border-[#94A3B8]'
                  }`}
                >
                  <div className="aspect-[4/3] w-full bg-white border border-[#E2E8F0] rounded flex items-center justify-center overflow-hidden">
                    {thumb ? (
                      <img
                        src={thumb}
                        alt={`Страница ${pageNum}`}
                        className="w-full h-full object-contain"
                      />
                    ) : (
                      <span className="text-xs text-[#94A3B8] font-mono tabular-nums">
                        Стр. {pageNum}
                      </span>
                    )}
                  </div>
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-[#0F172A] tabular-nums">
                      Страница {pageNum}
                    </span>
                    {isSelected && (
                      <span className="text-[#2563EB] font-semibold">Выбрана</span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        <div className="px-6 py-4 border-t border-[#E2E8F0] bg-[#F8FAFC] flex items-center justify-between gap-4">
          <div className="text-xs text-[#475569] tabular-nums">
            Выбрана страница <strong className="text-[#0F172A]">{selectedPage}</strong> из {session.numPages}
          </div>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={onCancel}
              disabled={isRasterizing}
              className="px-4 py-2 text-sm font-medium rounded-md border border-[#CBD5E1] bg-white text-[#334155] hover:bg-[#F1F5F9] whitespace-nowrap"
            >
              Отмена
            </button>
            <button
              type="button"
              onClick={() => onConfirmPage(selectedPage)}
              disabled={isRasterizing}
              className="px-4 py-2 text-sm font-medium rounded-md bg-[#2563EB] text-white hover:bg-[#1D4ED8] disabled:opacity-60 whitespace-nowrap"
            >
              {isRasterizing ? 'Растеризация...' : `Использовать страницу ${selectedPage}`}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
