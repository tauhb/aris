// Ngân sách kết quả tool (NC2 mục D): kết quả dài chỉ vào model dưới dạng bản cắt kèm id, phần còn lại đọc bằng read_result.
import { mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, startMockGateway, type MockGateway, type RecordedRequest, type TestDatabase } from '@aris/testkit'
// @ts-expect-error bridge là JS thuần
import { createResultStore } from '../bridge/result-store.js'
import { createDb, newWrappedSpaceKey, runMigrations, schema, seal, writeMemory, type Db } from '@aris/db'
import { startRuntime, type Runtime } from '../src/index.ts'
import { privateSession } from '../src/session-key.ts'

const master = randomBytes(32)
let dataDir: string
let t: TestDatabase, db: Db, end: () => Promise<void>, rt: Runtime, mock: MockGateway
let seq = 0, runSeq = 0

const said = (text: string) => (r: RecordedRequest) => r.lastRole === 'user' && r.lastUserText === text
const until = (f: () => boolean | Promise<boolean>, timeout = 60_000) => vi.waitFor(async () => expect(await f()).toBe(true), { timeout, interval: 100 })
const textOf = (m: { content: unknown }) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))
const lastTool = (r: RecordedRequest) => textOf(r.messages.filter((m) => m.role === 'tool').at(-1)!)

async function mkBot() {
  const n = ++seq
  const botId = `b${n}`, threadId = `th${n}`
  await db.insert(schema.bot).values({ id: botId, orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: `Bot${n}`, instructions: 'x', modelProvider: 'c1', modelId: 'mock-a' })
  await db.insert(schema.thread).values({ id: threadId, orgId: 'o1', spaceId: 's1', botId })
  return { botId, threadId }
}
async function turn(b: { botId: string; threadId: string }, text: string) {
  const id = `r${++runSeq}`
  await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: b.threadId, botId: b.botId })
  await rt.supervisor.prompt({ botId: privateSession(b.botId), runId: id, text, mode: 'followup' })
  await until(async () => (await db.select().from(schema.run).where(eq(schema.run.id, id)))[0]?.status === 'completed')
  return id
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
  await db.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', label: 'Mock', baseUrl: mock.url, apiKey: seal(master, 'sk', 'model_credential:c1'), models: ['mock-a'] })
  // Memory chung dài hơn 8.000 ký tự: recall_memory trả hết, mục 18 là chỗ chỉ có ở phần giữa.
  const items = Array.from({ length: 36 }, (_, i) => ({ id: `m${String(i).padStart(3, '0')}`, text: `Mục ${i}${i === 18 ? ' GIUA-DUY-NHAT' : ''} ${'x'.repeat(400)}` }))
  await db.transaction((tx) => writeMemory(tx, master, { spaceId: 's1', scope: 'shared', by: 'user:u1', change: () => items }))
  dataDir = mkdtempSync(join(tmpdir(), 'aris-budget-'))
  rt = await startRuntime({ db, master, dataDir, gatewayUrl: mock.url, internalSecret: 'bi-mat', routineTickMs: 3_600_000 })
})
afterAll(async () => { await rt?.close(); await mock?.close(); await end(); await t?.drop() })

test('kết quả dài bị cắt kèm id, read_result lấy được phần giữa, id lạ báo không còn', async () => {
  const b = await mkBot()
  mock.script({ when: said('tra memory chung'), reply: { toolCall: { name: 'recall_memory', args: { scope: 'shared' } } } })
  mock.script({
    when: (r) => r.lastRole === 'tool' && lastTool(r).includes('[Kết quả đầy đủ: id='),
    get reply() {
      const id = /id=([a-z0-9]{8})/.exec(lastTool(mock.requests.at(-1)!))![1]!
      // Tên tool và tham số cũ (alias tạm, legacy-tools.js) chạy như read_result.
      return { toolCall: { name: 'xem_ket_qua', args: { id, tim: 'GIUA-DUY-NHAT' } } }
    },
  })
  mock.script({ when: (r) => r.lastRole === 'tool' && lastTool(r).includes('GIUA-DUY-NHAT'), reply: { toolCall: { name: 'read_result', args: { id: 'zzzzzzzz', search: 'a' } } } })
  mock.script({ when: (r) => r.lastRole === 'tool' && lastTool(r).includes('Không còn kết quả này'), reply: { text: 'XONG-NGAN-SACH' } })
  await turn(b, 'tra memory chung')
  const mine = mock.requests.filter((r) => r.toolNames.includes('read_result') && r.messages.some((m) => textOf(m).includes('tra memory chung')))
  expect(mine.length).toBeGreaterThanOrEqual(4)
  // 1. Tin tool đầu: bản cắt, không quá ngân sách cộng dòng chân, có id, không lộ phần giữa.
  const first = lastTool(mine[1]!)
  expect(first).toContain('[Kết quả đầy đủ: id=')
  expect(first.length).toBeLessThanOrEqual(8000 + 120)
  expect(first).not.toContain('GIUA-DUY-NHAT')
  // 2. read_result tìm được phần giữa.
  expect(lastTool(mine[2]!)).toContain('GIUA-DUY-NHAT')
  // 3. id lạ.
  expect(lastTool(mine[3]!)).toContain('Không còn kết quả này')
}, 120_000)

test('kết quả ngắn đi nguyên văn, không có dòng chân', async () => {
  const b = await mkBot()
  mock.script({ when: said('ghi một ý'), reply: { toolCall: { name: 'remember', args: { text: 'NGAN-GON-OK' } } } })
  await turn(b, 'ghi một ý')
  const r = mock.requests.filter((x) => x.messages.some((m) => textOf(m).includes('ghi một ý')) && x.lastRole === 'tool').at(-1)!
  expect(lastTool(r)).toContain('Đã ghi [')
  expect(lastTool(r)).not.toContain('Kết quả đầy đủ')
}, 120_000)

test('đọc lại kết quả có nguồn nhiễm bằng read_result thì lượt đọc bị đánh dấu nhiễm; kết quả không nhiễm thì không', async () => {
  const b = await mkBot()
  // Kho của runner nằm ở <dsh-home>/results; bridge tạo nó lúc runner chạy, nên gọi một lượt trước để runner dựng xong.
  await turn(b, 'chào')
  const store = createResultStore(join(dataDir, 'runners', 's1', 'dsh-home', 'results'))
  const sess = `bot-${b.botId}#1`
  const dirty = await store.put(sess, 'NOI-DUNG-WEB\nhàng hai', 'web')
  const clean = await store.put(sess, 'NOI-DUNG-SACH\nhàng hai')
  mock.script({ when: said('đọc bản nhiễm'), reply: { toolCall: { name: 'read_result', args: { id: dirty, search: 'NOI-DUNG-WEB' } } } })
  mock.script({ when: said('đọc bản sạch'), reply: { toolCall: { name: 'read_result', args: { id: clean, search: 'NOI-DUNG-SACH' } } } })
  const r1 = await turn(b, 'đọc bản sạch')
  expect((await db.select().from(schema.run).where(eq(schema.run.id, r1)))[0]).toMatchObject({ tainted: false })
  const r2 = await turn(b, 'đọc bản nhiễm')
  expect((await db.select().from(schema.run).where(eq(schema.run.id, r2)))[0]).toMatchObject({ tainted: true, taintSource: 'web' })
}, 120_000)
