import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, test, vi } from 'vitest'
import { runnerEnv, spawnRunner } from '../src/runner-process.ts'

// Thay lệnh dsh bằng một script chỉ in tên biến nó nhận được: kiểm đúng env của tiến trình con, không cần mở runner thật.
const stub = vi.hoisted(() => ({ bin: '' }))
vi.mock('../src/paths.ts', () => ({ get DSH_BIN() { return stub.bin } }))
const dir = mkdtempSync(join(tmpdir(), 'aris-runner-env-'))
stub.bin = join(dir, 'dsh')
writeFileSync(stub.bin, '#!/usr/bin/env node\nconsole.log(JSON.stringify(Object.keys(process.env)))\n')
chmodSync(stub.bin, 0o755)
afterAll(() => { vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true }) })

test('runner dsh không nhận khoá route nội bộ; vẫn nhận token runner và phần riêng', () => {
  const env = runnerEnv({ PATH: '/bin', ARIS_INTERNAL_SECRET: 'k'.repeat(32) }, { ARIS_RUNNER_TOKEN: 't', HOME: '/h' })
  expect(env.ARIS_INTERNAL_SECRET).toBeUndefined()
  expect(env).toMatchObject({ PATH: '/bin', ARIS_RUNNER_TOKEN: 't', HOME: '/h' })
  expect(runnerEnv({}, { ARIS_INTERNAL_SECRET: 'x' }).ARIS_INTERNAL_SECRET).toBeUndefined()
})

test('chỉ biến trong danh sách xuống runner; biến lạ mặc định không xuống', () => {
  const base = { PATH: '/bin', TMPDIR: '/t', ARIS_MASTER_KEY: 'x', DATABASE_URL: 'x', APP_DATABASE_URL: 'x', BETTER_AUTH_SECRET: 'x', DEEPSEEK_API_KEY: 'x', HTTPS_PROXY: 'x', NODE_OPTIONS: 'x', DSH_PERMISSION_MODE: 'x', ARIS_NEW_VARIABLE: 'x' }
  expect(runnerEnv(base, { HOME: '/h' })).toEqual({ PATH: '/bin', TMPDIR: '/t', HOME: '/h' })
})

test('spawnRunner: tiến trình con nhận đúng các biến cần, không có bí mật của runtime', async () => {
  for (const k of ['ARIS_MASTER_KEY', 'DATABASE_URL', 'BETTER_AUTH_SECRET', 'ARIS_INTERNAL_SECRET', 'ARIS_NEW_VARIABLE']) vi.stubEnv(k, 'x')
  vi.stubEnv('TMPDIR', dir)
  const p = spawnRunner({ dshHome: dir, home: dir, workspace: dir, env: { ARIS_RUNTIME_URL: 'ws://x', ARIS_RUNNER_TOKEN: 't', ARIS_SCOPE_ID: 's', ARIS_GATEWAY_URL: 'http://x' } })
  await vi.waitFor(() => expect(p.logs()).toContain(']'), { timeout: 10_000 })
  // macOS tự thêm __CF_USER_TEXT_ENCODING vào mọi tiến trình.
  const names = (JSON.parse(p.logs()) as string[]).filter((k) => k !== '__CF_USER_TEXT_ENCODING').sort()
  expect(names).toEqual(['ARIS_GATEWAY_URL', 'ARIS_RUNNER_TOKEN', 'ARIS_RUNTIME_URL', 'ARIS_SCOPE_ID', 'ARIS_WORKSPACE', 'DSH_HOME', 'DSH_TELEMETRY_DISABLED', 'HOME', 'PATH', 'TMPDIR'])
})

test('spawnRunner có thư mục tạm riêng: runner nhận TMPDIR đó thay cho của runtime', async () => {
  vi.stubEnv('TMPDIR', dir)
  writeFileSync(join(dir, 'dsh-tmp'), '#!/usr/bin/env node\nconsole.log(JSON.stringify([process.env.TMPDIR]))\n', { mode: 0o755 })
  const was = stub.bin
  stub.bin = join(dir, 'dsh-tmp')
  try {
    const p = spawnRunner({ dshHome: dir, home: dir, workspace: dir, tmp: '/rieng', env: {} })
    await vi.waitFor(() => expect(p.logs()).toContain(']'), { timeout: 10_000 })
    expect(JSON.parse(p.logs())).toEqual(['/rieng'])
  } finally { stub.bin = was }
})

test('spawnRunner không mở được tiến trình: ném lỗi cho nơi gọi, không làm sập runtime', async () => {
  const was = stub.bin
  stub.bin = join(dir, 'khong-co')
  try {
    expect(() => spawnRunner({ dshHome: dir, home: dir, workspace: dir, env: {} })).toThrow(/runner/)
    await new Promise((r) => setTimeout(r, 50))
  } finally { stub.bin = was }
})
