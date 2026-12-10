/**
 * Ролики шагов на слайде «Наше решение».
 *
 * Это анимированная реконструкция интерфейса RoomForge (а не запись экрана):
 * верхняя панель, левая и правая панели, 2D-холст и 3D-вид повторяют приложение,
 * а «курсор» ходит по заранее заданному сценарию. План, стены, проёмы, площади
 * помещений и 3D-модель строятся настоящими модулями проекта.
 *
 * Навигация презентации шлёт событие `solution-step` с номером шага 0..5:
 * 0 — описание и 3D-модель (сцена `apartment` в scenes.ts), 1..5 — ролики.
 * Каждый ролик — чистая функция времени `update(t)`, поэтому он детерминирован
 * и после паузы проигрывается заново.
 */
import * as THREE from 'three';
import { buildFloorSceneGroup, createArchitecturalMaterials, createFloorTileTexture } from '../src/three/sceneBuilder';
import { createFurnitureMaterials } from '../src/three/furnitureMesh';
import { detectRooms } from '../src/geometry/rooms';
import { getCatalogItem } from '../src/model/catalog';
import { drawPlanSymbol } from '../src/components/planSymbols';
import type { FloorData, FloorObject, Opening, Point2D, RoomPolygon } from '../src/model/types';
import {
  APT_D,
  APT_W,
  addStudioLights,
  buildOfficeGroup,
  createApartmentFloor,
  createOfficeEquipment,
  createOfficeMaterials,
  createRenderer,
  drawOfficeSymbol,
  fitDistance,
  type OfficeItem,
} from './scenes';

const REDUCED_MOTION =
  typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// ---------------------------------------------------------------------------
// Время и движение
// ---------------------------------------------------------------------------

const clamp01 = (t: number) => Math.min(1, Math.max(0, t));
const easeInOut = (t: number) => {
  const x = clamp01(t);
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
};
const easeOut = (t: number) => 1 - Math.pow(1 - clamp01(t), 3);
/** Доля пройденного отрезка времени [a, b] */
const span = (t: number, a: number, b: number) => clamp01((t - a) / (b - a));
const lerp = (a: number, b: number, k: number) => a + (b - a) * k;

interface Key {
  t: number;
  x: number;
  y: number;
}

/** Положение курсора по ключевым точкам (плавный разгон и торможение между ними) */
function pathAt(keys: Key[], t: number): { x: number; y: number } {
  if (t <= keys[0].t) return keys[0];
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i];
    const b = keys[i + 1];
    if (t < b.t) {
      const k = easeInOut((t - a.t) / Math.max(1e-6, b.t - a.t));
      return { x: lerp(a.x, b.x, k), y: lerp(a.y, b.y, k) };
    }
  }
  return keys[keys.length - 1];
}

// ---------------------------------------------------------------------------
// Раскладка «окна приложения» (CSS-пиксели кадра 1080 × H)
// ---------------------------------------------------------------------------

const FRAME_W = 1080;
const TOP_H = 46;
const LEFT_W = 220;
const RIGHT_W = 230;
const SPLIT_2D_W = 400;

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
const center = (r: Rect) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });

const TOOLS = [
  { id: 'select', label: 'Выбор', key: 'V' },
  { id: 'wall', label: 'Стена', key: 'W' },
  { id: 'wall-edit', label: 'Правка стен', key: 'E' },
  { id: 'measure', label: 'Линейка', key: 'M' },
  { id: 'calibrate', label: 'Калибровка', key: 'C' },
] as const;
type ToolId = (typeof TOOLS)[number]['id'];

const CATALOG = [
  { kind: 'desk', label: 'Письменный стол' },
  { kind: 'chair', label: 'Стул' },
  { kind: 'table', label: 'Стол' },
  { kind: 'bookcase', label: 'Книжный шкаф' },
  { kind: 'pallet-rack', label: 'Паллетный стеллаж' },
] as const;

const R = {
  tool: (i: number): Rect => ({ x: 12, y: 76 + i * 30, w: LEFT_W - 24, h: 28 }),
  autoCal: { x: 12, y: 254, w: LEFT_W - 24, h: 30 } as Rect,
  filter: { x: 12, y: 314, w: LEFT_W - 24, h: 26 } as Rect,
  recognize: { x: 12, y: 350, w: LEFT_W - 24, h: 34 } as Rect,
  catalog: (i: number): Rect => ({ x: 12, y: 422 + i * 30, w: LEFT_W - 24, h: 28 }),
  view: (i: number): Rect => [
    { x: 432, y: 9, w: 72, h: 28 },
    { x: 506, y: 9, w: 76, h: 28 },
    { x: 584, y: 9, w: 66, h: 28 },
  ][i],
  save: { x: FRAME_W - 108, y: 9, w: 94, h: 28 } as Rect,
  apply: { x: FRAME_W - RIGHT_W + 12, y: 318, w: RIGHT_W - 24, h: 36 } as Rect,
  startBtn: { x: 56, y: 330, w: 250, h: 48 } as Rect,
  thumb: (i: number): Rect => ({ x: 290 + i * 170, y: 270, w: 154, h: 150 }),
  usePage: { x: 640, y: 470, w: 170, h: 34 } as Rect,
};

/** Пикселей подложки на метр в 2D-редакторе роликов (масштаб «2.00 m» = 92 px) */
const CAL_PX_PER_M = 46;

/** Модальное окно выбора листа PDF */
const MODAL: Rect = { x: 260, y: 190, w: 560, h: 330 };

// ---------------------------------------------------------------------------
// Геометрия плана: офис 10 × 7 м из scenes.ts
// ---------------------------------------------------------------------------

interface PlanView {
  ox: number;
  oy: number;
  s: number;
}
const toPx = (v: PlanView, p: Point2D) => ({ x: v.ox + p.x * v.s, y: v.oy + p.y * v.s });

interface Seg {
  id: string;
  a: Point2D;
  b: Point2D;
}

const P = (x: number, y: number): Point2D => ({ x, y });

/** Подчёркивание заголовка листа — его распознавание ошибочно примет за стену */
const FALSE_SEG: Seg = { id: 'false', a: P(-0.48, -0.66), b: P(3.3, -0.66) };
/** Стена между переговорной и серверной найдена не до конца */
const SHORT_END = P(3.5, 6.15);

function openingEnds(floor: FloorData, op: Opening): { a: Point2D; b: Point2D; c: Point2D; u: Point2D } {
  const w = floor.walls.find((x) => x.id === op.wallId)!;
  const dx = w.end.x - w.start.x;
  const dy = w.end.y - w.start.y;
  const len = Math.hypot(dx, dy);
  const u = P(dx / len, dy / len);
  const c = P(w.start.x + dx * op.positionRatio, w.start.y + dy * op.positionRatio);
  const h = op.widthMeters / 2;
  return { a: P(c.x - u.x * h, c.y - u.y * h), b: P(c.x + u.x * h, c.y + u.y * h), c, u };
}

// ---------------------------------------------------------------------------
// Рисование 2D-холста
// ---------------------------------------------------------------------------

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function pill(
  ctx: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  bg: string,
  fg: string,
  font = '600 12px "IBM Plex Mono", ui-monospace, monospace',
  border?: string,
): void {
  ctx.font = font;
  const tw = ctx.measureText(text).width + 14;
  roundRect(ctx, x - tw / 2, y - 11, tw, 22, 6);
  ctx.fillStyle = bg;
  ctx.fill();
  if (border) {
    ctx.strokeStyle = border;
    ctx.lineWidth = 1;
    ctx.stroke();
  }
  ctx.fillStyle = fg;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, x, y + 0.5);
}

function drawWorkspace(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  ctx.fillStyle = '#F5F8FB';
  ctx.fillRect(0, 0, w, h);
  ctx.lineWidth = 1;
  for (let x = 0; x <= w; x += 23) {
    ctx.strokeStyle = x % 115 === 0 ? 'rgba(16,32,51,0.09)' : 'rgba(16,32,51,0.045)';
    ctx.beginPath();
    ctx.moveTo(x + 0.5, 0);
    ctx.lineTo(x + 0.5, h);
    ctx.stroke();
  }
  for (let y = 0; y <= h; y += 23) {
    ctx.strokeStyle = y % 115 === 0 ? 'rgba(16,32,51,0.09)' : 'rgba(16,32,51,0.045)';
    ctx.beginPath();
    ctx.moveTo(0, y + 0.5);
    ctx.lineTo(w, y + 0.5);
    ctx.stroke();
  }
}

interface PdfStyle {
  paper: string | null;
  /** Цвет «разрыва» стены в проёме — цвет фона под чертежом */
  gap: string;
  ink: string;
  thin: string;
  text: string;
}
const PDF_LIGHT: PdfStyle = { paper: '#FFFFFF', gap: '#FFFFFF', ink: '#3B4048', thin: '#1F2328', text: '#1F2328' };
const PDF_DARK: PdfStyle = { paper: null, gap: '#0F2340', ink: '#E2ECF7', thin: '#9FC1E6', text: '#C9DAEE' };

/** «PDF-чертёж»: лист, заголовок, стены, двери, окна и масштабная линейка «2.00 m» */
function drawPdf(ctx: CanvasRenderingContext2D, v: PlanView, floor: FloorData, st: PdfStyle, alpha = 1): void {
  if (alpha <= 0.001) return;
  ctx.save();
  ctx.globalAlpha = alpha;
  const s = v.s;
  if (st.paper) {
    ctx.shadowColor = 'rgba(16,32,51,0.12)';
    ctx.shadowBlur = 14;
    ctx.shadowOffsetY = 3;
    ctx.fillStyle = st.paper;
    ctx.fillRect(v.ox - 1.1 * s, v.oy - 1.6 * s, (APT_W + 2.2) * s, (APT_D + 3.0) * s);
    ctx.shadowColor = 'transparent';
    ctx.strokeStyle = '#D6DEE7';
    ctx.lineWidth = 1;
    ctx.strokeRect(v.ox - 1.1 * s, v.oy - 1.6 * s, (APT_W + 2.2) * s, (APT_D + 3.0) * s);
  }
  // Заголовок листа с толстым подчёркиванием
  ctx.fillStyle = st.text;
  ctx.font = `700 ${Math.round(s * 0.34)}px Manrope, system-ui, sans-serif`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillText('План офиса · 1 этаж', v.ox - 0.48 * s, v.oy - 0.86 * s);
  const ua = toPx(v, FALSE_SEG.a);
  const ub = toPx(v, FALSE_SEG.b);
  ctx.strokeStyle = st.ink;
  ctx.lineWidth = Math.max(2, s * 0.06);
  ctx.beginPath();
  ctx.moveTo(ua.x, ua.y);
  ctx.lineTo(ub.x, ub.y);
  ctx.stroke();

  // Стены
  ctx.strokeStyle = st.ink;
  ctx.lineCap = 'square';
  for (const w of floor.walls) {
    const a = toPx(v, w.start);
    const b = toPx(v, w.end);
    ctx.lineWidth = Math.max(3, w.thicknessMeters * s);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }
  // Проёмы
  ctx.lineCap = 'butt';
  for (const op of floor.openings) {
    const w = floor.walls.find((x) => x.id === op.wallId)!;
    const { a, b, u } = openingEnds(floor, op);
    const pa = toPx(v, a);
    const pb = toPx(v, b);
    ctx.strokeStyle = st.gap;
    ctx.lineWidth = Math.max(3, w.thicknessMeters * s) + 2;
    ctx.beginPath();
    ctx.moveTo(pa.x, pa.y);
    ctx.lineTo(pb.x, pb.y);
    ctx.stroke();
    ctx.strokeStyle = st.thin;
    ctx.lineWidth = 1.3;
    if (op.type === 'door') {
      const r = op.widthMeters * s;
      const a0 = Math.atan2(u.y, u.x);
      ctx.beginPath();
      ctx.moveTo(pa.x, pa.y);
      ctx.arc(pa.x, pa.y, r, a0, a0 + Math.PI / 2);
      ctx.lineTo(pa.x, pa.y);
      ctx.stroke();
    } else {
      const n = P(-u.y, u.x);
      const off = Math.max(1.5, w.thicknessMeters * s * 0.28);
      for (const k of [-1, 0, 1]) {
        ctx.beginPath();
        ctx.moveTo(pa.x + n.x * off * k, pa.y + n.y * off * k);
        ctx.lineTo(pb.x + n.x * off * k, pb.y + n.y * off * k);
        ctx.stroke();
      }
    }
  }
  // Масштабная линейка — её находит автокалибровка
  const sb = scaleBar(v);
  ctx.strokeStyle = st.thin;
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  ctx.moveTo(sb.x0, sb.y);
  ctx.lineTo(sb.x1, sb.y);
  for (const x of [sb.x0, sb.x1]) {
    ctx.moveTo(x, sb.y - 5);
    ctx.lineTo(x, sb.y + 5);
  }
  ctx.stroke();
  ctx.fillStyle = st.text;
  ctx.font = `600 ${Math.round(s * 0.26)}px Manrope, system-ui, sans-serif`;
  ctx.textAlign = 'center';
  ctx.fillText('2.00 m', (sb.x0 + sb.x1) / 2, sb.y - 7);
  ctx.restore();
}

const scaleBar = (v: PlanView) => ({ x0: v.ox, x1: v.ox + 2 * v.s, y: v.oy + (APT_D + 0.95) * v.s });

interface ProposalState {
  /** Для каждого отрезка — доля «прорисовки» 0..1 */
  progress: (seg: Seg) => number;
  openingsAlpha: number;
  selected: string | null;
  hovered: string | null;
  removedAlpha: Record<string, number>;
  /** Живой конец укороченной стены (при перетаскивании) */
  shortEnd: Point2D;
  dragging: boolean;
}

function proposalSegs(floor: FloorData, shortEnd: Point2D): Seg[] {
  const segs: Seg[] = floor.walls.map((w) => ({ id: w.id, a: w.start, b: w.end }));
  const bath = segs.find((s) => s.id === 'bath')!;
  bath.b = shortEnd;
  return [...segs, FALSE_SEG];
}

function drawProposal(ctx: CanvasRenderingContext2D, v: PlanView, floor: FloorData, st: ProposalState): void {
  const segs = proposalSegs(floor, st.shortEnd);
  for (const seg of segs) {
    const p = st.progress(seg);
    const alpha = st.removedAlpha[seg.id] ?? 1;
    if (p <= 0 || alpha <= 0.01) continue;
    ctx.save();
    ctx.globalAlpha = alpha;
    const a = toPx(v, seg.a);
    const full = toPx(v, seg.b);
    const b = P(lerp(a.x, full.x, p), lerp(a.y, full.y, p));
    const sel = st.selected === seg.id || (st.dragging && seg.id === 'bath');
    const hov = st.hovered === seg.id;
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    if (sel) {
      ctx.strokeStyle = '#2563EB';
      ctx.lineWidth = 5.5;
    } else if (hov) {
      ctx.strokeStyle = '#3B82F6';
      ctx.lineWidth = 5;
    } else {
      ctx.strokeStyle = '#EA580C';
      ctx.lineWidth = 4;
      ctx.setLineDash([8, 5]);
    }
    ctx.stroke();
    ctx.setLineDash([]);
    if (p >= 1) {
      for (const e of [a, b]) {
        const big = sel && (seg.id !== 'bath' || e === b);
        ctx.beginPath();
        ctx.arc(e.x, e.y, big ? 6.5 : 4, 0, Math.PI * 2);
        if (big && st.dragging) {
          ctx.fillStyle = 'rgba(37,99,235,0.2)';
          ctx.beginPath();
          ctx.arc(e.x, e.y, 11, 0, Math.PI * 2);
          ctx.fill();
          ctx.beginPath();
          ctx.arc(e.x, e.y, 6.5, 0, Math.PI * 2);
        }
        ctx.fillStyle = '#FFFFFF';
        ctx.fill();
        ctx.lineWidth = 2;
        ctx.strokeStyle = sel ? '#2563EB' : '#EA580C';
        ctx.stroke();
      }
    }
    if (st.dragging && seg.id === 'bath') {
      const len = Math.hypot(seg.b.x - seg.a.x, seg.b.y - seg.a.y);
      pill(ctx, `${len.toFixed(2)} м`, (a.x + b.x) / 2 + 34, (a.y + b.y) / 2, '#2563EB', '#FFFFFF');
    }
    ctx.restore();
  }
  // Найденные проёмы: дверь — бирюзовая, окно — голубая пунктирная
  if (st.openingsAlpha > 0.01) {
    ctx.save();
    ctx.globalAlpha = st.openingsAlpha;
    for (const op of floor.openings) {
      const { a, b } = openingEnds(floor, op);
      const pa = toPx(v, a);
      const pb = toPx(v, b);
      const color = op.type === 'door' ? '#0E7490' : '#0284C7';
      ctx.beginPath();
      ctx.moveTo(pa.x, pa.y);
      ctx.lineTo(pb.x, pb.y);
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 7;
      ctx.stroke();
      ctx.strokeStyle = color;
      ctx.lineWidth = 3;
      ctx.setLineDash(op.type === 'window' ? [3, 3] : []);
      ctx.stroke();
      ctx.setLineDash([]);
      for (const e of [pa, pb]) {
        ctx.beginPath();
        ctx.arc(e.x, e.y, 3, 0, Math.PI * 2);
        ctx.fillStyle = color;
        ctx.fill();
      }
    }
    ctx.restore();
  }
}

/** Применённые стены модели, помещения с площадями и проёмы */
function drawModel(
  ctx: CanvasRenderingContext2D,
  v: PlanView,
  floor: FloorData,
  rooms: RoomPolygon[],
  alpha: number,
  labels = true,
): void {
  if (alpha <= 0.01) return;
  ctx.save();
  ctx.globalAlpha = alpha;
  for (const room of rooms) {
    ctx.beginPath();
    room.vertices.forEach((p, i) => {
      const q = toPx(v, p);
      if (i === 0) ctx.moveTo(q.x, q.y);
      else ctx.lineTo(q.x, q.y);
    });
    ctx.closePath();
    ctx.fillStyle = 'rgba(37,99,235,0.10)';
    ctx.fill();
  }
  ctx.strokeStyle = '#22324A';
  ctx.lineCap = 'square';
  for (const w of floor.walls) {
    const a = toPx(v, w.start);
    const b = toPx(v, w.end);
    ctx.lineWidth = Math.max(3, w.thicknessMeters * v.s);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(b.x, b.y);
    ctx.stroke();
  }
  ctx.lineCap = 'butt';
  for (const op of floor.openings) {
    const w = floor.walls.find((x) => x.id === op.wallId)!;
    const { a, b, u } = openingEnds(floor, op);
    const pa = toPx(v, a);
    const pb = toPx(v, b);
    ctx.strokeStyle = op.type === 'door' ? '#F5F8FB' : '#BFDBFE';
    ctx.lineWidth = Math.max(3, w.thicknessMeters * v.s) + 1;
    ctx.beginPath();
    ctx.moveTo(pa.x, pa.y);
    ctx.lineTo(pb.x, pb.y);
    ctx.stroke();
    if (op.type === 'door') {
      ctx.strokeStyle = '#64748B';
      ctx.lineWidth = 1.2;
      const a0 = Math.atan2(u.y, u.x);
      ctx.beginPath();
      ctx.moveTo(pa.x, pa.y);
      ctx.arc(pa.x, pa.y, op.widthMeters * v.s, a0, a0 + Math.PI / 2);
      ctx.stroke();
    }
  }
  if (labels) {
    for (const room of rooms) {
      const q = toPx(v, room.labelPoint);
      const area = room.areaMetersSq ?? 0;
      pill(ctx, `≈ ${area.toFixed(1).replace('.', ',')} м²`, q.x, q.y, '#FFFFFF', '#1E3A8A', undefined, '#BFD3EA');
    }
  }
  ctx.restore();
}

function drawObjects(
  ctx: CanvasRenderingContext2D,
  v: PlanView,
  objects: FloorObject[],
  equipment: OfficeItem[],
  alphaOf: (id: string) => number,
): void {
  for (const obj of objects) {
    const a = alphaOf(obj.id);
    if (a <= 0.01) continue;
    const spec = getCatalogItem(obj.kind);
    const p = toPx(v, obj.position);
    ctx.save();
    ctx.globalAlpha = a;
    ctx.translate(p.x, p.y);
    ctx.rotate(obj.rotationRadians);
    drawPlanSymbol(ctx, obj.kind, obj.widthMeters * v.s, obj.depthMeters * v.s, {
      fill: spec.planFill,
      stroke: spec.planStroke,
      accent: spec.modelColor,
      lineWidth: 1.5,
    });
    ctx.restore();
  }
  for (const it of equipment) {
    const p = toPx(v, P(it.x, it.y));
    ctx.save();
    ctx.translate(p.x, p.y);
    ctx.rotate(it.rot);
    drawOfficeSymbol(ctx, it, v.s);
    ctx.restore();
  }
}

// ---------------------------------------------------------------------------
// DOM «окна приложения»
// ---------------------------------------------------------------------------

const ICON_CHECK = '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';
const ICON_FILE =
  '<svg viewBox="0 0 24 24"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M12 17v-6M9.5 13.5 12 11l2.5 2.5"/></svg>';

function px(r: Rect, dx = 0, dy = 0): string {
  return `left:${r.x - dx}px;top:${r.y - dy}px;width:${r.w}px;height:${r.h}px`;
}

function buildDom(frameH: number): string {
  const tools = TOOLS.map(
    (t, i) =>
      `<div class="dm-item" data-tool="${t.id}" style="${px(R.tool(i), 0, TOP_H)}"><span>${t.label}</span><kbd>${t.key}</kbd></div>`,
  ).join('');
  const catalog = CATALOG.map((c, i) => {
    const spec = getCatalogItem(c.kind);
    const size = `${spec.defaultWidthMeters}×${spec.defaultDepthMeters} м`;
    return `<div class="dm-item dm-cat" data-cat="${c.kind}" style="${px(R.catalog(i), 0, TOP_H)}"><span>${c.label}</span><kbd>${size}</kbd></div>`;
  }).join('');
  return `
  <div class="dm-top">
    <div class="dm-logo"><i></i>RoomForge</div>
    <div class="dm-file" data-ref="file">/ office-plan</div>
    <div class="dm-links" data-ref="links"><span>Пустой план</span><span>Открыть файл</span></div>
    <div class="dm-views" data-ref="views">
      <b data-view="0" style="${px(R.view(0))}">2D План</b><b data-view="1" style="${px(R.view(1))}">2D + 3D</b><b data-view="2" style="${px(R.view(2))}">3D Вид</b>
    </div>
    <div class="dm-save" data-ref="save" style="${px(R.save)}">Сохранить</div>
  </div>
  <div class="dm-left" data-ref="left" style="height:${frameH - TOP_H}px">
    <div class="dm-label" style="top:${58 - TOP_H}px">Инструменты</div>
    ${tools}
    <div class="dm-label" style="top:${236 - TOP_H}px">Подложка PDF</div>
    <div class="dm-btn" data-ref="autoCal" style="${px(R.autoCal, 0, TOP_H)}">Автокалибровка</div>
    <div class="dm-label" style="top:${296 - TOP_H}px">Фильтр распознавания</div>
    <div class="dm-seg" style="${px(R.filter, 0, TOP_H)}"><span>Строгий</span><span class="on">Баланс</span><span>Подробно</span></div>
    <div class="dm-btn dm-dark" data-ref="recognize" style="${px(R.recognize, 0, TOP_H)}">Распознать стены</div>
    <div class="dm-label" style="top:${402 - TOP_H}px">Каталог · мебель</div>
    ${catalog}
  </div>
  <div class="dm-center" data-ref="center">
    <canvas data-ref="plan"></canvas>
    <canvas data-ref="view3d" class="dm-3d"></canvas>
    <div class="dm-notice" data-ref="notice">${ICON_CHECK}<span></span></div>
  </div>
  <div class="dm-right" data-ref="right" style="height:${frameH - TOP_H}px">
    <div data-ref="summary">
      <h4>Сводка этажа</h4>
      <div class="dm-label">Масштаб и единицы</div>
      <div class="dm-row"><span>Состояние</span><b data-ref="calState">Не откалиброван</b></div>
      <div class="dm-row"><span>Коэффициент</span><b class="mono" data-ref="calK">—</b></div>
      <div class="dm-cards"><div><b data-ref="nWalls">0</b><span>Стен</span></div><div><b data-ref="nOpen">0</b><span>Проёмов</span></div><div><b data-ref="nObj">0</b><span>Объектов</span></div></div>
      <div class="dm-label" data-ref="roomsTitle">Замкнутые помещения (0)</div>
      <div data-ref="rooms"></div>
    </div>
    <div data-ref="review">
      <h4>Предварительное распознавание</h4>
      <div class="dm-hint"><b>Клик по стене</b> — выделить, <b>Delete</b> — удалить.<br><b>Точки на концах</b> — перетаскивайте, чтобы сдвинуть конец стены.</div>
      <div class="dm-cards dm-review-cards"><div><b data-ref="rvTotal">0</b><span>Итого стен</span></div><div><b class="green">+0</b><span>Добавлено</span></div><div><b data-ref="rvDel">0</b><span>Удалено</span></div></div>
      <div class="dm-apply" data-ref="apply" style="${px(R.apply, FRAME_W - RIGHT_W, TOP_H)}"><span data-ref="applyText">Подтвердить и применить</span></div>
      <div class="dm-cancel" style="${px({ ...R.apply, y: R.apply.y + 44, h: 32 }, FRAME_W - RIGHT_W, TOP_H)}">Отменить распознавание</div>
    </div>
  </div>
  <div class="dm-start" data-ref="start">
    <h3>От скана PDF до<br>3D-модели этажа</h3>
    <p>Загрузите страницу чертежа, проверьте масштаб, уточните стены и расставьте оборудование. Файлы обрабатываются локально в браузере.</p>
    <div class="dm-primary" data-ref="startBtn" style="${px(R.startBtn, 0, TOP_H)}">${ICON_FILE}<span>Загрузить PDF-чертёж</span></div>
    <div class="dm-small" style="top:${R.startBtn.y - TOP_H + 60}px">Многостраничные PDF до 25 МБ с выбором нужного листа</div>
    <div class="dm-preview"><canvas data-ref="preview"></canvas><span>office-plan.pdf · лист 2</span></div>
  </div>
  <div class="dm-modal-bg" data-ref="modal">
    <div class="dm-modal" style="${px(MODAL)}">
      <div class="dm-modal-h">${ICON_FILE}<div><b>Выбор страницы PDF (office-plan.pdf)</b><span>Страниц: 2. В проект сохраняется только выбранный лист.</span></div></div>
      <div class="dm-thumb" data-ref="thumb0" style="${px(R.thumb(0), MODAL.x, MODAL.y)}"><canvas data-ref="thumbC0"></canvas><span>Лист 1</span><em>Выбран</em></div>
      <div class="dm-thumb" data-ref="thumb1" style="${px(R.thumb(1), MODAL.x, MODAL.y)}"><canvas data-ref="thumbC1"></canvas><span>Лист 2</span><em>Выбран</em></div>
      <div class="dm-modal-f"><span data-ref="pageInfo">Выбран лист 1 из 2</span><i>Отмена</i><b data-ref="usePage" style="${px(R.usePage, MODAL.x, MODAL.y)}">Использовать страницу 1</b></div>
    </div>
  </div>
  <div class="dm-toast" data-ref="toast">${ICON_CHECK}<span>Проект сохранён: office-plan.roomforge.json</span></div>
  <div class="dm-key" data-ref="key">Delete</div>
  <div class="dm-ripple" data-ref="ripple"></div>
  <div class="dm-cursor" data-ref="cursor"><svg viewBox="0 0 24 24"><path d="M4 2.5v17.2l4.6-4.4 3.1 7 3.2-1.4-3.1-6.9h6.4z"/></svg></div>`;
}

type Refs = Record<string, HTMLElement>;

/** Записывает в DOM только изменившиеся значения (обновление идёт каждый кадр) */
class Ui {
  private cache = new Map<string, string>();
  constructor(public refs: Refs, private root: HTMLElement) {}
  text(ref: string, value: string): void {
    const key = `t:${ref}`;
    if (this.cache.get(key) === value) return;
    this.cache.set(key, value);
    const el = this.refs[ref];
    const target = el.querySelector(':scope > span') ?? el;
    target.textContent = value;
  }
  html(ref: string, value: string): void {
    const key = `h:${ref}`;
    if (this.cache.get(key) === value) return;
    this.cache.set(key, value);
    this.refs[ref].innerHTML = value;
  }
  cls(el: Element, name: string, on: boolean): void {
    if (el.classList.contains(name) !== on) el.classList.toggle(name, on);
  }
  style(el: HTMLElement, prop: string, value: string): void {
    if (el.style.getPropertyValue(prop) !== value) el.style.setProperty(prop, value);
  }
  all(sel: string): HTMLElement[] {
    return [...this.root.querySelectorAll<HTMLElement>(sel)];
  }
  reset(): void {
    this.cache.clear();
  }
}

// ---------------------------------------------------------------------------
// Плеер роликов
// ---------------------------------------------------------------------------

interface Frame {
  layout: 'start' | 'editor' | 'split';
  tool: ToolId;
  view: number;
  right: 'summary' | 'review';
  notice: string | null;
  cursor: { x: number; y: number };
  clicks: number[];
  t: number;
}

class DemoPlayer {
  private ui: Ui;
  private root: HTMLElement;
  private frameH: number;
  private floor = createApartmentFloor();
  private equipment = createOfficeEquipment();
  private rooms: RoomPolygon[];
  private planCtx: CanvasRenderingContext2D;
  private planSize = { w: 0, h: 0, dpr: 0 };
  private step = 0;
  private startedAt = 0;
  private raf = 0;
  private three: ThreeView | null = null;

  constructor(private frame: HTMLElement) {
    this.frameH = frame.clientHeight || 669;
    this.root = document.createElement('div');
    this.root.className = 'dm';
    this.root.setAttribute('aria-hidden', 'true');
    this.root.innerHTML = buildDom(this.frameH);
    frame.appendChild(this.root);
    const refs: Refs = {};
    this.root.querySelectorAll<HTMLElement>('[data-ref]').forEach((el) => (refs[el.dataset.ref!] = el));
    this.ui = new Ui(refs, this.root);
    this.planCtx = (refs.plan as HTMLCanvasElement).getContext('2d')!;
    this.rooms = detectRooms(this.floor.walls, { metersPerUnit: 1 }).rooms;
    this.drawStatic();
  }

  private get dpr(): number {
    const stageScale = (window as unknown as { __stageScale?: number }).__stageScale ?? 1;
    return Math.min(2.5, Math.max(1, (window.devicePixelRatio || 1) * stageScale));
  }

  /** Миниатюры листов и превью на стартовом экране рисуются один раз */
  private drawStatic(): void {
    const dpr = 2;
    const prep = (c: HTMLCanvasElement, w: number, h: number) => {
      c.width = w * dpr;
      c.height = h * dpr;
      c.style.width = `${w}px`;
      c.style.height = `${h}px`;
      const ctx = c.getContext('2d')!;
      ctx.scale(dpr, dpr);
      return ctx;
    };
    // Лист 1: титульный лист со схемой расположения
    const t0 = prep(this.ui.refs.thumbC0 as HTMLCanvasElement, 138, 98);
    t0.fillStyle = '#fff';
    t0.fillRect(0, 0, 138, 98);
    t0.strokeStyle = '#3B4048';
    t0.lineWidth = 1;
    t0.strokeRect(6, 6, 126, 86);
    t0.fillStyle = '#3B4048';
    t0.fillRect(16, 16, 70, 5);
    t0.fillRect(16, 26, 46, 3);
    t0.strokeRect(70, 40, 50, 36);
    t0.strokeRect(84, 50, 22, 16);
    // Лист 2: план офиса
    const t1 = prep(this.ui.refs.thumbC1 as HTMLCanvasElement, 138, 98);
    t1.fillStyle = '#fff';
    t1.fillRect(0, 0, 138, 98);
    drawPdf(t1, { ox: 20, oy: 18, s: 9.8 }, this.floor, { ...PDF_LIGHT, paper: null });
    t1.strokeStyle = '#3B4048';
    t1.lineWidth = 1;
    t1.strokeRect(6, 4, 126, 90);
    // Превью «Объём» на стартовом экране — тёмная карточка с чертежом
    const pv = prep(this.ui.refs.preview as HTMLCanvasElement, 420, 300);
    pv.fillStyle = '#0F2340';
    pv.fillRect(0, 0, 420, 300);
    pv.strokeStyle = 'rgba(148,184,230,0.12)';
    for (let x = 0; x < 420; x += 21) {
      pv.beginPath();
      pv.moveTo(x + 0.5, 0);
      pv.lineTo(x + 0.5, 300);
      pv.stroke();
    }
    for (let y = 0; y < 300; y += 21) {
      pv.beginPath();
      pv.moveTo(0, y + 0.5);
      pv.lineTo(420, y + 0.5);
      pv.stroke();
    }
    drawPdf(pv, { ox: 60, oy: 56, s: 30 }, this.floor, PDF_DARK);
  }

  setStep(step: number): void {
    this.step = step;
    const on = step > 0;
    this.frame.classList.toggle('demo-on', on);
    if (on) {
      this.clearExtras();
      this.ui.reset();
      this.startedAt = performance.now();
      if (!this.raf) this.raf = requestAnimationFrame(this.tick);
    } else {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
    }
  }

  /** Сбрасывает элементы, которыми пользуется только один ролик (окно выбора листа, тост, клавиша…) */
  private clearExtras(): void {
    const r = this.ui.refs;
    r.modal.classList.remove('show');
    r.toast.classList.remove('show');
    r.key.style.opacity = '0';
    r.save.classList.remove('down');
    r.apply.classList.remove('down');
    r.startBtn.classList.remove('busy');
    this.root.querySelectorAll('[data-cat].on').forEach((el) => el.classList.remove('on'));
  }

  replay(): void {
    if (this.step > 0) this.startedAt = performance.now();
  }

  stop(): void {
    cancelAnimationFrame(this.raf);
    this.raf = 0;
  }

  private tick = (now: number): void => {
    this.raf = requestAnimationFrame(this.tick);
    const demo = DEMOS[this.step - 1];
    if (!demo) return;
    let t = (now - this.startedAt) / 1000;
    if (REDUCED_MOTION) t = demo.duration - 0.01;
    // Ролик проигрывается, держит последний кадр и начинается заново
    if (t > demo.duration + 2.2) {
      this.startedAt = now;
      t = 0;
    }
    t = Math.min(t, demo.duration);
    demo.update(this, t);
  };

  // ----- примитивы, которыми пользуются сценарии -----

  applyFrame(f: Frame): void {
    const { ui } = this;
    const r = ui.refs;
    ui.cls(this.root, 'is-start', f.layout === 'start');
    ui.cls(this.root, 'is-split', f.layout === 'split');
    ui.cls(r.summary, 'hide', f.right !== 'summary');
    ui.cls(r.review, 'hide', f.right !== 'review');
    ui.all('[data-tool]').forEach((el) => ui.cls(el, 'on', el.dataset.tool === f.tool));
    ui.all('[data-view]').forEach((el) => ui.cls(el, 'on', Number(el.dataset.view) === f.view));
    ui.cls(r.notice, 'show', !!f.notice);
    if (f.notice) ui.text('notice', f.notice);
    // Курсор и «нажатие»
    ui.style(r.cursor, 'transform', `translate(${f.cursor.x.toFixed(1)}px, ${f.cursor.y.toFixed(1)}px)`);
    const click = f.clicks.filter((c) => f.t >= c && f.t < c + 0.55).pop();
    ui.cls(r.cursor, 'down', click !== undefined && f.t - click < 0.14);
    if (click !== undefined) {
      const k = (f.t - click) / 0.55;
      ui.style(r.ripple, 'opacity', String((1 - k) * 0.55));
      ui.style(r.ripple, 'transform', `translate(${f.cursor.x}px, ${f.cursor.y}px) scale(${0.3 + k * 1.1})`);
    } else ui.style(r.ripple, 'opacity', '0');
  }

  /** Холст плана под текущую раскладку; возвращает контекст в CSS-пикселях */
  plan(layout: Frame['layout']): { ctx: CanvasRenderingContext2D; w: number; h: number } {
    const w = layout === 'split' ? SPLIT_2D_W : FRAME_W - LEFT_W - RIGHT_W;
    const h = this.frameH - TOP_H;
    const dpr = this.dpr;
    const c = this.ui.refs.plan as HTMLCanvasElement;
    if (this.planSize.w !== w || this.planSize.h !== h || this.planSize.dpr !== dpr) {
      this.planSize = { w, h, dpr };
      c.width = Math.round(w * dpr);
      c.height = Math.round(h * dpr);
      c.style.width = `${w}px`;
      c.style.height = `${h}px`;
    }
    const ctx = this.planCtx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    drawWorkspace(ctx, w, h);
    return { ctx, w, h };
  }

  editorView(): PlanView {
    const w = FRAME_W - LEFT_W - RIGHT_W;
    const h = this.frameH - TOP_H;
    const s = CAL_PX_PER_M;
    return { ox: (w - APT_W * s) / 2, oy: (h - APT_D * s) / 2 + 12, s };
  }

  splitView(): PlanView {
    const h = this.frameH - TOP_H;
    const s = 34;
    return { ox: (SPLIT_2D_W - APT_W * s) / 2, oy: (h - APT_D * s) / 2, s };
  }

  /** Точка плана (м) → координаты кадра */
  planToFrame(v: PlanView, p: Point2D): { x: number; y: number } {
    return { x: LEFT_W + v.ox + p.x * v.s, y: TOP_H + v.oy + p.y * v.s };
  }

  get data() {
    return { floor: this.floor, equipment: this.equipment, rooms: this.rooms, frameH: this.frameH };
  }

  get threeView(): ThreeView {
    if (!this.three) this.three = new ThreeView(this.ui.refs.view3d as HTMLCanvasElement, this.floor, this.equipment);
    return this.three;
  }

  get uiRef(): Ui {
    return this.ui;
  }
}

// ---------------------------------------------------------------------------
// 3D-вид шага 5: та же модель, что в 2D; два стола ставятся по сценарию
// ---------------------------------------------------------------------------

const DESK_A = P(2.6, 0.8);
const DESK_B = P(3.9, 0.8);
const isAt = (p: Point2D, q: Point2D) => Math.abs(p.x - q.x) < 1e-6 && Math.abs(p.y - q.y) < 1e-6;

class ThreeView {
  renderer: THREE.WebGLRenderer;
  scene = new THREE.Scene();
  camera = new THREE.PerspectiveCamera(38, 1, 0.1, 200);
  center: Point2D;
  deskA: THREE.Group;
  deskB: THREE.Group;
  ghost: THREE.Group;
  private size = { w: 0, h: 0, dpr: 0 };

  constructor(
    private canvas: HTMLCanvasElement,
    floor: FloorData,
    equipment: OfficeItem[],
  ) {
    this.renderer = createRenderer(canvas);
    this.renderer.setClearColor(0x4b5b72, 1);
    this.scene.background = new THREE.Color(0x4b5b72);
    this.scene.fog = new THREE.Fog(0x4b5b72, 26, 60);
    const rooms = detectRooms(floor.walls, floor.calibration).rooms;
    const archMats = createArchitecturalMaterials(false, createFloorTileTexture(8));
    const furnMats = createFurnitureMaterials(false);
    const { group, bounds, furnitureGroups } = buildFloorSceneGroup(floor, rooms, null, archMats, furnMats, true);
    this.center = P(bounds.centerX, bounds.centerZ);
    this.scene.add(group);
    addStudioLights(this.scene, 9);
    const iA = floor.objects.findIndex((o) => o.kind === 'desk' && isAt(o.position, DESK_A));
    const iB = floor.objects.findIndex((o) => o.kind === 'desk' && isAt(o.position, DESK_B));
    this.deskA = furnitureGroups[iA];
    this.deskB = furnitureGroups[iB];
    // Оборудование вне каталога; мониторы на ещё не поставленных столах не показываем
    const mats = createOfficeMaterials();
    for (const it of equipment) {
      if (it.kind === 'monitor' && (isAt(P(it.x, it.y), DESK_A) || isAt(P(it.x, it.y), DESK_B))) continue;
      const g = buildOfficeGroup(it, mats, furnMats.shadowDisc);
      g.position.set(it.x - bounds.centerX, 0, it.y - bounds.centerZ);
      g.rotation.y = -it.rot;
      group.add(g);
    }
    // «Призрак» предмета, который тянут из каталога
    this.ghost = new THREE.Group();
    const spec = getCatalogItem('desk');
    const box = new THREE.BoxGeometry(spec.defaultWidthMeters, spec.defaultHeightMeters, spec.defaultDepthMeters);
    const ghostMesh = new THREE.Mesh(
      box,
      new THREE.MeshBasicMaterial({ color: 0x60a5fa, transparent: true, opacity: 0.35, depthWrite: false }),
    );
    ghostMesh.position.y = spec.defaultHeightMeters / 2;
    const edges = new THREE.LineSegments(
      new THREE.EdgesGeometry(box),
      new THREE.LineBasicMaterial({ color: 0x2563eb }),
    );
    edges.position.y = spec.defaultHeightMeters / 2;
    this.ghost.add(ghostMesh, edges);
    this.ghost.visible = false;
    this.scene.add(this.ghost);
  }

  world(p: Point2D): THREE.Vector3 {
    return new THREE.Vector3(p.x - this.center.x, 0, p.y - this.center.y);
  }

  resize(w: number, h: number, dpr: number): void {
    if (this.size.w === w && this.size.h === h && this.size.dpr === dpr) return;
    this.size = { w, h, dpr };
    this.renderer.setPixelRatio(Math.min(dpr, 2));
    this.renderer.setSize(w, h, false);
    this.canvas.style.width = `${w}px`;
    this.canvas.style.height = `${h}px`;
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  setCamera(t: number): void {
    const az = -0.42 + Math.sin(t * 0.35) * 0.06;
    const elev = 0.78;
    const dist = fitDistance(this.camera, 5.6);
    this.camera.position.set(
      Math.sin(az) * Math.cos(elev) * dist,
      Math.sin(elev) * dist,
      Math.cos(az) * Math.cos(elev) * dist,
    );
    this.camera.lookAt(0, 0.3, 0);
    this.camera.updateMatrixWorld();
  }

  /** Точка пола (м плана) → CSS-пиксели 3D-холста */
  project(p: Point2D): { x: number; y: number } {
    const v = this.world(p).project(this.camera);
    return { x: ((v.x + 1) / 2) * this.size.w, y: ((1 - v.y) / 2) * this.size.h };
  }

  render(): void {
    this.renderer.render(this.scene, this.camera);
  }
}

// ---------------------------------------------------------------------------
// Сценарии
// ---------------------------------------------------------------------------

interface Demo {
  duration: number;
  update(p: DemoPlayer, t: number): void;
}

const baseFrame = (t: number, cursor: { x: number; y: number }, clicks: number[]): Frame => ({
  layout: 'editor',
  tool: 'select',
  view: 0,
  right: 'summary',
  notice: null,
  cursor,
  clicks,
  t,
});

function setSummary(p: DemoPlayer, o: { calibrated: boolean; walls: number; openings: number; objects: number; rooms: boolean }): void {
  const ui = p.uiRef;
  ui.text('calState', o.calibrated ? 'Откалиброван (м)' : 'Не откалиброван');
  ui.cls(ui.refs.calState, 'ok', o.calibrated);
  ui.cls(ui.refs.calState, 'warn', !o.calibrated);
  ui.text('calK', o.calibrated ? `${(1 / CAL_PX_PER_M).toFixed(4)} м/ед.` : '—');
  ui.text('nWalls', String(o.walls));
  ui.text('nOpen', String(o.openings));
  ui.text('nObj', String(o.objects));
  const rooms = o.rooms ? p.data.rooms : [];
  ui.text('roomsTitle', `Замкнутые помещения (${rooms.length})`);
  const names = ['Помещение'];
  ui.html(
    'rooms',
    rooms
      .map(
        (r, i) =>
          `<div class="dm-room"><span>${names[0]} ${i + 1}</span><b>≈ ${(r.areaMetersSq ?? 0).toFixed(1).replace('.', ',')} м²</b></div>`,
      )
      .join(''),
  );
}

function buttonState(p: DemoPlayer, ref: 'autoCal' | 'recognize', busy: boolean, label: string): void {
  const ui = p.uiRef;
  ui.cls(ui.refs[ref], 'busy', busy);
  ui.text(ref, label);
}

// ----- Шаг 1. Загрузка PDF -----

const demoUpload: Demo = {
  duration: 8.2,
  update(p, t) {
    const ui = p.uiRef;
    const btn = center(R.startBtn);
    const th1 = center(R.thumb(1));
    const use = center(R.usePage);
    const ev = p.editorView();
    const cursor = pathAt(
      [
        { t: 0, x: 760, y: 560 },
        { t: 0.3, x: 760, y: 560 },
        { t: 1.2, x: btn.x + 30, y: btn.y + 4 },
        { t: 2.3, x: btn.x + 30, y: btn.y + 4 },
        { t: 3.1, x: th1.x + 10, y: th1.y + 10 },
        { t: 3.6, x: th1.x + 10, y: th1.y + 10 },
        { t: 4.4, x: use.x + 20, y: use.y + 4 },
        { t: 5.0, x: use.x + 20, y: use.y + 4 },
        { t: 6.2, x: LEFT_W + ev.ox + 5.4 * ev.s, y: TOP_H + ev.oy + 3.2 * ev.s },
      ],
      t,
    );
    const clicks = [1.3, 3.25, 4.55];
    const inEditor = t >= 4.85;
    const f = baseFrame(t, cursor, clicks);
    f.layout = inEditor ? 'editor' : 'start';
    f.notice = inEditor && t > 5.1 ? 'Загружен лист 2 из 2: office-plan.pdf. Можно задать масштаб и распознать стены.' : null;
    p.applyFrame(f);

    // Стартовый экран и модальное окно выбора листа
    ui.text('startBtn', t >= 1.3 && t < 2.0 ? 'Чтение PDF…' : 'Загрузить PDF-чертёж');
    ui.cls(ui.refs.startBtn, 'busy', t >= 1.3 && t < 2.0);
    const modalOn = t >= 2.0 && t < 4.85;
    ui.cls(ui.refs.modal, 'show', modalOn);
    const page = t >= 3.25 ? 2 : 1;
    ui.cls(ui.refs.thumb0, 'on', page === 1);
    ui.cls(ui.refs.thumb1, 'on', page === 2);
    ui.text('pageInfo', `Выбран лист ${page} из 2`);
    ui.text('usePage', `Использовать страницу ${page}`);
    setSummary(p, { calibrated: false, walls: 0, openings: 0, objects: 0, rooms: false });
    buttonState(p, 'autoCal', false, 'Автокалибровка');
    buttonState(p, 'recognize', false, 'Распознать стены');

    if (inEditor) {
      const { ctx } = p.plan('editor');
      const k = easeOut(span(t, 4.85, 5.4));
      drawPdf(ctx, ev, p.data.floor, PDF_LIGHT, k);
    }
  },
};

// ----- Шаг 2. Масштаб -----

const demoScale: Demo = {
  duration: 8.4,
  update(p, t) {
    const ui = p.uiRef;
    const ev = p.editorView();
    const auto = center(R.autoCal);
    const ruler = center(R.tool(3));
    const a = p.planToFrame(ev, P(0, 0));
    const b = p.planToFrame(ev, P(6, 0));
    const cursor = pathAt(
      [
        { t: 0, x: 640, y: 380 },
        { t: 0.3, x: 640, y: 380 },
        { t: 1.2, x: auto.x + 24, y: auto.y + 4 },
        { t: 3.0, x: auto.x + 24, y: auto.y + 4 },
        { t: 3.8, x: ruler.x - 30, y: ruler.y + 4 },
        { t: 4.2, x: ruler.x - 30, y: ruler.y + 4 },
        { t: 5.0, x: a.x, y: a.y },
        { t: 5.3, x: a.x, y: a.y },
        { t: 6.8, x: b.x, y: b.y },
        { t: 7.4, x: b.x, y: b.y },
        { t: 8.4, x: b.x + 40, y: b.y + 70 },
      ],
      t,
    );
    const clicks = [1.3, 3.95, 5.3, 6.85];
    const found = t >= 2.4;
    const f = baseFrame(t, cursor, clicks);
    f.tool = t >= 3.95 ? 'measure' : 'select';
    f.notice = found
      ? 'Масштаб задан: найден по подписи «2.00 m» у отрезка с засечками на обоих концах.'
      : null;
    p.applyFrame(f);
    buttonState(p, 'autoCal', t >= 1.3 && t < 2.4, t >= 1.3 && t < 2.4 ? 'Поиск масштаба…' : 'Автокалибровка');
    buttonState(p, 'recognize', false, 'Распознать стены');
    setSummary(p, { calibrated: found, walls: 0, openings: 0, objects: 0, rooms: false });

    const { ctx } = p.plan('editor');
    drawPdf(ctx, ev, p.data.floor, PDF_LIGHT);
    // Подсветка найденной масштабной линейки
    const hk = span(t, 1.6, 2.4);
    if (hk > 0) {
      const sb = scaleBar(ev);
      const pulse = 1 + Math.max(0, Math.sin((t - 1.6) * 5)) * 0.06 * (t < 3 ? 1 : 0);
      const cx = (sb.x0 + sb.x1) / 2;
      const w = (sb.x1 - sb.x0 + 34) * pulse;
      const h = 44 * pulse;
      ctx.save();
      ctx.globalAlpha = easeOut(hk);
      roundRect(ctx, cx - w / 2, sb.y - 30, w, h, 8);
      ctx.fillStyle = 'rgba(5,150,105,0.10)';
      ctx.fill();
      ctx.strokeStyle = '#059669';
      ctx.lineWidth = 2;
      ctx.stroke();
      pill(ctx, `2.00 m = ${Math.round(2 * ev.s)} px`, sb.x1 + 78, sb.y - 8, '#059669', '#FFFFFF');
      ctx.restore();
    }
    // Линейка: тянем вдоль стены
    if (t >= 5.3) {
      const k = easeInOut(span(t, 5.3, 6.8));
      const pa = { x: ev.ox, y: ev.oy };
      const pb = { x: ev.ox + 6 * ev.s * k, y: ev.oy };
      const y = pa.y - 16;
      ctx.save();
      ctx.strokeStyle = '#0284C7';
      ctx.lineWidth = 2;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.moveTo(pa.x, pa.y);
      ctx.lineTo(pb.x, pb.y);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.beginPath();
      ctx.moveTo(pa.x, y);
      ctx.lineTo(pb.x, y);
      for (const x of [pa.x, pb.x]) {
        ctx.moveTo(x, y - 6);
        ctx.lineTo(x, y + 6);
      }
      ctx.stroke();
      for (const e of [pa, pb]) {
        ctx.beginPath();
        ctx.arc(e.x, e.y, 4.5, 0, Math.PI * 2);
        ctx.fillStyle = '#FFFFFF';
        ctx.fill();
        ctx.strokeStyle = '#0284C7';
        ctx.stroke();
      }
      pill(ctx, `${(6 * k).toFixed(2)} м`, (pa.x + pb.x) / 2, y - 16, '#0284C7', '#FFFFFF');
      ctx.restore();
    }
  },
};

// ----- Шаг 3. Распознавание стен и проёмов -----

const SWEEP = { from: 1.4, to: 3.6 };

function recognitionProgress(t: number) {
  const k = span(t, SWEEP.from, SWEEP.to);
  const sweepX = lerp(-1.2, APT_W + 0.8, k);
  return {
    sweepX,
    progress: (seg: Seg) => {
      const x0 = Math.min(seg.a.x, seg.b.x);
      const start = SWEEP.from + ((x0 + 1.2) / (APT_W + 2)) * (SWEEP.to - SWEEP.from);
      return easeOut(span(t, start, start + 0.55));
    },
  };
}

const demoRecognize: Demo = {
  duration: 8.0,
  update(p, t) {
    const ui = p.uiRef;
    const ev = p.editorView();
    const rec = center(R.recognize);
    const cursor = pathAt(
      [
        { t: 0, x: 640, y: 330 },
        { t: 0.3, x: 640, y: 330 },
        { t: 1.1, x: rec.x + 20, y: rec.y + 4 },
        { t: 4.4, x: rec.x + 20, y: rec.y + 4 },
        { t: 5.4, x: 560, y: 610 },
      ],
      t,
    );
    const done = t >= 4.0;
    const f = baseFrame(t, cursor, [1.2]);
    f.tool = done ? 'wall-edit' : 'select';
    f.right = done ? 'review' : 'summary';
    f.notice = done
      ? 'Найдено стен: 8, проёмов: 8 (по дуге — 4, по остеклению — 4). Включена «Правка стен».'
      : null;
    p.applyFrame(f);
    const busy = t >= 1.2 && t < 4.0;
    buttonState(p, 'autoCal', false, 'Автокалибровка');
    buttonState(p, 'recognize', busy, busy ? 'Распознавание…' : 'Распознать стены');
    setSummary(p, { calibrated: true, walls: 0, openings: 0, objects: 0, rooms: false });
    ui.text('rvTotal', '8');
    ui.text('rvDel', '0');
    ui.text('applyText', 'Подтвердить и применить (8)');

    const { ctx } = p.plan('editor');
    drawPdf(ctx, ev, p.data.floor, PDF_LIGHT);
    const r = recognitionProgress(t);
    if (t > SWEEP.from) {
      drawProposal(ctx, ev, p.data.floor, {
        progress: r.progress,
        openingsAlpha: easeOut(span(t, 3.4, 4.0)),
        selected: null,
        hovered: null,
        removedAlpha: {},
        shortEnd: SHORT_END,
        dragging: false,
      });
    }
    // Луч сканирования
    if (t > SWEEP.from && t < SWEEP.to + 0.3) {
      const x = ev.ox + r.sweepX * ev.s;
      const g = ctx.createLinearGradient(x - 60, 0, x + 6, 0);
      g.addColorStop(0, 'rgba(59,130,246,0)');
      g.addColorStop(1, 'rgba(59,130,246,0.28)');
      ctx.save();
      ctx.globalAlpha = 1 - span(t, SWEEP.to, SWEEP.to + 0.3);
      ctx.fillStyle = g;
      ctx.fillRect(x - 60, ev.oy - 1.6 * ev.s, 66, (APT_D + 3) * ev.s);
      ctx.fillStyle = '#3B82F6';
      ctx.fillRect(x, ev.oy - 1.6 * ev.s, 2, (APT_D + 3) * ev.s);
      ctx.restore();
    }
  },
};

// ----- Шаг 4. Проверка и применение -----

const demoReview: Demo = {
  duration: 9.6,
  update(p, t) {
    const ui = p.uiRef;
    const ev = p.editorView();
    const fs = p.planToFrame(ev, P(1.6, FALSE_SEG.a.y));
    const se = p.planToFrame(ev, SHORT_END);
    const target = p.planToFrame(ev, P(3.5, APT_D));
    const apply = center(R.apply);
    const cursor = pathAt(
      [
        { t: 0, x: 560, y: 610 },
        { t: 0.2, x: 560, y: 610 },
        { t: 1.1, x: fs.x, y: fs.y },
        { t: 2.4, x: fs.x, y: fs.y },
        { t: 3.3, x: se.x, y: se.y },
        { t: 3.6, x: se.x, y: se.y },
        { t: 4.6, x: target.x, y: target.y },
        { t: 5.0, x: target.x, y: target.y },
        { t: 5.9, x: apply.x + 30, y: apply.y + 4 },
        { t: 6.6, x: apply.x + 30, y: apply.y + 4 },
        { t: 7.6, x: apply.x - 140, y: apply.y + 200 },
      ],
      t,
    );
    const clicks = [1.25, 3.6, 6.1];
    const applied = t >= 6.2;
    const deleted = t >= 1.95;
    const f = baseFrame(t, cursor, clicks);
    f.tool = applied ? 'select' : 'wall-edit';
    f.right = applied ? 'summary' : 'review';
    f.notice = applied
      ? 'Подтверждено и добавлено стен: 7, проёмов: 8. Площади помещений рассчитаны.'
      : null;
    p.applyFrame(f);
    buttonState(p, 'autoCal', false, 'Автокалибровка');
    buttonState(p, 'recognize', false, 'Распознать стены');
    ui.text('rvTotal', deleted ? '7' : '8');
    ui.text('rvDel', deleted ? '1' : '0');
    ui.text('applyText', `Подтвердить и применить (${deleted ? 7 : 8})`);
    ui.cls(ui.refs.apply, 'down', t >= 6.1 && t < 6.25);
    setSummary(p, { calibrated: true, walls: applied ? 7 : 0, openings: applied ? 8 : 0, objects: 0, rooms: applied });
    // Клавиша Delete
    const keyK = span(t, 1.7, 1.8) * (1 - span(t, 2.3, 2.5));
    ui.style(ui.refs.key, 'opacity', String(keyK));
    ui.style(ui.refs.key, 'transform', `translate(${fs.x + 18}px, ${fs.y + 22}px) scale(${0.85 + 0.15 * keyK})`);
    ui.cls(ui.refs.key, 'press', t >= 1.85 && t < 1.97);

    const { ctx } = p.plan('editor');
    const fade = easeOut(span(t, 6.2, 7.0));
    drawPdf(ctx, ev, p.data.floor, PDF_LIGHT, 1 - fade * 0.7);
    const drag = easeInOut(span(t, 3.6, 4.6));
    if (fade < 1) {
      ctx.save();
      ctx.globalAlpha = 1 - fade;
      drawProposal(ctx, ev, p.data.floor, {
        progress: () => 1,
        openingsAlpha: 1,
        selected: t >= 1.25 && !deleted ? 'false' : null,
        hovered: t >= 0.9 && t < 1.25 ? 'false' : null,
        removedAlpha: { false: 1 - span(t, 1.95, 2.25) },
        shortEnd: P(3.5, lerp(SHORT_END.y, APT_D, drag)),
        dragging: t >= 3.6 && t < 5.0,
      });
      ctx.restore();
    }
    drawModel(ctx, ev, p.data.floor, p.data.rooms, fade);
  },
};

// ----- Шаг 5. Оборудование в 3D -----

const demoFurnish: Demo = {
  duration: 10.4,
  update(p, t) {
    const ui = p.uiRef;
    const three = p.threeView;
    const split = t >= 1.25;
    const h = p.data.frameH - TOP_H;
    const w3 = FRAME_W - LEFT_W - SPLIT_2D_W;
    three.resize(w3, h, (window.devicePixelRatio || 1) * ((window as unknown as { __stageScale?: number }).__stageScale ?? 1));
    three.setCamera(t);
    const to3 = (q: Point2D) => {
      const s = three.project(q);
      return { x: LEFT_W + SPLIT_2D_W + s.x, y: TOP_H + s.y };
    };
    const sv = p.splitView();
    const ev = p.editorView();
    const viewBtn = center(R.view(1));
    const cat = center(R.catalog(0));
    const enter3d = P(6.6, 2.6);
    const pA0 = to3(enter3d);
    const pA = to3(DESK_A);
    const pB = p.planToFrame(sv, DESK_B);
    const save = center(R.save);
    const keys: Key[] = [
      { t: 0, x: 600, y: 520 },
      { t: 0.2, x: 600, y: 520 },
      { t: 1.0, x: viewBtn.x, y: viewBtn.y + 4 },
      { t: 1.5, x: viewBtn.x, y: viewBtn.y + 4 },
      { t: 2.3, x: cat.x - 20, y: cat.y + 4 },
      { t: 2.6, x: cat.x - 20, y: cat.y + 4 },
      { t: 3.5, x: pA0.x, y: pA0.y },
    ];
    let cursor = pathAt(keys, t);
    // В 3D курсор ведёт «призрак» стола по полу: позиция считается через проекцию камеры
    let ghostAt: Point2D | null = null;
    if (t >= 3.5 && t < 4.75) {
      const k = easeInOut(span(t, 3.5, 4.6));
      ghostAt = P(lerp(enter3d.x, DESK_A.x, k), lerp(enter3d.y, DESK_A.y, k));
      cursor = to3(ghostAt);
    } else if (t >= 4.75) {
      cursor = pathAt(
        [
          { t: 4.75, x: pA.x, y: pA.y },
          { t: 5.0, x: pA.x, y: pA.y },
          { t: 5.8, x: cat.x - 20, y: cat.y + 4 },
          { t: 6.1, x: cat.x - 20, y: cat.y + 4 },
          { t: 7.0, x: pB.x, y: pB.y },
          { t: 7.4, x: pB.x, y: pB.y },
          { t: 8.2, x: save.x, y: save.y + 4 },
          { t: 9.0, x: save.x, y: save.y + 4 },
          { t: 10.4, x: save.x - 120, y: save.y + 160 },
        ],
        t,
      );
    }
    const clicks = [1.35, 2.5, 4.7, 6.0, 7.15, 8.3];
    const f = baseFrame(t, cursor, clicks);
    f.layout = split ? 'split' : 'editor';
    f.view = split ? 1 : 0;
    f.notice = null;
    p.applyFrame(f);
    buttonState(p, 'autoCal', false, 'Автокалибровка');
    buttonState(p, 'recognize', false, 'Распознать стены');
    const placingA = t >= 2.5 && t < 4.7;
    const placingB = t >= 6.0 && t < 7.15;
    ui.all('[data-cat]').forEach((el) => ui.cls(el, 'on', el.dataset.cat === 'desk' && (placingA || placingB)));
    ui.cls(ui.refs.save, 'down', t >= 8.3 && t < 8.45);
    ui.cls(ui.refs.toast, 'show', t >= 8.45);
    const placedA = t >= 4.7;
    const placedB = t >= 7.15;
    const nObj = p.data.floor.objects.length - 2 + p.data.equipment.length - 2 + (placedA ? 1 : 0) + (placedB ? 1 : 0);
    setSummary(p, { calibrated: true, walls: 7, openings: 8, objects: nObj, rooms: true });

    // 2D-план (в режиме 2D + 3D — левая половина)
    const v = split ? sv : ev;
    const { ctx } = p.plan(split ? 'split' : 'editor');
    drawPdf(ctx, v, p.data.floor, PDF_LIGHT, 0.3);
    drawModel(ctx, v, p.data.floor, p.data.rooms, 1, !split);
    const deskAId = p.data.floor.objects.find((o) => o.kind === 'desk' && isAt(o.position, DESK_A))!.id;
    const deskBId = p.data.floor.objects.find((o) => o.kind === 'desk' && isAt(o.position, DESK_B))!.id;
    const equip = p.data.equipment.filter(
      (it) => !(it.kind === 'monitor' && (isAt(P(it.x, it.y), DESK_A) || isAt(P(it.x, it.y), DESK_B))),
    );
    drawObjects(ctx, v, p.data.floor.objects, equip, (id) =>
      id === deskAId ? easeOut(span(t, 4.7, 4.95)) : id === deskBId ? easeOut(span(t, 7.15, 7.4)) : 1,
    );
    // Призрак стола в 2D, пока курсор ведёт его по плану
    if (placingB && t >= 6.45) {
      const k = easeInOut(span(t, 6.1, 7.0));
      const at = P(lerp(5.0, DESK_B.x, Math.max(0, k)), lerp(2.2, DESK_B.y, Math.max(0, k)));
      const q = toPx(v, at);
      const spec = getCatalogItem('desk');
      ctx.save();
      ctx.fillStyle = 'rgba(96,165,250,0.35)';
      ctx.strokeStyle = '#2563EB';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 3]);
      ctx.fillRect(q.x - (spec.defaultWidthMeters * v.s) / 2, q.y - (spec.defaultDepthMeters * v.s) / 2, spec.defaultWidthMeters * v.s, spec.defaultDepthMeters * v.s);
      ctx.strokeRect(q.x - (spec.defaultWidthMeters * v.s) / 2, q.y - (spec.defaultDepthMeters * v.s) / 2, spec.defaultWidthMeters * v.s, spec.defaultDepthMeters * v.s);
      ctx.restore();
    }
    if (placedA && t < 5.3) {
      const q = toPx(v, DESK_A);
      ctx.save();
      ctx.globalAlpha = 1 - span(t, 4.7, 5.3);
      ctx.strokeStyle = '#2563EB';
      ctx.lineWidth = 3;
      roundRect(ctx, q.x - 30, q.y - 18, 60, 36, 6);
      ctx.stroke();
      ctx.restore();
    }

    // 3D: оба стола «приземляются» в момент установки; призрак — пока предмет тянут
    if (split) {
      const drop = (g: THREE.Group, at: number) => {
        const k = easeOut((t - at) / 0.5);
        g.visible = t >= at;
        g.scale.setScalar(Math.max(0.001, k));
        g.position.y = (1 - k) * 0.8;
      };
      drop(three.deskA, 4.7);
      drop(three.deskB, 7.15);
      three.ghost.visible = !!ghostAt;
      if (ghostAt) three.ghost.position.copy(three.world(ghostAt));
      three.render();
    }
  },
};

const DEMOS: Demo[] = [demoUpload, demoScale, demoRecognize, demoReview, demoFurnish];

// ---------------------------------------------------------------------------
// Подключение к слайду
// ---------------------------------------------------------------------------

function init(): void {
  const canvas = document.querySelector<HTMLCanvasElement>('canvas[data-scene="apartment"]');
  const frame = canvas?.closest<HTMLElement>('.scene-frame');
  const slide = canvas?.closest<HTMLElement>('[data-slide]');
  if (!frame || !slide) return;
  const slideIndex = Number(slide.dataset.slide);
  let player: DemoPlayer | null = null;
  const get = () => (player ??= new DemoPlayer(frame));

  window.addEventListener('solution-step', (e) => {
    const step = (e as CustomEvent).detail?.step ?? 0;
    try {
      get().setStep(step);
    } catch (err) {
      console.warn('RoomForge: ролик недоступен', err);
    }
  });
  window.addEventListener('slidechange', (e) => {
    if ((e as CustomEvent).detail.index !== slideIndex) player?.stop();
  });
  window.addEventListener('scene-replay', (e) => {
    if ((e as CustomEvent).detail?.index === slideIndex) player?.replay();
  });
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
}

