/**
 * Бенчмарк распознавания стен и проёмов «до / после» на синтетических планах
 * (`src/recognition/syntheticPlans.ts`).
 *
 * «После» — текущий `src/recognition/wallDetector.ts`; «до» — та же функция из git-ревизии
 * `--baseline-rev` (по умолчанию 537789a), извлечённая во временный каталог.
 *
 * Запуск:
 *   npx tsx scripts/recognition-benchmark.ts [--sensitivity=strict|balanced|detailed]
 *     [--no-baseline] [--baseline-rev=<rev>] [--runs=N] [--plan=<id>] [--json] [--dump-dir=<dir>]
 *
 * Переменная окружения ROOMFORGE_BENCH_AFTER=baseline подменяет «после» базовой версией
 * (проверка самого стенда, пока текущий детектор не собирается).
 *
 * Код возврата 1 (кроме --no-baseline), если итоговый F1 стен «после» ниже, чем «до»,
 * или на каком-либо плане упали F1 стен или число совпавших помещений.
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import zlib from 'node:zlib';
import { detectRooms, pointInPolygon } from '../src/geometry/rooms';
import type {
  Point2D,
  RecognitionMode,
  RecognitionProposal,
  RoomPolygon,
  Wall,
} from '../src/model/types';
import { buildSyntheticPlans, type SyntheticPlan } from '../src/recognition/syntheticPlans';

interface DetectorInput {
  rgba: Uint8ClampedArray;
  width: number;
  height: number;
  originalWidthPx: number;
  originalHeightPx: number;
  mode?: RecognitionMode;
}
type DetectFn = (input: DetectorInput) => RecognitionProposal;

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DETECTOR_PATH = 'src/recognition/wallDetector.ts';

// ---------------------------------------------------------------------------
// Аргументы
// ---------------------------------------------------------------------------

const { values: args } = parseArgs({
  options: {
    sensitivity: { type: 'string', default: 'balanced' },
    'no-baseline': { type: 'boolean', default: false },
    'baseline-rev': { type: 'string', default: '537789a' },
    runs: { type: 'string', default: '3' },
    plan: { type: 'string' },
    json: { type: 'boolean', default: false },
    'dump-dir': { type: 'string' },
  },
  strict: true,
});

const mode = args.sensitivity as RecognitionMode;
if (!['strict', 'balanced', 'detailed'].includes(mode)) {
  console.error(`Неизвестная чувствительность «${args.sensitivity}»: ожидается strict | balanced | detailed.`);
  process.exit(2);
}
const runs = Number(args.runs);
if (!Number.isInteger(runs) || runs < 1 || runs > 100) {
  console.error('--runs должно быть целым числом от 1 до 100.');
  process.exit(2);
}
const withBaseline = !args['no-baseline'];
const baselineRev = args['baseline-rev'] ?? '537789a';

// ---------------------------------------------------------------------------
// Загрузка детекторов
// ---------------------------------------------------------------------------

function git(argv: string[]): string {
  return execFileSync('git', argv, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

/** Извлекает файл ревизии и рекурсивно все его относительные импорты во временный каталог */
function extractFromGit(rev: string, repoPath: string, destRoot: string, seen: Set<string>): void {
  if (seen.has(repoPath)) return;
  seen.add(repoPath);
  const source = git(['show', `${rev}:${repoPath}`]);
  const dest = path.join(destRoot, repoPath);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  fs.writeFileSync(dest, source);
  const importRe = /(?:from|import)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g;
  for (const match of source.matchAll(importRe)) {
    const base = path.posix.normalize(path.posix.join(path.posix.dirname(repoPath), match[1]));
    const candidates = /\.[cm]?[jt]sx?$/.test(base)
      ? [base]
      : [`${base}.ts`, `${base}.tsx`, `${base}/index.ts`, base];
    for (const candidate of candidates) {
      try {
        git(['cat-file', '-e', `${rev}:${candidate}`]);
        extractFromGit(rev, candidate, destRoot, seen);
        break;
      } catch {
        // пробуем следующий вариант расширения
      }
    }
  }
}

async function loadBaseline(rev: string): Promise<{ detect: DetectFn; hash: string }> {
  const hash = git(['rev-parse', '--short', rev]).trim();
  const destRoot = path.join(os.tmpdir(), `roomforge-baseline-${hash}`);
  extractFromGit(hash, DETECTOR_PATH, destRoot, new Set());
  const mod = (await import(pathToFileURL(path.join(destRoot, DETECTOR_PATH)).href)) as {
    detectWallsFromImageData: DetectFn;
  };
  return { detect: (input) => mod.detectWallsFromImageData(input), hash };
}

async function loadCurrent(): Promise<DetectFn> {
  const mod = (await import('../src/recognition/wallDetector')) as unknown as {
    detectWallsFromImageData: DetectFn;
  };
  return (input) => mod.detectWallsFromImageData(input);
}

// ---------------------------------------------------------------------------
// Метрики
// ---------------------------------------------------------------------------

interface Segment {
  start: Point2D;
  end: Point2D;
}

const dist = (a: Point2D, b: Point2D) => Math.hypot(a.x - b.x, a.y - b.y);

/** Ошибки концов в лучшем из двух направлений: [максимальная, средняя] */
function endpointErrors(det: Segment, truth: Segment): { max: number; mean: number } {
  const d1 = [dist(det.start, truth.start), dist(det.end, truth.end)];
  const d2 = [dist(det.start, truth.end), dist(det.end, truth.start)];
  const best = Math.max(...d1) <= Math.max(...d2) ? d1 : d2;
  return { max: Math.max(...best), mean: (best[0] + best[1]) / 2 };
}

/**
 * Паросочетание максимальной мощности (алгоритм Куна).
 * edges[i] — допустимые правые вершины для левой вершины i (в порядке предпочтения).
 * Возвращает owner: правая вершина -> левая.
 */
function maxMatching(edges: number[][]): Map<number, number> {
  const owner = new Map<number, number>();
  const augment = (left: number, seen: Set<number>): boolean => {
    for (const right of edges[left]) {
      if (seen.has(right)) continue;
      seen.add(right);
      const current = owner.get(right);
      if (current === undefined || augment(current, seen)) {
        owner.set(right, left);
        return true;
      }
    }
    return false;
  };
  for (let i = 0; i < edges.length; i++) augment(i, new Set());
  return owner;
}

interface WallScore {
  tp: number;
  fp: number;
  fn: number;
  precision: number | null;
  recall: number | null;
  f1: number;
  meanEndpointErrorPx: number | null;
  meanThicknessErrorPx: number | null;
}

function scoreWalls(plan: SyntheticPlan, proposal: RecognitionProposal): WallScore {
  const segs = proposal.segments;
  const edges = segs.map((seg) =>
    plan.walls
      .map((truth, i) => ({ i, e: endpointErrors(seg, truth), tol: Math.max(10, 1.5 * truth.thicknessPx) }))
      .filter((c) => c.e.max <= c.tol)
      .sort((a, b) => a.e.max - b.e.max)
      .map((c) => c.i),
  );
  const owner = maxMatching(edges);
  const tp = owner.size;
  const fp = segs.length - tp;
  const fn = plan.walls.length - tp;
  let endSum = 0;
  let thickSum = 0;
  for (const [truthIndex, segIndex] of owner) {
    const truth = plan.walls[truthIndex];
    const seg = segs[segIndex];
    endSum += endpointErrors(seg, truth).mean;
    thickSum += Math.abs(seg.estimatedThicknessPx - truth.thicknessPx);
  }
  return {
    tp,
    fp,
    fn,
    precision: segs.length ? tp / segs.length : null,
    recall: plan.walls.length ? tp / plan.walls.length : null,
    f1: tp + fp + fn ? (2 * tp) / (2 * tp + fp + fn) : 1,
    meanEndpointErrorPx: tp ? endSum / tp : null,
    meanThicknessErrorPx: tp ? thickSum / tp : null,
  };
}

interface OpeningScore {
  truth: number;
  detected: number;
  matched: number;
  typeCorrect: number;
  precision: number | null;
  recall: number | null;
  typeAccuracy: number | null;
}

function detectedOpeningPoints(proposal: RecognitionProposal) {
  const byId = new Map(proposal.segments.map((s) => [s.id, s]));
  const out: { point: Point2D; type: string }[] = [];
  for (const o of proposal.openings ?? []) {
    const seg = byId.get(o.segmentId);
    if (!seg) continue;
    const t = o.positionRatio;
    out.push({
      point: { x: seg.start.x + (seg.end.x - seg.start.x) * t, y: seg.start.y + (seg.end.y - seg.start.y) * t },
      type: o.type,
    });
  }
  return out;
}

function scoreOpenings(plan: SyntheticPlan, proposal: RecognitionProposal): OpeningScore {
  const detected = detectedOpeningPoints(proposal);
  const edges = detected.map((d) =>
    plan.openings
      .map((truth, i) => ({ i, d: dist(d.point, truth.center), tol: Math.max(12, 0.5 * truth.widthPx) }))
      .filter((c) => c.d <= c.tol)
      .sort((a, b) => a.d - b.d)
      .map((c) => c.i),
  );
  const owner = maxMatching(edges);
  let typeCorrect = 0;
  for (const [truthIndex, detIndex] of owner) {
    if (plan.openings[truthIndex].type === detected[detIndex].type) typeCorrect++;
  }
  const matched = owner.size;
  return {
    truth: plan.openings.length,
    detected: detected.length,
    matched,
    typeCorrect,
    precision: detected.length ? matched / detected.length : null,
    recall: plan.openings.length ? matched / plan.openings.length : null,
    typeAccuracy: matched ? typeCorrect / matched : null,
  };
}

const ROOM_CALIBRATION = { metersPerUnit: 0.01 };

function toWalls(lines: Segment[]): Wall[] {
  return lines.map((l, i) => ({
    id: `w${i}`,
    start: { x: l.start.x, y: l.start.y },
    end: { x: l.end.x, y: l.end.y },
    thicknessMeters: 0.15,
    heightMeters: 3,
  }));
}

function truthRooms(plan: SyntheticPlan): RoomPolygon[] {
  return detectRooms(toWalls(plan.walls), ROOM_CALIBRATION).rooms;
}

interface RoomScore {
  truth: number;
  detected: number;
  matched: number;
  meanAreaErrorPct: number | null;
}

function scoreRooms(truth: RoomPolygon[], proposal: RecognitionProposal): RoomScore {
  const detected = detectRooms(toWalls(proposal.segments), ROOM_CALIBRATION).rooms;
  const used = new Set<number>();
  let matched = 0;
  let errSum = 0;
  for (const room of truth) {
    let best = -1;
    let bestErr = Infinity;
    detected.forEach((d, j) => {
      if (used.has(j) || !pointInPolygon(d.labelPoint, room.vertices)) return;
      const err = Math.abs(d.areaSceneSq - room.areaSceneSq) / room.areaSceneSq;
      if (err <= 0.1 && err < bestErr) {
        best = j;
        bestErr = err;
      }
    });
    if (best >= 0) {
      used.add(best);
      matched++;
      errSum += bestErr * 100;
    }
  }
  return { truth: truth.length, detected: detected.length, matched, meanAreaErrorPct: matched ? errSum / matched : null };
}

interface VersionResult {
  error?: string;
  segments: number;
  walls: WallScore;
  openings: OpeningScore;
  rooms: RoomScore;
  medianMs: number;
  proposal: RecognitionProposal;
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function runVersion(detect: DetectFn, plan: SyntheticPlan, rooms: RoomPolygon[]): VersionResult {
  const makeInput = (): DetectorInput => ({
    rgba: new Uint8ClampedArray(plan.rgba),
    width: plan.width,
    height: plan.height,
    originalWidthPx: plan.width,
    originalHeightPx: plan.height,
    mode,
  });
  let proposal: RecognitionProposal;
  let error: string | undefined;
  const times: number[] = [];
  try {
    // Прогрев: результат первого вызова оценивается, время не учитывается
    proposal = detect(makeInput());
    for (let i = 0; i < runs; i++) {
      const input = makeInput();
      const t0 = performance.now();
      detect(input);
      times.push(performance.now() - t0);
    }
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
    proposal = { segments: [], processedWidth: plan.width, processedHeight: plan.height, rawSegmentCount: 0, durationMs: 0 };
  }
  return {
    error,
    segments: proposal.segments.length,
    walls: scoreWalls(plan, proposal),
    openings: scoreOpenings(plan, proposal),
    rooms: scoreRooms(rooms, proposal),
    medianMs: times.length ? median(times) : 0,
    proposal,
  };
}

interface Totals {
  tp: number;
  fp: number;
  fn: number;
  precision: number | null;
  recall: number | null;
  f1: number;
  openingsTruth: number;
  openingsDetected: number;
  openingsMatched: number;
  openingsTypeCorrect: number;
  openingsPrecision: number | null;
  openingsRecall: number | null;
  roomsTruth: number;
  roomsMatched: number;
  totalMs: number;
}

function totalsOf(results: VersionResult[]): Totals {
  const sum = (f: (r: VersionResult) => number) => results.reduce((acc, r) => acc + f(r), 0);
  const tp = sum((r) => r.walls.tp);
  const fp = sum((r) => r.walls.fp);
  const fn = sum((r) => r.walls.fn);
  const oT = sum((r) => r.openings.truth);
  const oD = sum((r) => r.openings.detected);
  const oM = sum((r) => r.openings.matched);
  return {
    tp,
    fp,
    fn,
    precision: tp + fp ? tp / (tp + fp) : null,
    recall: tp + fn ? tp / (tp + fn) : null,
    f1: tp + fp + fn ? (2 * tp) / (2 * tp + fp + fn) : 1,
    openingsTruth: oT,
    openingsDetected: oD,
    openingsMatched: oM,
    openingsTypeCorrect: sum((r) => r.openings.typeCorrect),
    openingsPrecision: oD ? oM / oD : null,
    openingsRecall: oT ? oM / oT : null,
    roomsTruth: sum((r) => r.rooms.truth),
    roomsMatched: sum((r) => r.rooms.matched),
    totalMs: sum((r) => r.medianMs),
  };
}

// ---------------------------------------------------------------------------
// PNG-дамп (минимальный кодировщик RGBA)
// ---------------------------------------------------------------------------

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (const b of buf) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body));
  return Buffer.concat([len, body, crc]);
}

function encodePng(rgba: Uint8ClampedArray, width: number, height: number): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // бит на канал
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (width * 4 + 1)] = 0; // фильтр None
    Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4).copy(raw, y * (width * 4 + 1) + 1);
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

type Color = [number, number, number];

function stamp(img: Uint8ClampedArray, w: number, h: number, x: number, y: number, r: number, c: Color) {
  for (let dy = -r; dy <= r; dy++) {
    for (let dx = -r; dx <= r; dx++) {
      const px = Math.round(x) + dx;
      const py = Math.round(y) + dy;
      if (px < 0 || py < 0 || px >= w || py >= h) continue;
      const o = (py * w + px) * 4;
      img[o] = c[0];
      img[o + 1] = c[1];
      img[o + 2] = c[2];
    }
  }
}

function drawLine(img: Uint8ClampedArray, w: number, h: number, a: Point2D, b: Point2D, r: number, c: Color) {
  const steps = Math.max(1, Math.ceil(dist(a, b) * 2));
  for (let i = 0; i <= steps; i++) {
    stamp(img, w, h, a.x + ((b.x - a.x) * i) / steps, a.y + ((b.y - a.y) * i) / steps, r, c);
  }
}

function drawRing(img: Uint8ClampedArray, w: number, h: number, center: Point2D, radius: number, c: Color) {
  for (let i = 0; i < 64; i++) {
    const a = (i / 64) * Math.PI * 2;
    stamp(img, w, h, center.x + Math.cos(a) * radius, center.y + Math.sin(a) * radius, 0, c);
  }
}

function overlay(plan: SyntheticPlan, proposal: RecognitionProposal): Uint8ClampedArray {
  const { width: w, height: h } = plan;
  const img = new Uint8ClampedArray(plan.rgba);
  // Осветляем подложку, чтобы разметка читалась
  for (let i = 0; i < img.length; i += 4) {
    for (let ch = 0; ch < 3; ch++) img[i + ch] = 255 - (255 - img[i + ch]) * 0.45;
  }
  for (const wall of plan.walls) drawLine(img, w, h, wall.start, wall.end, 1, [0, 170, 60]);
  for (const o of plan.openings) drawRing(img, w, h, o.center, 7, [0, 170, 60]);
  for (const seg of proposal.segments) drawLine(img, w, h, seg.start, seg.end, 0, [220, 30, 30]);
  for (const d of detectedOpeningPoints(proposal)) stamp(img, w, h, d.point.x, d.point.y, 3, [30, 80, 230]);
  return img;
}

// ---------------------------------------------------------------------------
// Основной сценарий
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  let plans = buildSyntheticPlans();
  if (args.plan) {
    plans = plans.filter((p) => p.id === args.plan);
    if (!plans.length) {
      console.error(`План «${args.plan}» не найден. Доступны: ${buildSyntheticPlans().map((p) => p.id).join(', ')}`);
      process.exit(2);
    }
  }

  let baseline: { detect: DetectFn; hash: string } | null = null;
  const afterIsBaseline = process.env.ROOMFORGE_BENCH_AFTER === 'baseline';
  if (withBaseline || afterIsBaseline) {
    try {
      baseline = await loadBaseline(baselineRev);
    } catch (e) {
      console.error(`Не удалось загрузить базовую версию ${baselineRev}: ${e instanceof Error ? e.message : e}`);
      process.exit(2);
    }
  }
  let afterDetect: DetectFn;
  if (afterIsBaseline && baseline) {
    afterDetect = baseline.detect;
  } else {
    try {
      afterDetect = await loadCurrent();
    } catch (e) {
      console.error(
        `Не удалось загрузить текущий ${DETECTOR_PATH}: ${e instanceof Error ? e.message : e}\n` +
          'Для проверки стенда запустите с ROOMFORGE_BENCH_AFTER=baseline.',
      );
      process.exit(2);
    }
  }

  const dumpDir = args['dump-dir'] ? path.resolve(args['dump-dir']) : null;
  if (dumpDir) fs.mkdirSync(dumpDir, { recursive: true });

  const rows: {
    plan: SyntheticPlan;
    truthRooms: number;
    before: VersionResult | null;
    after: VersionResult;
  }[] = [];
  for (const plan of plans) {
    const rooms = truthRooms(plan);
    const before = withBaseline && baseline ? runVersion(baseline.detect, plan, rooms) : null;
    const after = runVersion(afterDetect, plan, rooms);
    rows.push({ plan, truthRooms: rooms.length, before, after });
    if (dumpDir) {
      fs.writeFileSync(path.join(dumpDir, `${plan.id}.png`), encodePng(plan.rgba, plan.width, plan.height));
      fs.writeFileSync(
        path.join(dumpDir, `${plan.id}-overlay.png`),
        encodePng(overlay(plan, after.proposal), plan.width, plan.height),
      );
      if (before) {
        fs.writeFileSync(
          path.join(dumpDir, `${plan.id}-overlay-before.png`),
          encodePng(overlay(plan, before.proposal), plan.width, plan.height),
        );
      }
    }
  }

  const totalsAfter = totalsOf(rows.map((r) => r.after));
  const totalsBefore = withBaseline ? totalsOf(rows.map((r) => r.before as VersionResult)) : null;

  const regressions: string[] = [];
  if (totalsBefore) {
    const eps = 1e-9;
    if (totalsAfter.f1 < totalsBefore.f1 - eps) {
      regressions.push(`итоговый F1 стен снизился: ${fmt(totalsBefore.f1)} -> ${fmt(totalsAfter.f1)}`);
    }
    for (const r of rows) {
      if (!r.before) continue;
      if (r.after.walls.f1 < r.before.walls.f1 - eps) {
        regressions.push(`${r.plan.id}: F1 стен ${fmt(r.before.walls.f1)} -> ${fmt(r.after.walls.f1)}`);
      }
      if (r.after.rooms.matched < r.before.rooms.matched) {
        regressions.push(`${r.plan.id}: помещений найдено ${r.before.rooms.matched} -> ${r.after.rooms.matched}`);
      }
    }
  }

  const strip = (v: VersionResult | null) => {
    if (!v) return null;
    const { proposal, ...rest } = v;
    return { ...rest, openingsDetected: proposal.openings?.length ?? 0 };
  };

  if (args.json) {
    const report = {
      dataset: 'synthetic-plans-v1',
      mode,
      runs,
      baselineRev: baseline ? baseline.hash : null,
      afterIsBaseline,
      node: process.version,
      cpu: os.cpus()[0]?.model ?? null,
      plans: rows.map((r) => ({
        id: r.plan.id,
        titleRu: r.plan.titleRu,
        width: r.plan.width,
        height: r.plan.height,
        truth: { walls: r.plan.walls.length, openings: r.plan.openings.length, rooms: r.truthRooms },
        before: strip(r.before),
        after: strip(r.after),
      })),
      totals: { before: totalsBefore, after: totalsAfter },
      regressions,
    };
    console.log(JSON.stringify(report, null, 2));
  } else {
    printTable(rows, totalsBefore, totalsAfter, baseline?.hash ?? null, afterIsBaseline);
    if (regressions.length) {
      console.log('\nРегрессии относительно базовой версии:');
      for (const r of regressions) console.log(`  - ${r}`);
    } else if (totalsBefore) {
      console.log('\nРегрессий относительно базовой версии нет.');
    }
    if (dumpDir) console.log(`\nPNG-дамп: ${dumpDir}`);
  }

  if (withBaseline && regressions.length) process.exitCode = 1;
}

// ---------------------------------------------------------------------------
// Табличный вывод
// ---------------------------------------------------------------------------

function fmt(v: number | null | undefined, digits = 3): string {
  return v === null || v === undefined ? '—' : v.toFixed(digits);
}

function cellOpen(o: OpeningScore): string {
  if (!o.truth && !o.detected) return '—';
  return `${fmt(o.precision, 2)}/${fmt(o.recall, 2)}`;
}

function cellRooms(r: RoomScore): string {
  return `${r.matched}/${r.truth}`;
}

function printTable(
  rows: { plan: SyntheticPlan; truthRooms: number; before: VersionResult | null; after: VersionResult }[],
  totalsBefore: Totals | null,
  totalsAfter: Totals,
  hash: string | null,
  afterIsBaseline: boolean,
): void {
  const both = totalsBefore !== null;
  const header = both
    ? `Бенчмарк распознавания: режим ${mode}, «до» = ${hash}, «после» = ${afterIsBaseline ? `${hash} (ROOMFORGE_BENCH_AFTER=baseline)` : 'текущий'}, замеров времени: ${runs} (медиана)`
    : `Бенчмарк распознавания: режим ${mode}, только текущая версия, замеров времени: ${runs} (медиана)`;
  console.log(header);

  type Col = { title: string; width: number; get: (r: (typeof rows)[number]) => string };
  const pair = (title: string, width: number, f: (v: VersionResult) => string): Col[] =>
    both
      ? [
          { title: `${title} до`, width, get: (r) => (r.before ? f(r.before) : '—') },
          { title: `${title} после`, width, get: (r) => f(r.after) },
        ]
      : [{ title, width, get: (r) => f(r.after) }];
  const cols: Col[] = [
    { title: 'План', width: 12, get: (r) => r.plan.id },
    { title: 'Ст/Пр/Пм', width: 9, get: (r) => `${r.plan.walls.length}/${r.plan.openings.length}/${r.truthRooms}` },
    ...pair('F1 стен', 8, (v) => fmt(v.walls.f1)),
    ...pair('TP/FP/FN', 9, (v) => `${v.walls.tp}/${v.walls.fp}/${v.walls.fn}`),
    ...pair('Концы px', 8, (v) => fmt(v.walls.meanEndpointErrorPx, 1)),
    ...pair('Проёмы P/R', 10, (v) => cellOpen(v.openings)),
    ...pair('Помещ.', 6, (v) => cellRooms(v.rooms)),
    ...pair('мс', 6, (v) => (v.error ? 'ОШИБКА' : v.medianMs.toFixed(0))),
  ];
  const widths = cols.map((c) => Math.max(c.width, c.title.length));
  const line = (cells: string[]) => cells.map((s, i) => s.padEnd(widths[i])).join('  ');
  console.log(line(cols.map((c) => c.title)));
  console.log(widths.map((w) => '-'.repeat(w)).join('  '));
  for (const r of rows) console.log(line(cols.map((c) => c.get(r))));
  for (const r of rows) {
    if (r.before?.error) console.log(`  ! ${r.plan.id} «до»: ${r.before.error}`);
    if (r.after.error) console.log(`  ! ${r.plan.id} «после»: ${r.after.error}`);
  }

  const t = (x: Totals) =>
    `стены P/R/F1 ${fmt(x.precision)}/${fmt(x.recall)}/${fmt(x.f1)} (TP ${x.tp}, FP ${x.fp}, FN ${x.fn}); ` +
    `проёмы P/R ${fmt(x.openingsPrecision, 2)}/${fmt(x.openingsRecall, 2)} ` +
    `(найдено ${x.openingsDetected}, совпало ${x.openingsMatched}/${x.openingsTruth}, тип верен ${x.openingsTypeCorrect}); ` +
    `помещения ${x.roomsMatched}/${x.roomsTruth}; время ${x.totalMs.toFixed(0)} мс`;
  console.log('\nИтого (микроусреднение):');
  if (totalsBefore) console.log(`  до:    ${t(totalsBefore)}`);
  console.log(`  ${both ? 'после: ' : ''}${t(totalsAfter)}`);
}

await main();
