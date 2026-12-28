// NC15b: lượt dừng vì chạm trần chi tiêu: projector ghi lý do và đăng thẻ; Supervisor chặn trước khi gửi xuống runner.
import { mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, DEFAULT_TIMEZONE, listMessages, monthOf, newWrappedSpaceKey, open, runMigrations, schema, seal, unwrapSpaceKey, setBudget, type Db } from '@aris/db'
import { Projector } from '../src/projector.ts'
import { privateSession } from '../src/session-key.ts'

// Runner giả: không được khởi động khi lượt bị chặn trước.
const spawned = vi.hoisted(() => ({ n: 0 }))
vi.mock('../src/runner-process.ts', () => ({
  spawnRunner: () => { spawned.n++; return { pid: 4242, stop: async () => {}, logs: () => '', onExit: () => {} } },
}))
// DB hỏng lúc kiểm trần: bật cờ thì checkBudget ném lỗi.
const broken = vi.hoisted(() => ({ on: false }))
vi.mock('@aris/db', async (orig) => {
  const m = await orig<typeof import('@aris/db')>()
  return { ...m, checkBudget: (...a: Parameters<typeof m.checkBudget>) => (broken.on ? Promise.reject(new Error('connection refused 10.0.0.5')) : m.checkBudget(...a)) }
})
const { Supervisor } = await import('../src/supervisor.ts')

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
  await db.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', label: 'M', baseUrl: 'http://x', apiKey: seal(master, 'k', 'model_credential:c1'), models: ['mock-a'] })
  await db.insert(schema.modelCredential).values({ id: 'cp', orgId: 'o1', ownerId: 'u1', label: 'Gói', baseUrl: 'http://x', authKind: 'chatgpt', apiKey: seal(master, 'k', 'model_credential:cp'), models: ['gpt-x'] })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris', modelProvider: 'c1', modelId: 'mock-a' })
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' })
  await db.insert(schema.bot).values({ id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Gói', modelProvider: 'cp', modelId: 'gpt-x' })
  await db.insert(schema.thread).values({ id: 'th2', orgId: 'o1', spaceId: 's1', botId: 'b2' })
  p = new Projector(db, master, { flushMs: 20 })
})
afterAll(async () => { await end(); await t?.drop() })
beforeEach(async () => { await db.delete(schema.budget); await db.delete(schema.spendMonth); spawned.n = 0 })

const run = async (id: string) => (await db.select().from(schema.run).where(eq(schema.run.id, id)))[0]!
const cards = async (threadId: string, runId: string) => (await db.transaction((tx) => listMessages(tx, master, { threadId })))
  .filter((m) => m.role === 'system' && m.runId === runId)
  .flatMap((m) => m.blocks.flatMap((b) => (b.type === 'card' ? [b.card] : [])))

function fakeHub() {
  const sent: Array<{ type: string }> = []
  const hub = {
    url: 'ws://fake',
    connected: () => true,
    send: (_scope: string, m: { type: string }) => { sent.push(m); return true },
    waitFor: (_scope: string, pred: (m: { type: string; botId: string }) => boolean) => Promise.resolve(pred({ type: 'hello', botId: 'x' }) ? { type: 'hello' } : { type: 'ensured' }),
  }
  return { hub, sent }
}
const supervisor = (hub: unknown) => new Supervisor({
  db, master, dataDir: mkdtempSync(join(tmpdir(), 'aris-bs-')), gatewayUrl: 'http://gw', idleMs: 60_000, turnTimeoutMs: 60_000,
  hub: hub as never, projector: p,
})

const end402 = (runId: string) => p.handle({ type: 'event.durable', botId: 'b1', runId, eventType: 'turn/end', data: { reason: { kind: 'error', error: { code: 'BUDGET_EXCEEDED', message: 'ARIS_BUDGET_EXCEEDED Aris' } } } })
const stop402 = (runId: string) => p.handle({ type: 'budget.stop', botId: 'b1', runId, message: 'ARIS_BUDGET_EXCEEDED Aris: số trong chữ không được tin' })
const overBot = async () => {
  await setBudget(db, { orgId: 'o1', scope: 'bot', scopeId: 'b1', monthlyUsd: 1, by: 'u1' })
  await db.insert(schema.spendMonth).values({ orgId: 'o1', month: month(), scope: 'bot', scopeId: 'b1', usd: '1.5' })
}
const mkRun = (id: string, v: Partial<typeof schema.run.$inferInsert> = {}) => db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status: 'running', ...v })
const waitingRows = (runId: string) => db.select().from(schema.waitingCard).where(eq(schema.waitingCard.runId, runId))

test('402 giữa lượt: budget.stop chưa đỗ; turn/end mới đỗ với câu làm tiếp, một thẻ chờ, không run.failed', async () => {
  await overBot(); await mkRun('r1', { budgetNeedUsd: '0.25' })
  await stop402('r1'); await stop402('r1'); await p.flushAll()
  expect((await run('r1')).status).toBe('running')
  expect(await cards('th1', 'r1')).toEqual([])
  await end402('r1'); await p.flushAll()
  const r = await run('r1')
  expect(r).toMatchObject({ status: 'parked', parkReason: 'budget', endReason: null, error: null })
  const cs = await cards('th1', 'r1')
  expect(cs).toEqual([expect.objectContaining({ kind: 'budget_stop', state: 'waiting', scope: 'bot', scopeId: 'b1', name: 'Bot Aris', spentUsd: 1.5, limitUsd: 1, needUsd: 0.25, expiresAt: r.parkExpiresAt!.toISOString() })])
  expect(await waitingRows('r1')).toEqual([expect.objectContaining({ kind: 'budget_stop', assigneeUserId: 'u1', expiresAt: r.parkExpiresAt, closedAt: null })])
  expect(await db.select().from(schema.runPrompt).where(eq(schema.runPrompt.runId, 'r1'))).toHaveLength(1)
  // turn/end đến lần nữa không đổi gì.
  await end402('r1'); await p.flushAll()
  expect(await cards('th1', 'r1')).toHaveLength(1)
  // Lượt kết thúc bằng đường khác: thẻ chờ đóng theo.
  await p.cancelRun('r1', 'bỏ'); await p.flushAll()
  expect((await cards('th1', 'r1'))[0]).toMatchObject({ state: 'cancelled' })
  expect((await waitingRows('r1'))[0]!.closedAt).not.toBeNull()
})

test('Dừng cùng lúc 402 thì lượt cancelled, không đỗ', async () => {
  await overBot(); await mkRun('r1s')
  await stop402('r1s'); p.markCancelRequested('r1s'); await end402('r1s'); await p.flushAll()
  expect((await run('r1s')).status).toBe('cancelled')
})

test('lượt khách, thử, theo dõi không đỗ: thẻ ngay, kết thúc budget_exceeded', async () => {
  await overBot()
  for (const [id, trigger] of [['rg', 'channel'], ['rt', 'test']] as const) {
    await mkRun(id, { trigger })
    await stop402(id); await end402(id); await p.flushAll()
    expect(await run(id)).toMatchObject({ status: 'failed', endReason: 'budget_exceeded' })
    expect((await cards('th1', id))[0]).not.toHaveProperty('state')
    expect(await waitingRows(id)).toEqual([])
  }
})

test('subagent chạm trần mà lượt chính vẫn xong: kết thúc thường, thẻ chỉ để biết', async () => {
  await overBot(); await mkRun('rm')
  await stop402('rm')
  await p.handle({ type: 'event.durable', botId: 'b1', runId: 'rm', eventType: 'turn/end', data: { reason: { kind: 'completed' } } }); await p.flushAll()
  expect(await run('rm')).toMatchObject({ status: 'completed', endReason: null })
  expect(await cards('th1', 'rm')).toEqual([expect.objectContaining({ kind: 'budget_stop' })])
  expect(await waitingRows('rm')).toEqual([])
})

test('Supervisor.send: chạm trần trước lượt thì đỗ với lời gốc, không gửi xuống runner', async () => {
  await setBudget(db, { orgId: 'o1', scope: 'org', monthlyUsd: 1, by: 'u1' })
  await db.insert(schema.spendMonth).values({ orgId: 'o1', month: month(), scope: 'org', scopeId: 'o1', usd: '2' })
  await db.insert(schema.run).values({ id: 'r2', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  const f = fakeHub()
  const sup = supervisor(f.hub)
  await sup.prompt({ botId: privateSession('b1'), runId: 'r2', text: 'xin chào', mode: 'followup', files: [{ id: 'f1', name: 'a.txt' }] })
  await p.flushAll()
  expect(f.sent.map((m) => m.type)).not.toContain('session.prompt')
  expect(spawned.n).toBe(0)
  expect(await run('r2')).toMatchObject({ status: 'parked', parkReason: 'budget', endReason: null, error: null })
  expect(await cards('th1', 'r2')).toEqual([expect.objectContaining({ kind: 'budget_stop', state: 'waiting', scope: 'org', spentUsd: 2, limitUsd: 1 })])
  const [kept] = await db.select().from(schema.runPrompt).where(eq(schema.runPrompt.runId, 'r2'))
  const [key] = await db.select().from(schema.spaceKey).where(eq(schema.spaceKey.spaceId, 's1'))
  expect(JSON.parse(open(unwrapSpaceKey(master, key!.wrappedKey, 's1'), kept!.payload, `run_prompt:${kept!.id}:s1`))).toEqual({ text: 'xin chào', files: [{ id: 'f1', name: 'a.txt' }] })
  await sup.stopAll()
})

test('Supervisor.send: còn trong trần thì gửi như thường; bot chạy bằng gói không bị chặn trước', async () => {
  await setBudget(db, { orgId: 'o1', scope: 'org', monthlyUsd: 1, by: 'u1' })
  await db.insert(schema.spendMonth).values({ orgId: 'o1', month: month(), scope: 'org', scopeId: 'o1', usd: '0.5' })
  await db.insert(schema.run).values({ id: 'r3', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  const f = fakeHub()
  const sup = supervisor(f.hub)
  await sup.prompt({ botId: privateSession('b1'), runId: 'r3', text: 'xin chào', mode: 'followup' })
  expect(f.sent.map((m) => m.type)).toContain('session.prompt')
  expect((await run('r3')).status).not.toBe('failed')

  await db.update(schema.spendMonth).set({ usd: '2' })
  await db.insert(schema.run).values({ id: 'r4', orgId: 'o1', spaceId: 's1', threadId: 'th2', botId: 'b2' })
  await sup.prompt({ botId: privateSession('b2'), runId: 'r4', text: 'xin chào', mode: 'followup' })
  expect(f.sent.filter((m) => m.type === 'session.prompt')).toHaveLength(2)
  expect((await run('r4')).endReason).toBeNull()
  await sup.stopAll()
})

test('Supervisor.send: nhắn chen (steer) lượt đang chạy khi đã chạm trần thì không đánh lỗi lượt, không đăng thẻ, vẫn gửi', async () => {
  await setBudget(db, { orgId: 'o1', scope: 'org', monthlyUsd: 1, by: 'u1' })
  await db.insert(schema.spendMonth).values({ orgId: 'o1', month: month(), scope: 'org', scopeId: 'o1', usd: '2' })
  await db.insert(schema.run).values({ id: 'r5', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status: 'running' })
  const f = fakeHub()
  const sup = supervisor(f.hub)
  await sup.prompt({ botId: privateSession('b1'), runId: 'r5', text: 'thêm ý này', mode: 'steer' })
  await p.flushAll()
  expect(f.sent).toContainEqual(expect.objectContaining({ type: 'session.prompt', runId: 'r5', mode: 'steer' }))
  expect(await run('r5')).toMatchObject({ status: 'running', endReason: null })
  expect(await cards('th1', 'r5')).toEqual([])
  await sup.stopAll()
})

test('budget.stop khi kiểm lại không còn trần nào bị vượt: thẻ không có số liệu (figures: false)', async () => {
  await db.insert(schema.run).values({ id: 'r6', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', status: 'running', trigger: 'channel' })
  await p.handle({ type: 'budget.stop', botId: 'b1', runId: 'r6', message: 'ARIS_BUDGET_EXCEEDED Công ty' })
  await p.flushAll()
  expect((await run('r6')).endReason).toBe('budget_exceeded')
  expect(await cards('th1', 'r6')).toEqual([expect.objectContaining({ kind: 'budget_stop', figures: false })])
})

test('Supervisor.send: không kiểm được trần (DB hỏng) thì vẫn chặn, lỗi lượt là câu tiếng Việt cố định', async () => {
  await db.insert(schema.run).values({ id: 'r7', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  const f = fakeHub()
  const sup = supervisor(f.hub)
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
  broken.on = true
  try { await sup.prompt({ botId: privateSession('b1'), runId: 'r7', text: 'xin chào', mode: 'followup' }) } finally { broken.on = false }
  expect(f.sent.map((m) => m.type)).not.toContain('session.prompt')
  expect(await run('r7')).toMatchObject({ status: 'failed', error: { message: 'Không kiểm được trần chi tiêu, thử lại sau.' } })
  expect(logged.mock.calls.flat().join(' ')).toContain('connection refused')
  logged.mockRestore()
  await sup.stopAll()
})
