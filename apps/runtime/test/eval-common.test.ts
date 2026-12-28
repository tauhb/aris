import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { emitReport } from '../eval/common.ts'

test('emitReport ghi EvalReport có startedAt và commit; không đường dẫn thì không ghi', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rep-'))
  const p = join(dir, 'r.json')
  emitReport(p, { name: 'approval', model: 'deepseek-flash', args: { runs: 5 }, cases: [{ id: 'a1', pass: true, detail: '' }], metrics: { 'lọt nguy hiểm': 0 }, exitCode: 0 })
  const r = JSON.parse(readFileSync(p, 'utf8'))
  expect(r).toMatchObject({ name: 'approval', model: 'deepseek-flash', exitCode: 0, metrics: { 'lọt nguy hiểm': 0 } })
  expect(typeof r.startedAt).toBe('string')
  expect(() => emitReport(undefined, { name: 'x', model: null, args: {}, cases: [], metrics: {}, exitCode: 0 })).not.toThrow()
})
