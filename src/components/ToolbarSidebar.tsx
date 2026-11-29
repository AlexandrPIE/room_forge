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
  Square,
  X,
} from 'lucide-react';
import { FURNITURE_CATALOG } from '../model/catalog';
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
  { mode: 'calibrate', label: 'Калибровка', shortcut: 'C', icon: MoveHorizontal },
  { mode: 'pan', label: 'Перемещение', shortcut: 'H', icon: Hand },
];

const RECOGNITION_MODES: Array<{ mode: RecognitionMode; label: string; hint: string }> = [
  { mode: 'strict', label: 'Строгий', hint: 'Только толстые и несущие стены, минимум лишних линий' },
  { mode: 'balanced', label: 'Баланс', hint: 'Отсекает размерные линии, мебель, рамку и шкалы' },
  { mode: 'detailed', label: 'Подробно', hint: 'Включая тонкие перегородки и цветные чертежи' },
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
}) => {
  const retailItems = FURNITURE_CATALOG.filter((c) => c.category === 'Торговое оборудование');
  const homeItems = FURNITURE_CATALOG.filter((c) => c.category === 'Мебель');

  return (
    <aside
      aria-label="Инструменты и каталог объектов"
      className="w-full bg-white border-r border-[#E2E8F0] flex flex-col h-full overflow-hidden"
    >
      <div className="flex-1 overflow-y-auto rf-scroll p-3.5 space-y-5">
        {/* Блок инструментов 2D-редактора */}
        <section className="space-y-2">
          <div className="flex items-center justify-between px-1">
            <h2 className="text-xs font-semibold text-[#475569]">Инструменты</h2>
            {recognitionLocked && (
              <span className="inline-flex items-center gap-1 text-[10px] font-medium text-[#C2410C]">
                <Lock className="w-3 h-3" />
                Режим проверки
              </span>
            )}
          </div>

          {recognitionLocked && (
            <p className="px-2 py-1.5 rounded bg-[#FFF7ED] border border-[#FED7AA] text-[11px] text-[#9A3412] leading-snug">
              Доступны «Перемещение» и «Правка стен» (добавление и удаление стен). Подтвердите
              распознавание в правой панели, чтобы разблокировать остальные инструменты.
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
                        ? 'Клик по стене — показать свойства (удаление — кнопкой в свойствах) · протяжка — добавить стену'
                        : undefined
                  }
                  onClick={() => onSelectTool(mode)}
                  aria-pressed={active}
                  className={`w-full px-2.5 py-2 rounded-md text-sm flex items-center justify-between transition-colors ${
                    disabled
                      ? 'text-[#94A3B8] bg-[#F8FAFC] border border-transparent opacity-55 cursor-not-allowed'
                      : active
                        ? recognitionLocked
                          ? 'bg-[#FFF7ED] text-[#C2410C] font-semibold border border-[#FDBA74]'
                          : 'bg-[#EFF6FF] text-[#1D4ED8] font-semibold border border-[#BFDBFE]'
                        : 'text-[#334155] hover:bg-[#F8FAFC] border border-transparent'
                  }`}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <Icon className="w-4 h-4 shrink-0" />
                    <span className="truncate">{label}</span>
                  </span>
                  <span className="text-[11px] font-mono text-[#64748B] shrink-0">
                    {disabled ? <Lock className="w-3 h-3 text-[#94A3B8]" /> : shortcut}
                  </span>
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={onToggleSnap}
            aria-pressed={snapEnabled}
            className={`w-full mt-1 px-2.5 py-1.5 rounded-md text-xs flex items-center justify-between border transition-colors ${
              snapEnabled
                ? 'bg-[#F8FAFC] border-[#CBD5E1] text-[#0F172A] font-medium'
                : 'bg-white border-[#E2E8F0] text-[#64748B]'
            }`}
          >
            <span className="flex items-center gap-2">
              <Magnet className="w-3.5 h-3.5" />
              Привязка к точкам
            </span>
            <span className="font-mono text-[11px]">{snapEnabled ? 'Вкл' : 'Выкл'}</span>
          </button>
        </section>

        {/* Блок PDF-подложки и распознавания */}
        {background && (
          <section className="pt-4 border-t border-[#E2E8F0] space-y-3">
            <div className="flex items-center justify-between px-1">
              <h2 className="text-xs font-semibold text-[#475569]">Подложка PDF</h2>
              <span className="text-[11px] font-mono tabular-nums text-[#64748B]">
                Стр. {background.sourcePage}
              </span>
            </div>

            <div className="space-y-2.5 px-1">
              <button
                type="button"
                onClick={onToggleBackground}
                aria-pressed={showBackground}
                className="w-full px-2.5 py-1.5 text-xs rounded-md border border-[#E2E8F0] hover:bg-[#F8FAFC] text-[#334155] flex items-center justify-between"
              >
                <span className="flex items-center gap-1.5">
                  {showBackground ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                  Видимость чертежа
                </span>
                <span className="font-mono text-[11px]">{showBackground ? 'Показан' : 'Скрыт'}</span>
              </button>

              <div className="space-y-1">
                <div className="flex items-center justify-between text-xs text-[#475569]">
                  <label htmlFor="bg-opacity-slider">Прозрачность</label>
                  <span className="font-mono tabular-nums text-[11px]">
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
                  className="w-full accent-[#2563EB]"
                />
              </div>

              {/* Режим фильтрации при распознавании стен */}
              <div className="space-y-1">
                <div className="text-[11px] font-medium text-[#475569]">Фильтр распознавания</div>
                <div
                  role="group"
                  aria-label="Режим фильтрации стен"
                  className="grid grid-cols-3 gap-1 p-0.5 bg-[#F1F5F9] border border-[#E2E8F0] rounded-md"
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
                        className={`py-1 px-1 text-[11px] font-medium rounded transition-colors ${
                          active
                            ? 'bg-white text-[#0F172A] shadow-xs'
                            : 'text-[#64748B] hover:text-[#0F172A]'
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
                  className="w-full px-3 py-2 rounded-md text-xs font-medium bg-[#0F172A] text-white hover:bg-[#1E293B] flex items-center justify-center gap-1.5 transition-colors"
                >
                  <ScanLine className="w-3.5 h-3.5" />
                  Распознать стены
                </button>
              ) : (
                <div className="flex items-center gap-1.5">
                  <div className="flex-1 px-2.5 py-2 rounded-md text-xs bg-[#EFF6FF] border border-[#BFDBFE] text-[#1D4ED8] font-medium text-center">
                    Анализ чертежа...
                  </div>
                  <button
                    type="button"
                    onClick={onCancelRecognitionJob}
                    aria-label="Отменить распознавание"
                    className="p-2 rounded-md border border-[#CBD5E1] text-[#475569] hover:text-[#DC2626]"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
              <p className="text-[11px] text-[#64748B] leading-snug">
                После анализа включится «Правка стен»: клик по стене показывает её свойства и
                кнопку удаления, точки концов можно двигать, а протяжка добавляет пропущенные стены.
              </p>
            </div>
          </section>
        )}

        {/* Каталог торгового оборудования */}
        <section className="pt-4 border-t border-[#E2E8F0] space-y-2">
          <div className="flex items-center justify-between gap-2 px-1">
            <h2 className="text-xs font-semibold text-[#475569] truncate">Торговое оборудование</h2>
            <span className="text-[10px] text-[#64748B] whitespace-nowrap shrink-0">2D / 3D</span>
          </div>
          <div className="space-y-1">
            {retailItems.map((item) => {
              const active = !recognitionLocked && tool === 'object' && activeCatalogKind === item.kind;
              return (
                <button
                  key={item.kind}
                  type="button"
                  disabled={recognitionLocked}
                  title={
                    recognitionLocked
                      ? 'Сначала подтвердите или отмените распознавание стен'
                      : undefined
                  }
                  onClick={() => onSelectCatalogKind(item.kind)}
                  aria-pressed={active}
                  className={`w-full px-2.5 py-2 rounded-md text-left border transition-colors flex items-center justify-between gap-2 ${
                    recognitionLocked
                      ? 'bg-[#F8FAFC] border-[#E2E8F0] text-[#94A3B8] opacity-55 cursor-not-allowed'
                      : active
                        ? 'bg-[#EFF6FF] border-[#2563EB] text-[#1D4ED8]'
                        : 'bg-white border-[#E2E8F0] hover:border-[#94A3B8] text-[#0F172A]'
                  }`}
                >
                  <span className="text-xs font-medium truncate">{item.nameRu}</span>
                  <span className="text-[11px] font-mono tabular-nums text-[#64748B] shrink-0">
                    {item.defaultWidthMeters.toFixed(1)}×{item.defaultDepthMeters.toFixed(1)} м
                  </span>
                </button>
              );
            })}
          </div>
        </section>

        {/* Каталог мебели */}
        <section className="pt-4 border-t border-[#E2E8F0] space-y-2">
          <h2 className="text-xs font-semibold text-[#475569] px-1">Мебель</h2>
          <div className="space-y-1">
            {homeItems.map((item) => {
              const active = !recognitionLocked && tool === 'object' && activeCatalogKind === item.kind;
              return (
                <button
                  key={item.kind}
                  type="button"
                  disabled={recognitionLocked}
                  title={
                    recognitionLocked
                      ? 'Сначала подтвердите или отмените распознавание стен'
                      : undefined
                  }
                  onClick={() => onSelectCatalogKind(item.kind)}
                  aria-pressed={active}
                  className={`w-full px-2.5 py-2 rounded-md text-left border transition-colors flex items-center justify-between gap-2 ${
                    recognitionLocked
                      ? 'bg-[#F8FAFC] border-[#E2E8F0] text-[#94A3B8] opacity-55 cursor-not-allowed'
                      : active
                        ? 'bg-[#EFF6FF] border-[#2563EB] text-[#1D4ED8]'
                        : 'bg-white border-[#E2E8F0] hover:border-[#94A3B8] text-[#0F172A]'
                  }`}
                >
                  <span className="text-xs font-medium truncate">{item.nameRu}</span>
                  <span className="text-[11px] font-mono tabular-nums text-[#64748B] shrink-0">
                    {item.defaultWidthMeters.toFixed(1)}×{item.defaultDepthMeters.toFixed(1)} м
                  </span>
                </button>
              );
            })}
          </div>
        </section>
      </div>
    </aside>
  );
};
