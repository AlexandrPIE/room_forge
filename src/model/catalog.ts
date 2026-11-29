import type { FurnitureKind } from './types';

export interface CatalogItemSpec {
  kind: FurnitureKind;
  nameRu: string;
  category: 'Мебель' | 'Торговое оборудование';
  descriptionRu: string;
  defaultWidthMeters: number;
  defaultDepthMeters: number;
  defaultHeightMeters: number;
  /** Основной цвет заполнения на 2D-плане */
  planFill: string;
  /** Цвет обводки на 2D-плане */
  planStroke: string;
}

export const FURNITURE_CATALOG: readonly CatalogItemSpec[] = [
  {
    kind: 'table',
    nameRu: 'Стол',
    category: 'Мебель',
    descriptionRu: 'Рабочий или обеденный стол',
    defaultWidthMeters: 1.4,
    defaultDepthMeters: 0.8,
    defaultHeightMeters: 0.75,
    planFill: '#E2E8F0',
    planStroke: '#475569',
  },
  {
    kind: 'chair',
    nameRu: 'Стул',
    category: 'Мебель',
    descriptionRu: 'Стул со спинкой',
    defaultWidthMeters: 0.5,
    defaultDepthMeters: 0.5,
    defaultHeightMeters: 0.85,
    planFill: '#F1F5F9',
    planStroke: '#475569',
  },
  {
    kind: 'sofa',
    nameRu: 'Диван',
    category: 'Мебель',
    descriptionRu: 'Трёхместный диван для зоны отдыха',
    defaultWidthMeters: 2.1,
    defaultDepthMeters: 0.9,
    defaultHeightMeters: 0.82,
    planFill: '#DBEAFE',
    planStroke: '#1D4ED8',
  },
  {
    kind: 'bench',
    nameRu: 'Скамья',
    category: 'Мебель',
    descriptionRu: 'Скамья для галереи или атриума',
    defaultWidthMeters: 1.6,
    defaultDepthMeters: 0.5,
    defaultHeightMeters: 0.45,
    planFill: '#E2E8F0',
    planStroke: '#334155',
  },
  {
    kind: 'shelf',
    nameRu: 'Стеллаж',
    category: 'Торговое оборудование',
    descriptionRu: 'Многоярусный торговый стеллаж',
    defaultWidthMeters: 1.2,
    defaultDepthMeters: 0.45,
    defaultHeightMeters: 2.0,
    planFill: '#FEF3C7',
    planStroke: '#B45309',
  },
  {
    kind: 'showcase',
    nameRu: 'Витрина',
    category: 'Торговое оборудование',
    descriptionRu: 'Остеклённая витрина с подиумом',
    defaultWidthMeters: 1.5,
    defaultDepthMeters: 0.6,
    defaultHeightMeters: 1.15,
    planFill: '#E0F2FE',
    planStroke: '#0369A1',
  },
  {
    kind: 'checkout',
    nameRu: 'Кассовая стойка',
    category: 'Торговое оборудование',
    descriptionRu: 'Стойка расчёта с терминалом',
    defaultWidthMeters: 1.8,
    defaultDepthMeters: 0.8,
    defaultHeightMeters: 1.05,
    planFill: '#DCFCE7',
    planStroke: '#15803D',
  },
  {
    kind: 'rack',
    nameRu: 'Торговый остров',
    category: 'Торговое оборудование',
    descriptionRu: 'Двусторонний прилавок для зала',
    defaultWidthMeters: 1.6,
    defaultDepthMeters: 1.1,
    defaultHeightMeters: 1.35,
    planFill: '#FFEDD5',
    planStroke: '#C2410C',
  },
] as const;

export const CATALOG_BY_KIND: Record<FurnitureKind, CatalogItemSpec> =
  FURNITURE_CATALOG.reduce(
    (acc, item) => {
      acc[item.kind] = item;
      return acc;
    },
    {} as Record<FurnitureKind, CatalogItemSpec>,
  );

export function getCatalogItem(kind: FurnitureKind): CatalogItemSpec {
  return CATALOG_BY_KIND[kind] ?? FURNITURE_CATALOG[0];
}
