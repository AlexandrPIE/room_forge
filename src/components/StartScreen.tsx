import React from 'react';
import { FileUp, FolderOpen, Layers, Plus, Sparkles } from 'lucide-react';

interface StartScreenProps {
  onNewProject: () => void;
  onUploadPdfClick: () => void;
  onOpenProjectClick: () => void;
  onLoadDemoProject: () => void;
  onLoadDemoPdf: () => void;
  busyMessage: string | null;
  errorMessage: string | null;
  onDismissError: () => void;
}

export const StartScreen: React.FC<StartScreenProps> = ({
  onNewProject,
  onUploadPdfClick,
  onOpenProjectClick,
  onLoadDemoProject,
  onLoadDemoPdf,
  busyMessage,
  errorMessage,
  onDismissError,
}) => {
  return (
    <div className="min-h-screen w-full bg-[#F8F9FA] text-[#0F172A] flex flex-col">
      {/* Верхняя полоса (чистый 3-зонный контракт) */}
      <header className="w-full bg-white border-b border-[#E2E8F0] px-8 h-16 flex items-center justify-between gap-8">
        <div className="flex items-center gap-2.5 whitespace-nowrap shrink-0">
          <div className="w-8 h-8 rounded-md bg-[#0F172A] text-white flex items-center justify-center">
            <Layers className="w-4 h-4" />
          </div>
          <span className="text-lg font-bold tracking-tight text-[#0F172A]">RoomForge</span>
        </div>

        <nav className="hidden md:flex items-center gap-6 text-sm text-[#475569]">
          <button
            type="button"
            onClick={onNewProject}
            className="hover:text-[#0F172A] transition-colors whitespace-nowrap shrink-0"
          >
            Новый проект
          </button>
          <button
            type="button"
            onClick={onUploadPdfClick}
            className="hover:text-[#0F172A] transition-colors whitespace-nowrap shrink-0"
          >
            Загрузить PDF
          </button>
          <button
            type="button"
            onClick={onOpenProjectClick}
            className="hover:text-[#0F172A] transition-colors whitespace-nowrap shrink-0"
          >
            Открыть проект
          </button>
          <button
            type="button"
            onClick={onLoadDemoProject}
            className="hover:text-[#0F172A] transition-colors whitespace-nowrap shrink-0"
          >
            Демо-этаж ТЦ
          </button>
        </nav>

        <div className="shrink-0">
          <button
            type="button"
            onClick={onUploadPdfClick}
            className="px-4 py-2 text-sm font-medium rounded-md bg-[#2563EB] text-white hover:bg-[#1D4ED8] transition-colors whitespace-nowrap shrink-0"
          >
            Загрузить PDF
          </button>
        </div>
      </header>

      <main className="flex-1 w-full max-w-[1200px] mx-auto px-8 py-12 flex flex-col justify-center gap-10">
        {errorMessage && (
          <div
            role="alert"
            className="w-full bg-[#FEF2F2] border border-[#FECACA] rounded-lg px-4 py-3 flex items-start justify-between gap-4 text-sm text-[#991B1B]"
          >
            <div>
              <span className="font-semibold">Ошибка: </span>
              <span>{errorMessage}</span>
            </div>
            <button
              type="button"
              onClick={onDismissError}
              className="text-xs font-medium underline whitespace-nowrap shrink-0"
            >
              Скрыть
            </button>
          </div>
        )}

        {busyMessage && (
          <div className="w-full bg-[#EFF6FF] border border-[#BFDBFE] rounded-lg px-4 py-3 text-sm text-[#1E40AF]">
            {busyMessage}
          </div>
        )}

        {/* Основная двухколоночная композиция */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 items-stretch">
          <div className="lg:col-span-7 flex flex-col justify-between gap-8">
            <div className="space-y-4">
              <p className="text-sm text-[#475569]">
                2D/3D редактор планировок этажей и помещений · Локально в браузере
              </p>
              <h1 className="text-4xl font-bold tracking-tight text-[#0F172A] leading-[1.15] [text-wrap:balance]">
                Переведите сканированный PDF-план в редактируемую 3D-модель этажа
              </h1>
              <p className="text-base text-[#475569] leading-relaxed max-w-[60ch]">
                Загрузите страницу чертежа, откалибруйте масштаб по двум точкам, запустите
                предварительное распознавание стен, уточните геометрию вручную, расставьте
                торговое оборудование или мебель и сохраните проект в локальный файл.
              </p>
            </div>

            {/* Три обязательных основных действия */}
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <button
                type="button"
                onClick={onUploadPdfClick}
                className="group text-left p-5 bg-[#2563EB] text-white rounded-lg border border-[#1D4ED8] hover:bg-[#1D4ED8] transition-colors flex flex-col justify-between gap-4"
              >
                <FileUp className="w-5 h-5" />
                <div>
                  <div className="font-semibold text-base">Загрузить PDF</div>
                  <div className="text-xs text-blue-100 mt-1">
                    Чертёж до 25 МБ с выбором страницы
                  </div>
                </div>
              </button>

              <button
                type="button"
                onClick={onNewProject}
                className="group text-left p-5 bg-white text-[#0F172A] rounded-lg border border-[#E2E8F0] hover:border-[#2563EB] transition-colors flex flex-col justify-between gap-4"
              >
                <Plus className="w-5 h-5 text-[#2563EB]" />
                <div>
                  <div className="font-semibold text-base">Новый проект</div>
                  <div className="text-xs text-[#64748B] mt-1">
                    Пустой план в метрической сетке
                  </div>
                </div>
              </button>

              <button
                type="button"
                onClick={onOpenProjectClick}
                className="group text-left p-5 bg-white text-[#0F172A] rounded-lg border border-[#E2E8F0] hover:border-[#2563EB] transition-colors flex flex-col justify-between gap-4"
              >
                <FolderOpen className="w-5 h-5 text-[#475569]" />
                <div>
                  <div className="font-semibold text-base">Открыть проект</div>
                  <div className="text-xs text-[#64748B] mt-1">
                    Файл .roomforge.json с подложкой
                  </div>
                </div>
              </button>
            </div>

            {/* Быстрый старт на встроенных демонстрационных примерах */}
            <div className="pt-4 border-t border-[#E2E8F0] flex flex-wrap items-center gap-x-5 gap-y-2 text-sm">
              <span className="text-[#64748B]">Демонстрационные образцы:</span>
              <button
                type="button"
                onClick={onLoadDemoProject}
                className="inline-flex items-center gap-1.5 font-medium text-[#2563EB] hover:text-[#1D4ED8] underline underline-offset-4 whitespace-nowrap"
              >
                <Sparkles className="w-4 h-4" />
                Открыть демо-проект (этаж ТЦ)
              </button>
              <button
                type="button"
                onClick={onLoadDemoPdf}
                className="font-medium text-[#0F172A] hover:text-[#2563EB] underline underline-offset-4 whitespace-nowrap"
              >
                Загрузить демо-PDF (2 стр.)
              </button>
            </div>
          </div>

          {/* Архитектурная схема рабочего процесса */}
          <div className="lg:col-span-5 bg-white border border-[#E2E8F0] rounded-lg p-6 flex flex-col justify-between gap-6">
            <div>
              <h2 className="text-sm font-semibold text-[#0F172A] mb-3">
                Схема работы в одном пространстве
              </h2>
              <svg
                viewBox="0 0 420 260"
                className="w-full h-auto bg-[#F8FAFC] border border-[#E2E8F0] rounded-md"
                role="img"
                aria-label="Схема архитектурного плана RoomForge"
              >
                {/* Метрическая сетка */}
                <defs>
                  <pattern id="rfGrid" width="24" height="24" patternUnits="userSpaceOnUse">
                    <path
                      d="M 24 0 L 0 0 0 24"
                      fill="none"
                      stroke="#E2E8F0"
                      strokeWidth="0.8"
                    />
                  </pattern>
                </defs>
                <rect width="420" height="260" fill="url(#rfGrid)" />

                {/* Заливка помещений */}
                <rect x="48" y="36" width="192" height="128" fill="#EFF6FF" />
                <rect x="240" y="36" width="132" height="128" fill="#F1F5F9" />
                <rect x="48" y="164" width="324" height="58" fill="#F8FAFC" />

                {/* Внешние и внутренние стены */}
                <g stroke="#1E293B" strokeWidth="6" strokeLinecap="square">
                  <line x1="48" y1="36" x2="372" y2="36" />
                  <line x1="372" y1="36" x2="372" y2="222" />
                  <line x1="372" y1="222" x2="48" y2="222" />
                  <line x1="48" y1="222" x2="48" y2="36" />
                </g>
                <g stroke="#1E293B" strokeWidth="4" strokeLinecap="square">
                  <line x1="240" y1="36" x2="240" y2="164" />
                  <line x1="48" y1="164" x2="372" y2="164" />
                </g>

                {/* Витринные окна */}
                <line x1="96" y1="36" x2="176" y2="36" stroke="#FFFFFF" strokeWidth="5" />
                <line x1="96" y1="36" x2="176" y2="36" stroke="#2563EB" strokeWidth="2" />
                <line x1="274" y1="36" x2="342" y2="36" stroke="#FFFFFF" strokeWidth="5" />
                <line x1="274" y1="36" x2="342" y2="36" stroke="#2563EB" strokeWidth="2" />

                {/* Двери с дугой открывания */}
                <line x1="126" y1="164" x2="162" y2="164" stroke="#FFFFFF" strokeWidth="5" />
                <path
                  d="M 126 164 L 126 128 A 36 36 0 0 1 162 164"
                  fill="none"
                  stroke="#0F766E"
                  strokeWidth="1.5"
                  strokeDasharray="3 2"
                />
                <line x1="286" y1="164" x2="318" y2="164" stroke="#FFFFFF" strokeWidth="5" />
                <path
                  d="M 286 164 L 286 132 A 32 32 0 0 1 318 164"
                  fill="none"
                  stroke="#0F766E"
                  strokeWidth="1.5"
                  strokeDasharray="3 2"
                />

                {/* Оборудование на плане */}
                <rect x="74" y="64" width="52" height="24" rx="2" fill="#FEF3C7" stroke="#B45309" strokeWidth="1.2" />
                <rect x="74" y="102" width="52" height="24" rx="2" fill="#DCFCE7" stroke="#15803D" strokeWidth="1.2" />
                <rect x="268" y="56" width="76" height="22" rx="2" fill="#E0F2FE" stroke="#0369A1" strokeWidth="1.2" />
                <rect x="282" y="92" width="48" height="24" rx="2" fill="#E2E8F0" stroke="#475569" strokeWidth="1.2" />

                {/* Размерные линии и площади */}
                <text x="160" y="106" fontSize="11" fontFamily="JetBrains Mono, monospace" fill="#1D4ED8" fontWeight="600">
                  ≈ 52.7 м²
                </text>
                <text x="275" y="146" fontSize="11" fontFamily="JetBrains Mono, monospace" fill="#334155" fontWeight="600">
                  ≈ 34.1 м²
                </text>
                <text x="176" y="200" fontSize="11" fontFamily="JetBrains Mono, monospace" fill="#475569">
                  ≈ 39.2 м²
                </text>
                <text x="192" y="24" fontSize="10" fontFamily="JetBrains Mono, monospace" fill="#64748B">
                  14.00 м
                </text>
              </svg>
            </div>

            <ol className="space-y-2.5 text-sm text-[#334155]">
              <li className="flex gap-2.5">
                <span className="font-mono text-xs font-semibold text-[#2563EB] pt-0.5 tabular-nums">
                  01.
                </span>
                <span>Импорт PDF в браузере (файлы не отправляются на внешние серверы).</span>
              </li>
              <li className="flex gap-2.5">
                <span className="font-mono text-xs font-semibold text-[#2563EB] pt-0.5 tabular-nums">
                  02.
                </span>
                <span>Калибровка масштаба, экспериментальное распознавание и полная ручная правка стен.</span>
              </li>
              <li className="flex gap-2.5">
                <span className="font-mono text-xs font-semibold text-[#2563EB] pt-0.5 tabular-nums">
                  03.
                </span>
                <span>Синхронизированный 3D-просмотр с реальными проёмами и экспортом в PNG.</span>
              </li>
            </ol>
          </div>
        </div>
      </main>

      <footer className="w-full border-t border-[#E2E8F0] bg-white px-8 py-4 text-xs text-[#64748B] flex flex-wrap items-center justify-between gap-4">
        <span>
          RoomForge предназначен для предварительного визуального планирования. Размеры и площади
          зависят от калибровки и не заменяют строительную документацию.
        </span>
        <span className="font-mono tabular-nums">Формат проекта: .roomforge.json (v1)</span>
      </footer>
    </div>
  );
};
