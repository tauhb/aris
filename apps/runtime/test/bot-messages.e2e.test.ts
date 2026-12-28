import { mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, startMockGateway, type MockGateway, type RecordedRequest, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, openJson, runMigrations, schema, seal, unwrapSpaceKey, type Db } from '@aris/db'
import { startRuntime, type Runtime } from '../src/index.ts'
import { handBin } from './hand-bin.ts'
import { privateSession } from '../src/session-key.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, rt: Runtime, mock: MockGateway
const cards: Array<Record<string, any>> = []

const statusOf = async (id: string) => (await db.select().from(schema.run).where(eq(schema.run.id, id)))[0]?.status
const waitRun = (id: string, status: string) => vi.waitFor(async () => expect(await statusOf(id)).toBe(status), { timeout: 60_000, interval: 100 })
const prompt = async (id: string, text: string) => {
  await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await rt.supervisor.prompt({ botId: privateSession('b1'), runId: id, text, mode: 'followup' })
}
const said = (text: string) => (r: RecordedRequest) => r.lastRole === 'user' && r.lastUserText === text
const has = (text: string) => (r: RecordedRequest) => r.lastRole === 'user' && r.lastUserText.includes(text)
async function botTexts(threadId: string) {
  const key = unwrapSpaceKey(master, (await db.select().from(schema.spaceKey))[0]!.wrappedKey, 's1')
  const rows = await db.select().from(schema.message).where(eq(schema.message.threadId, threadId)).orderBy(schema.message.seq)
  return rows.filter((m) => m.role === 'bot').map((m) => openJson<any[]>(key, m.blocks, `message:${m.id}:${m.spaceId}`).map((b) => b.text ?? '').join(''))
}
const setMode = (botId: string, approvalMode: 'ask' | 'never') => db.update(schema.bot).set({ approvalMode }).where(eq(schema.bot.id, botId))

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  mock = await startMockGateway()
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.member).values({ id: 'm1', organizationId: 'o1', userId: 'u1', role: 'member' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', label: 'Mock', baseUrl: mock.url, apiKey: seal(master, 'sk', 'model_credential:c1'), models: ['mock-a'] })
  await db.insert(schema.bot).values([
    { id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris', modelProvider: 'c1', modelId: 'mock-a', approvalMode: 'never' },
    { id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Bin', description: 'Chuyên tóm tắt', modelProvider: 'c1', modelId: 'mock-a', approvalMode: 'never' },
  ])
  await db.insert(schema.thread).values([{ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' }, { id: 'th2', orgId: 'o1', spaceId: 's1', botId: 'b2' }])
  rt = await startRuntime({ db, master, dataDir: mkdtempSync(join(tmpdir(), 'aris-botmsg-')), gatewayUrl: mock.url, internalSecret: 's', routineTickMs: 3_600_000, sweepMs: 3_600_000, computers: { provider: 'process', handListen: '127.0.0.1:0', handBin: handBin() } })
  const post = rt.projector.postCard.bind(rt.projector), upd = rt.projector.updateCard.bind(rt.projector)
  vi.spyOn(rt.projector, 'postCard').mockImplementation(async (b, r, card) => { cards.push(card); return post(b, r, card) })
  vi.spyOn(rt.projector, 'updateCard').mockImplementation(async (m, card) => { cards.push(card); return upd(m, card) })
})
afterAll(async () => { await rt?.close(); await mock?.close(); await end(); await t?.drop() })

test('message_bot qua dsh thật: Bin nhận việc, Aris nhận kết quả rồi tổng hợp', async () => {
  mock.script({ when: said('giao việc'), reply: { toolCall: { name: 'message_bot', args: { to: 'Bin', text: 'Tóm tắt báo cáo' } } } })
  mock.script({ when: has('Tóm tắt báo cáo'), reply: { text: 'Báo cáo có 3 ý' } })
  mock.script({ when: has('Kết quả các việc bạn đã giao'), reply: { text: 'Tổng hợp: có 3 ý' } })
  await prompt('r1', 'giao việc')
  await waitRun('r1', 'completed')
  await vi.waitFor(async () => expect(await botTexts('th1')).toContain('Tổng hợp: có 3 ý'), { timeout: 60_000, interval: 200 })
  expect(await botTexts('th2')).toContain('Báo cáo có 3 ý')
}, 120_000)

test('list_bots: trả tên và mô tả, không cần duyệt', async () => {
  mock.script({ when: said('ai rảnh'), reply: { toolCall: { name: 'list_bots', args: {} } } })
  const before = mock.requests.length, cardsBefore = cards.length
  await prompt('r2', 'ai rảnh')
  await waitRun('r2', 'completed')
  // Chỉ xét kết quả tool của lượt này, không lẫn với test trước.
  const result = JSON.stringify(mock.requests.slice(before).flatMap((r) => r.messages.filter((m) => m.role === 'tool').map((m) => m.content)))
  expect(result).toContain('Bin')
  expect(result).toContain('Chuyên tóm tắt')
  expect(cards.slice(cardsBefore).some((c) => c.kind === 'tool-approval')).toBe(false)
}, 60_000)

test('sàn duyệt: Bin chạy write_file khi nhận việc từ Aris thì vẫn hiện thẻ duyệt theo chế độ của Aris', async () => {
  await setMode('b1', 'ask')
  try {
    mock.script({ when: said('giao ghi tệp'), reply: { toolCall: { name: 'message_bot', args: { to: 'Bin', text: 'Ghi tệp ghi-chu.txt' } } } })
    mock.script({ when: has('Ghi tệp ghi-chu.txt'), reply: { toolCall: { name: 'write_file', args: { path: 'ghi-chu.txt', content: 'x' } } } })
    // message_bot là tool đọc/giao việc, không bị chặn duyệt; nếu có thẻ của Aris thì cho qua để tới được Bin.
    const waitingFor = (tool: string) => cards.filter((c) => c.kind === 'tool-approval' && c.tool === tool && c.state === 'waiting')
    await prompt('r3', 'giao ghi tệp')
    await vi.waitFor(async () => {
      const mine = waitingFor('message_bot')
      for (const c of mine) await rt.gate.answer({ cardId: c.id, userId: 'u1', decision: 'once' }).catch(() => {})
      expect(waitingFor('write_file').length).toBeGreaterThan(0)
    }, { timeout: 60_000, interval: 100 })
    const card = waitingFor('write_file')[0]!
    const binRun = (await db.select().from(schema.run).where(eq(schema.run.botId, 'b2'))).find((r) => r.trigger === 'bot_message' && r.status !== 'completed')
    expect(binRun).toBeTruthy()
    await rt.gate.answer({ cardId: card.id, userId: 'u1', decision: 'deny' })
    await waitRun('r3', 'completed')
  } finally {
    await setMode('b1', 'never')
  }
}, 120_000)

test('tắt runner lúc bot nhận việc đang chạy: restartRunners trả về, bot giao nhận kết quả lỗi ở runner mới', async () => {
  mock.script({ when: said('giao việc lâu'), reply: { toolCall: { name: 'message_bot', args: { to: 'Bin', text: 'VIEC_LAU' } } } })
  mock.script({ when: has('VIEC_LAU'), delayMs: 20_000, reply: { text: 'xong việc lâu' } })
  await prompt('r4', 'giao việc lâu')
  await waitRun('r4', 'completed')
  const binRun = async () => (await db.select().from(schema.run).where(eq(schema.run.botId, 'b2'))).find((r) => r.status === 'running')
  await vi.waitFor(async () => { expect(mock.requests.some((r) => r.lastUserText.includes('VIEC_LAU'))).toBe(true); expect(await binRun()).toBeTruthy() }, { timeout: 60_000, interval: 100 })
  // Bot giao cũng đang bận lượt khác: hai lượt cùng bị cắt, lượt nhận kết quả phải vào hàng của phiên đó.
  mock.script({ when: said('việc khác lâu'), delayMs: 20_000, reply: { text: 'xong việc khác' } })
  await prompt('r4b', 'việc khác lâu')
  await vi.waitFor(() => expect(mock.requests.some((r) => r.lastUserText === 'việc khác lâu')).toBe(true), { timeout: 30_000, interval: 50 })
  const known = new Set((await db.select({ id: schema.run.id }).from(schema.run)).map((r) => r.id))
  const done = await Promise.race([rt.supervisor.restartRunners('o1', 's1').then(() => true), new Promise<false>((r) => setTimeout(() => r(false), 30_000).unref())])
  expect(done, 'restartRunners không trả về').toBe(true)
  await vi.waitFor(async () => {
    // Chỉ xét lượt nhận kết quả: DoneGuard có thể thêm lượt nhắc của nó.
    const next = (await db.select().from(schema.run).where(eq(schema.run.botId, 'b1'))).filter((r) => !known.has(r.id) && r.trigger === 'bot_message')
    expect(next.map((r) => r.status)).toEqual(['completed'])
  }, { timeout: 20_000, interval: 200 })
  // Bot giao nhận được tin là việc đã lỗi.
  expect(mock.requests.some((r) => r.lastUserText.includes('Kết quả các việc bạn đã giao') && r.lastUserText.includes('Lượt bị lỗi.'))).toBe(true)
  // Bot trong space vẫn trả lời sau đó.
  await prompt('r5', 'còn đó không')
  await waitRun('r5', 'completed')
}, 120_000)
