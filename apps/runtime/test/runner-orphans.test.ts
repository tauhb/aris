import { beforeEach, expect, test, vi } from 'vitest'

// Đổi uid cần root nên chỉ kiểm lệnh được gọi; kiểm thật nằm ở infra/production/verify.
const calls = vi.hoisted(() => [] as Array<{ cmd: string; args: string[]; opts: Record<string, unknown>; done: (e: Error | null) => void }>)
vi.mock('node:child_process', async (actual) => ({
  ...await actual<typeof import('node:child_process')>(),
  execFile: (cmd: string, args: string[], opts: Record<string, unknown>, done: (e: Error | null) => void) => { calls.push({ cmd, args, opts, done }) },
}))
vi.mock('../src/runner-user.ts', async (actual) => ({ ...await actual<typeof import('../src/runner-user.ts')>(), runnerUserOf: () => ({ uid: 700001, gid: 700001 }) }))

beforeEach(() => { calls.length = 0 })

test('killUserProcesses: giết mọi tiến trình bằng đúng uid đó; từ chối uid của chính runtime và root', async () => {
  const { killUserProcesses } = await vi.importActual<typeof import('../src/runner-user.ts')>('../src/runner-user.ts')
  expect(() => killUserProcesses({ uid: process.getuid!(), gid: 1 })).toThrow()
  expect(() => killUserProcesses({ uid: 0, gid: 0 })).toThrow()
  expect(calls).toHaveLength(0)
  const first = killUserProcesses({ uid: 700001, gid: 700001 })
  const second = killUserProcesses({ uid: 700001, gid: 700001 })
  await vi.waitFor(() => expect(calls).toHaveLength(1))
  expect(calls[0]!.opts).toMatchObject({ uid: 700001, gid: 700001, killSignal: 'SIGKILL' })
  expect(calls[0]!.args.join(' ')).toContain('kill(-1')
  // Lần sau xếp hàng sau lần trước: runner mới chỉ mở khi mọi lượt dọn cũ đã xong, không bị giết nhầm.
  await new Promise((r) => setTimeout(r, 20))
  expect(calls).toHaveLength(1)
  calls[0]!.done(null)
  await first
  await vi.waitFor(() => expect(calls).toHaveLength(2))
  calls[1]!.done(new Error('không có tiến trình nào'))
  await second
})

test('xoá session bằng uid runner: không chặn runtime, có hạn giờ và giết được cả rm bị dừng', async () => {
  const { mkdirSync, mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { removePrivateSession } = await import('../src/session-dirs.ts')
  const data = mkdtempSync(join(tmpdir(), 'aris-orphans-'))
  const dir = join(data, 'runners', 's1', 'dsh-home', 'sessions', 'ws', 'bot-b1~00231')
  mkdirSync(dir, { recursive: true })
  expect(removePrivateSession(data, 'b1')).toBe(1)
  expect(calls[0]).toMatchObject({ cmd: 'rm', args: ['-rf', '--', dir], opts: { uid: 700001, killSignal: 'SIGKILL' } })
  expect(calls[0]!.opts.timeout).toBeGreaterThan(0)
  rmSync(data, { recursive: true, force: true })
})
