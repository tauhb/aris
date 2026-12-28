// Dữ liệu thật của hook dsh (đã đo, một đối số, không có tham số cha):
//   subagent/start: { runId, provider: 'spawn', id (= childId = id agent con), local }
//   subagent/end:   như start + stopReason ('completed' | khác = lỗi) + lastAssistantMessage (mảng khối văn bản)
// Nhãn việc không có trong hook; bridge lấy từ tham số `description` của lời gọi tool subagent.
import { mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, startMockGateway, type MockGateway, type RecordedRequest, type TestDatabase } from '@aris/testkit'
import { createDb, listMessages, newWrappedSpaceKey, runMigrations, schema, seal, type Db } from '@aris/db'
import { startRuntime, type Runtime } from '../src/index.ts'
import { privateSession } from '../src/session-key.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, rt: Runtime, mock: MockGateway

const statusOf = async (id: string) => (await db.select().from(schema.run).where(eq(schema.run.id, id)))[0]?.status
const waitRun = (id: string, status: string) => vi.waitFor(async () => expect(await statusOf(id)).toBe(status), { timeout: 30_000, interval: 100 })
const prompt = async (id: string, text: string) => {
  await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await rt.supervisor.prompt({ botId: privateSession('b1'), runId: id, text, mode: 'followup' })
}
const toolTexts = () => JSON.stringify(mock.requests.flatMap((r) => r.messages.filter((m) => m.role === 'tool').map((m) => m.content)))
const said = (text: string) => (r: RecordedRequest) => r.lastRole === 'user' && r.lastUserText === text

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
  rt = await startRuntime({ db, master, dataDir: mkdtempSync(join(tmpdir(), 'aris-subagent-')), gatewayUrl: mock.url, internalSecret: 's', routineTickMs: 3_600_000 })
})
afterAll(async () => { await rt?.close(); await mock?.close(); await end(); await t?.drop() })

// dsh trả lỗi ACTIVATION_LIMIT_REACHED cho model dưới dạng chữ "subagent limit reached (active child limit: N)".
test('tối đa 4 subagent cùng lúc: cái thứ 5 bị từ chối', async () => {
  // Các con chưa xong khi lời gọi thứ 5 được xử lý.
  mock.script({ when: (r) => r.lastUserText.startsWith('Việc con'), reply: { text: 'con xong' }, delayMs: 3000 })
  mock.script({ when: said('chạy 5'), reply: { toolCalls: Array.from({ length: 5 }, (_, i) => ({ name: 'subagent', args: { description: 'Việc con', prompt: `Việc con ${i}` } })) } })
  await prompt('r1', 'chạy 5')
  await vi.waitFor(() => expect(toolTexts()).toContain('subagent limit reached (active child limit: 4)'), { timeout: 60_000, interval: 200 })
  // toolTexts gộp tool result của mọi request nên đếm theo id khác nhau.
  expect(new Set(toolTexts().match(/started subagent [0-9a-f-]+/g))).toHaveLength(4)
  // Lời gọi lỗi (thứ 5) không đăng thẻ.
  await vi.waitFor(async () => expect((await subCards()).filter((c) => c.task === 'Việc con')).toHaveLength(4), { timeout: 30_000, interval: 200 })
  // Đợi 4 con xong hẳn để không chiếm chỗ của các test sau (cùng bot, cùng cây).
  await vi.waitFor(() => expect(new Set(JSON.stringify(mock.requests.map((r) => r.messages)).match(/Background subagent [0-9a-f-]+ finished/g))).toHaveLength(4), { timeout: 60_000, interval: 200 })
}, 120_000)

test('subagent không gọi được subagent', async () => {
  mock.script({ when: said('lồng'), reply: { toolCall: { name: 'subagent', args: { description: 'Cấp hai', prompt: 'cấp hai' } } } })
  mock.script({ when: (r) => r.lastUserText.startsWith('cấp hai'), reply: { toolCall: { name: 'subagent', args: { description: 'Cấp ba', prompt: 'cấp ba' } } } })
  await prompt('r2', 'lồng')
  await waitRun('r2', 'completed')
  // Con chạy nền: lượt của cha xong không có nghĩa con đã gọi model. Chờ con xong rồi mới kết luận, nếu không cả hai dòng dưới đều đúng hay sai theo may rủi.
  await vi.waitFor(async () => expect((await subCards()).filter((c) => c.task === 'Cấp hai').at(-1)?.state).toBe('done'), { timeout: 30_000, interval: 100 })
  // Con nhận lời nhắc dsh nối sau câu giao việc nên so khớp theo tiền tố.
  expect(mock.requests.some((r) => r.lastUserText.startsWith('cấp hai'))).toBe(true)
  expect(mock.requests.some((r) => r.lastUserText.startsWith('cấp ba'))).toBe(false)
}, 120_000)

test('subagent xong: bot cha nhận thông báo kết quả', async () => {
  mock.script({ when: (r) => r.lastUserText.startsWith('tính giúp'), reply: { text: 'Kết quả 42' } })
  mock.script({ when: said('giao con'), reply: { toolCall: { name: 'subagent', args: { description: 'Tính giúp', prompt: 'tính giúp' } } } })
  await prompt('r3', 'giao con')
  await vi.waitFor(() => expect(mock.requests.some((r) => r.messages.some((m) => m.role === 'user' && JSON.stringify(m.content ?? '').includes('Background subagent') && JSON.stringify(m.content ?? '').includes('Kết quả 42')))).toBe(true), { timeout: 60_000, interval: 200 })
}, 120_000)

test('thẻ subagent trong chat: nhãn lấy từ description, xong có tóm tắt', async () => {
  mock.script({ when: (r) => r.lastUserText.startsWith('tra cứu'), reply: { text: 'Đáp án 7' } })
  mock.script({ when: said('giao thẻ'), reply: { toolCall: { name: 'subagent', args: { description: 'Tra cứu nhanh', prompt: 'tra cứu' } } } })
  await prompt('r4', 'giao thẻ')
  await vi.waitFor(async () => {
    const msgs = await db.transaction((tx) => listMessages(tx, master, { threadId: 'th1', limit: 200 }))
    const cards = msgs.flatMap((m) => m.blocks.flatMap((b) => (b.type === 'card' ? [(b as { card: Record<string, unknown> }).card] : []))).filter((c) => c.kind === 'subagent' && c.task === 'Tra cứu nhanh')
    expect(cards).toHaveLength(1)
    expect(cards[0]).toMatchObject({ state: 'done', summary: 'Đáp án 7' })
  }, { timeout: 60_000, interval: 200 })
}, 120_000)

const allCards = async () => {
  const msgs = await db.transaction((tx) => listMessages(tx, master, { threadId: 'th1', limit: 500 }))
  return msgs.flatMap((m) => m.blocks.flatMap((b) => (b.type === 'card' ? [(b as { card: Record<string, unknown> }).card] : [])))
}
const subCards = async () => (await allCards()).filter((c) => c.kind === 'subagent')

test('hai subagent song song: mỗi thẻ đúng nhãn dù xong khác thứ tự', async () => {
  mock.script({ when: (r) => r.lastUserText.startsWith('việc chậm'), reply: { text: 'Chậm xong' }, delayMs: 2000 })
  mock.script({ when: (r) => r.lastUserText.startsWith('việc nhanh'), reply: { text: 'Nhanh xong' } })
  mock.script({ when: said('song song'), reply: { toolCalls: [
    { name: 'subagent', args: { description: 'Nhãn chậm', prompt: 'việc chậm' } },
    { name: 'subagent', args: { description: 'Nhãn nhanh', prompt: 'việc nhanh' } },
  ] } })
  await prompt('r5', 'song song')
  await vi.waitFor(async () => {
    const cards = await subCards()
    expect(cards.find((c) => c.task === 'Nhãn chậm')).toMatchObject({ state: 'done', summary: 'Chậm xong' })
    expect(cards.find((c) => c.task === 'Nhãn nhanh')).toMatchObject({ state: 'done', summary: 'Nhanh xong' })
  }, { timeout: 60_000, interval: 200 })
}, 120_000)

// Subagent thuộc lượt đã tạo ra nó: lượt sạch bắt đầu sau không được xoá sàn của lượt được giao.
test('subagent còn sống sau khi lượt có sàn kết thúc: tool của con vẫn xét theo lượt đó, không theo lượt sạch mới', async () => {
  await db.update(schema.bot).set({ approvalMode: 'never' }).where(eq(schema.bot.id, 'b1'))
  try {
    mock.script({ when: (r) => r.lastUserText.startsWith('con ghi tệp'), reply: { toolCall: { name: 'write_file', args: { path: 'con.txt', content: 'x' } } }, delayMs: 4000 })
    mock.script({ when: said('giao con có sàn'), reply: { toolCall: { name: 'subagent', args: { description: 'Con ghi tệp', prompt: 'con ghi tệp' } } } })
    await db.insert(schema.run).values({ id: 'r-san', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', approvalFloor: 'ask' })
    await rt.supervisor.prompt({ botId: privateSession('b1'), runId: 'r-san', text: 'giao con có sàn', mode: 'followup' })
    await waitRun('r-san', 'completed')
    await prompt('r-sach', 'lượt sạch')
    await waitRun('r-sach', 'completed')
    const approval = async () => (await allCards()).filter((c) => c.kind === 'tool-approval' && c.tool === 'write_file')
    await vi.waitFor(async () => expect((await approval()).length).toBeGreaterThan(0), { timeout: 30_000, interval: 200 })
    const card = (await approval())[0]!
    expect(card.state).toBe('waiting')
    const [d] = await db.select().from(schema.approvalDecision).where(eq(schema.approvalDecision.id, String(card.id)))
    expect(d!.runId).toBe('r-san')
    await rt.gate.answer({ cardId: String(card.id), userId: 'u1', decision: 'deny' })
  } finally {
    await db.update(schema.bot).set({ approvalMode: 'ask' }).where(eq(schema.bot.id, 'b1'))
  }
}, 120_000)
