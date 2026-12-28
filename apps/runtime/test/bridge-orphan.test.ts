import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { expect, test, vi } from 'vitest'
// @ts-expect-error bridge là JS thuần chạy trong dsh
import { watchParent } from '../bridge/index.js'

const BRIDGE = fileURLToPath(new URL('../bridge/index.js', import.meta.url))
const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }

test('tiến trình cha đổi (runtime chết, runner mồ côi) thì runner thoát; cha còn thì không', () => {
  vi.useFakeTimers()
  try {
    let ppid = 4242
    const exit = vi.fn()
    const stop = watchParent({ ppid: () => ppid, exit, intervalMs: 1000 })
    vi.advanceTimersByTime(5000)
    expect(exit).not.toHaveBeenCalled()
    ppid = 1
    vi.advanceTimersByTime(1000)
    expect(exit).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(5000)
    expect(exit).toHaveBeenCalledTimes(1)
    stop()
  } finally { vi.useRealTimers() }
})

test('khởi động đã không có cha (ppid 1) thì không theo dõi; dừng theo dõi thì không thoát', () => {
  vi.useFakeTimers()
  try {
    const exit = vi.fn()
    watchParent({ ppid: () => 1, exit, intervalMs: 1000 })
    vi.advanceTimersByTime(5000)
    expect(exit).not.toHaveBeenCalled()
    let ppid = 4242
    const stop = watchParent({ ppid: () => ppid, exit, intervalMs: 1000 })
    stop(); ppid = 1
    vi.advanceTimersByTime(5000)
    expect(exit).not.toHaveBeenCalled()
  } finally { vi.useRealTimers() }
})

test('tiến trình thật: cha thoát mà không dừng con, con tự thoát thay vì treo mãi', async () => {
  // Con giữ tiến trình sống bằng một interval (như vòng kết nối lại của cầu nối) và in pid; cha in pid con rồi thoát ngay.
  const child = `import { watchParent } from ${JSON.stringify(BRIDGE)}; watchParent({ intervalMs: 100 }); setInterval(() => {}, 1000); console.log(process.pid)`
  const parent = `const { spawn } = require('node:child_process'); const c = spawn(process.execPath, ['--input-type=module', '-e', ${JSON.stringify(child)}], { stdio: ['ignore', 'pipe', 'ignore'] }); c.stdout.once('data', (d) => { process.stdout.write(String(d)); process.exit(0) })`
  const p = spawn(process.execPath, ['-e', parent], { stdio: ['ignore', 'pipe', 'inherit'] })
  const pid = Number((await new Promise<string>((r) => p.stdout!.once('data', (d) => r(String(d))))).trim())
  expect(pid).toBeGreaterThan(1)
  await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 5000, interval: 100 })
})
