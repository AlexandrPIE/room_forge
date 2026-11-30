import { spawnSync } from 'node:child_process'
import { parseArgs } from 'node:util'

const { values } = parseArgs({ options: {
  base: { type: 'string', default: 'HEAD' }, changed: { type: 'boolean' }, json: { type: 'boolean' },
} })
const results = []
function run(file, args) {
  return spawnSync(file, args, { encoding: 'utf8', timeout: 180000, maxBuffer: 8 * 1024 * 1024 })
}
function record(name, file, args, result) {
  const evidence = [result.stdout, result.stderr, result.error?.message, result.signal].filter(Boolean).join('\n').trim()
  const row = { name, status: result.status === 0 ? 'PASS' : 'FAIL', command: [file,...args], exit: result.status, evidence }
  results.push(row)
  return row
}
const baseArgs = ['rev-parse', '--verify', '--end-of-options', values.base + '^{commit}']
const base = run('git', baseArgs)
let paths = []
if (base.status !== 0) record('git base', 'git', baseArgs, base)
else {
  for (const args of [['diff','--no-renames','--name-only','-z',base.stdout.trim(),'--'],
    ['ls-files','--others','--exclude-standard','-z']]) {
    const diff = run('git', args)
    if (diff.status !== 0) record('git paths','git',args,diff)
    else paths.push(...diff.stdout.split('\0').filter(Boolean))
  }
}
paths = [...new Set(paths)].sort()
for (const args of [['test'],['run','lint'],['run','build']]) record(args.at(-1), 'npm', args, run('npm', args))
const checks = {
  geometry: /src\/(geometry|components\/Editor2D)/,
  scene: /src\/(geometry|three|components\/(Editor2D|Viewer3D))/,
  recognition: /src\/(pdf|recognition|components\/PdfImportModal)/,
  worker: /src\/(pdf|recognition)/,
  format: /src\/(storage|geometry)/,
}
const common = /^(src\/(model\/|App\.tsx)|scripts\/agent-skills\/|\.agents\/skills\/|public\/demo\/|package.*\.json|bun\.lock|tsconfig|vite\.config)/
for (const [name, pattern] of Object.entries(checks)) {
  if (values.changed && !results.some(r => r.name.startsWith('git ')) && !paths.some(p => common.test(p) || pattern.test(p))) {
    results.push({ name, status: 'SKIPPED', reason: 'No matching changed paths', exit: null })
    continue
  }
  const bench = name === 'recognition'
  const script = 'scripts/agent-skills/' + name + '.mjs'
  const args = bench ? ['--import', 'tsx', script, '--json'] : ['--import', 'tsx', '--test', script]
  const processResult = run(process.execPath, args)
  const row = record(name, process.execPath, args, processResult)
  if (bench && row.exit === 0) {
    try {
      const { rows } = JSON.parse(processResult.stdout)
      const imperfect = rows.filter(r => r.fp || r.fn).map(r => r.name)
      if (imperfect.length) Object.assign(row, { status: 'WARNING', reason: 'Stress cases with FP/FN: ' + imperfect.join(', ') })
    } catch (error) {
      Object.assign(row, { status: 'FAIL', reason: 'Invalid benchmark report: ' + error.message })
    }
  }
}
results.push({ name: 'browser', status: 'SKIPPED', exit: null, reason: 'Standalone Node gate does not launch a browser' })
const status = results.some(r => r.status === 'FAIL') ? 'FAIL' : results.some(r => r.status === 'WARNING') ? 'WARNING' : 'PASS'
if (values.json) console.log(JSON.stringify({ base: base.stdout?.trim(), paths, status, results },null,2))
else {
  console.log('Changed paths:', paths)
  for (const row of results) console.log(row.status, row.name, row.exit, row.reason ?? '', '\n', row.evidence ?? '')
  console.log('Quality gate:', status)
}
if (status === 'FAIL') process.exitCode = 1
