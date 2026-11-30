import { readFileSync } from 'node:fs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { serializeProject, validateAndParseProject } from '../../src/storage/serializer.ts'
import { MAX_PROJECT_FILE_SIZE_BYTES as limit } from '../../src/model/defaults.ts'

const raw = readFileSync('public/demo/mall-wing.roomforge.json','utf8')
const project = JSON.parse(raw)
test('v1 round trip preserves complete floor and calibration', () => {
  const result = validateAndParseProject(serializeProject(project))
  assert.deepEqual(result, { ok: true, project })
})
function reject(text, pattern) {
  const result = validateAndParseProject(text)
  assert.equal(result.ok, false)
  assert.match(result.error, pattern)
}
test('corrupt syntax and orphan opening', () => {
  reject('{', /JSON/)
  reject(readFileSync('scripts/agent-skills/fixtures/orphan.roomforge.json','utf8'), /несуществующую стену/)
})
for (const [name, mutate, reason] of [
  ['version', p => p.version++, /Версия/], ['missing walls', p => delete p.floor.walls, /массивами/],
  ['wrong type', p => p.floor.calibration.metersPerUnit = '1', /масштаб/],
  ['invalid coordinate', p => p.floor.walls[0].end.x = 1000001, /координаты/],
  ['negative width', p => p.floor.objects[0].widthMeters = -1, /объект/i],
  ...['walls','objects','openings'].map(key => ['duplicate '+key, p => p.floor[key].push(p.floor[key][0]), /дублирующийся/]),
]) test(name, () => {
  const copy = structuredClone(project)
  mutate(copy)
  reject(JSON.stringify(copy), reason)
})
test('actual UTF-8 bytes at file limit and one beyond', () => {
  const exact = raw + ' '.repeat(limit - Buffer.byteLength(raw))
  assert.equal(validateAndParseProject(exact).ok, true)
  reject(exact + ' ', /предел/)
})
test('seed 4129, 64 corrupted individual endpoints', () => {
  let seed = 4129
  for (let i = 0; i < 64; i++) {
    seed = (Math.imul(seed,1664525) + 1013904223) >>> 0
    const copy = structuredClone(project)
    const w = copy.floor.walls[(seed >>> 8) % copy.floor.walls.length]
    w[seed & 1 ? 'start' : 'end'][seed & 2 ? 'x' : 'y'] = 1e6 + seed + 1
    reject(JSON.stringify(copy), /координаты/)
  }
})
