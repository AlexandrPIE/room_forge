import test from 'node:test'
import assert from 'node:assert/strict'
import { detectRooms } from '../../src/geometry/rooms.ts'
import { validateWall } from '../../src/geometry/validation.ts'

const meters = { metersPerUnit: 1 }
function wall(id, x, y, u, v) {
  return { id, start: { x, y }, end: { x: u, y: v }, thicknessMeters: 0.2, heightMeters: 3 }
}
const box = [wall('n', 0, 0, 6, 0), wall('e', 6, 0, 6, 4),
  wall('s', 6, 4, 0, 4), wall('w', 0, 4, 0, 0)]
const divider = wall('partition', 3, 0, 3, 4)
function check(walls, expected, calibration = meters, overlap = false) {
  const { rooms, warnings } = detectRooms(walls, calibration)
  const actual = rooms.map(room => room.areaMetersSq).sort((a, b) => a - b)
  assert.equal(actual.length, expected.length)
  expected.forEach((value, i) => assert.ok(Math.abs(value - actual[i]) < 1e-8, JSON.stringify(actual)))
  assert.equal(warnings.length > 0, overlap)
  return actual
}
for (const [name, walls, expected, overlap] of [
  ['rectangle', box, [24]], ['open chain', box.slice(1), []],
  ['two T junctions', [...box, divider], [12, 12]],
  ['crossing partitions', [...box, divider, wall('cross', 0, 2, 6, 2)], [6, 6, 6, 6]],
  ['duplicate', [...box, { ...box[0], id: 'copy' }], [24], true],
  ['gap within snap', [...box.slice(0, 3), wall('w', 0, 4, 0, 0.02)], [24]],
  ['gap beyond snap', [...box.slice(0, 3), wall('w', 0, 4, 0, 0.08)], []],
]) test(name, () => check(walls, expected, meters, overlap))

test('zero length rejected at mutation boundary', () => {
  assert.equal(validateWall(wall('zero', 1, 1, 1, 1), meters).valid, false)
})
test('recalibration', () => check(box, [6], { metersPerUnit: 0.5 }))
function* permutations(items) {
  if (!items.length) yield []
  for (const item of items) {
    for (const tail of permutations(items.filter(other => other !== item))) yield [item, ...tail]
  }
}
for (const [name, scale, angle, tx, ty] of [
  ['identity', 1, 0, 0, 0], ['translation', 1, 0, 17, -11],
  ['rotation', 1, Math.PI * 37 / 180, 0, 0], ['scale', 2, 0, 0, 0],
]) test(name + ' across 24 wall orders', t => {
  function transform({ x, y }) {
    return { x: tx + scale * (x * Math.cos(angle) - y * Math.sin(angle)),
      y: ty + scale * (x * Math.sin(angle) + y * Math.cos(angle)) }
  }
  const transformed = box.map(w => ({ ...w, start: transform(w.start), end: transform(w.end) }))
  const areas = [...permutations(transformed)].flatMap(order => check(order, [24 * scale ** 2]))
  t.diagnostic(JSON.stringify({ minM2: Math.min(...areas), maxM2: Math.max(...areas), permutations: areas.length }))
})
