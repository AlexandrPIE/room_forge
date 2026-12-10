import test from 'node:test';
import assert from 'node:assert/strict';
import { FURNITURE_CATALOG } from '../model/catalog';
import { drawPlanSymbol, PLAN_SYMBOL_MIN_DETAIL_PX, withAlpha, type PlanSymbolStyle } from './planSymbols';

interface Bounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

interface MockCtx {
  ctx: CanvasRenderingContext2D;
  /** Число операций рисования (построение путей, заливки, обводки) */
  ops: () => number;
  /** Найденные координаты за пределами допустимой области */
  violations: string[];
  /** Баланс save/restore */
  depth: () => number;
}

/** Мок контекста Canvas 2D: считает вызовы и проверяет координаты */
function createMockCtx(bounds: Bounds, withRoundRect = true): MockCtx {
  let ops = 0;
  let depth = 0;
  const violations: string[] = [];
  const check = (name: string, x: number, y: number): void => {
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      violations.push(`${name}: нечисловая координата (${x}, ${y})`);
      return;
    }
    if (x < bounds.minX || x > bounds.maxX || y < bounds.minY || y > bounds.maxY) {
      violations.push(`${name}: (${x.toFixed(2)}, ${y.toFixed(2)})`);
    }
  };
  const target: Record<string, unknown> = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    save: () => {
      depth += 1;
    },
    restore: () => {
      depth -= 1;
    },
    beginPath: () => {},
    closePath: () => {},
    setLineDash: () => {},
    fill: () => {
      ops += 1;
    },
    stroke: () => {
      ops += 1;
    },
    moveTo: (x: number, y: number) => {
      ops += 1;
      check('moveTo', x, y);
    },
    lineTo: (x: number, y: number) => {
      ops += 1;
      check('lineTo', x, y);
    },
    rect: (x: number, y: number, w: number, h: number) => {
      ops += 1;
      check('rect', x, y);
      check('rect', x + w, y + h);
    },
    arc: (x: number, y: number, r: number) => {
      ops += 1;
      check('arc', x - r, y - r);
      check('arc', x + r, y + r);
    },
    ellipse: (x: number, y: number, rx: number, ry: number) => {
      ops += 1;
      check('ellipse', x - rx, y - ry);
      check('ellipse', x + rx, y + ry);
    },
  };
  if (withRoundRect) {
    target.roundRect = (x: number, y: number, w: number, h: number) => {
      ops += 1;
      check('roundRect', x, y);
      check('roundRect', x + w, y + h);
    };
  }
  // Любой неожиданный метод контекста должен ронять тест, а не молча игнорироваться
  const ctx = new Proxy(target, {
    get(obj, prop) {
      // roundRect может отсутствовать в старых браузерах: проверка наличия разрешена
      if (prop === 'roundRect' && !(prop in obj)) return undefined;
      if (typeof prop === 'string' && !(prop in obj)) {
        throw new Error(`Неожиданное обращение к ctx.${prop}`);
      }
      return obj[prop as string];
    },
  }) as unknown as CanvasRenderingContext2D;
  return { ctx, ops: () => ops, violations, depth: () => depth };
}

const STYLE: PlanSymbolStyle = { fill: '#FEF3C7', stroke: '#B45309', accent: '#D97706', lineWidth: 1.4 };
const TOLERANCE = 2;

function boundsFor(w: number, d: number): Bounds {
  return { minX: -w / 2 - TOLERANCE, maxX: w / 2 + TOLERANCE, minY: -d / 2 - TOLERANCE, maxY: d / 2 + TOLERANCE };
}

function render(kind: (typeof FURNITURE_CATALOG)[number]['kind'], w: number, d: number, withRoundRect = true) {
  const mock = createMockCtx(boundsFor(w, d), withRoundRect);
  const showsFront = drawPlanSymbol(mock.ctx, kind, w, d, STYLE);
  return { mock, showsFront };
}

test('drawPlanSymbol: каждый вид каталога рисуется без исключений на крупном и мелком размере', () => {
  assert.ok(FURNITURE_CATALOG.length >= 37, 'каталог должен содержать все виды');
  for (const item of FURNITURE_CATALOG) {
    const large = render(item.kind, 120, 80);
    const small = render(item.kind, 8, 8);
    assert.equal(large.mock.depth(), 0, `${item.kind}: save/restore не сбалансированы`);
    assert.equal(small.mock.depth(), 0, `${item.kind}: save/restore не сбалансированы (мелкий)`);
    assert.ok(small.mock.ops() > 0, `${item.kind}: мелкий предмет должен быть виден`);
    assert.ok(
      large.mock.ops() > small.mock.ops(),
      `${item.kind}: крупное обозначение должно быть детальнее мелкого (${large.mock.ops()} vs ${small.mock.ops()})`,
    );
    assert.equal(small.showsFront, false, `${item.kind}: упрощённое обозначение не показывает лицевую сторону`);
  }
});

test('drawPlanSymbol: все координаты лежат в габарите предмета (±2 px)', () => {
  const sizes: Array<[number, number]> = [
    [120, 80],
    [80, 120],
    [PLAN_SYMBOL_MIN_DETAIL_PX, PLAN_SYMBOL_MIN_DETAIL_PX],
    [30, 16],
    [16, 60],
    [400, 60],
    [8, 8],
  ];
  for (const item of FURNITURE_CATALOG) {
    for (const [w, d] of sizes) {
      for (const withRoundRect of [true, false]) {
        const { mock } = render(item.kind, w, d, withRoundRect);
        assert.deepEqual(
          mock.violations,
          [],
          `${item.kind} ${w}×${d}${withRoundRect ? '' : ' (без roundRect)'}: выход за габарит`,
        );
      }
    }
  }
});

test('drawPlanSymbol: детерминирован и не рисует при нулевых/некорректных размерах', () => {
  for (const item of FURNITURE_CATALOG) {
    const a = render(item.kind, 120, 80);
    const b = render(item.kind, 120, 80);
    assert.equal(a.mock.ops(), b.mock.ops(), `${item.kind}: результат должен быть детерминированным`);
    assert.equal(a.showsFront, b.showsFront);
  }
  for (const [w, d] of [
    [0, 10],
    [10, -1],
    [Number.NaN, 10],
    [10, Number.POSITIVE_INFINITY],
  ]) {
    const mock = createMockCtx(boundsFor(10, 10));
    assert.equal(drawPlanSymbol(mock.ctx, 'table', w, d, STYLE), false);
    assert.equal(mock.ops(), 0);
  }
});

test('drawPlanSymbol: несимметричные предметы показывают лицевую сторону сами', () => {
  for (const kind of ['sofa', 'bed-double', 'toilet', 'stove', 'fitting-room'] as const) {
    assert.equal(render(kind, 120, 80).showsFront, true, kind);
  }
  for (const kind of ['table', 'podium', 'security-gate'] as const) {
    assert.equal(render(kind, 120, 80).showsFront, false, kind);
  }
});

test('withAlpha переводит #RRGGBB в rgba и не трогает другие форматы', () => {
  assert.equal(withAlpha('#FF8000', 0.5), 'rgba(255, 128, 0, 0.5)');
  assert.equal(withAlpha('rgb(1, 2, 3)', 0.5), 'rgb(1, 2, 3)');
});
