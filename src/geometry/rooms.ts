import type {
  FloorCalibration,
  Point2D,
  RoomDetectionResult,
  RoomPolygon,
  Wall,
} from '../model/types';
import { distance2D, projectPointOnSegment, segmentIntersection } from './math';

/**
 * Алгоритм поиска замкнутых помещений по осевым линиям стен:
 * 1. Объединение близких вершин (кластеризация концов стен в пределах допуска).
 * 2. Разбиение пересекающихся стен и T-образных примыканий на ребра планарного графа.
 * 3. Удаление «висячих» рёбер (вершин со степенью <= 1), которые не могут образовывать замкнутый контур.
 * 4. Построение полурёбер (DCEL) и обход минимальных граней (поворот с минимальным внутренним углом).
 * 5. Отсеивание внешней неограниченной грани (с противоположным знаком ориентированной площади)
 *    и вырожденных/незамкнутых циклов.
 * 6. Расчёт площади по формуле шнурования (Shoelace) в м² по осевым линиям стен.
 *
 * Проёмы (двери и окна) хранятся отдельно от стен и не разрывают топологию контура.
 */

interface Vertex {
  id: number;
  x: number;
  y: number;
}

interface HalfEdge {
  id: number;
  from: number;
  to: number;
  twin: number;
  angle: number;
}

/**
 * Ориентированная площадь многоугольника (формула шнурования).
 * В экранных координатах (X вправо, Y вниз) > 0 соответствует обходу по часовой стрелке.
 */
export function signedPolygonArea(vertices: Point2D[]): number {
  const n = vertices.length;
  if (n < 3) return 0;
  let sum = 0;
  for (let i = 0; i < n; i++) {
    const a = vertices[i];
    const b = vertices[(i + 1) % n];
    sum += a.x * b.y - b.x * a.y;
  }
  return 0.5 * sum;
}

export function polygonAreaAbs(vertices: Point2D[]): number {
  return Math.abs(signedPolygonArea(vertices));
}

export function pointInPolygon(point: Point2D, poly: Point2D[]): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i].x;
    const yi = poly[i].y;
    const xj = poly[j].x;
    const yj = poly[j].y;
    const intersect =
      yi > point.y !== yj > point.y &&
      point.x < ((xj - xi) * (point.y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Находит удобную внутреннюю точку для подписи площади помещения.
 * Если центроид находится внутри многоугольника — возвращает его,
 * иначе подбирает точку внутри по сетке ограничивающего прямоугольника (простой pole-of-inaccessibility).
 */
export function computePolygonLabelPoint(poly: Point2D[]): Point2D {
  const n = poly.length;
  if (n === 0) return { x: 0, y: 0 };

  let area2 = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 0; i < n; i++) {
    const a = poly[i];
    const b = poly[(i + 1) % n];
    const cross = a.x * b.y - b.x * a.y;
    area2 += cross;
    cx += (a.x + b.x) * cross;
    cy += (a.y + b.y) * cross;
  }
  if (Math.abs(area2) > 1e-8) {
    const centroid = { x: cx / (3 * area2), y: cy / (3 * area2) };
    if (pointInPolygon(centroid, poly)) {
      return centroid;
    }
  }

  // Fallback для невыпуклых (Г-образных и т. п.) помещений: выбор самой глубокой внутренней точки по сетке
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const v of poly) {
    if (v.x < minX) minX = v.x;
    if (v.x > maxX) maxX = v.x;
    if (v.y < minY) minY = v.y;
    if (v.y > maxY) maxY = v.y;
  }

  let bestPoint = poly[0];
  let bestMargin = -1;
  const steps = 10;
  for (let ix = 1; ix < steps; ix++) {
    for (let iy = 1; iy < steps; iy++) {
      const candidate = {
        x: minX + ((maxX - minX) * ix) / steps,
        y: minY + ((maxY - minY) * iy) / steps,
      };
      if (!pointInPolygon(candidate, poly)) continue;
      let minDist = Infinity;
      for (let i = 0; i < n; i++) {
        const d = projectPointOnSegment(candidate, poly[i], poly[(i + 1) % n]).distance;
        if (d < minDist) minDist = d;
      }
      if (minDist > bestMargin) {
        bestMargin = minDist;
        bestPoint = candidate;
      }
    }
  }
  return bestPoint;
}

/**
 * Проверка коллинеарного перекрытия двух отрезков (неоднозначная топология).
 */
function hasCollinearOverlap(a1: Point2D, a2: Point2D, b1: Point2D, b2: Point2D, tol: number): boolean {
  const d1 = projectPointOnSegment(b1, a1, a2);
  const d2 = projectPointOnSegment(b2, a1, a2);
  if (d1.distance <= tol && d2.distance <= tol) {
    const lo = Math.min(d1.t, d2.t);
    const hi = Math.max(d1.t, d2.t);
    if (hi - lo > 0.05) {
      return true;
    }
  }
  return false;
}

export function detectRooms(
  walls: Wall[],
  calibration: FloorCalibration | null,
): RoomDetectionResult {
  const warnings: string[] = [];
  if (walls.length < 3) {
    return { rooms: [], warnings };
  }

  // Адаптивный допуск склейки вершин: ~0.06 м или ~4 px
  const snapTolerance = calibration ? Math.max(0.04 / calibration.metersPerUnit, 1e-4) : 4;

  // Проверка на дублирующиеся/наложенные друг на друга стены
  let overlappingCount = 0;
  for (let i = 0; i < walls.length; i++) {
    for (let j = i + 1; j < walls.length; j++) {
      if (hasCollinearOverlap(walls[i].start, walls[i].end, walls[j].start, walls[j].end, snapTolerance * 0.5)) {
        overlappingCount++;
      }
    }
  }
  if (overlappingCount > 0) {
    warnings.push(
      'Обнаружены наложенные друг на друга стены: расчёт площади для перекрывающихся участков может быть неточным.',
    );
  }

  // Шаг 1: Собираем точки разбиения для каждой стены (концы + пересечения + T-примыкания)
  const splitParams: number[][] = walls.map(() => [0, 1]);

  for (let i = 0; i < walls.length; i++) {
    const wi = walls[i];
    for (let j = i + 1; j < walls.length; j++) {
      const wj = walls[j];
      const hit = segmentIntersection(wi.start, wi.end, wj.start, wj.end, 1e-5);
      if (hit) {
        splitParams[i].push(hit.tA);
        splitParams[j].push(hit.tB);
      }
      // T-примыкания: конец одной стены лежит рядом с телом другой стены
      for (const endPt of [wj.start, wj.end]) {
        const proj = projectPointOnSegment(endPt, wi.start, wi.end);
        if (proj.distance <= snapTolerance && proj.t > 0.01 && proj.t < 0.99) {
          splitParams[i].push(proj.t);
        }
      }
      for (const endPt of [wi.start, wi.end]) {
        const proj = projectPointOnSegment(endPt, wj.start, wj.end);
        if (proj.distance <= snapTolerance && proj.t > 0.01 && proj.t < 0.99) {
          splitParams[j].push(proj.t);
        }
      }
    }
  }

  // Шаг 2: Реестр вершин с объединением в пределах snapTolerance
  const vertices: Vertex[] = [];
  function getOrCreateVertex(pt: Point2D): number {
    for (const v of vertices) {
      if (distance2D(v, pt) <= snapTolerance) {
        return v.id;
      }
    }
    const id = vertices.length;
    vertices.push({ id, x: pt.x, y: pt.y });
    return id;
  }

  // Шаг 3: Создание уникальных неориентированных рёбер
  const edgeSet = new Set<string>();
  const rawEdges: Array<[number, number]> = [];

  for (let i = 0; i < walls.length; i++) {
    const w = walls[i];
    const params = splitParams[i].sort((a, b) => a - b);
    const deduped: number[] = [];
    for (const t of params) {
      if (deduped.length === 0 || t - deduped[deduped.length - 1] > 1e-4) {
        deduped.push(t);
      }
    }
    for (let k = 0; k < deduped.length - 1; k++) {
      const t0 = deduped[k];
      const t1 = deduped[k + 1];
      const p0 = { x: w.start.x + (w.end.x - w.start.x) * t0, y: w.start.y + (w.end.y - w.start.y) * t0 };
      const p1 = { x: w.start.x + (w.end.x - w.start.x) * t1, y: w.start.y + (w.end.y - w.start.y) * t1 };
      const u = getOrCreateVertex(p0);
      const v = getOrCreateVertex(p1);
      if (u === v) continue;
      const key = u < v ? `${u}:${v}` : `${v}:${u}`;
      if (!edgeSet.has(key)) {
        edgeSet.add(key);
        rawEdges.push([u, v]);
      }
    }
  }

  // Шаг 4: Итеративное удаление висячих рёбер (степень вершины <= 1)
  let activeEdges = rawEdges.slice();
  let pruned = true;
  while (pruned) {
    pruned = false;
    const degree = new Map<number, number>();
    for (const [u, v] of activeEdges) {
      degree.set(u, (degree.get(u) ?? 0) + 1);
      degree.set(v, (degree.get(v) ?? 0) + 1);
    }
    const nextEdges = activeEdges.filter(([u, v]) => (degree.get(u) ?? 0) >= 2 && (degree.get(v) ?? 0) >= 2);
    if (nextEdges.length !== activeEdges.length) {
      activeEdges = nextEdges;
      pruned = true;
    }
  }

  if (activeEdges.length < 3) {
    return { rooms: [], warnings };
  }

  // Шаг 5: Построение полурёбер (DCEL)
  const halfEdges: HalfEdge[] = [];
  const outgoing = new Map<number, number[]>();

  for (const [u, v] of activeEdges) {
    const id1 = halfEdges.length;
    const id2 = id1 + 1;
    const vu = vertices[u];
    const vv = vertices[v];
    halfEdges.push({
      id: id1,
      from: u,
      to: v,
      twin: id2,
      angle: Math.atan2(vv.y - vu.y, vv.x - vu.x),
    });
    halfEdges.push({
      id: id2,
      from: v,
      to: u,
      twin: id1,
      angle: Math.atan2(vu.y - vv.y, vu.x - vv.x),
    });
    if (!outgoing.has(u)) outgoing.set(u, []);
    if (!outgoing.has(v)) outgoing.set(v, []);
    outgoing.get(u)!.push(id1);
    outgoing.get(v)!.push(id2);
  }

  // Сортируем исходящие полурёбра по возрастанию угла
  for (const list of outgoing.values()) {
    list.sort((a, b) => halfEdges[a].angle - halfEdges[b].angle);
  }

  // Для полуребра e=(u->v) следующее полуребро грани выбирается из исходящих из v:
  // ищем twin=(v->u) в отсортированном списке и берём предыдущий элемент по кругу (самый резкий поворот)
  const nextHalfEdge = new Int32Array(halfEdges.length).fill(-1);
  for (const he of halfEdges) {
    const list = outgoing.get(he.to)!;
    const twinIdx = list.indexOf(he.twin);
    const nextIdx = (twinIdx - 1 + list.length) % list.length;
    nextHalfEdge[he.id] = list[nextIdx];
  }

  // Шаг 6: Обход циклов граней
  const visited = new Uint8Array(halfEdges.length);
  const rawFaces: Array<{ vertices: Point2D[]; signedArea: number; vertexIds: number[] }> = [];

  for (let i = 0; i < halfEdges.length; i++) {
    if (visited[i]) continue;
    let curr = i;
    const cycleEdges: number[] = [];
    const cycleVertexIds: number[] = [];
    let guard = 0;
    const maxSteps = halfEdges.length + 2;

    while (!visited[curr] && guard < maxSteps) {
      visited[curr] = 1;
      cycleEdges.push(curr);
      cycleVertexIds.push(halfEdges[curr].from);
      curr = nextHalfEdge[curr];
      guard++;
    }

    if (curr !== i || cycleVertexIds.length < 3) {
      continue;
    }

    // Проверка на вырожденные «мосты» (полуребро и его twin в одном цикле)
    const edgeIdsInCycle = new Set(cycleEdges);
    let hasBridge = false;
    for (const eid of cycleEdges) {
      if (edgeIdsInCycle.has(halfEdges[eid].twin)) {
        hasBridge = true;
        break;
      }
    }
    if (hasBridge) {
      continue;
    }

    const poly = cycleVertexIds.map((vid) => ({ x: vertices[vid].x, y: vertices[vid].y }));
    const sArea = signedPolygonArea(poly);
    rawFaces.push({ vertices: poly, signedArea: sArea, vertexIds: cycleVertexIds });
  }

  // В экранных координатах (X вправо, Y вниз) при выборе (twinIdx - 1) внутренние грани имеют
  // положительную ориентированную площадь, а внешняя (бесконечная) грань — отрицательную.
  const minAreaScene = calibration
    ? 0.1 / (calibration.metersPerUnit * calibration.metersPerUnit)
    : 200;

  const rooms: RoomPolygon[] = [];
  let roomIdx = 1;

  for (const face of rawFaces) {
    if (face.signedArea <= minAreaScene) {
      continue;
    }
    const areaSceneSq = Math.abs(face.signedArea);
    const areaMetersSq = calibration
      ? areaSceneSq * calibration.metersPerUnit * calibration.metersPerUnit
      : null;

    if (areaMetersSq !== null && areaMetersSq < 0.1) {
      continue;
    }

    rooms.push({
      id: `room-${roomIdx++}`,
      vertices: face.vertices,
      labelPoint: computePolygonLabelPoint(face.vertices),
      areaSceneSq,
      areaMetersSq,
    });
  }

  return { rooms, warnings };
}
