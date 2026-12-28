// NC19 Task 21: dọn lịch sử workflow hằng đêm, cùng giờ với dọn bảng (03:00 giờ sổ), đồng hồ giả.
import { afterEach, expect, test, vi } from 'vitest'
import { WorkflowCleanup } from '../src/workflows/cleanup.ts'

const TZ = 'Asia/Ho_Chi_Minh'
// 03:30 giờ Việt Nam = 20:30 UTC hôm trước
const at = (iso: string) => new Date(iso)
const mk = (purge: (now: Date, shouldStop: () => boolean) => Promise<{ runs: number; events: number }>, warn = vi.fn()) => ({ c: new WorkflowCleanup({ purge, tz: TZ, hour: 3, warn }), warn })
afterEach(() => vi.restoreAllMocks())

test('chưa tới 3 giờ: không dọn; qua 3 giờ: dọn đúng một lần trong ngày', async () => {
  const purge = vi.fn(async () => ({ runs: 2, events: 1 }))
  const { c } = mk(purge)
  await c.tick(at('2026-12-01T19:30:00Z'))
  expect(purge).not.toHaveBeenCalled()
  const t1 = at('2026-12-01T20:30:00Z')
  await c.tick(t1)
  expect(purge).toHaveBeenCalledTimes(1)
  expect(purge).toHaveBeenCalledWith(t1, expect.any(Function))
  await c.tick(at('2026-12-02T02:00:00Z')) // cùng ngày giờ sổ
  expect(purge).toHaveBeenCalledTimes(1)
  await c.tick(at('2026-12-02T20:30:00Z')) // ngày hôm sau
  expect(purge).toHaveBeenCalledTimes(2)
})

test('lỗi dọn: không ném ra ngoài (việc dọn khác của vòng giờ không hỏng), ghi cảnh báo không lộ nội dung lỗi, vòng sau thử lại', async () => {
  const purge = vi.fn<(n: Date) => Promise<{ runs: number; events: number }>>().mockRejectedValueOnce(Object.assign(new Error('mật khẩu=abc123 hỏng'), { name: 'PgError' })).mockResolvedValue({ runs: 0, events: 0 })
  const { c, warn } = mk(purge)
  await expect(c.tick(at('2026-12-01T20:30:00Z'))).resolves.toBeUndefined()
  expect(warn).toHaveBeenCalledTimes(1)
  expect(String(warn.mock.calls[0]![0])).toContain('PgError')
  expect(String(warn.mock.calls[0]![0])).not.toContain('abc123')
  await c.tick(at('2026-12-01T21:30:00Z'))
  expect(purge).toHaveBeenCalledTimes(2) // chưa đánh dấu đã dọn nên giờ sau thử lại
  await c.tick(at('2026-12-01T22:30:00Z'))
  expect(purge).toHaveBeenCalledTimes(2) // lần 2 thành công: hết ngày
})

test('không chạy chồng: tick đến khi lần dọn trước còn chạy thì bỏ qua; idle chờ xong; stop rồi tick không dọn nữa', async () => {
  let release!: () => void
  const purge = vi.fn(() => new Promise<{ runs: number; events: number }>((r) => { release = () => r({ runs: 1, events: 0 }) }))
  const { c } = mk(purge)
  const first = c.tick(at('2026-12-01T20:30:00Z'))
  await c.tick(at('2026-12-01T20:31:00Z'))
  expect(purge).toHaveBeenCalledTimes(1)
  let idled = false
  const idle = c.idle().then(() => { idled = true })
  await Promise.resolve(); expect(idled).toBe(false)
  release(); await first; await idle
  expect(idled).toBe(true)
  c.stop()
  await c.tick(at('2026-12-02T20:30:00Z'))
  expect(purge).toHaveBeenCalledTimes(1)
})

test('có dữ liệu bị xoá thì ghi một dòng nhật ký số lượng', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {})
  const { c } = mk(async () => ({ runs: 5, events: 3 }))
  await c.tick(at('2026-12-01T20:30:00Z'))
  expect(log).toHaveBeenCalledWith(expect.stringContaining('5 lần chạy'))
  expect(log).toHaveBeenCalledWith(expect.stringContaining('3 sự kiện'))
})

test('I1: stop() đặt cờ mà purge đọc được giữa các lô (shouldStop trả true sau stop)', async () => {
  let stopFlag: (() => boolean) | null = null
  let release!: () => void
  const purge = vi.fn((_n: Date, shouldStop: () => boolean) => { stopFlag = shouldStop; return new Promise<{ runs: number; events: number }>((r) => { release = () => r({ runs: 0, events: 0 }) }) })
  const { c } = mk(purge)
  const first = c.tick(at('2026-12-01T20:30:00Z'))
  expect(stopFlag!()).toBe(false)
  c.stop()
  expect(stopFlag!()).toBe(true)
  release(); await first
})

test('I1: idle() chờ tối đa 5 giây rồi trả về dù purge treo', async () => {
  vi.useFakeTimers()
  try {
    const purge = vi.fn(() => new Promise<{ runs: number; events: number }>(() => {}))
    const { c } = mk(purge)
    void c.tick(at('2026-12-01T20:30:00Z'))
    let done = false
    const idle = c.idle().then(() => { done = true })
    await vi.advanceTimersByTimeAsync(4_900)
    expect(done).toBe(false)
    await vi.advanceTimersByTimeAsync(200)
    await idle
    expect(done).toBe(true)
  } finally { vi.useRealTimers() }
})
