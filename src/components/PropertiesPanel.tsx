import React, { useEffect, useState } from 'react';
import { Check, Hand, Pencil, RotateCcw, RotateCw, Trash2, Undo2, X } from 'lucide-react';
import {
  degToRad,
  describeWallOrientation,
  formatArea,
  formatMeters,
  radToDeg,
  wallLengthMeters,
  wallLengthScene,
} from '../geometry/math';
import {
  computeOpeningWallOffsets,
  positionRatioFromLeftOffset,
  positionRatioFromRightOffset,
} from '../geometry/measurements';
import { FURNITURE_CATALOG, getCatalogItem } from '../model/catalog';
import { parseLiveNumberDraft } from '../utils/workspaceLayout';
import type {
  DetectedWallSegment,
  FloorData,
  FurnitureKind,
  Opening,
  RecognitionMode,
  RecognitionProposal,
  RoomPolygon,
  SelectionTarget,
  ToolMode,
  ValidationResult,
  Wall,
} from '../model/types';

interface PropertiesPanelProps {
  floor: FloorData;
  rooms: RoomPolygon[];
  roomWarnings: string[];
  selection: SelectionTarget;
  onUpdateWall: (wallId: string, patch: Partial<Omit<Wall, 'id'>>) => ValidationResult;
  onSetWallLength: (wallId: string, newLengthMeters: number) => ValidationResult;
  onRequestDeleteWall: (wallId: string) => void;
  onUpdateOpening: (
    openingId: string,
    patch: Partial<Omit<Opening, 'id' | 'wallId' | 'type'>>,
  ) => ValidationResult;
  onDeleteOpening: (openingId: string) => void;
  onUpdateObject: (
    objectId: string,
    patch: Partial<{
      kind: FurnitureKind;
      position: { x: number; y: number };
      rotationRadians: number;
      widthMeters: number;
      depthMeters: number;
      heightMeters: number;
    }>,
  ) => ValidationResult;
  onDeleteObject: (objectId: string) => void;
  onSelectEntity: (sel: SelectionTarget) => void;
  onStartCalibrate: () => void;
  tool: ToolMode;
  onSelectTool: (tool: ToolMode) => void;
  recognitionProposal: RecognitionProposal | null;
  erasedRecognitionIds: string[];
  manualRecognitionSegments: DetectedWallSegment[];
  selectedProposalSegment: (DetectedWallSegment & { isManual: boolean }) | null;
  canUndoRecognitionEdit: boolean;
  hasRecognitionEdits: boolean;
  recognitionMode: RecognitionMode;
  isRecognizing: boolean;
  onChangeRecognitionModeAndRerun: (mode: RecognitionMode) => void;
  onUndoRecognitionEdit: () => void;
  onResetRecognitionEdits: () => void;
  onDeleteSelectedProposal: () => void;
  onApplyRecognition: () => void;
  onCancelRecognition: () => void;
}

interface NumberFieldProps {
  id: string;
  label: string;
  unit?: string;
  value: number;
  step?: number;
  min?: number;
  disabled?: boolean;
  live?: boolean;
  onCommit: (nextValue: number) => void;
}

const NumberField: React.FC<NumberFieldProps> = ({
  id,
  label,
  unit,
  value,
  step = 0.05,
  min,
  disabled = false,
  live = false,
  onCommit,
}) => {
  const [draft, setDraft] = useState(() =>
    Number.isFinite(value) ? Number(value.toFixed(3)).toString() : '',
  );
  const isFocusedRef = React.useRef(false);

  useEffect(() => {
    if (isFocusedRef.current && live) {
      const parsedDraft = parseLiveNumberDraft(draft);
      if (parsedDraft !== null && Math.abs(parsedDraft - value) < 1e-4) {
        return;
      }
    }
    setDraft(Number.isFinite(value) ? Number(value.toFixed(3)).toString() : '');
  }, [value, live]);

  const submit = (raw = draft) => {
    const parsed = parseLiveNumberDraft(raw);
    if (parsed !== null) {
      onCommit(parsed);
    } else {
      setDraft(Number.isFinite(value) ? Number(value.toFixed(3)).toString() : '');
    }
  };

  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-xs font-medium text-[#475569]">
        {label}
      </label>
      <div className="relative flex items-center">
        <input
          id={id}
          type="number"
          step={step}
          min={min}
          disabled={disabled}
          value={draft}
          onFocus={() => {
            isFocusedRef.current = true;
          }}
          onChange={(e) => {
            const nextRaw = e.target.value;
            setDraft(nextRaw);
            if (live) {
              const parsed = parseLiveNumberDraft(nextRaw, min);
              if (parsed !== null) {
                onCommit(parsed);
              }
            }
          }}
          onBlur={() => {
            isFocusedRef.current = false;
            submit();
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              submit();
              (e.target as HTMLInputElement).blur();
            }
          }}
          className="w-full px-2.5 py-1.5 pr-9 text-sm font-mono tabular-nums bg-white border border-[#CBD5E1] rounded-md text-[#0F172A] focus:outline-none focus:border-[#2563EB] disabled:bg-[#F1F5F9] disabled:text-[#94A3B8]"
        />
        {unit && (
          <span className="absolute right-2.5 text-xs text-[#64748B] pointer-events-none select-none">
            {unit}
          </span>
        )}
      </div>
    </div>
  );
};

export const PropertiesPanel: React.FC<PropertiesPanelProps> = ({
  floor,
  rooms,
  roomWarnings,
  selection,
  onUpdateWall,
  onSetWallLength,
  onRequestDeleteWall,
  onUpdateOpening,
  onDeleteOpening,
  onUpdateObject,
  onDeleteObject,
  onSelectEntity,
  onStartCalibrate,
  tool,
  onSelectTool,
  recognitionProposal,
  erasedRecognitionIds,
  manualRecognitionSegments,
  selectedProposalSegment,
  canUndoRecognitionEdit,
  hasRecognitionEdits,
  recognitionMode,
  isRecognizing,
  onChangeRecognitionModeAndRerun,
  onUndoRecognitionEdit,
  onResetRecognitionEdits,
  onDeleteSelectedProposal,
  onApplyRecognition,
  onCancelRecognition,
}) => {
  const [fieldError, setFieldError] = useState<string | null>(null);

  useEffect(() => {
    setFieldError(null);
  }, [selection]);

  const handleValidation = (res: ValidationResult) => {
    if (!res.valid) {
      setFieldError(res.error ?? 'Недопустимое значение параметра.');
    } else {
      setFieldError(null);
    }
  };

  const selectedWall =
    selection?.type === 'wall' ? floor.walls.find((w) => w.id === selection.id) : undefined;
  const selectedOpening =
    selection?.type === 'opening'
      ? floor.openings.find((o) => o.id === selection.id)
      : undefined;
  const selectedObject =
    selection?.type === 'object' ? floor.objects.find((o) => o.id === selection.id) : undefined;

  const totalAreaMeters =
    floor.calibration && rooms.length > 0
      ? rooms.reduce((sum, r) => sum + (r.areaMetersSq ?? 0), 0)
      : null;

  const remainingAutoCount = recognitionProposal
    ? recognitionProposal.segments.filter((s) => !erasedRecognitionIds.includes(s.id)).length
    : 0;
  const totalRecognitionCount = remainingAutoCount + manualRecognitionSegments.length;

  return (
    <aside
      aria-label="Свойства выбранного объекта"
      className="w-full bg-white border-l border-[#E2E8F0] flex flex-col h-full overflow-hidden"
    >
      <div className="px-4 py-3 border-b border-[#E2E8F0]">
        <h2 className="text-sm font-semibold text-[#0F172A]">
          {recognitionProposal
            ? 'Предварительное распознавание'
            : selectedWall
              ? 'Свойства стены'
              : selectedOpening
                ? selectedOpening.type === 'door'
                  ? 'Свойства двери'
                  : 'Свойства окна'
                : selectedObject
                  ? 'Свойства объекта'
                  : 'Сводка этажа'}
        </h2>
      </div>

      <div className="flex-1 overflow-y-auto rf-scroll p-4 space-y-5">
        {/* --- ВСТРОЕННАЯ ПАНЕЛЬ ПОДТВЕРЖДЕНИЯ РАСПОЗНАВАНИЯ (НЕ ЗАГОРАЖИВАЕТ ЧЕРТЁЖ) --- */}
        {recognitionProposal && (
          <div
            data-testid="recognition-review-panel"
            className="space-y-4"
          >
            {/* Быстрый переключатель доступных инструментов проверки */}
            <div className="space-y-2">
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  aria-pressed={tool === 'pan'}
                  onClick={() => onSelectTool('pan')}
                  className={`px-2 py-2 rounded-md text-xs font-medium border flex items-center justify-center gap-1.5 transition-colors ${
                    tool === 'pan'
                      ? 'bg-[#FFF7ED] border-[#FDBA74] text-[#C2410C] font-semibold'
                      : 'bg-white border-[#E2E8F0] text-[#334155] hover:bg-[#F8FAFC]'
                  }`}
                >
                  <Hand className="w-3.5 h-3.5 shrink-0" />
                  <span>Перемещение</span>
                </button>
                <button
                  type="button"
                  aria-pressed={tool === 'wall-edit'}
                  onClick={() => onSelectTool('wall-edit')}
                  className={`px-2 py-2 rounded-md text-xs font-medium border flex items-center justify-center gap-1.5 transition-colors ${
                    tool === 'wall-edit'
                      ? 'bg-[#FFF7ED] border-[#FDBA74] text-[#C2410C] font-semibold'
                      : 'bg-white border-[#E2E8F0] text-[#334155] hover:bg-[#F8FAFC]'
                  }`}
                >
                  <Pencil className="w-3.5 h-3.5 shrink-0" />
                  <span>Правка стен</span>
                </button>
              </div>

              <div className="p-2.5 rounded-lg bg-[#FFF7ED] border border-[#FED7AA] text-[11px] text-[#7C2D12] leading-relaxed space-y-1">
                {tool === 'pan' ? (
                  <p>
                    Осмотрите чертёж (перетаскивание + тачпад). Переключитесь на{' '}
                    <strong>«Правка стен» (E)</strong>, чтобы просмотреть свойства стены, удалить
                    лишнюю или дорисовать пропущенную.
                  </p>
                ) : (
                  <>
                    <p>
                      <strong>Клик по стене</strong> — показать свойства (длину и т.д.). Удаление —
                      клавишей Delete или красной кнопкой «Удалить» ниже.
                    </p>
                    <p>
                      <strong>Точки на концах</strong> — перетаскивайте, чтобы сдвинуть начало или
                      конец стены.
                    </p>
                    <p>
                      <strong>Протяжка или 2 клика</strong> — добавить недостающую стену.
                    </p>
                  </>
                )}
              </div>

              {selectedProposalSegment && (() => {
                const segLenScene = wallLengthScene(selectedProposalSegment);
                const segLenM = wallLengthMeters(selectedProposalSegment, floor.calibration);
                const orient = describeWallOrientation(selectedProposalSegment);
                const thicknessLabel = floor.calibration
                  ? formatMeters(
                      selectedProposalSegment.estimatedThicknessPx *
                        floor.calibration.metersPerUnit,
                    )
                  : `${Math.round(selectedProposalSegment.estimatedThicknessPx)} px`;
                return (
                  <div
                    data-testid="selected-proposal-card"
                    className="p-3 rounded-lg bg-[#F8FAFC] border border-[#93C5FD] space-y-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <div className="text-xs font-semibold text-[#0F172A]">Свойства стены</div>
                      <span className="text-[10px] font-medium text-[#1D4ED8] bg-[#EFF6FF] border border-[#BFDBFE] rounded px-1.5 py-0.5">
                        {selectedProposalSegment.isManual ? 'Вручную' : 'Авто'}
                      </span>
                    </div>

                    <dl className="grid grid-cols-2 gap-x-3 gap-y-2 text-xs">
                      <div>
                        <dt className="text-[10px] text-[#64748B]">Длина</dt>
                        <dd
                          data-testid="proposal-wall-length"
                          className="font-mono font-semibold tabular-nums text-[#0F172A]"
                        >
                          {segLenM !== null ? formatMeters(segLenM) : `${Math.round(segLenScene)} px`}
                        </dd>
                      </div>
                      <div>
                        <dt className="text-[10px] text-[#64748B]">Толщина (оценка)</dt>
                        <dd className="font-mono font-medium tabular-nums text-[#0F172A]">
                          {thicknessLabel}
                        </dd>
                      </div>
                      <div className="col-span-2">
                        <dt className="text-[10px] text-[#64748B]">Ориентация</dt>
                        <dd className="text-[#0F172A] font-medium">
                          {orient.orientationRu}{' '}
                          <span className="font-mono tabular-nums text-[#475569]">
                            ({orient.angleDeg}°)
                          </span>
                        </dd>
                      </div>
                      <div className="col-span-2">
                        <dt className="text-[10px] text-[#64748B]">Координаты (начало → конец)</dt>
                        <dd className="font-mono text-[11px] tabular-nums text-[#334155]">
                          ({Math.round(selectedProposalSegment.start.x)},{' '}
                          {Math.round(selectedProposalSegment.start.y)}) → (
                          {Math.round(selectedProposalSegment.end.x)},{' '}
                          {Math.round(selectedProposalSegment.end.y)})
                        </dd>
                      </div>
                    </dl>

                    <button
                      type="button"
                      data-testid="delete-proposal-wall-btn"
                      onClick={onDeleteSelectedProposal}
                      className="w-full px-3 py-2 text-xs font-semibold rounded-md bg-[#DC2626] hover:bg-[#B91C1C] text-white inline-flex items-center justify-center gap-1.5 transition-colors shadow-xs"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      Удалить
                    </button>
                  </div>
                );
              })()}
            </div>

            {/* Статистика распознавания и ручных правок */}
            <div className="grid grid-cols-3 gap-2 text-center">
              <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded-md py-2 px-1">
                <div
                  data-testid="recognition-active-count"
                  className="text-base font-semibold font-mono tabular-nums text-[#EA580C]"
                >
                  {totalRecognitionCount}
                </div>
                <div className="text-[10px] text-[#64748B]">Итого стен</div>
              </div>
              <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded-md py-2 px-1">
                <div
                  data-testid="recognition-manual-count"
                  className="text-base font-semibold font-mono tabular-nums text-[#059669]"
                >
                  +{manualRecognitionSegments.length}
                </div>
                <div className="text-[10px] text-[#64748B]">Добавлено</div>
              </div>
              <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded-md py-2 px-1">
                <div
                  data-testid="recognition-erased-count"
                  className="text-base font-semibold font-mono tabular-nums text-[#0F172A]"
                >
                  {erasedRecognitionIds.length}
                </div>
                <div className="text-[10px] text-[#64748B]">Удалено</div>
              </div>
            </div>

            {/* Быстрая смена строгости фильтра без закрытия режима */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-[#475569]">Строгость фильтра</span>
                {Boolean(recognitionProposal.filteredOutCount) && (
                  <span className="text-[10px] font-mono text-[#64748B]">
                    отсеяно: {recognitionProposal.filteredOutCount}
                  </span>
                )}
              </div>
              <div
                role="group"
                aria-label="Перезапустить распознавание с другим фильтром"
                className="grid grid-cols-3 gap-1 p-0.5 bg-[#F1F5F9] border border-[#E2E8F0] rounded-md"
              >
                {(
                  [
                    ['strict', 'Строгий'],
                    ['balanced', 'Баланс'],
                    ['detailed', 'Подробно'],
                  ] as const
                ).map(([mode, label]) => (
                  <button
                    key={mode}
                    type="button"
                    disabled={isRecognizing}
                    aria-pressed={recognitionMode === mode}
                    onClick={() => onChangeRecognitionModeAndRerun(mode)}
                    className={`py-1.5 px-1 text-[11px] font-medium rounded transition-colors ${
                      recognitionMode === mode
                        ? 'bg-white text-[#0F172A] shadow-xs'
                        : 'text-[#64748B] hover:text-[#0F172A]'
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {/* Откат правок (удалений и добавлений) */}
            {hasRecognitionEdits && (
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={!canUndoRecognitionEdit}
                  onClick={onUndoRecognitionEdit}
                  className="flex-1 px-2.5 py-1.5 text-xs font-medium rounded-md border border-[#CBD5E1] bg-white text-[#334155] hover:bg-[#F8FAFC] disabled:opacity-45 inline-flex items-center justify-center gap-1"
                >
                  <Undo2 className="w-3.5 h-3.5" />
                  Отменить
                </button>
                <button
                  type="button"
                  onClick={onResetRecognitionEdits}
                  className="flex-1 px-2.5 py-1.5 text-xs font-medium rounded-md border border-[#CBD5E1] bg-white text-[#334155] hover:bg-[#F8FAFC] inline-flex items-center justify-center gap-1"
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  Сбросить
                </button>
              </div>
            )}

            {/* Кнопки подтверждения / отмены */}
            <div className="pt-2 border-t border-[#E2E8F0] space-y-2">
              <button
                type="button"
                disabled={totalRecognitionCount === 0 || isRecognizing}
                onClick={onApplyRecognition}
                className="w-full px-3 py-2.5 text-xs font-semibold rounded-md bg-[#EA580C] text-white hover:bg-[#C2410C] disabled:opacity-45 inline-flex items-center justify-center gap-1.5 transition-colors"
              >
                <Check className="w-4 h-4" />
                Подтвердить и применить ({totalRecognitionCount})
              </button>
              <button
                type="button"
                disabled={isRecognizing}
                onClick={onCancelRecognition}
                className="w-full px-3 py-2 text-xs font-medium rounded-md border border-[#CBD5E1] bg-white text-[#334155] hover:bg-[#F8FAFC] inline-flex items-center justify-center gap-1.5 transition-colors"
              >
                <X className="w-3.5 h-3.5" />
                Отменить распознавание
              </button>
            </div>

            <p className="text-[11px] text-[#64748B] leading-relaxed">
              Существующие стены и объекты не удаляются. Чтобы разблокировать остальные инструменты,
              подтвердите или отмените предварительное распознавание.
            </p>
          </div>
        )}

        {!recognitionProposal && fieldError && (
          <div
            role="alert"
            className="text-xs text-[#991B1B] bg-[#FEF2F2] border border-[#FECACA] rounded-md px-3 py-2 leading-relaxed"
          >
            {fieldError}
          </div>
        )}

        {/* --- ИНСПЕКТОР СТЕНЫ --- */}
        {!recognitionProposal && selectedWall && (() => {
          const lenM = wallLengthMeters(selectedWall, floor.calibration);
          const lenScene = wallLengthScene(selectedWall);
          const orient = describeWallOrientation(selectedWall);
          const attachedOpenings = floor.openings.filter((o) => o.wallId === selectedWall.id);
          return (
            <div className="space-y-4">
              {/* Сводка ключевых параметров стены */}
              <div
                data-testid="wall-properties-summary"
                className="p-3 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] grid grid-cols-2 gap-x-3 gap-y-2 text-xs"
              >
                <div>
                  <div className="text-[10px] text-[#64748B]">Длина</div>
                  <div
                    data-testid="wall-length-summary"
                    className="font-mono font-semibold tabular-nums text-[#0F172A]"
                  >
                    {lenM !== null ? formatMeters(lenM) : `${Math.round(lenScene)} px`}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-[#64748B]">Сечение (Т × В)</div>
                  <div className="font-mono font-medium tabular-nums text-[#0F172A]">
                    {selectedWall.thicknessMeters.toFixed(2)}×{selectedWall.heightMeters.toFixed(2)} м
                  </div>
                </div>
                <div className="col-span-2">
                  <div className="text-[10px] text-[#64748B]">Ориентация</div>
                  <div className="text-[#0F172A] font-medium">
                    {orient.orientationRu}{' '}
                    <span className="font-mono tabular-nums text-[#475569]">
                      ({orient.angleDeg}°)
                    </span>
                  </div>
                </div>
              </div>

              {!floor.calibration && (
                <div className="text-xs text-[#92400E] bg-[#FFFBEB] border border-[#FDE68A] rounded-md px-3 py-2 space-y-2">
                  <p>
                    План не откалиброван. Длина показана в условных единицах подложки (
                    <span className="font-mono tabular-nums">{lenScene.toFixed(1)} px</span>).
                  </p>
                  <button
                    type="button"
                    onClick={onStartCalibrate}
                    className="font-semibold underline text-[#B45309]"
                  >
                    Откалибровать масштаб
                  </button>
                </div>
              )}

              <NumberField
                id="wall-length-input"
                label="Длина стены (фиксируется начало)"
                unit="м"
                value={lenM ?? 0}
                step={0.1}
                min={0.1}
                disabled={!floor.calibration}
                onCommit={(v) => handleValidation(onSetWallLength(selectedWall.id, v))}
              />

              <div className="grid grid-cols-2 gap-3">
                <NumberField
                  id="wall-thickness-input"
                  label="Толщина"
                  unit="м"
                  value={selectedWall.thicknessMeters}
                  step={0.01}
                  min={0.03}
                  onCommit={(v) =>
                    handleValidation(onUpdateWall(selectedWall.id, { thicknessMeters: v }))
                  }
                />
                <NumberField
                  id="wall-height-input"
                  label="Высота"
                  unit="м"
                  value={selectedWall.heightMeters}
                  step={0.1}
                  min={0.5}
                  onCommit={(v) =>
                    handleValidation(onUpdateWall(selectedWall.id, { heightMeters: v }))
                  }
                />
              </div>

              <div className="pt-3 border-t border-[#E2E8F0] space-y-2">
                <div className="text-xs font-medium text-[#475569]">
                  Проёмы на стене ({attachedOpenings.length})
                </div>
                {attachedOpenings.length === 0 ? (
                  <p className="text-xs text-[#64748B]">
                    На этой стене пока нет дверей и окон. Выберите инструмент «Дверь» или «Окно» слева.
                  </p>
                ) : (
                  <div className="space-y-1.5">
                    {attachedOpenings.map((op) => (
                      <button
                        key={op.id}
                        type="button"
                        onClick={() => onSelectEntity({ type: 'opening', id: op.id })}
                        className="w-full text-left px-2.5 py-1.5 text-xs rounded-md border border-[#E2E8F0] hover:border-[#2563EB] flex items-center justify-between"
                      >
                        <span className="font-medium text-[#0F172A]">
                          {op.type === 'door' ? 'Дверь' : 'Окно'}
                        </span>
                        <span className="font-mono tabular-nums text-[#64748B]">
                          {op.widthMeters.toFixed(2)}×{op.heightMeters.toFixed(2)} м
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="pt-3 border-t border-[#E2E8F0]">
                <button
                  type="button"
                  data-testid="delete-wall-btn"
                  onClick={() => onRequestDeleteWall(selectedWall.id)}
                  className="w-full px-3 py-2.5 text-xs font-semibold text-white bg-[#DC2626] hover:bg-[#B91C1C] rounded-md flex items-center justify-center gap-1.5 transition-colors shadow-xs"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Удалить
                </button>
              </div>
            </div>
          );
        })()}

        {/* --- ИНСПЕКТОР ПРОЁМА --- */}
        {!recognitionProposal && selectedOpening && (() => {
          const parentWall = floor.walls.find((w) => w.id === selectedOpening.wallId);
          const wallLenM = parentWall ? wallLengthMeters(parentWall, floor.calibration) : null;
          const offsets = parentWall
            ? computeOpeningWallOffsets(
                parentWall,
                selectedOpening.positionRatio,
                selectedOpening.widthMeters,
                floor.walls,
                floor.openings,
                floor.calibration,
                selectedOpening.id,
              )
            : null;
          const hasInnerAnchor =
            offsets !== null &&
            (offsets.leftAnchorT > 0.005 || offsets.rightAnchorT < 0.995);

          return (
            <div className="space-y-4">
              <div className="text-xs text-[#64748B]">
                Привязан к стене · длина стены:{' '}
                <span className="font-mono tabular-nums text-[#0F172A]">
                  {wallLenM !== null ? formatMeters(wallLenM) : 'нет калибровки'}
                </span>
              </div>

              {/* Точные отступы от краёв стены в метрах */}
              {offsets && wallLenM !== null && (
                <div className="p-2.5 rounded-md bg-[#F8FAFC] border border-[#E2E8F0] space-y-2.5">
                  <div className="text-[11px] font-semibold text-[#334155]">
                    Разметка от стен
                  </div>
                  <div className="grid grid-cols-2 gap-2.5">
                    <NumberField
                      id="opening-left-offset-input"
                      label="От начала"
                      unit="м"
                      value={offsets.leftToWallStartMeters}
                      step={0.05}
                      min={0}
                      onCommit={(leftM) =>
                        handleValidation(
                          onUpdateOpening(selectedOpening.id, {
                            positionRatio: positionRatioFromLeftOffset(
                              leftM,
                              selectedOpening.widthMeters,
                              wallLenM,
                            ),
                          }),
                        )
                      }
                    />
                    <NumberField
                      id="opening-right-offset-input"
                      label="От конца"
                      unit="м"
                      value={offsets.rightToWallEndMeters}
                      step={0.05}
                      min={0}
                      onCommit={(rightM) =>
                        handleValidation(
                          onUpdateOpening(selectedOpening.id, {
                            positionRatio: positionRatioFromRightOffset(
                              rightM,
                              selectedOpening.widthMeters,
                              wallLenM,
                            ),
                          }),
                        )
                      }
                    />
                  </div>
                  {hasInnerAnchor && (
                    <div className="pt-1.5 border-t border-[#E2E8F0] text-[11px] text-[#475569] space-y-1">
                      <div className="flex items-center justify-between">
                        <span>Слева ({offsets.leftAnchorLabel})</span>
                        <span className="font-mono tabular-nums font-medium text-[#1D4ED8]">
                          {formatMeters(offsets.leftClearanceMeters)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between">
                        <span>Справа ({offsets.rightAnchorLabel})</span>
                        <span className="font-mono tabular-nums font-medium text-[#1D4ED8]">
                          {formatMeters(offsets.rightClearanceMeters)}
                        </span>
                      </div>
                    </div>
                  )}
                </div>
              )}

              <NumberField
                id="opening-position-input"
                label="Позиция центра вдоль стены"
                unit="%"
                value={selectedOpening.positionRatio * 100}
                step={2}
                min={1}
                onCommit={(pct) =>
                  handleValidation(
                    onUpdateOpening(selectedOpening.id, { positionRatio: pct / 100 }),
                  )
                }
              />

              <div className="grid grid-cols-2 gap-3">
                <NumberField
                  id="opening-width-input"
                  label="Ширина"
                  unit="м"
                  value={selectedOpening.widthMeters}
                  step={0.05}
                  min={0.2}
                  onCommit={(v) =>
                    handleValidation(onUpdateOpening(selectedOpening.id, { widthMeters: v }))
                  }
                />
                <NumberField
                  id="opening-height-input"
                  label="Высота"
                  unit="м"
                  value={selectedOpening.heightMeters}
                  step={0.05}
                  min={0.2}
                  onCommit={(v) =>
                    handleValidation(onUpdateOpening(selectedOpening.id, { heightMeters: v }))
                  }
                />
              </div>

              {selectedOpening.type === 'window' && (
                <NumberField
                  id="opening-sill-input"
                  label="Высота подоконника от пола"
                  unit="м"
                  value={selectedOpening.sillHeightMeters}
                  step={0.05}
                  min={0}
                  onCommit={(v) =>
                    handleValidation(
                      onUpdateOpening(selectedOpening.id, { sillHeightMeters: v }),
                    )
                  }
                />
              )}

              <div className="pt-3 border-t border-[#E2E8F0]">
                <button
                  type="button"
                  onClick={() => onDeleteOpening(selectedOpening.id)}
                  className="w-full px-3 py-2 text-xs font-medium text-[#DC2626] bg-[#FEF2F2] hover:bg-[#FEE2E2] border border-[#FECACA] rounded-md flex items-center justify-center gap-1.5"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Удалить проём
                </button>
              </div>
            </div>
          );
        })()}

        {/* --- ИНСПЕКТОР ОБЪЕКТА МЕБЕЛИ / ОБОРУДОВАНИЯ --- */}
        {!recognitionProposal && selectedObject && (() => {
          const spec = getCatalogItem(selectedObject.kind);
          const rotDeg = Math.round(radToDeg(selectedObject.rotationRadians));
          return (
            <div className="space-y-4">
              <div className="space-y-1">
                <label htmlFor="object-kind-select" className="block text-xs font-medium text-[#475569]">
                  Тип объекта
                </label>
                <select
                  id="object-kind-select"
                  value={selectedObject.kind}
                  onChange={(e) =>
                    handleValidation(
                      onUpdateObject(selectedObject.id, {
                        kind: e.target.value as FurnitureKind,
                      }),
                    )
                  }
                  className="w-full px-2.5 py-1.5 text-sm bg-white border border-[#CBD5E1] rounded-md text-[#0F172A] focus:outline-none focus:border-[#2563EB]"
                >
                  {FURNITURE_CATALOG.map((item) => (
                    <option key={item.kind} value={item.kind}>
                      {item.nameRu} ({item.category})
                    </option>
                  ))}
                </select>
                <p className="text-xs text-[#64748B]">{spec.descriptionRu}</p>
              </div>

              <div className="grid grid-cols-3 gap-2">
                <NumberField
                  id="object-width-input"
                  label="Ширина"
                  unit="м"
                  value={selectedObject.widthMeters}
                  step={0.1}
                  min={0.1}
                  live
                  onCommit={(v) =>
                    handleValidation(onUpdateObject(selectedObject.id, { widthMeters: v }))
                  }
                />
                <NumberField
                  id="object-depth-input"
                  label="Глубина"
                  unit="м"
                  value={selectedObject.depthMeters}
                  step={0.1}
                  min={0.1}
                  live
                  onCommit={(v) =>
                    handleValidation(onUpdateObject(selectedObject.id, { depthMeters: v }))
                  }
                />
                <NumberField
                  id="object-height-input"
                  label="Высота"
                  unit="м"
                  value={selectedObject.heightMeters}
                  step={0.1}
                  min={0.1}
                  live
                  onCommit={(v) =>
                    handleValidation(onUpdateObject(selectedObject.id, { heightMeters: v }))
                  }
                />
              </div>

              <div className="flex items-end gap-2">
                <div className="flex-1">
                  <NumberField
                    id="object-rotation-input"
                    label="Поворот"
                    unit="°"
                    value={rotDeg}
                    step={15}
                    live
                    onCommit={(deg) =>
                      handleValidation(
                        onUpdateObject(selectedObject.id, {
                          rotationRadians: degToRad(((deg % 360) + 360) % 360),
                        }),
                      )
                    }
                  />
                </div>
                <button
                  type="button"
                  onClick={() =>
                    handleValidation(
                      onUpdateObject(selectedObject.id, {
                        rotationRadians:
                          (selectedObject.rotationRadians + Math.PI / 2) % (Math.PI * 2),
                      }),
                    )
                  }
                  title="Повернуть на 90°"
                  className="px-3 py-1.5 h-[34px] text-xs font-medium border border-[#CBD5E1] rounded-md bg-[#F8FAFC] hover:bg-[#EFF6FF] hover:border-[#2563EB] text-[#0F172A] inline-flex items-center gap-1 whitespace-nowrap"
                >
                  <RotateCw className="w-3.5 h-3.5" />
                  +90°
                </button>
              </div>

              <div className="grid grid-cols-2 gap-3 pt-2 border-t border-[#E2E8F0]">
                <NumberField
                  id="object-x-input"
                  label="Позиция X"
                  unit={floor.calibration?.metersPerUnit === 1 ? 'м' : 'ед'}
                  value={selectedObject.position.x}
                  step={floor.calibration?.metersPerUnit === 1 ? 0.1 : 5}
                  live
                  onCommit={(x) =>
                    handleValidation(
                      onUpdateObject(selectedObject.id, {
                        position: { x, y: selectedObject.position.y },
                      }),
                    )
                  }
                />
                <NumberField
                  id="object-y-input"
                  label="Позиция Y"
                  unit={floor.calibration?.metersPerUnit === 1 ? 'м' : 'ед'}
                  value={selectedObject.position.y}
                  step={floor.calibration?.metersPerUnit === 1 ? 0.1 : 5}
                  live
                  onCommit={(y) =>
                    handleValidation(
                      onUpdateObject(selectedObject.id, {
                        position: { x: selectedObject.position.x, y },
                      }),
                    )
                  }
                />
              </div>

              <p className="text-[11px] text-[#64748B] leading-relaxed">
                Объект размещается на уровне пола. Проверка коллизий и проходимости не выполняется.
              </p>

              <div className="pt-3 border-t border-[#E2E8F0]">
                <button
                  type="button"
                  onClick={() => onDeleteObject(selectedObject.id)}
                  className="w-full px-3 py-2 text-xs font-medium text-[#DC2626] bg-[#FEF2F2] hover:bg-[#FEE2E2] border border-[#FECACA] rounded-md flex items-center justify-center gap-1.5"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  Удалить объект
                </button>
              </div>
            </div>
          );
        })()}

        {/* --- СВОДКА ЭТАЖА (КОГДА НИЧЕГО НЕ ВЫБРАНО) --- */}
        {!recognitionProposal && !selectedWall && !selectedOpening && !selectedObject && (
          <div className="space-y-5">
            {/* Статус калибровки */}
            <div className="space-y-2">
              <div className="text-xs font-medium text-[#475569]">Масштаб и единицы</div>
              {floor.calibration ? (
                <div className="text-xs text-[#334155] space-y-1">
                  <div className="flex items-center justify-between">
                    <span>Состояние</span>
                    <span className="font-medium text-[#15803D]">Откалиброван (м)</span>
                  </div>
                  <div className="flex items-center justify-between">
                    <span>Коэффициент</span>
                    <span className="font-mono tabular-nums text-[#0F172A]">
                      {floor.calibration.metersPerUnit.toFixed(4)} м/ед
                    </span>
                  </div>
                </div>
              ) : (
                <div className="text-xs text-[#92400E] bg-[#FFFBEB] border border-[#FDE68A] rounded-md p-3 space-y-2">
                  <p className="leading-relaxed">
                    Масштаб не задан. Укажите две точки известного отрезка, чтобы получить реальные
                    размеры и площади в метрах.
                  </p>
                  <button
                    type="button"
                    onClick={onStartCalibrate}
                    className="w-full py-1.5 px-3 rounded bg-[#D97706] text-white font-medium hover:bg-[#B45309]"
                  >
                    Выполнить калибровку
                  </button>
                </div>
              )}
            </div>

            {/* Количественная сводка */}
            <div className="pt-4 border-t border-[#E2E8F0] grid grid-cols-3 gap-2 text-center">
              <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded-md py-2">
                <div className="text-base font-semibold font-mono tabular-nums text-[#0F172A]">
                  {floor.walls.length}
                </div>
                <div className="text-[11px] text-[#64748B]">Стен</div>
              </div>
              <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded-md py-2">
                <div className="text-base font-semibold font-mono tabular-nums text-[#0F172A]">
                  {floor.openings.length}
                </div>
                <div className="text-[11px] text-[#64748B]">Проёмов</div>
              </div>
              <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded-md py-2">
                <div className="text-base font-semibold font-mono tabular-nums text-[#0F172A]">
                  {floor.objects.length}
                </div>
                <div className="text-[11px] text-[#64748B]">Объектов</div>
              </div>
            </div>

            {/* Замкнутые помещения и площади */}
            <div className="pt-4 border-t border-[#E2E8F0] space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-medium text-[#475569]">
                  Замкнутые помещения ({rooms.length})
                </span>
                {totalAreaMeters !== null && (
                  <span className="text-xs font-mono font-semibold tabular-nums text-[#1D4ED8]">
                    {formatArea(totalAreaMeters)}
                  </span>
                )}
              </div>

              {roomWarnings.map((warn, idx) => (
                <div
                  key={idx}
                  className="text-[11px] text-[#92400E] bg-[#FFFBEB] border border-[#FDE68A] rounded-md px-2.5 py-2 leading-relaxed"
                >
                  {warn}
                </div>
              ))}

              {rooms.length === 0 ? (
                <p className="text-xs text-[#64748B] leading-relaxed">
                  Замкните контур из стен, чтобы программа определила помещение и рассчитала его
                  площадь.
                </p>
              ) : (
                <ul className="space-y-1.5">
                  {rooms.map((room, i) => (
                    <li
                      key={room.id}
                      className="flex items-center justify-between text-xs py-1.5 px-2.5 bg-[#F8FAFC] border border-[#E2E8F0] rounded"
                    >
                      <span className="text-[#334155]">Помещение {i + 1}</span>
                      <span className="font-mono tabular-nums font-medium text-[#0F172A]">
                        {room.areaMetersSq !== null ? formatArea(room.areaMetersSq) : 'нет масштаба'}
                      </span>
                    </li>
                  ))}
                </ul>
              )}

              <p className="text-[11px] text-[#64748B] leading-relaxed">
                Площадь рассчитывается приблизительно по многоугольнику осевых линий стен и не
                учитывает толщину стен.
              </p>
            </div>
          </div>
        )}
      </div>
    </aside>
  );
};
