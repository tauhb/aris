// Tin đã nhận mà lượt chưa bắt đầu sống qua restart (GĐ 1, run_prompt): gửi lại đúng thứ tự, mỗi tin tới model một lần, không hồi sinh lượt đã Dừng.
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { schema } from '@aris/db'
import { startRestartHarness, type RestartHarness } from './restart-harness.ts'

let h: RestartHarness
const run = async (id: string) => (await h.db.select().from(schema.run).where(eq(schema.run.id, id)))[0]!
const statusIs = (id: string, status: string) => vi.waitFor(async () => expect((await run(id)).status).toBe(status), { timeout: 40_000, interval: 100 })
/** Số lời gọi model mà câu cuối của người là `text`. */
const asked = (text: string) => h.mock.requests.filter((r) => r.lastRole === 'user' && r.lastUserText === text).length
const firstAsk = (text: string) => h.mock.requests.findIndex((r) => r.lastRole === 'user' && r.lastUserText === text)
const stored = () => h.db.select().from(schema.runPrompt)

beforeEach(async () => {
  h = await startRestartHarness()
  h.mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText === 'việc chậm', delayMs: 60_000, reply: { text: 'muộn' } })
  await h.start()
}, 60_000)
afterEach(async () => { await h?.close() }, 60_000)

test('một lượt đang chạy, ba lượt chờ, giết runtime: ba lượt chờ chạy đúng thứ tự, mỗi tin một lần, lượt đã Dừng không sống lại', async () => {
  await h.send('send', { runId: 'r0', text: 'việc chậm' })
  await statusIs('r0', 'running')
  for (const [id, text] of [['r1', 'chờ một'], ['r2', 'chờ hai'], ['r3', 'chờ ba'], ['r4', 'đã dừng']] as const) await h.send('send', { runId: id, text, mode: 'queue' })
  expect((await stored()).map((p) => p.runId).sort()).toEqual(['r1', 'r2', 'r3', 'r4'])
  await h.kill()
  await h.db.update(schema.run).set({ status: 'cancelled' }).where(eq(schema.run.id, 'r4'))
  await h.start()
  for (const id of ['r1', 'r2', 'r3']) await statusIs(id, 'completed')
  expect([asked('chờ một'), asked('chờ hai'), asked('chờ ba'), asked('đã dừng')]).toEqual([1, 1, 1, 0])
  expect(firstAsk('chờ một')).toBeLessThan(firstAsk('chờ hai'))
  expect(firstAsk('chờ hai')).toBeLessThan(firstAsk('chờ ba'))
  expect((await run('r0')).status).toBe('failed')
  expect((await run('r4')).status).toBe('cancelled')
  expect(await stored()).toEqual([])
}, 120_000)

test('giết runtime khi lượt đang chờ runner mở lần đầu: mở lại thì chạy được', async () => {
  await h.send('send', { runId: 'r1', text: 'vừa gửi' })
  expect((await run('r1')).status).toBe('queued')
  await h.kill()
  await h.start()
  await statusIs('r1', 'completed')
  expect(asked('vừa gửi')).toBe(1)
}, 120_000)

test('lời gửi của API tới trễ lúc runtime đang khởi động: lượt không chạy hai lần', async () => {
  await h.send('send', { runId: 'r1', text: 'gửi lúc khởi động' })
  await h.kill()
  await h.start()
  await h.send('deliver', { runId: 'r1', text: 'gửi lúc khởi động' })
  await statusIs('r1', 'completed')
  await new Promise((r) => setTimeout(r, 2_000))
  expect(asked('gửi lúc khởi động')).toBe(1)
}, 120_000)

test('bot CLI: tin xếp hàng không tự gửi lại sau restart, câu lỗi nói rõ cần gửi lại tin', async () => {
  await h.send('send', { runId: 'r0', text: 'việc chậm' })
  await statusIs('r0', 'running')
  await h.send('send', { runId: 'r1', text: 'tin cho bot CLI', mode: 'queue' })
  await h.kill()
  await h.db.update(schema.bot).set({ engine: 'agent' }).where(eq(schema.bot.id, 'b1'))
  await h.start()
  await statusIs('r1', 'failed')
  expect((await run('r1')).error).toEqual({ message: 'Hệ thống khởi động lại trước khi bot xử lý tin này. Tin không được tự gửi lại, bạn cần gửi lại tin.' })
  expect(asked('tin cho bot CLI')).toBe(0)
}, 120_000)

test('lượt đỗ và lượt chờ cùng phiên: mỗi bên chạy đúng một lần qua đường của mình', async () => {
  const out = join(h.dir, 'out.txt')
  h.mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText === 'ghi', reply: { toolCall: { name: 'shell', args: { command: `echo x >> ${out}` } } } })
  h.mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes('Hệ thống đã ngắt'), reply: { toolCall: { name: 'shell', args: { command: `echo x >> ${out}` } } } })
  await h.send('send', { runId: 'r1', text: 'ghi' })
  const card = await h.waitCard('shell')
  await h.send('send', { runId: 'r2', text: 'việc sau', mode: 'queue' })
  await h.kill()
  await h.start()
  await statusIs('r2', 'completed')
  await statusIs('r1', 'parked')
  expect((await stored()).map((p) => p.runId)).toEqual([])
  await h.send('answer', { cardId: card.id, decision: 'once' })
  await statusIs('r1', 'completed')
  expect(h.lines('out.txt')).toBe(1)
  expect(asked('việc sau')).toBe(1)
  expect(asked('ghi')).toBe(1)
}, 120_000)
