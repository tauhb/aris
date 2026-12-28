// Bật sẵn (GĐ 1, spec §8): mở runner và phiên mà không tạo lượt, không gọi model, không xếp hàng.
import { mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, startMockGateway, type MockGateway, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, runMigrations, schema, seal, type Db } from '@aris/db'
import { startRuntime, type Runtime } from '../src/index.ts'
import { privateSession } from '../src/session-key.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, rt: Runtime, mock: MockGateway
/** Cửa sổ nhỏ và tin dài: ngữ cảnh vượt ngưỡng tóm tắt sẵn (xem warm-summary.e2e.test.ts). */
const CW = 48_000, LONG = 24_000, WARM_IDLE_MS = 1500

const runs = () => db.select().from(schema.run)
const until = (f: () => Promise<boolean>) => vi.waitFor(async () => expect(await f()).toBe(true), { timeout: 60_000, interval: 100 })
let n = 0
async function turn(botId: string, threadId: string, text: string) {
  const id = `r${++n}`
  await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId, botId })
  await rt.supervisor.prompt({ botId: privateSession(botId), runId: id, text, mode: 'followup' })
  await until(async () => (await db.select().from(schema.run).where(eq(schema.run.id, id)))[0]?.status === 'completed')
}

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  mock = await startMockGateway()
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.member).values({ id: 'm1', organizationId: 'o1', userId: 'u1', role: 'owner' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' })
  await db.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', label: 'M', baseUrl: mock.url, apiKey: seal(master, 'k', 'model_credential:c1'), authKind: 'api_key', models: ['mock-a'] })
  for (const [id, o] of [['b1', {}], ['agent', { engine: 'agent' }], ['khong-model', { modelProvider: null, modelId: null }]] as const) {
    await db.insert(schema.bot).values({ id, orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: id, modelProvider: 'c1', modelId: 'mock-a', ...o })
    await db.insert(schema.thread).values({ id: `th-${id}`, orgId: 'o1', spaceId: 's1', botId: id })
  }
  const small = { route: 'aris-gateway', contextWindow: CW }
  rt = await startRuntime({
    db, master, dataDir: mkdtempSync(join(tmpdir(), 'aris-prewarm-')), gatewayUrl: mock.url, internalSecret: 'bi-mat', routineTickMs: 3_600_000, testing: { memoryReview: false },
    compaction: { thresholdRatio: 0.7, headroomTokens: 512, maxTokens: 256, retainTokens: 256 }, routeOverrides: { 'c1/mock-a': small }, warmIdleMs: WARM_IDLE_MS,
  })
})
afterAll(async () => { await rt?.close(); await mock?.close(); await end(); await t?.drop() })

test('runner tắt: mở sẵn runner và phiên, không gọi model, không tạo lượt; gọi lại thì đã sẵn', async () => {
  expect(await rt.supervisor.prewarm(privateSession('b1'))).toBe('started')
  expect(rt.supervisor.runnerOf('s1')).toBeDefined()
  expect(await rt.supervisor.prewarm(privateSession('b1'))).toBe('live')
  await new Promise((r) => setTimeout(r, WARM_IDLE_MS * 2))
  expect(mock.requests).toHaveLength(0)
  expect(await runs()).toHaveLength(0)
})

test('mở sẵn và gửi tin cùng lúc: lượt vẫn xong', async () => {
  await rt.supervisor.restartRunners('o1', 's1')
  await Promise.all([rt.supervisor.prewarm(privateSession('b1')), turn('b1', 'th-b1', 'xin chào')])
})

test('bot chạy bằng CLI, chưa chọn model hay đã hết trần: bỏ qua', async () => {
  expect(await rt.supervisor.prewarm(privateSession('agent'))).toBe('skipped')
  expect(await rt.supervisor.prewarm(privateSession('khong-model'))).toBe('skipped')
  await rt.supervisor.restartRunners('o1', 's1')
  const month = (await db.execute<{ m: string }>(sql`select to_char(now() at time zone 'Asia/Ho_Chi_Minh','YYYY-MM') m`)).rows[0]!.m
  await db.insert(schema.budget).values({ orgId: 'o1', scope: 'bot', scopeId: 'b1', monthlyUsd: '0.000001' })
  await db.insert(schema.spendMonth).values({ orgId: 'o1', month, scope: 'bot', scopeId: 'b1', usd: '2' }).onConflictDoUpdate({ target: [schema.spendMonth.orgId, schema.spendMonth.month, schema.spendMonth.scope, schema.spendMonth.scopeId], set: { usd: '2' } })
  expect(await rt.supervisor.prewarm(privateSession('b1'))).toBe('skipped')
  expect(rt.supervisor.runnerOf('s1')).toBeUndefined()
  await db.delete(schema.budget); await db.delete(schema.spendMonth)
})

test('phiên có lịch sử dài được mở sẵn: chưa có lượt mới thì không tóm tắt', async () => {
  for (let i = 0; i < 3; i++) await turn('b1', 'th-b1', `DAI ${i} ${'x'.repeat(LONG)}`)
  // Tắt runner trước khi bot kịp rảnh đủ lâu để tự tóm tắt.
  await rt.supervisor.restartRunners('o1', 's1')
  const before = mock.requests.length
  expect(await rt.supervisor.prewarm(privateSession('b1'))).toBe('started')
  await new Promise((r) => setTimeout(r, WARM_IDLE_MS * 3))
  expect(mock.requests.length).toBe(before)
}, 180_000)
