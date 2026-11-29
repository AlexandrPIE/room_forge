export const SIDEBAR_MIN_WIDTH = 200;
export const SIDEBAR_MAX_WIDTH = 380;
export const SIDEBAR_COLLAPSE_THRESHOLD = 140;
export const SIDEBAR_REPIN_FROM_EDGE_THRESHOLD = 95;
export const SIDEBAR_REPIN_PULL_DELTA = 18;

export const SPLIT_MIN_RATIO = 0.2;
export const SPLIT_MAX_RATIO = 0.8;

export function clampNumber(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.max(min, Math.min(max, value));
}

export interface SidebarDragInput {
  side: 'left' | 'right';
  wasPinned: boolean;
  startX: number;
  currentX: number;
  containerLeft: number;
  containerWidth: number;
  currentWidth: number;
  startedFromEdgeStrip: boolean;
}

export interface SidebarDragOutcome {
  pinned: boolean;
  width: number;
  previewWidth: number;
  willCollapse: boolean;
}

/**
 * Вычисляет результат перетаскивания края бокового сайдбара:
 * - если сайдбар закреплён и его тянут к краю экрана (< 140px) — сворачивается;
 * - если сайдбар закреплён и его тянут в пределах 200..380px — меняет ширину;
 * - если сайдбар скрыт/всплывающий и его тянут от края внутрь — закрепляется обратно.
 */
export function computeSidebarDragOutcome(input: SidebarDragInput): SidebarDragOutcome {
  const {
    side,
    wasPinned,
    startX,
    currentX,
    containerLeft,
    containerWidth,
    currentWidth,
    startedFromEdgeStrip,
  } = input;

  const rawWidth =
    side === 'left'
      ? currentX - containerLeft
      : containerLeft + containerWidth - currentX;

  // Смещение внутрь рабочей области (положительное = тянем к центру экрана)
  const inwardDelta = side === 'left' ? currentX - startX : startX - currentX;

  if (wasPinned) {
    if (rawWidth < SIDEBAR_COLLAPSE_THRESHOLD) {
      return {
        pinned: false,
        width: currentWidth,
        previewWidth: Math.max(0, rawWidth),
        willCollapse: true,
      };
    }
    const clamped = clampNumber(rawWidth, SIDEBAR_MIN_WIDTH, SIDEBAR_MAX_WIDTH);
    return {
      pinned: true,
      width: clamped,
      previewWidth: clamped,
      willCollapse: false,
    };
  }

  // Сайдбар был скрыт (или показан по наведению) — проверяем возврат в фиксированное состояние
  if (startedFromEdgeStrip) {
    if (rawWidth >= SIDEBAR_REPIN_FROM_EDGE_THRESHOLD) {
      const clamped = clampNumber(
        Math.max(rawWidth, SIDEBAR_MIN_WIDTH),
        SIDEBAR_MIN_WIDTH,
        SIDEBAR_MAX_WIDTH,
      );
      return {
        pinned: true,
        width: clamped,
        previewWidth: clamped,
        willCollapse: false,
      };
    }
    return {
      pinned: false,
      width: currentWidth,
      previewWidth: Math.max(0, rawWidth),
      willCollapse: true,
    };
  }

  // Перетаскивание за внутренний край всплывающего (hovered) сайдбара
  if (
    inwardDelta >= SIDEBAR_REPIN_PULL_DELTA ||
    (Math.abs(inwardDelta) >= 8 && rawWidth >= SIDEBAR_MIN_WIDTH)
  ) {
    const clamped = clampNumber(rawWidth, SIDEBAR_MIN_WIDTH, SIDEBAR_MAX_WIDTH);
    return {
      pinned: true,
      width: clamped,
      previewWidth: clamped,
      willCollapse: false,
    };
  }

  return {
    pinned: false,
    width: currentWidth,
    previewWidth: clampNumber(rawWidth, 0, SIDEBAR_MAX_WIDTH),
    willCollapse: rawWidth < SIDEBAR_COLLAPSE_THRESHOLD,
  };
}

/**
 * Вычисляет долю ширины 2D-вида в режиме 2D+3D (ограничено 20%..80%).
 */
export function computeSplitRatio(
  clientX: number,
  containerLeft: number,
  containerWidth: number,
): number {
  if (!Number.isFinite(containerWidth) || containerWidth <= 0) return 0.5;
  const raw = (clientX - containerLeft) / containerWidth;
  return clampNumber(raw, SPLIT_MIN_RATIO, SPLIT_MAX_RATIO);
}

/**
 * Разбирает промежуточную строку числового поля для динамического обновления без нажатия Enter.
 * Возвращает валидное число или null, если ввод ещё не завершён / ниже минимума.
 */
export function parseLiveNumberDraft(rawDraft: string, min?: number): number | null {
  const normalized = rawDraft.trim().replace(',', '.');
  if (!normalized || normalized === '-' || normalized === '.' || normalized === '-.') {
    return null;
  }
  const parsed = Number(normalized);
  if (!Number.isFinite(parsed)) return null;
  if (min !== undefined && parsed < min) return null;
  return parsed;
}
