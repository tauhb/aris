// Mất runtime giữa lượt: bridge ghi câu cố định phân biệt "chưa chạy" với "không rõ", và không gọi model thêm lần nào (trước đây model nói "Đã xong." sai).
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { schema } from '@aris/db'
// @ts-expect-error bridge là JS thuần chạy trong dsh
import { RUNTIME_LOST_NOT_RUN, RUNTIME_LOST_UNKNOWN } from '../bridge/runtime-lost.js'
import { startRestartHarness, type RestartHarness } from './restart-harness.ts'

let h: RestartHarness
const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } }
const status = async (id: string) => (await h.db.select().from(schema.run).where(eq(schema.run.id, id)))[0]?.status

beforeEach(async () => {
  h = await startRestartHarness()
  const shell = (when: string, command: string) => h.mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText === when, reply: { toolCall: { name: 'shell', args: { command } } } })
  shell('ghi nhanh', `echo x >> ${join(h.dir, 'fast.txt')}`)
  shell('ghi chậm', `echo x >> ${join(h.dir, 'begun.txt')}; sleep 60`)
  await h.start()
}, 60_000)
afterEach(async () => { await h?.close() }, 60_000)

test('đang chờ duyệt: ghi CHƯA chạy, không gọi model thêm, runner tự thoát', async () => {
  const { runner } = await h.send('prompt', { runId: 'r1', text: 'ghi nhanh' })
  await h.waitCard('shell')
  const calls = h.mock.requests.length
  await h.kill()
  await vi.waitFor(() => expect(alive(runner!)).toBe(false), { timeout: 10_000, interval: 100 })
  expect(h.mock.requests.length).toBe(calls)
  expect(h.sessionLog()).toContain(RUNTIME_LOST_NOT_RUN)
  expect(h.sessionLog()).not.toContain(RUNTIME_LOST_UNKNOWN)
  expect(h.lines('fast.txt')).toBe(0)
}, 60_000)

test('lệnh đã duyệt đang chạy: ghi KHÔNG RÕ, không gọi model thêm', async () => {
  const { runner } = await h.send('prompt', { runId: 'r1', text: 'ghi chậm' })
  const card = await h.waitCard('shell')
  await h.send('answer', { cardId: card.id, decision: 'once' })
  await vi.waitFor(() => expect(h.lines('begun.txt')).toBe(1), { timeout: 15_000, interval: 50 })
  const calls = h.mock.requests.length
  await h.kill()
  await vi.waitFor(() => expect(alive(runner!)).toBe(false), { timeout: 10_000, interval: 100 })
  expect(h.mock.requests.length).toBe(calls)
  expect(h.sessionLog()).toContain(RUNTIME_LOST_UNKNOWN)
  expect(h.sessionLog()).not.toContain(RUNTIME_LOST_NOT_RUN)
}, 60_000)

test('chỉ rớt kết nối, runtime còn sống: runner cũ thoát, lượt đang chờ duyệt thành parked, tin sau chạy ở runner mới', async () => {
  const { runner } = await h.send('prompt', { runId: 'r1', text: 'ghi nhanh' })
  await h.waitCard('shell')
  await h.send('drop')
  await vi.waitFor(() => expect(alive(runner!)).toBe(false), { timeout: 10_000, interval: 100 })
  // Thẻ còn chờ người nên lượt đỗ (GĐ 1), không đánh lỗi.
  await vi.waitFor(async () => expect(await status('r1')).toBe('parked'), { timeout: 5_000, interval: 100 })
  const next = await h.send('prompt', { runId: 'r2', text: 'chào' })
  expect(next.runner).not.toBe(runner)
  await vi.waitFor(async () => expect(await status('r2')).toBe('completed'), { timeout: 20_000, interval: 100 })
  expect(h.lines('fast.txt')).toBe(0)
}, 60_000)

test('tin tới ngay lúc runner mất kết nối đang thoát: chờ rồi chạy ở runner mới, không báo lỗi', async () => {
  const { runner } = await h.send('prompt', { runId: 'r1', text: 'ghi nhanh' })
  await h.waitCard('shell')
  await h.send('drop')
  const next = await h.send('prompt', { runId: 'r2', text: 'chào' })
  expect(next.runner).not.toBe(runner)
  await vi.waitFor(async () => expect(await status('r2')).toBe('completed'), { timeout: 20_000, interval: 100 })
  expect(await status('r1')).toBe('failed')
  // Kết quả của lượt cũ đã kịp ghi vào lịch sử trước khi runner mới mở phiên.
  expect(h.sessionLog()).toContain(RUNTIME_LOST_NOT_RUN)
}, 60_000)
