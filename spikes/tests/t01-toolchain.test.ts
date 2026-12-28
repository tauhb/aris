import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { expect, test } from 'vitest'

const DSH = join(import.meta.dirname, '..', 'node_modules', '.bin', 'dsh')

test('Node ≥ 24.9', () => {
  const [major, minor] = process.versions.node.split('.').map(Number)
  expect(major > 24 || (major === 24 && minor >= 9)).toBe(true)
})

test('dsh ghim đúng 0.2.2-alpha.2', () => {
  const out = execFileSync(DSH, ['--version'], { encoding: 'utf8', env: { ...process.env, DSH_TELEMETRY_DISABLED: '1' } })
  expect(out).toContain('0.2.2-alpha.2')
})
