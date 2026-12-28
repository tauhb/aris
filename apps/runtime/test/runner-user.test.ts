import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, expect, test } from 'vitest'
import { claimRunnerRoot, nextRunnerUid, runnerUidBase, runnerUserOf } from '../src/runner-user.ts'
import { BRIDGE_DIR } from '../src/paths.ts'

const dir = mkdtempSync(join(tmpdir(), 'aris-runner-user-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

test('runnerUidBase: cùng người dùng khi không đặt; từ chối cấu hình nguy hiểm', () => {
  expect(runnerUidBase({}, 501)).toBeUndefined()
  expect(runnerUidBase({ ARIS_RUNNER_UID_BASE: '700000' }, 0)).toBe(700000)
  // Root mà không đặt thì runner chạy bằng root.
  expect(() => runnerUidBase({}, 0)).toThrow(/ARIS_RUNNER_UID_BASE/)
  // Đặt mà không phải root thì không đổi được uid.
  expect(() => runnerUidBase({ ARIS_RUNNER_UID_BASE: '700000' }, 501)).toThrow(/ARIS_RUNNER_UID_BASE/)
  for (const bad of ['1000', '700000.5', 'abc']) expect(() => runnerUidBase({ ARIS_RUNNER_UID_BASE: bad }, 0)).toThrow(/ARIS_RUNNER_UID_BASE/)
})

test('nextRunnerUid: space mới lấy uid lớn nhất đang có cộng 1, bỏ qua uid ngoài dải', () => {
  expect(nextRunnerUid([], 700000)).toBe(700000)
  expect(nextRunnerUid([0, 700000, 700004], 700000)).toBe(700005)
})

test('claimRunnerRoot không có uid riêng: chỉ tạo thư mục', () => {
  const root = join(dir, 'a', 'runners', 's1')
  claimRunnerRoot(root)
  expect(statSync(root).uid).toBe(process.getuid!())
})

test('runnerUserOf: chủ thư mục khác người chạy runtime thì runner chạy bằng chủ đó', () => {
  const me = process.getuid!()
  expect(runnerUserOf(dir, me)).toBeUndefined()
  expect(runnerUserOf(dir, me + 1)).toEqual({ uid: me, gid: statSync(dir).gid })
  expect(runnerUserOf(join(dir, 'khong-co'), me)).toBeUndefined()
})

test('runner-files chạy thẳng bằng node, nhận JSON ở stdin: dựng cùng cây tệp', () => {
  const root = join(dir, 'files')
  execFileSync(process.execPath, [fileURLToPath(new URL('../src/runner-files.ts', import.meta.url))], { input: JSON.stringify({ root, bridgeDir: BRIDGE_DIR, patch: '[]\n' }), cwd: '/', env: { PATH: process.env.PATH } })
  expect(readFileSync(join(root, 'dsh-home/profiles/aris-runner/cordis.patch.yml'), 'utf8')).toBe('[]\n')
  expect(existsSync(join(root, 'dsh-home/profiles/aris-runner/node_modules/@aris/bridge/index.js'))).toBe(true)
  expect(existsSync(join(root, 'tmp'))).toBe(true)
})
