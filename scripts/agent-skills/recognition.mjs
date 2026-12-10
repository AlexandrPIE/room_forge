import { parseArgs } from 'node:util'
import { performance } from 'node:perf_hooks'
import assert from 'node:assert/strict'
import { cpus } from 'node:os'
import { detectWallsFromImageData } from '../../src/recognition/wallDetector.ts'

const { values } = parseArgs({ options: { json: { type: 'boolean' }, runs: { type: 'string', default: '25' } } })
const runs = Number(values.runs)
assert.ok(Number.isInteger(runs) && runs >= 20 && runs <= 500, '--runs 20..500')

function fixture(name) {
  const scale = name === 'resolution' ? 0.5 : 1
  const width = 480 * scale, height = 320 * scale
  const rgba = new Uint8ClampedArray(width * height * 4).fill(255)
  function pixel(x, y, gray) {
    if (x >= 0 && y >= 0 && x < width && y < height) rgba.fill(gray, 4 * (y * width + x), 4 * (y * width + x) + 3)
  }
  function stroke([x, y, u, v], thickness, gray) {
    const steps = Math.ceil(Math.hypot(u - x, v - y) * scale)
    const radius = Math.max(0, Math.round(thickness * scale / 2))
    for (let i = 0; i <= steps; i++) {
      const px = Math.round((x + (u - x) * i / steps) * scale)
      const py = Math.round((y + (v - y) * i / steps) * scale)
      for (let dy = -radius; dy <= radius; dy++)
        for (let dx = -radius; dx <= radius; dx++) pixel(px + dx, py + dy, gray)
    }
  }
  const truth = [[80,70,400,70], [400,70,400,250], [80,250,400,250], [80,70,80,250]]
  if (name === 'diagonal') truth.push([80,70,400,250])
  for (const line of truth) stroke(line, name === 'thin' ? 2 : 8, name === 'contrast' ? 190 : 20)
  if (name === 'gap') stroke([230,70,245,70], 10, 255)
  if (name === 'ruler') {
    stroke([80,290,300,290], 2, 60)
    for (let x = 80; x <= 300; x += 20) stroke([x,282,x,290], 2, 60)
  }
  // Stroke glyphs H and I, plus an unlabelled interior rectangular symbol.
  if (name === 'labels') {
    for (const line of [[130,120,130,135],[139,120,139,135],[130,128,139,128],[146,120,146,135]]) stroke(line, 2, 30)
  }
  if (name === 'symbol') {
    for (const line of [[150,130,200,130],[150,150,200,150],[150,130,150,150],[200,130,200,150]]) stroke(line, 2, 30)
  }
  let seed = 4701
  if (name === 'noise') {
    for (let i = 0; i < width * height / 50; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      const index = Math.floor(seed / 2 ** 32 * width * height)
      pixel(index % width, Math.floor(index / width), 35)
    }
  }
  // A stroke drawn at pixel index p covers [p, p + 1): its centreline in source units is (p + 0.5) / scale.
  const axisTruth = truth.map(line => line.map(v => (Math.round(v * scale) + 0.5) / scale))
  return { truth: axisTruth, input: { rgba, width, height, originalWidthPx: 480, originalHeightPx: 320 } }
}
function error(a, b) {
  const direct = Math.max(Math.hypot(a[0]-b[0], a[1]-b[1]), Math.hypot(a[2]-b[2], a[3]-b[3]))
  const reverse = Math.max(Math.hypot(a[0]-b[2], a[1]-b[3]), Math.hypot(a[2]-b[0], a[3]-b[1]))
  return Math.min(direct, reverse)
}
function score(predicted, truth) {
  const edges = predicted.map(p => truth.map((t, i) => ({ i, distance: error(p,t) }))
    .filter(edge => edge.distance <= 12).sort((a,b) => a.distance - b.distance))
  const owner = new Map()
  function augment(p, seen) {
    for (const { i } of edges[p]) {
      if (seen.has(i)) continue
      seen.add(i)
      if (!owner.has(i) || augment(owner.get(i), seen)) {
        owner.set(i, p)
        return true
      }
    }
    return false
  }
  predicted.forEach((_, i) => augment(i, new Set()))
  const tp = owner.size, fp = predicted.length - tp, fn = truth.length - tp
  const errors = [...owner].map(([i,p]) => error(predicted[p], truth[i]))
  return { tp, fp, fn, precision: predicted.length ? tp / predicted.length : null,
    recall: tp / truth.length, f1: 2 * tp / (2 * tp + fp + fn),
    meanEndpointMaxPx: tp ? errors.reduce((a,b) => a+b, 0) / tp : null }
}
const sample = [0,0,100,0]
assert.equal(score([sample,sample], [sample]).fp, 1)
assert.equal(score([[100,0,0,0]], [sample]).tp, 1)
assert.equal(score([[0,13,100,13]], [sample]).tp, 0)

const rows = []
for (const name of ['clean','thin','resolution','noise','gap','ruler','labels','symbol','contrast','diagonal']) {
  const { input, truth } = fixture(name)
  const { segments } = detectWallsFromImageData(input) // warm up, outside timed region
  const quality = score(segments.map(s => [s.start.x,s.start.y,s.end.x,s.end.y]), truth)
  const times = []
  for (let i = 0; i < runs; i++) {
    const start = performance.now()
    detectWallsFromImageData(input)
    times.push(performance.now() - start)
  }
  times.sort((a,b) => a-b)
  const medianMs = (times[Math.floor((runs-1)/2)] + times[Math.floor(runs/2)]) / 2
  rows.push({ name, width: input.width, height: input.height, ...quality, medianMs, p95Ms: times[Math.ceil(runs*0.95)-1] })
}
const report = { dataset: 'synthetic-v1', mode: 'balanced', seed: 4701, runs, cpu: cpus()[0]?.model, node: process.version, rows }
if (values.json) console.log(JSON.stringify(report, null, 2))
else { console.log(report.dataset, report.mode, report.cpu, report.node, runs, 'runs'); console.table(rows) }
if (rows[0].f1 !== 1) process.exitCode = 1
