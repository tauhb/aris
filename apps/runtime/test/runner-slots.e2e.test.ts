// Trần runner với runner thật (GĐ 1, spec §6): hai space giành một chỗ, và runner bị tắt giữa lượt.
import { join } from 'node:path'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { newWrappedSpaceKey, schema } from '@aris/db'
import { startRestartHarness, type RestartHarness } from './restart-harness.ts'

let h: RestartHarness
const run = async (id: string) => (await h.db.select().from(schema.run).where(eq(schema.run.id, id)))[0]!
const statusIs = (id: string, status: string, ms = 40_000) => vi.waitFor(async () => expect((await run(id)).status).toBe(status), { timeout: ms, interval: 100 })

beforeEach(async () => {
  h = await startRestartHarness({ maxRunners: 1 })
  await h.db.insert(schema.space).values({ id: 's2', orgId: 'o1', name: 'S2', ownerId: 'u1' })
  await h.db.insert(schema.spaceMember).values({ spaceId: 's2', userId: 'u1', orgId: 'o1', role: 'owner' })
  await h.db.insert(schema.spaceKey).values({ spaceId: 's2', orgId: 'o1', wrappedKey: newWrappedSpaceKey(h.master, 's2') })
  await h.db.insert(schema.bot).values({ id: 'b2', orgId: 'o1', spaceId: 's2', ownerId: 'u1', name: 'Bot 2', modelProvider: 'c1', modelId: 'mock-a', approvalMode: 'ask' })
  await h.db.insert(schema.thread).values({ id: 'th2', orgId: 'o1', spaceId: 's2', botId: 'b2' })
  await h.start()
}, 60_000)
afterEach(async () => { await h?.close() }, 60_000)

test('một chỗ runner: space A chờ thẻ quá 10 phút thì đỗ nhường space B, duyệt thẻ của A sau đó thao tác chạy đúng một lần', async () => {
  const cmd = `echo A >> ${join(h.dir, 'out.txt')}`
  h.mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText === 'ghi giúp', reply: { toolCall: { name: 'shell', args: { command: cmd } } } })
  h.mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes('Hệ thống đã ngắt'), reply: { toolCall: { name: 'shell', args: { command: cmd } } } })
  await h.send('prompt', { runId: 'ra', text: 'ghi giúp' })
  const card = await h.waitCard('shell')
  const sent = h.send('prompt', { runId: 'rb', text: 'chào', space: '2' })
  await h.send('sweep', { minutes: '0' })
  await new Promise((r) => setTimeout(r, 1_500))
  expect([(await run('ra')).status, (await run('rb')).status]).toEqual(['running', 'queued'])
  await h.db.update(schema.approvalDecision).set({ createdAt: new Date(Date.now() - 11 * 60_000) }).where(eq(schema.approvalDecision.runId, 'ra'))
  await h.send('sweep', { minutes: '0' })
  await sent
  await statusIs('rb', 'completed')
  expect((await run('ra')).status).toBe('parked')
  expect(await h.cardAt(card.messageId)).toMatchObject({ state: 'waiting', parked: true })
  expect(h.lines('out.txt')).toBe(0)
  await h.send('answer', { cardId: card.id, decision: 'once' })
  await statusIs('ra', 'completed')
  await new Promise((r) => setTimeout(r, 1_500))
  expect(h.lines('out.txt')).toBe(1)
  expect(h.mock.requests.filter((r) => r.lastRole === 'user' && r.lastUserText === 'chào')).toHaveLength(1)
}, 120_000)

test('đổi model lúc bot đang chạy (không chờ thẻ): lượt được báo lỗi ngay và tin sau chạy bình thường', async () => {
  h.mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText === 'việc chậm', delayMs: 60_000, reply: { text: 'muộn' } })
  await h.send('prompt', { runId: 'ra', text: 'việc chậm' })
  await statusIs('ra', 'running')
  await vi.waitFor(() => expect(h.modelCalls()).toBeGreaterThan(0), { timeout: 20_000 })
  await h.send('models')
  await statusIs('ra', 'failed', 3_000)
  expect(JSON.stringify((await run('ra')).error)).toContain('hãy gửi lại')
  await h.send('prompt', { runId: 'rc', text: 'chào lại' })
  await statusIs('rc', 'completed')
}, 120_000)
