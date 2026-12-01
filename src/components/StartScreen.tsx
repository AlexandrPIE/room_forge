import React, { useState } from 'react';
import { FileUp, FolderOpen, Plus } from 'lucide-react';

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

type SpecimenMode = 'blueprint' | 'isometric';

/** Architectural brand mark: intersecting floorplan walls with an open doorway */
const RoomForgeMark: React.FC<{ className?: string }> = ({ className = 'w-7 h-7' }) => (
  <svg viewBox="0 0 28 28" fill="none" className={className} aria-hidden="true">
    <rect width="28" height="28" rx="4" fill="#102033" />
    <path
      d="M6.5 21.5V6.5H21.5V15.5M6.5 14H14.5V21.5H11"
      stroke="#FFFFFF"
      strokeWidth="2"
      strokeLinecap="square"
    />
    <path
      d="M15.5 21.5A5.5 5.5 0 0 1 21 16"
      stroke="#67C3E0"
      strokeWidth="1.6"
      strokeDasharray="2 2"
    />
  </svg>
);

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
  const [specimenMode, setSpecimenMode] = useState<SpecimenMode>('blueprint');

  return (
    <div className="min-h-screen w-full bg-[#EEF2F5] text-[#102033] flex flex-col">
      {/* Quiet top bar: brand on left, direct utility navigation on right (no duplicate primary CTA) */}
      <header className="w-full border-b border-[#D1DCE5] bg-[#FFFFFF]/90 px-6 md:px-10 h-15 flex items-center justify-between gap-6">
        <div className="flex items-center gap-2.5 whitespace-nowrap shrink-0">
          <RoomForgeMark className="w-7 h-7" />
          <span className="text-[17px] font-bold tracking-[-0.02em] text-[#102033]">
            RoomForge
          </span>
        </div>

        <nav
          aria-label="Быстрый переход"
          className="flex items-center gap-5 md:gap-7 text-[13px] font-medium text-[#465B70]"
        >
          <button
            type="button"
            onClick={onNewProject}
            className="hover:text-[#0E4D92] transition-colors whitespace-nowrap shrink-0"
          >
            Пустой план
          </button>
          <button
            type="button"
            onClick={onOpenProjectClick}
            className="hover:text-[#0E4D92] transition-colors whitespace-nowrap shrink-0"
          >
            Открыть файл
          </button>
          <button
            type="button"
            onClick={onLoadDemoProject}
            className="hidden sm:inline-block hover:text-[#0E4D92] transition-colors whitespace-nowrap shrink-0"
          >
            Демо-этаж ТЦ
          </button>
        </nav>
      </header>

      <main className="flex-1 w-full max-w-[1260px] mx-auto px-6 md:px-10 py-10 md:py-14 flex flex-col justify-center gap-8">
        {errorMessage && (
          <div
            role="alert"
            className="w-full bg-[#FEF2F2] border border-[#F5B8B8] rounded-[6px] px-4 py-3 flex items-start justify-between gap-4 text-sm text-[#991B1B]"
          >
            <div>
              <span className="font-semibold">Не удалось выполнить действие: </span>
              <span>{errorMessage}</span>
            </div>
            <button
              type="button"
              onClick={onDismissError}
              className="text-xs font-semibold underline whitespace-nowrap shrink-0"
            >
              Скрыть
            </button>
          </div>
        )}

        {busyMessage && (
          <div
            role="status"
            className="w-full bg-[#E8F1FA] border border-[#B5CEE8] rounded-[6px] px-4 py-3 text-sm text-[#0E4D92] font-medium"
          >
            {busyMessage}
          </div>
        )}

        {/* Asymmetric two-column drafting studio layout */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-center">
          {/* Left column: strictly left-aligned editorial hierarchy & clear primary action */}
          <div className="lg:col-span-5 flex flex-col items-start gap-7">
            <div className="space-y-4">
              <h1 className="text-[clamp(2.1rem,3.6vw,3rem)] font-bold tracking-[-0.03em] text-[#102033] leading-[1.08] [text-wrap:balance]">
                От скана PDF до 3D-модели этажа
              </h1>
              <p className="text-[15px] text-[#3F5368] leading-[1.6] max-w-[46ch]">
                Загрузите страницу чертежа, задайте масштаб по двум точкам, уточните стены вручную и
                расставьте оборудование. Файлы обрабатываются локально в браузере.
              </p>
            </div>

            {/* Primary CTA + clean secondary actions (distinct hierarchy, no uniform SaaS card grid) */}
            <div className="w-full space-y-3">
              <button
                type="button"
                onClick={onUploadPdfClick}
                className="w-full sm:w-auto px-6 py-3.5 rounded-[5px] bg-[#0E4D92] text-white hover:bg-[#0B3D75] active:bg-[#093260] transition-colors inline-flex items-center justify-center gap-2.5 text-[15px] font-semibold"
              >
                <FileUp className="w-[18px] h-[18px] shrink-0" />
                Загрузить PDF-чертёж
              </button>
              <p className="text-xs text-[#5A6F84]">
                Поддерживаются многостраничные PDF до 25 МБ с выбором нужного листа.
              </p>
            </div>

            <div className="w-full pt-5 border-t border-[#D1DCE5] flex flex-wrap items-center gap-3">
              <button
                type="button"
                onClick={onNewProject}
                className="px-4 py-2.5 rounded-[5px] bg-white border border-[#C4D3DF] text-[#102033] hover:border-[#0E4D92] hover:text-[#0E4D92] transition-colors inline-flex items-center gap-2 text-[13px] font-semibold whitespace-nowrap"
              >
                <Plus className="w-4 h-4 text-[#0E4D92]" />
                Создать пустой план
              </button>

              <button
                type="button"
                onClick={onOpenProjectClick}
                className="px-4 py-2.5 rounded-[5px] bg-white border border-[#C4D3DF] text-[#102033] hover:border-[#0E4D92] hover:text-[#0E4D92] transition-colors inline-flex items-center gap-2 text-[13px] font-semibold whitespace-nowrap"
              >
                <FolderOpen className="w-4 h-4 text-[#465B70]" />
                Открыть проект
              </button>
            </div>

            {/* Built-in demo samples for instant exploration */}
            <div className="w-full pt-4 border-t border-[#D1DCE5]/80 space-y-2">
              <div className="text-xs font-medium text-[#5A6F84]">
                Попробовать на готовых примерах
              </div>
              <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-[13px]">
                <button
                  type="button"
                  onClick={onLoadDemoProject}
                  className="font-semibold text-[#0E4D92] hover:text-[#0B3D75] underline underline-offset-4 decoration-[#0E4D92]/40 hover:decoration-[#0E4D92] whitespace-nowrap"
                >
                  Открыть демо-этаж ТЦ
                </button>
                <button
                  type="button"
                  onClick={onLoadDemoPdf}
                  className="font-semibold text-[#102033] hover:text-[#0E4D92] underline underline-offset-4 decoration-[#102033]/30 hover:decoration-[#0E4D92] whitespace-nowrap"
                >
                  Загрузить демо-PDF (2 стр.)
                </button>
              </div>
            </div>
          </div>

          {/* Right column: The single bold focal anchor — Prussian Cyanotype Blueprint <-> Isometric 3D plate */}
          <div className="lg:col-span-7">
            <div className="rounded-[6px] bg-[#0F253E] border border-[#1E3B5B] overflow-hidden">
              {/* Plate control strip */}
              <div className="px-5 py-3 border-b border-[#1E3B5B] flex flex-wrap items-center justify-between gap-3">
                <span className="text-xs font-medium text-[#B8D0E6]">
                  Торговая секция, лист 1
                </span>

                <div
                  role="tablist"
                  aria-label="Предпросмотр схемы RoomForge"
                  className="inline-flex items-center p-0.5 rounded-[4px] bg-[#0A1B2E] border border-[#1E3B5B]"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={specimenMode === 'blueprint'}
                    onClick={() => setSpecimenMode('blueprint')}
                    className={`px-3 py-1 text-xs font-medium rounded-[3px] transition-colors whitespace-nowrap ${
                      specimenMode === 'blueprint'
                        ? 'bg-[#0E4D92] text-white'
                        : 'text-[#8FAEC9] hover:text-white'
                    }`}
                  >
                    Чертёж 2D
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={specimenMode === 'isometric'}
                    onClick={() => setSpecimenMode('isometric')}
                    className={`px-3 py-1 text-xs font-medium rounded-[3px] transition-colors whitespace-nowrap ${
                      specimenMode === 'isometric'
                        ? 'bg-[#0E4D92] text-white'
                        : 'text-[#8FAEC9] hover:text-white'
                    }`}
                  >
                    Объём 3D
                  </button>
                </div>
              </div>

              {/* Interactive architectural drafting plate */}
              <div className="p-4 sm:p-6">
                {specimenMode === 'blueprint' ? (
                  <svg
                    viewBox="0 0 600 370"
                    className="w-full h-auto block"
                    role="img"
                    aria-label="Чертёж торгового этажа с размерами стен, окнами, дверями и оборудованием"
                  >
                    <defs>
                      <pattern id="rfBpMinor" width="20" height="20" patternUnits="userSpaceOnUse">
                        <path
                          d="M 20 0 L 0 0 0 20"
                          fill="none"
                          stroke="#1A395B"
                          strokeWidth="0.7"
                        />
                      </pattern>
                      <pattern id="rfBpMajor" width="100" height="100" patternUnits="userSpaceOnUse">
                        <rect width="100" height="100" fill="url(#rfBpMinor)" />
                        <path
                          d="M 100 0 L 0 0 0 100"
                          fill="none"
                          stroke="#264C76"
                          strokeWidth="1"
                        />
                      </pattern>
                    </defs>

                    <rect width="600" height="370" fill="#0F253E" />
                    <rect width="600" height="370" fill="url(#rfBpMajor)" />

                    {/* Outer dimension lines (architectural witness lines & ticks) */}
                    <g stroke="#5D8BB8" strokeWidth="1">
                      {/* Top total width 14.00 м */}
                      <line x1="74" y1="36" x2="526" y2="36" />
                      <line x1="74" y1="30" x2="74" y2="56" strokeDasharray="2 2" />
                      <line x1="526" y1="30" x2="526" y2="56" strokeDasharray="2 2" />
                      <line x1="69" y1="41" x2="79" y2="31" strokeWidth="1.4" />
                      <line x1="521" y1="41" x2="531" y2="31" strokeWidth="1.4" />

                      {/* Left total depth 9.00 м */}
                      <line x1="42" y1="62" x2="42" y2="316" />
                      <line x1="36" y1="62" x2="66" y2="62" strokeDasharray="2 2" />
                      <line x1="36" y1="316" x2="66" y2="316" strokeDasharray="2 2" />
                      <line x1="37" y1="67" x2="47" y2="57" strokeWidth="1.4" />
                      <line x1="37" y1="321" x2="47" y2="311" strokeWidth="1.4" />
                    </g>

                    <text
                      x="300"
                      y="27"
                      textAnchor="middle"
                      fontSize="12"
                      fontFamily="IBM Plex Mono, monospace"
                      fill="#CBE2F7"
                    >
                      14.00 м
                    </text>
                    <text
                      x="29"
                      y="189"
                      textAnchor="middle"
                      fontSize="12"
                      fontFamily="IBM Plex Mono, monospace"
                      fill="#CBE2F7"
                      transform="rotate(-90 29 189)"
                    >
                      9.00 м
                    </text>

                    {/* Subtle translucent zone fills */}
                    <rect x="74" y="62" width="276" height="172" fill="#17385C" fillOpacity="0.65" />
                    <rect x="350" y="62" width="176" height="172" fill="#13304F" fillOpacity="0.55" />
                    <rect x="74" y="234" width="452" height="82" fill="#112C49" fillOpacity="0.5" />

                    {/* Equipment & furniture footprints */}
                    <g strokeWidth="1.2">
                      {/* Retail shelving rows */}
                      <rect x="108" y="96" width="76" height="30" rx="2" fill="#1D4872" stroke="#7CC0E8" />
                      <line x1="108" y1="111" x2="184" y2="111" stroke="#7CC0E8" strokeOpacity="0.45" />
                      <rect x="108" y="148" width="76" height="30" rx="2" fill="#1D4872" stroke="#7CC0E8" />
                      <line x1="108" y1="163" x2="184" y2="163" stroke="#7CC0E8" strokeOpacity="0.45" />

                      {/* Cash counter */}
                      <rect x="234" y="100" width="84" height="34" rx="2" fill="#134B5D" stroke="#67C3E0" />
                      <circle cx="256" cy="117" r="4" fill="none" stroke="#67C3E0" />

                      {/* Showroom display + seating */}
                      <rect x="384" y="92" width="108" height="28" rx="2" fill="#1D4872" stroke="#7CC0E8" />
                      <rect x="404" y="146" width="68" height="34" rx="2" fill="#1A3F63" stroke="#8FB7DA" />
                    </g>

                    {/* Structural walls — single orchestrated draw animation */}
                    <g
                      stroke="#F4F8FC"
                      strokeWidth="6.5"
                      strokeLinecap="square"
                      className="rf-blueprint-stroke"
                    >
                      <line x1="74" y1="62" x2="526" y2="62" />
                      <line x1="526" y1="62" x2="526" y2="316" />
                      <line x1="526" y1="316" x2="74" y2="316" />
                      <line x1="74" y1="316" x2="74" y2="62" />
                    </g>
                    <g
                      stroke="#DCEBFA"
                      strokeWidth="4.5"
                      strokeLinecap="square"
                      className="rf-blueprint-stroke"
                    >
                      <line x1="350" y1="62" x2="350" y2="234" />
                      <line x1="74" y1="234" x2="526" y2="234" />
                    </g>

                    {/* Glazed storefront windows */}
                    <g>
                      <line x1="130" y1="62" x2="256" y2="62" stroke="#0F253E" strokeWidth="7" />
                      <line x1="130" y1="59.5" x2="256" y2="59.5" stroke="#67C3E0" strokeWidth="1.8" />
                      <line x1="130" y1="64.5" x2="256" y2="64.5" stroke="#67C3E0" strokeWidth="1.8" />

                      <line x1="392" y1="62" x2="486" y2="62" stroke="#0F253E" strokeWidth="7" />
                      <line x1="392" y1="59.5" x2="486" y2="59.5" stroke="#67C3E0" strokeWidth="1.8" />
                      <line x1="392" y1="64.5" x2="486" y2="64.5" stroke="#67C3E0" strokeWidth="1.8" />
                    </g>

                    {/* Door swings */}
                    <g>
                      <line x1="184" y1="234" x2="232" y2="234" stroke="#0F253E" strokeWidth="6" />
                      <line x1="184" y1="234" x2="184" y2="186" stroke="#67C3E0" strokeWidth="1.8" />
                      <path
                        d="M 184 186 A 48 48 0 0 1 232 234"
                        fill="none"
                        stroke="#67C3E0"
                        strokeWidth="1.4"
                        strokeDasharray="4 3"
                      />

                      <line x1="410" y1="234" x2="452" y2="234" stroke="#0F253E" strokeWidth="6" />
                      <line x1="410" y1="234" x2="410" y2="192" stroke="#67C3E0" strokeWidth="1.8" />
                      <path
                        d="M 410 192 A 42 42 0 0 1 452 234"
                        fill="none"
                        stroke="#67C3E0"
                        strokeWidth="1.4"
                        strokeDasharray="4 3"
                      />
                    </g>

                    {/* Calibration segment indicator */}
                    <g>
                      <circle cx="74" cy="316" r="4.5" fill="#F59E0B" stroke="#0F253E" strokeWidth="1.5" />
                      <circle cx="350" cy="316" r="4.5" fill="#F59E0B" stroke="#0F253E" strokeWidth="1.5" />
                      <line
                        x1="74"
                        y1="336"
                        x2="350"
                        y2="336"
                        stroke="#F59E0B"
                        strokeWidth="1.4"
                        strokeDasharray="5 3"
                      />
                      <text
                        x="212"
                        y="352"
                        textAnchor="middle"
                        fontSize="11"
                        fontFamily="IBM Plex Mono, monospace"
                        fill="#FCD34D"
                      >
                        Опорный отрезок 8.60 м
                      </text>
                    </g>

                    {/* Room labels and computed areas */}
                    <text x="274" y="182" textAnchor="middle" fontSize="11" fill="#A5C4E0">
                      Торговый зал
                    </text>
                    <text
                      x="274"
                      y="198"
                      textAnchor="middle"
                      fontSize="13"
                      fontWeight="600"
                      fontFamily="IBM Plex Mono, monospace"
                      fill="#FFFFFF"
                    >
                      52.7 м²
                    </text>

                    <text x="438" y="202" textAnchor="middle" fontSize="11" fill="#A5C4E0">
                      Шоурум
                    </text>
                    <text
                      x="438"
                      y="218"
                      textAnchor="middle"
                      fontSize="13"
                      fontWeight="600"
                      fontFamily="IBM Plex Mono, monospace"
                      fill="#FFFFFF"
                    >
                      34.1 м²
                    </text>

                    <text x="300" y="274" textAnchor="middle" fontSize="11" fill="#A5C4E0">
                      Галерея
                    </text>
                    <text
                      x="300"
                      y="290"
                      textAnchor="middle"
                      fontSize="12"
                      fontWeight="500"
                      fontFamily="IBM Plex Mono, monospace"
                      fill="#CBE2F7"
                    >
                      39.2 м²
                    </text>
                  </svg>
                ) : (
                  <svg
                    viewBox="0 0 600 370"
                    className="w-full h-auto block"
                    role="img"
                    aria-label="Изометрическая 3D-модель этажа со стенами, проёмами окон и дверей и оборудованием"
                  >
                    <defs>
                      <linearGradient id="rfIsoFloor" x1="0" y1="0" x2="1" y2="1">
                        <stop offset="0%" stopColor="#1D3D61" />
                        <stop offset="100%" stopColor="#142C47" />
                      </linearGradient>
                      <linearGradient id="rfWallLight" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#F5F7FA" />
                        <stop offset="100%" stopColor="#D7E2EC" />
                      </linearGradient>
                      <linearGradient id="rfWallShade" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="#CEDCE9" />
                        <stop offset="100%" stopColor="#A9C0D6" />
                      </linearGradient>
                    </defs>

                    <rect width="600" height="370" fill="#0F253E" />

                    {/* Isometric drafting mat grid */}
                    <g stroke="#1C3D61" strokeWidth="0.9">
                      <line x1="60" y1="220" x2="300" y2="82" />
                      <line x1="120" y1="255" x2="360" y2="117" />
                      <line x1="180" y1="290" x2="420" y2="152" />
                      <line x1="240" y1="325" x2="480" y2="187" />
                      <line x1="300" y1="360" x2="540" y2="222" />

                      <line x1="300" y1="82" x2="540" y2="220" />
                      <line x1="240" y1="117" x2="480" y2="255" />
                      <line x1="180" y1="152" x2="420" y2="290" />
                      <line x1="120" y1="187" x2="360" y2="325" />
                      <line x1="60" y1="222" x2="300" y2="360" />
                    </g>

                    {/* Floor slab */}
                    <polygon
                      points="300,118 492,229 300,340 108,229"
                      fill="url(#rfIsoFloor)"
                      stroke="#5D8BB8"
                      strokeWidth="1.5"
                    />

                    {/* Back-left exterior wall with glazed window cutout */}
                    <polygon
                      points="108,229 300,118 300,52 108,163"
                      fill="url(#rfWallLight)"
                      stroke="#102033"
                      strokeWidth="1.2"
                    />
                    {/* Real window opening */}
                    <polygon
                      points="162,175 248,125 248,93 162,143"
                      fill="#18436B"
                      stroke="#67C3E0"
                      strokeWidth="1.6"
                    />
                    <line x1="205" y1="150" x2="205" y2="118" stroke="#67C3E0" strokeWidth="1.2" />

                    {/* Back-right exterior wall with storefront window cutout */}
                    <polygon
                      points="300,118 492,229 492,163 300,52"
                      fill="url(#rfWallShade)"
                      stroke="#102033"
                      strokeWidth="1.2"
                    />
                    <polygon
                      points="348,123 442,177 442,145 348,91"
                      fill="#143758"
                      stroke="#67C3E0"
                      strokeWidth="1.6"
                    />

                    {/* Interior partition wall with real doorway cutout */}
                    <polygon
                      points="214,290 364,203 364,141 214,228"
                      fill="url(#rfWallLight)"
                      stroke="#102033"
                      strokeWidth="1.2"
                    />
                    {/* Doorway cutout in interior partition */}
                    <polygon
                      points="266,260 304,238 304,194 266,216"
                      fill="#153250"
                      stroke="#67C3E0"
                      strokeWidth="1.5"
                    />

                    {/* Top wall caps */}
                    <polygon points="108,163 300,52 308,57 116,168" fill="#FFFFFF" />
                    <polygon points="300,52 492,163 484,168 292,57" fill="#E8F0F7" />

                    {/* Retail shelving block 1 */}
                    <g>
                      <polygon points="178,218 222,193 242,205 198,230" fill="#67C3E0" stroke="#102033" strokeWidth="1" />
                      <polygon points="178,218 198,230 198,256 178,244" fill="#22688A" stroke="#102033" strokeWidth="1" />
                      <polygon points="198,230 242,205 242,231 198,256" fill="#174D6B" stroke="#102033" strokeWidth="1" />
                    </g>

                    {/* Cash counter block */}
                    <g>
                      <polygon points="348,242 400,212 422,225 370,255" fill="#F6C36B" stroke="#102033" strokeWidth="1" />
                      <polygon points="348,242 370,255 370,276 348,263" fill="#C98A2B" stroke="#102033" strokeWidth="1" />
                      <polygon points="370,255 422,225 422,246 370,276" fill="#9E6A1C" stroke="#102033" strokeWidth="1" />
                    </g>

                    {/* Low cutaway front perimeter walls */}
                    <polygon
                      points="108,229 300,340 300,322 108,211"
                      fill="#B9CDE0"
                      stroke="#102033"
                      strokeWidth="1.1"
                    />
                    <polygon
                      points="300,340 492,229 492,211 300,322"
                      fill="#DCE8F3"
                      stroke="#102033"
                      strokeWidth="1.1"
                    />

                    {/* Elevation marker */}
                    <g stroke="#67C3E0" strokeWidth="1">
                      <line x1="518" y1="163" x2="518" y2="229" />
                      <line x1="513" y1="163" x2="523" y2="163" />
                      <line x1="513" y1="229" x2="523" y2="229" />
                    </g>
                    <text
                      x="530"
                      y="200"
                      fontSize="11"
                      fontFamily="IBM Plex Mono, monospace"
                      fill="#CBE2F7"
                    >
                      3.00 м
                    </text>
                  </svg>
                )}
              </div>

              {/* Quiet caption strip inside the plate */}
              <div className="px-5 py-3 border-t border-[#1E3B5B] bg-[#0B1D31] flex flex-wrap items-center justify-between gap-3 text-xs text-[#9AB8D4]">
                <span>
                  {specimenMode === 'blueprint'
                    ? 'Единый план для распознавания стен, линейки и калибровки в метрах'
                    : 'Синхронизированный 3D-вид с вырезами проёмов и расстановкой объектов'}
                </span>
                <button
                  type="button"
                  onClick={onLoadDemoProject}
                  className="text-[#7CC0E8] hover:text-white font-semibold transition-colors whitespace-nowrap"
                >
                  Открыть этот этаж в редакторе
                </button>
              </div>
            </div>
          </div>
        </div>
      </main>

      <footer className="w-full border-t border-[#D1DCE5] bg-white px-6 md:px-10 py-3.5 text-xs text-[#5A6F84] flex flex-wrap items-center justify-between gap-4">
        <span>
          Инструмент предварительного планирования. Размеры и площади зависят от калибровки и не
          заменяют проектную документацию.
        </span>
        <span className="font-mono tabular-nums text-[#3F5368]">.roomforge.json (v1)</span>
      </footer>
    </div>
  );
};
