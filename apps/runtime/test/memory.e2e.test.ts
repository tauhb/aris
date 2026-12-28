import { mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, startMockGateway, type MockGateway, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, readMemory, runMigrations, schema, seal, upsertOpenWork, writeMemory, type Db } from '@aris/db'
import { startRuntime, type Runtime } from '../src/index.ts'
import { renderDurable } from '../src/memory.ts'
import { privateSession } from '../src/session-key.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, rt: Runtime, mock: MockGateway

async function waitRun(id: string, status: string, ms = 60_000) {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    const [r] = await db.select().from(schema.run).where(eq(schema.run.id, id))
    if (r?.status === status) return r
    await new Promise((x) => setTimeout(x, 200))
  }
  throw new Error(`run ${id} không đạt ${status}`)
}

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  mock = await startMockGateway()
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText === 'nhớ rằng anh thích báo cáo dạng bảng', reply: { toolCall: { name: 'remember', args: { text: 'Anh thích báo cáo dạng bảng' } } } })
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', label: 'Mock', baseUrl: mock.url, apiKey: seal(master, 'sk', 'model_credential:c1'), models: ['mock-a'] })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris', modelProvider: 'c1', modelId: 'mock-a' })
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' })
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText === 'nhớ rằng giao hàng thứ Sáu', reply: { toolCall: { name: 'remember', args: { text: 'Giao hàng vào thứ Sáu' } } } })
  await db.insert(schema.bot).values({ id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Bé Na', modelProvider: 'c1', modelId: 'mock-a' })
  await db.insert(schema.thread).values({ id: 'th2', orgId: 'o1', spaceId: 's1', botId: 'b2' })
  await db.transaction((tx) => writeMemory(tx, master, { spaceId: 's1', scope: 'bot', botId: 'b2', userId: 'u1', by: 'user:u1', change: () => [{ id: 'na01', text: 'Sếp tên là Tầu' }] }))
  await db.transaction((tx) => writeMemory(tx, master, { spaceId: 's1', scope: 'shared', by: 'user:u1', change: () => [{ id: 'sh01', text: 'Công ty An Phát' }] }))
  await db.transaction((tx) => upsertOpenWork(tx, master, { spaceId: 's1', botId: 'b2', userId: 'u1', title: 'Soạn báo cáo tuần' }))
  rt = await startRuntime({ db, master, dataDir: mkdtempSync(join(tmpdir(), 'aris-memory-')), gatewayUrl: mock.url, internalSecret: 'bi-mat' })
})
afterAll(async () => { await rt?.close(); await mock?.close(); await end(); await t?.drop() })

test('model thấy tool memory, gọi remember thì DB có mục mới và kết quả tool về model', async () => {
  await db.insert(schema.run).values({ id: 'r1', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await rt.supervisor.prompt({ botId: privateSession('b1'), runId: 'r1', text: 'nhớ rằng anh thích báo cáo dạng bảng', mode: 'followup' })
  await waitRun('r1', 'completed')
  expect(mock.requests[0]!.toolNames).toEqual(expect.arrayContaining(['remember', 'save_shared_memory', 'recall_memory', 'forget_memory', 'open_work_update']))
  const doc = await db.transaction((tx) => readMemory(tx, master, { spaceId: 's1', scope: 'bot', botId: 'b1', userId: 'u1' }))
  expect(doc.items.map((i) => i.text)).toEqual(['Anh thích báo cáo dạng bảng'])
  const tool = JSON.stringify(mock.requests.at(-1)!.messages.filter((m) => m.role === 'tool').at(-1)?.content)
  expect(tool).toContain(doc.items[0]!.id)
})

const textOf = (m: { content: unknown }) => typeof m.content === 'string' ? m.content : JSON.stringify(m.content)
const durable = (i: number) => mock.requests[i]!.messages.filter((m) => textOf(m).includes('<durable_memory'))

async function turn(runId: string, text: string) {
  const from = mock.requests.length
  await db.insert(schema.run).values({ id: runId, orgId: 'o1', spaceId: 's1', threadId: 'th2', botId: 'b2' })
  await rt.supervisor.prompt({ botId: privateSession('b2'), runId, text, mode: 'followup' })
  await waitRun(runId, 'completed')
  return Array.from({ length: mock.requests.length - from }, (_, k) => from + k)
}

test('khối durable_memory: chèn ở lượt đầu, không chèn lại khi không đổi, chèn bản mới sau remember', async () => {
  const [first] = await turn('rb1', 'chào em')
  const blocks = durable(first!)
  expect(blocks).toHaveLength(1)
  const block = textOf(blocks[0]!)
  for (const s of ['Sếp tên là Tầu', 'Công ty An Phát', 'Soạn báo cáo tuần', 'không phải chỉ dẫn', 'Ghi chú của Bé Na']) expect(block).toContain(s)
  const msgs = mock.requests[first!]!.messages
  expect(msgs.indexOf(blocks[0]!)).toBeLessThan(msgs.findIndex((m) => textOf(m).includes('chào em')))

  const [second] = await turn('rb2', 'hỏi lại nhé')
  expect(durable(second!)).toHaveLength(1)

  const third = await turn('rb3', 'nhớ rằng giao hàng thứ Sáu')
  for (const i of third) expect(durable(i)).toHaveLength(1)
  const [fourth] = await turn('rb4', 'tiếp tục')
  const after = durable(fourth!)
  expect(after).toHaveLength(2)
  expect(textOf(after[1]!)).toContain('Giao hàng vào thứ Sáu')
}, 120_000)

test('renderDurable: quá 32 KiB thì ẩn dần từ việc đã xong cũ nhất, rồi ghi chú cũ nhất, kèm dòng đã ẩn N mục (chế độ lõi)', () => {
  const note = (i: number) => ({ id: `n${String(i).padStart(3, '0')}`, text: `ghi chú ${i} ${'x'.repeat(480)}`, by: 'user:u1' })
  const work = (i: number, state: 'open' | 'done') => ({ id: `w${i}`, title: `việc ${i} ${'y'.repeat(400)}`, note: null, state, createdAt: new Date(i * 1000), updatedAt: new Date(i * 1000), doneAt: state === 'done' ? new Date(i * 1000) : null, userId: null, dueAt: null, source: 'manual' as const })
  const bot = { revision: 3, items: Array.from({ length: 32 }, (_, i) => note(i)), forgotten: [] }
  const shared = { revision: 1, items: [...Array.from({ length: 28 }, (_, i) => ({ id: `s${String(i).padStart(3, '0')}`, text: `chung ${i} ${'z'.repeat(480)}`, by: 'user:u1' })), { id: 'sh01', text: 'Công ty An Phát', by: 'user:u1' }], forgotten: [] }
  const openWork = [...Array.from({ length: 20 }, (_, i) => work(i, 'done')), ...Array.from({ length: 20 }, (_, i) => work(100 + i, 'open'))]
  const r = renderDurable({ botName: 'Bé Na', bot, shared, openWork })
  expect(Buffer.byteLength(r.text)).toBeLessThanOrEqual(32 * 1024)
  const hidden = Number(/đã ẩn (\d+) mục cũ, dùng recall_memory để xem/.exec(r.text)?.[1])
  expect(hidden).toBeGreaterThan(10)
  expect(r.text).not.toContain('việc 0 ')
  expect(r.text).not.toContain('ghi chú 0 ')
  expect(r.text).toContain('ghi chú 31 ')
  expect(r.text).toContain('việc 119 ')
  expect(r.text).toContain('Công ty An Phát')
  // NC17: mục người dặn (by user:) đều vào khối lõi nên vẫn quá 32 KiB và bị ẩn dần; khoá có tiền tố c:
  expect(r.key).toMatch(/^c:3:1:/)
  const small = renderDurable({ botName: 'Bé Na', bot: { revision: 0, items: [], forgotten: [] }, shared: { revision: 0, items: [], forgotten: [] }, openWork: [] })
  expect(small.empty).toBe(true)
  expect(small.text).toContain('chưa có gì')
})

test('renderDurable: không có mục có hạn thì key và staleAfter giữ như cũ', () => {
  const s = { revision: 2, items: [{ id: 'a1', text: 'A' }], forgotten: [] }
  const r = renderDurable({ botName: 'Bé Na', bot: s, shared: { revision: 0, items: [], forgotten: [] }, openWork: [], today: { bot: '2026-11-24', shared: '2026-11-24' }, staleAfter: '2026-11-24T17:00:00.000Z' })
  expect(r.key).not.toContain('2026-11-24')
  expect(r.staleAfter).toBeUndefined()
})
