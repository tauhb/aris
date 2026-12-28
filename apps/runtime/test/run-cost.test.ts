// NC15b: chi phí của lượt: finish cộng các dòng sổ của lượt, ghi run.cost và phát run.cost trước run.completed.
import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, DEFAULT_TIMEZONE, listEvents, monthOf, newWrappedSpaceKey, runMigrations, schema, setBudget, type Db } from '@aris/db'
import { Projector } from '../src/projector.ts'
import { guestSession, privateSession } from '../src/session-key.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, p: Projector
const month = () => monthOf(new Date(), DEFAULT_TIMEZONE)

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris' })
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' })
  p = new Projector(db, master, { flushMs: 20 })
})
afterAll(async () => { await end(); await t?.drop() })
beforeEach(async () => { await db.delete(schema.budget); await db.delete(schema.spendMonth) })

const setMode = (m: 'off' | 'always' | 'near_limit') => db.update(schema.bot).set({ costReport: m }).where(eq(schema.bot.id, 'b1'))
const newRun = (id: string) => db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status: 'running' })
const row = (runId: string, usd: string, tokens: [number, number], extra: Partial<typeof schema.usageRecord.$inferInsert> = {}) =>
  db.insert(schema.usageRecord).values({ orgId: 'o1', spaceId: 's1', botId: 'b1', runId, model: 'm', inputTokens: tokens[0], outputTokens: tokens[1], costUsd: usd, ...extra })
const endTurn = async (session: ReturnType<typeof privateSession>, runId: string) => {
  await p.handle({ type: 'event.durable', botId: session, runId, eventType: 'turn/end', data: { reason: { kind: 'completed' } } })
  await p.flushAll()
}
const types = async (runId: string) => (await db.transaction((tx) => listEvents(tx, master, { threadId: 'th1', afterSeq: 0, limit: 1000 })))
  .flatMap((e) => ('runId' in e.event && e.event.runId === runId ? [e.event] : []))
const costEvent = async (runId: string) => (await types(runId)).find((e) => e.type === 'run.cost')

test('finish cộng tiền các dòng sổ của lượt, ghi run.cost, phát run.cost trước run.completed', async () => {
  await setMode('always')
  await newRun('r1')
  await row('r1', '0.1', [6_000, 4_000])
  await row('r1', '0.0341', [5_000, 3_400], { estimated: true })
  // Dòng của lượt khác không được cộng vào.
  await newRun('rx'); await row('rx', '5', [1, 1])
  await endTurn(privateSession('b1'), 'r1')
  const expected = { usd: 0.1341, tokens: 18_400, estimated: true, unpriced: false, share: null, show: true }
  expect((await db.select().from(schema.run).where(eq(schema.run.id, 'r1')))[0]!.cost).toEqual(expected)
  expect(await costEvent('r1')).toEqual({ type: 'run.cost', runId: 'r1', cost: expected })
  const order = (await types('r1')).map((e) => e.type)
  expect(order.indexOf('run.cost')).toBeGreaterThan(-1)
  expect(order.indexOf('run.cost')).toBeLessThan(order.indexOf('run.completed'))
})

test('dòng usage gửi trước turn/end được tính (hàng đợi tuần tự); lượt không có dòng sổ thì không có run.cost', async () => {
  await setMode('always')
  await newRun('r2')
  await p.handle({ type: 'usage', botId: 'b1', runId: 'r2', kind: 'turn', model: 'c1/mock-a', usage: { inputTokens: 120, outputTokens: 8, cacheReadTokens: 100, cacheWriteTokens: 5 } })
  await endTurn(privateSession('b1'), 'r2')
  expect(await costEvent('r2')).toMatchObject({ cost: { tokens: 233, show: true } })
  await newRun('r3')
  await endTurn(privateSession('b1'), 'r3')
  expect(await costEvent('r3')).toBeUndefined()
  expect((await db.select().from(schema.run).where(eq(schema.run.id, 'r3')))[0]!.cost).toBeNull()
})

test('dòng chưa có giá: unpriced true', async () => {
  await setMode('always')
  await newRun('r4')
  await row('r4', '0', [500, 0], { priced: false })
  await endTurn(privateSession('b1'), 'r4')
  expect(await costEvent('r4')).toMatchObject({ cost: { usd: 0, tokens: 500, unpriced: true } })
})

test('near_limit: show chỉ khi share ≥ 0.8; off không bao giờ show', async () => {
  await setBudget(db, { orgId: 'o1', scope: 'user_default', monthlyUsd: 1, by: 'u1' })
  await setMode('near_limit')
  const spend = (usd: string) => db.insert(schema.spendMonth).values({ orgId: 'o1', month: month(), scope: 'user', scopeId: 'u1', usd })
  await spend('0.85')
  await newRun('r5'); await row('r5', '0.01', [10, 10])
  await endTurn(privateSession('b1'), 'r5')
  expect(await costEvent('r5')).toMatchObject({ cost: { share: 0.85, show: true } })

  await db.delete(schema.spendMonth); await spend('0.5')
  await newRun('r6'); await row('r6', '0.01', [10, 10])
  await endTurn(privateSession('b1'), 'r6')
  expect(await costEvent('r6')).toMatchObject({ cost: { share: 0.5, show: false } })

  await setMode('off')
  await db.delete(schema.spendMonth); await spend('0.95')
  await newRun('r7'); await row('r7', '0.01', [10, 10])
  await endTurn(privateSession('b1'), 'r7')
  expect(await costEvent('r7')).toMatchObject({ cost: { show: false } })
})

test('lượt khách: show false dù bot báo luôn', async () => {
  await setMode('always')
  const g = guestSession('b1', 'th1')
  await newRun('r8'); await row('r8', '0.02', [10, 10])
  await endTurn(g, 'r8')
  expect(await costEvent('r8')).toMatchObject({ cost: { tokens: 20, show: false } })
})

test('lỗi ở phần chi phí (ghi run.cost, phát run.cost) không chặn run.completed', async () => {
  await setMode('always')
  await newRun('r-loi')
  await row('r-loi', '0.5', [10, 10])
  const pp = p as unknown as { emit: (...a: unknown[]) => Promise<unknown> }
  const orig = pp.emit.bind(p)
  const spy = vi.spyOn(pp, 'emit').mockImplementation((...a: unknown[]) => ((a[1] as { type?: string })?.type === 'run.cost' ? Promise.reject(new Error('hỏng')) : orig(...a)))
  const err = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    await endTurn(privateSession('b1'), 'r-loi')
    expect((await types('r-loi')).map((e) => e.type)).toContain('run.completed')
    expect(err).toHaveBeenCalled()
  } finally { spy.mockRestore(); err.mockRestore() }
})
