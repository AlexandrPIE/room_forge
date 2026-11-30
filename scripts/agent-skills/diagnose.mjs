import { open } from 'node:fs/promises'
import { validateAndParseProject } from '../../src/storage/serializer.ts'
import { MAX_PROJECT_FILE_SIZE_BYTES } from '../../src/model/defaults.ts'

async function diagnose(path) {
  const file = await open(path)
  try {
    const { size } = await file.stat()
    const text = size > MAX_PROJECT_FILE_SIZE_BYTES ? '' : await file.readFile('utf8')
    const result = validateAndParseProject(text, size)
    if (!result.ok) return { status: 'FAIL', path, size, reason: result.error }
    const { floor, version } = result.project
    return { status: 'PASS', path, size, version, walls: floor.walls.length, openings: floor.openings.length,
      objects: floor.objects.length, metersPerUnit: floor.calibration?.metersPerUnit ?? null }
  } finally { await file.close() }
}
try {
  if (process.argv.length !== 3) throw Error('Usage: diagnose.mjs FILE.roomforge.json')
  const result = await diagnose(process.argv[2])
  console.log(JSON.stringify(result))
  if (result.status === 'FAIL') process.exitCode = 1
} catch (error) {
  console.error(JSON.stringify({ status: 'FAIL', reason: error.message }))
  process.exitCode = 2
}
