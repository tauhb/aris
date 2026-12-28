// Chốt "mọi lời gọi": mỗi yêu cầu tới model phải có đúng một dòng sổ. dsh thêm lời gọi nền mới mà sổ không ghi thì đỏ ở đây.
import { mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, startMockGateway, type MockGateway, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, runMigrations, schema, seal, type Db } from '@aris/db'
import { startRuntime, type Runtime } from '../src/index.ts'
import { privateSession } from '../src/session-key.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, rt: Runtime, mock: MockGateway

const rows = () => db.select().from(schema.usageRecord).where(eq(schema.usageRecord.botId, 'b1'))
/** Gửi một lượt rồi chờ run xong: lượt sau gửi khi lượt trước còn chạy sẽ bị xếp hàng. */
const prompt = async (id: string, text: string) => {
  await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await rt.supervisor.prompt({ botId: privateSession('b1'), runId: id, text, mode: 'followup' })
  await vi.waitFor(async () => {
    const [r] = await db.select().from(schema.run).where(eq(schema.run.id, id))
    expect(r?.status).toBe('completed')
  }, { timeout: 60_000, interval: 200 })
}

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  mock = await startMockGateway()
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', label: 'Mock', baseUrl: mock.url, apiKey: seal(master, 'sk', 'model_credential:c1'), models: ['mock-a'] })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris', modelProvider: 'c1', modelId: 'mock-a' })
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' })
  rt = await startRuntime({ db, master, dataDir: mkdtempSync(join(tmpdir(), 'aris-usage-')), gatewayUrl: mock.url, internalSecret: 'bi-mat', compaction: { thresholdRatio: 0.15, retainTokens: 2048 } })
})
afterAll(async () => { await rt?.close(); await mock?.close(); await end(); await t?.drop() })

test('lượt chính, subagent và nén: mỗi yêu cầu tới model có đúng một dòng sổ, đúng loại', async () => {
  const warn = vi.spyOn(console, 'warn')
  // Bản tóm tắt ngắn: mặc định mock lặp lại cả chỉ dẫn nén nên "tóm tắt" không nhỏ hơn gốc, dsh bỏ bản nén (xem báo cáo).
  mock.script({ when: (r) => r.lastUserText.startsWith('You are now acting as a compaction engine'), reply: { text: 'Tóm tắt.' } })
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText === 'giao việc', reply: { toolCall: { name: 'subagent', args: { description: 'việc con', prompt: 'việc con' } } } })
  await prompt('r1', 'giao việc')
  await vi.waitFor(async () => expect((await rows()).map((u) => u.kind)).toEqual(expect.arrayContaining(['turn', 'subagent'])), { timeout: 60_000, interval: 200 })

  // Đủ dài để vượt ngưỡng nén 0.15 của contextWindow 131072.
  await prompt('r2', 'x'.repeat(90_000))
  await prompt('r3', 'y'.repeat(90_000))
  await vi.waitFor(async () => expect((await rows()).some((u) => u.kind === 'compaction')).toBe(true), { timeout: 90_000, interval: 200 })

  try {
    await vi.waitFor(async () => expect((await rows()).length).toBe(mock.requests.length), { timeout: 30_000, interval: 200 })
  } catch (e) {
    console.log('rows', (await rows()).map((u) => u.kind), 'requests', mock.requests.map((r) => `${r.lastRole}:${r.lastUserText.slice(0, 40)}`))
    throw e
  }
  for (const u of await rows()) expect(u.model).toBe('c1/mock-a')
  // Lời gọi nén kể cả lần dsh bỏ kết quả: số dòng nén bằng số yêu cầu nén.
  const nen = mock.requests.filter((r) => r.lastUserText.includes('You are now acting as a compaction engine')).length
  expect((await rows()).filter((u) => u.kind === 'compaction').length).toBe(nen)
  // Số token là số thật của lời gọi (mock tính ≈4 ký tự/token): lượt 90.000 ký tự phải ra hàng chục nghìn token vào.
  const lon = (await rows()).filter((u) => u.kind === 'turn' && u.inputTokens >= 20_000)
  expect(lon.length).toBeGreaterThan(0)
  for (const u of lon) { expect(u.inputTokens).toBeLessThan(60_000); expect(u.outputTokens).toBeGreaterThan(0) }
  // Lượt chính + subagent bằng đúng số yêu cầu không phải nén, và bridge không gặp purpose lạ hay lời gọi không có sessionId.
  expect((await rows()).filter((u) => u.kind === 'turn' || u.kind === 'subagent').length).toBe(mock.requests.length - nen)
  expect(warn.mock.calls.filter((c) => String(c[0]).startsWith('[usage]'))).toEqual([])
  warn.mockRestore()
}, 240_000)

test('dừng giữa luồng không làm hỏng lớp bọc luồng; lượt sau vẫn chạy và được ghi sổ', async () => {
  // Mock trả chunk đầu rồi dừng 8 giây: huỷ rơi vào giữa luồng, đường return() của generator.
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText === 'trả lời chậm', reply: { text: 'chậm' }, pauseAfterFirstChunkMs: 8_000 })
  const turns = async () => (await rows()).filter((u) => u.kind === 'turn').length
  await db.insert(schema.run).values({ id: 'r4', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await rt.supervisor.prompt({ botId: privateSession('b1'), runId: 'r4', text: 'trả lời chậm', mode: 'followup' })
  await vi.waitFor(() => expect(mock.requests.some((r) => r.lastUserText === 'trả lời chậm')).toBe(true), { timeout: 30_000, interval: 100 })
  // Nén (nếu có) đã xong trước lời gọi này: chỉ đếm dòng sổ phát sinh từ đây.
  const before0 = (await rows()).length
  await new Promise((x) => setTimeout(x, 1_000))
  await rt.supervisor.cancel(privateSession('b1'), { stop: true })
  await vi.waitFor(async () => expect((await db.select().from(schema.run).where(eq(schema.run.id, 'r4')))[0]?.status).toBe('cancelled'), { timeout: 30_000, interval: 200 })
  // NC15b mục 4.4: mock chưa gửi usage khi bị cắt, nên lời gọi bị dừng có đúng một dòng với số token ước tính (estimated).
  await vi.waitFor(async () => expect((await rows()).slice(before0)).toHaveLength(1), { timeout: 10_000, interval: 200 })
  const [cut] = (await rows()).slice(before0)
  expect(cut!.estimated).toBe(true)
  expect(cut!.inputTokens).toBeGreaterThan(0)
  expect((await rows()).length).toBeLessThanOrEqual(mock.requests.length)

  const before = await turns()
  await prompt('r5', 'tiếp tục')
  await vi.waitFor(async () => expect(await turns()).toBeGreaterThan(before), { timeout: 30_000, interval: 200 })
  expect((await rows()).length).toBeLessThanOrEqual(mock.requests.length)
}, 120_000)

test('lời gọi của subagent thuộc run đã tạo ra nó, kể cả khi bot đã sang run mới', async () => {
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText === 'giao việc chậm', reply: { toolCall: { name: 'subagent', args: { description: 'việc con chậm', prompt: 'việc con chậm' } } } })
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.startsWith('việc con chậm'), reply: { text: 'xong việc con' }, delayMs: 5_000 })
  const seen = new Set((await rows()).map((u) => u.id))
  await db.insert(schema.run).values({ id: 'r6', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await rt.supervisor.prompt({ botId: privateSession('b1'), runId: 'r6', text: 'giao việc chậm', mode: 'followup' })
  await vi.waitFor(() => expect(mock.requests.some((r) => r.lastUserText.startsWith('việc con chậm'))).toBe(true), { timeout: 30_000, interval: 100 })
  // Bot sang run r7 trong khi con còn chờ model.
  await db.insert(schema.run).values({ id: 'r7', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await rt.supervisor.prompt({ botId: privateSession('b1'), runId: 'r7', text: 'lượt sau', mode: 'followup' })
  await vi.waitFor(async () => {
    for (const id of ['r6', 'r7']) expect((await db.select().from(schema.run).where(eq(schema.run.id, id)))[0]?.status).toBe('completed')
  }, { timeout: 60_000, interval: 200 })
  await vi.waitFor(async () => expect((await rows()).filter((u) => !seen.has(u.id) && u.kind === 'subagent').length).toBeGreaterThan(0), { timeout: 30_000, interval: 200 })
  for (const u of (await rows()).filter((u) => !seen.has(u.id) && u.kind === 'subagent')) expect(u.runId).toBe('r6')
}, 120_000)
