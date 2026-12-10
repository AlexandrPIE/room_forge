import React from 'react';
import {
  DoorOpen,
  Eye,
  EyeOff,
  Hand,
  Lock,
  Magnet,
  MousePointer2,
  MoveHorizontal,
  Pencil,
  PenTool,
  Ruler,
  ScanLine,
  Scaling,
  ChevronDown,
  Square,
  X,
} from 'lucide-react';
import {
  CATALOG_CATEGORIES,
  FURNITURE_CATALOG,
  type CatalogCategory,
  type CatalogItemSpec,
} from '../model/catalog';
import type { FloorBackground, FurnitureKind, RecognitionMode, ToolMode } from '../model/types';

interface ToolbarSidebarProps {
  tool: ToolMode;
  activeCatalogKind: FurnitureKind;
  snapEnabled: boolean;
  background: FloorBackground | null;
  showBackground: boolean;
  backgroundOpacity: number;
  isRecognizing: boolean;
  recognitionMode: RecognitionMode;
  recognitionLocked: boolean;
  onSelectTool: (tool: ToolMode) => void;
  onSelectCatalogKind: (kind: FurnitureKind) => void;
  onToggleSnap: () => void;
  onToggleBackground: () => void;
  onChangeBackgroundOpacity: (opacity: number) => void;
  onChangeRecognitionMode: (mode: RecognitionMode) => void;
  onRunRecognition: () => void;
  onCancelRecognitionJob: () => void;
  /** Текстовый слой выбранной страницы PDF доступен (только сразу после импорта PDF в этом сеансе) */
  autoCalibrationAvailable: boolean;
  isAutoCalibrating: boolean;
  onRunAutoCalibration: () => void;
}

const TOOL_BUTTONS: Array<{
  mode: ToolMode;
  label: string;
  shortcut: string;
  icon: React.FC<{ className?: string }>;
}> = [
  { mode: 'select', label: 'Выбор', shortcut: 'V', icon: MousePointer2 },
  { mode: 'wall', label: 'Стена', shortcut: 'W', icon: PenTool },
  { mode: 'door', label: 'Дверь', shortcut: 'D', icon: DoorOpen },
  { mode: 'window', label: 'Окно', shortcut: 'N', icon: Square },
  { mode: 'wall-edit', label: 'Правка стен', shortcut: 'E', icon: Pencil },
  { mode: 'measure', label: 'Линейка', shortcut: 'M', icon: Ruler },
  {
    mode: 'calibrate',
    label: 'Калибровка',
    shortcut: 'C',
    icon: MoveHorizontal,
  },
  { mode: 'pan', label: 'Перемещение', shortcut: 'H', icon: Hand },
];

const RECOGNITION_MODES: Array<{
  mode: RecognitionMode;
  label: string;
  hint: string;
}> = [
  {
    mode: 'strict',
    label: 'Строгий',
    hint: 'Только толстые и несущие стены, минимум лишних линий',
  },
  {
    mode: 'balanced',
    label: 'Баланс',
    hint: 'Отсекает размерные линии, мебель, рамку и шкалы',
  },
  {
    mode: 'detailed',
    label: 'Подробно',
    hint: 'Включая тонкие перегородки и цветные чертежи',
  },
];

export const ToolbarSidebar: React.FC<ToolbarSidebarProps> = ({
  tool,
  activeCatalogKind,
  snapEnabled,
  background,
  showBackground,
  backgroundOpacity,
  isRecognizing,
  recognitionMode,
  recognitionLocked,
  onSelectTool,
  onSelectCatalogKind,
  onToggleSnap,
  onToggleBackground,
  onChangeBackgroundOpacity,
  onChangeRecognitionMode,
  onRunRecognition,
  onCancelRecognitionJob,
  autoCalibrationAvailable,
  isAutoCalibrating,
  onRunAutoCalibration,
}) => {
  const [collapsedCatalog, setCollapsedCatalog] =
    React.useState<CatalogCollapseState>(readCatalogCollapseState);
  const toggleCatalogSection = (category: CatalogCategory) => {
    setCollapsedCatalog((prev) => {
      const next = { ...prev, [category]: !prev[category] };
      try {
        window.localStorage.setItem(CATALOG_COLLAPSE_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // Хранилище недоступно (приватный режим) — состояние живёт до перезагрузки
      }
      return next;
    });
  };

  return (
    <aside
      aria-label="Инструменты и каталог объектов"
      className="w-full bg-white border-r border-[#D1DCE5] flex flex-col h-full overflow-hidden"
    >
      <div className="flex-1 overflow-y-auto rf-scroll p-3.5 space-y-5">
        {/* Блок инструментов 2D-редактора */}
        <section className="space-y-2">
          <div className="flex items-center justify-between px-1">
            <h2 className="text-xs font-semibold text-[#465B70]">Инструменты</h2>
            {recognitionLocked && (
              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#B45309]">
                <Lock className="w-3 h-3" />
                Проверка стен
              </span>
            )}
          </div>

          {recognitionLocked && (
            <p className="px-2.5 py-2 rounded-[5px] bg-[#FFFBEB] border border-[#F5D08A] text-[11px] text-[#78350F] leading-snug">
              Доступны «Перемещение» и «Правка стен». Подтвердите распознавание в правой панели,
              чтобы разблокировать остальные инструменты.
            </p>
          )}

          <div className="grid grid-cols-1 gap-1">
            {TOOL_BUTTONS.map(({ mode, label, shortcut, icon: Icon }) => {
              const active = tool === mode;
              const unlockedInRecognition = mode === 'wall-edit' || mode === 'pan';
              const disabled = recognitionLocked && !unlockedInRecognition;
              return (
                <button
                  key={mode}
                  type="button"
                  disabled={disabled}
                  title={
                    disabled
                      ? 'Подтвердите или отмените предварительное распознавание в правой панели'
                      : mode === 'wall-edit'
                        ? 'Клик по стене открывает свойства и кнопку удаления, протяжка добавляет стену'
                        : undefined
                  }
                  onClick={() => onSelectTool(mode)}
                  aria-pressed={active}
                  className={`w-full px-2.5 py-2 rounded-[5px] text-[13px] flex items-center justify-between transition-colors ${
                    disabled
                      ? 'text-[#94A6B8] bg-[#F5F8FA] border border-transparent opacity-60 cursor-not-allowed'
                      : active
                        ? recognitionLocked
                          ? 'bg-[#FFF7ED] text-[#B45309] font-semibold border border-[#F3B778]'
                          : 'bg-[#E8F1FA] text-[#0E4D92] font-semibold border border-[#A8C6E4]'
                        : 'text-[#283B4E] hover:bg-[#EEF2F5] border border-transparent'
                  }`}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate">{label}</span>
                  </span>
                  <span className="text-[11px] font-mono text-[#647B90] shrink-0">
                    {disabled ? <Lock className="w-3 h-3 text-[#94A6B8]" /> : shortcut}
                  </span>
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={onToggleSnap}
            aria-pressed={snapEnabled}
            className={`w-full mt-1 px-2.5 py-1.5 rounded-[5px] text-xs flex items-center justify-between border transition-colors ${
              snapEnabled
                ? 'bg-[#EEF2F5] border-[#C4D3DF] text-[#102033] font-semibold'
                : 'bg-white border-[#D1DCE5] text-[#5A6F84]'
            }`}
          >
            <span className="flex items-center gap-2">
              <Magnet className="w-3.5 h-3.5" />
              Привязка к точкам
            </span>
            <span className="text-[11px] font-semibold text-[#0E7490]">
              {snapEnabled ? 'Вкл' : 'Выкл'}
            </span>
          </button>
        </section>

        {/* Блок PDF-подложки и распознавания */}
        {background && (
          <section className="pt-4 border-t border-[#D1DCE5] space-y-3">
            <div className="flex items-center justify-between px-1">
              <h2 className="text-xs font-semibold text-[#465B70]">Подложка PDF</h2>
              <span className="text-[11px] font-mono tabular-nums text-[#5A6F84]">
                Стр. {background.sourcePage}
              </span>
            </div>

            <div className="space-y-2.5 px-1">
              <button
                type="button"
                onClick={onToggleBackground}
                aria-pressed={showBackground}
                className="w-full px-2.5 py-1.5 text-xs rounded-[5px] border border-[#D1DCE5] hover:bg-[#EEF2F5] text-[#283B4E] flex items-center justify-between"
              >
                <span className="flex items-center gap-1.5">
                  {showBackground ? (
                    <Eye className="w-3.5 h-3.5" />
                  ) : (
                    <EyeOff className="w-3.5 h-3.5" />
                  )}
                  Видимость чертежа
                </span>
                <span className="text-[11px] font-medium text-[#465B70]">
                  {showBackground ? 'Показан' : 'Скрыт'}
                </span>
              </button>

              <div className="space-y-1">
                <div className="flex items-center justify-between text-xs text-[#465B70]">
                  <label htmlFor="bg-opacity-slider">Прозрачность</label>
                  <span className="font-mono tabular-nums text-[11px] text-[#102033]">
                    {Math.round(backgroundOpacity * 100)}%
                  </span>
                </div>
                <input
                  id="bg-opacity-slider"
                  type="range"
                  min={0.1}
                  max={1}
                  step={0.05}
                  value={backgroundOpacity}
                  onChange={(e) => onChangeBackgroundOpacity(Number(e.target.value))}
                  className="w-full accent-[#0E4D92]"
                />
              </div>

              {/* Автокалибровка масштаба по надписям и размерам из текстового слоя PDF */}
              <div className="space-y-1">
                <button
                  type="button"
                  data-testid="auto-calibration-button"
                  onClick={onRunAutoCalibration}
                  disabled={
                    !autoCalibrationAvailable ||
                    isAutoCalibrating ||
                    isRecognizing ||
                    recognitionLocked
                  }
                  title={
                    autoCalibrationAvailable
                      ? 'Найти масштаб по надписи «М 1:100», размерным подписям и масштабной линейке'
                      : 'Текстовый слой доступен только сразу после импорта PDF в этом сеансе'
                  }
                  className="w-full px-2.5 py-1.5 text-xs rounded-[5px] border border-[#D1DCE5] hover:bg-[#EEF2F5] text-[#283B4E] font-semibold flex items-center justify-center gap-1.5 disabled:opacity-50 disabled:cursor-not-allowed disabled:hover:bg-transparent"
                >
                  <Scaling className="w-3.5 h-3.5" />
                  {isAutoCalibrating ? 'Поиск масштаба...' : 'Автокалибровка'}
                </button>
                {!autoCalibrationAvailable && (
                  <p className="text-[11px] text-[#5A6F84] leading-snug">
                    Для автокалибровки загрузите PDF заново: текст страницы не сохраняется в файле
                    проекта.
                  </p>
                )}
              </div>

              {/* Режим фильтрации при распознавании стен */}
              <div className="space-y-1">
                <div className="text-[11px] font-medium text-[#465B70]">Фильтр распознавания</div>
                <div
                  role="group"
                  aria-label="Режим фильтрации стен"
                  className="grid grid-cols-3 gap-1 p-0.5 bg-[#EEF2F5] border border-[#D1DCE5] rounded-[5px]"
                >
                  {RECOGNITION_MODES.map(({ mode, label, hint }) => {
                    const active = recognitionMode === mode;
                    return (
                      <button
                        key={mode}
                        type="button"
                        title={hint}
                        aria-pressed={active}
                        onClick={() => onChangeRecognitionMode(mode)}
                        className={`py-1 px-1 text-[11px] font-semibold rounded-[4px] transition-colors ${
                          active ? 'bg-white text-[#102033]' : 'text-[#5A6F84] hover:text-[#102033]'
                        }`}
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {!isRecognizing ? (
                <button
                  type="button"
                  onClick={onRunRecognition}
                  className="w-full px-3 py-2 rounded-[5px] text-xs font-semibold bg-[#102033] text-white hover:bg-[#1B334E] flex items-center justify-center gap-1.5 transition-colors"
                >
                  <ScanLine className="w-3.5 h-3.5" />
                  Распознать стены
                </button>
              ) : (
                <div className="flex items-center gap-1.5">
                  <div className="flex-1 px-2.5 py-2 rounded-[5px] text-xs bg-[#E8F1FA] border border-[#A8C6E4] text-[#0E4D92] font-semibold text-center">
                    Анализ чертежа...
                  </div>
                  <button
                    type="button"
                    onClick={onCancelRecognitionJob}
                    aria-label="Отменить распознавание"
                    className="p-2 rounded-[5px] border border-[#C4D3DF] text-[#465B70] hover:text-[#C81E1E]"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
              <p className="text-[11px] text-[#5A6F84] leading-snug">
                После анализа включится «Правка стен»: клик по стене открывает свойства и кнопку
                удаления, концы отрезков можно двигать, а протяжка добавляет пропущенные стены.
              </p>
            </div>
          </section>
        )}

        {/* Каталог: сворачиваемые разделы «Торговое оборудование» и «Мебель» */}
        {CATALOG_CATEGORIES.map((category) => (
          <CatalogSection
            key={category}
            title={category}
            items={FURNITURE_CATALOG.filter((item) => item.category === category)}
            collapsed={collapsedCatalog[category] === true}
            onToggle={() => toggleCatalogSection(category)}
            tool={tool}
            activeCatalogKind={activeCatalogKind}
            recognitionLocked={recognitionLocked}
            onSelectCatalogKind={onSelectCatalogKind}
          />
        ))}
      </div>
    </aside>
  );
};

/** Свёрнутые разделы каталога по названию категории */
type CatalogCollapseState = Partial<Record<CatalogCategory, boolean>>;

/** Свёрнутые разделы каталога запоминаются в браузере (только UI-настройка, не часть проекта) */
const CATALOG_COLLAPSE_STORAGE_KEY = 'roomforge.catalogCollapsed';

function readCatalogCollapseState(): CatalogCollapseState {
  try {
    const raw = window.localStorage.getItem(CATALOG_COLLAPSE_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    const rec = parsed as Record<string, unknown>;
    const state: CatalogCollapseState = {};
    for (const category of CATALOG_CATEGORIES) {
      if (rec[category] === true) state[category] = true;
    }
    // Ранний формат: { retail, home }
    if (rec.retail === true) state['Торговое оборудование'] = true;
    if (rec.home === true) state['Мебель'] = true;
    return state;
  } catch {
    return {};
  }
}

interface CatalogSectionProps {
  title: string;
  hint?: string;
  items: readonly CatalogItemSpec[];
  collapsed: boolean;
  onToggle: () => void;
  tool: ToolMode;
  activeCatalogKind: FurnitureKind | null;
  recognitionLocked: boolean;
  onSelectCatalogKind: (kind: FurnitureKind) => void;
}

const CatalogSection: React.FC<CatalogSectionProps> = ({
  title,
  hint,
  items,
  collapsed,
  onToggle,
  tool,
  activeCatalogKind,
  recognitionLocked,
  onSelectCatalogKind,
}) => {
  const listId = React.useId();
  // В свёрнутом разделе показываем выбранный для размещения предмет, чтобы он не «потерялся»
  const activeItem =
    !recognitionLocked && tool === 'object'
      ? items.find((item) => item.kind === activeCatalogKind)
      : undefined;

  return (
    <section className="pt-4 border-t border-[#D1DCE5] space-y-2">
      <h2>
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={!collapsed}
          aria-controls={listId}
          title={collapsed ? `Показать раздел «${title}»` : `Скрыть раздел «${title}»`}
          className="w-full flex items-center justify-between gap-2 px-1 py-0.5 rounded-[4px] text-left hover:bg-[#F5F8FA] transition-colors"
        >
          <span className="flex items-center gap-1.5 min-w-0">
            <ChevronDown
              size={14}
              aria-hidden="true"
              className={`shrink-0 text-[#5A6F84] transition-transform ${collapsed ? '-rotate-90' : ''}`}
            />
            <span className="text-xs font-semibold text-[#465B70] truncate">{title}</span>
            <span className="text-[11px] font-mono tabular-nums text-[#8195A8] shrink-0">
              {items.length}
            </span>
          </span>
          {hint && !collapsed && (
            <span className="text-[11px] font-normal text-[#5A6F84] whitespace-nowrap shrink-0">
              {hint}
            </span>
          )}
        </button>
      </h2>

      {collapsed ? (
        activeItem && (
          <p className="px-1 text-[11px] text-[#0E4D92] truncate">
            Размещается: <span className="font-medium">{activeItem.nameRu}</span>
          </p>
        )
      ) : (
        <div id={listId} className="space-y-1">
          {items.map((item) => {
            const active =
              !recognitionLocked && tool === 'object' && activeCatalogKind === item.kind;
            return (
              <button
                key={item.kind}
                type="button"
                disabled={recognitionLocked}
                title={
                  recognitionLocked
                    ? 'Сначала подтвердите или отмените распознавание стен'
                    : `${item.nameRu} — ${item.descriptionRu}`
                }
                onClick={() => onSelectCatalogKind(item.kind)}
                aria-pressed={active}
                className={`w-full px-2.5 py-2 rounded-[5px] text-left border transition-colors flex items-center justify-between gap-2 ${
                  recognitionLocked
                    ? 'bg-[#F5F8FA] border-[#D1DCE5] text-[#94A6B8] opacity-60 cursor-not-allowed'
                    : active
                      ? 'bg-[#E8F1FA] border-[#0E4D92] text-[#0E4D92]'
                      : 'bg-white border-[#D1DCE5] hover:border-[#8EA3B5] text-[#102033]'
                }`}
              >
                <span className="text-xs font-medium truncate">{item.nameRu}</span>
                <span className="text-[11px] font-mono tabular-nums text-[#5A6F84] shrink-0">
                  {Number(item.defaultWidthMeters.toFixed(2))}×
                  {Number(item.defaultDepthMeters.toFixed(2))} м
                </span>
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
};
