import { mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, startMockGateway, type MockGateway, type RecordedRequest, type TestDatabase } from '@aris/testkit'
import { createDb, listMessages, newWrappedSpaceKey, runMigrations, schema, seal, type Db } from '@aris/db'
import { startRuntime, type Runtime } from '../src/index.ts'
import { handBin } from './hand-bin.ts'
import { privateSession } from '../src/session-key.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, rt: Runtime, mock: MockGateway
const cards: Array<Record<string, any>> = []

async function waitRun(id: string, status: string, ms = 60_000) {
  const t0 = Date.now()
  while (Date.now() - t0 < ms) {
    const [r] = await db.select().from(schema.run).where(eq(schema.run.id, id))
    if (r?.status === status) return r
    await new Promise((x) => setTimeout(x, 100))
  }
  throw new Error(`run ${id} không đạt ${status}`)
}
const until = async (f: () => boolean, ms = 30_000) => {
  const t0 = Date.now()
  while (!f()) { if (Date.now() - t0 > ms) throw new Error('hết giờ chờ'); await new Promise((r) => setTimeout(r, 50)) }
}
const toolTexts = () => JSON.stringify(mock.requests.flatMap((r) => r.messages.filter((m) => m.role === 'tool').map((m) => m.content)))
const allTexts = () => JSON.stringify(mock.requests.map((r) => r.messages))
const askCard = (from = 0) => cards.slice(from).find((c) => c.kind === 'ask' && c.state === 'waiting')
const lastState = (id: string) => cards.filter((c) => c.id === id).at(-1)
const prompt = async (id: string, text: string, mode: 'followup' | 'steer' = 'followup') => {
  await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1' })
  await rt.supervisor.prompt({ botId: privateSession('b1'), runId: id, text, mode })
}

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  mock = await startMockGateway()
  const said = (text: string) => (r: RecordedRequest) => r.lastRole === 'user' && r.lastUserText === text
  mock.script({ when: said('hỏi màu'), reply: { toolCall: { name: 'ask_user', args: { question: 'Bạn thích màu nào?', options: ['Đỏ', 'Xanh'] } } } })
  mock.script({ when: said('hỏi tên'), reply: { toolCall: { name: 'ask_user', args: { question: 'Bạn tên gì?' } } } })
  mock.script({ when: said('báo tiến độ'), reply: { toolCall: { name: 'message_user', args: { text: 'Đang làm bước 1' } } } })
  await db.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn' }, { id: 'u9', name: 'Lạ', email: 'u9@x.vn' }])
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', label: 'Mock', baseUrl: mock.url, apiKey: seal(master, 'sk', 'model_credential:c1'), models: ['mock-a'] })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris', modelProvider: 'c1', modelId: 'mock-a' })
  await db.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1' })
  rt = await startRuntime({
    db, master, dataDir: mkdtempSync(join(tmpdir(), 'aris-human-')), gatewayUrl: mock.url, internalSecret: 'bi-mat',
    computers: { provider: 'process', handListen: '127.0.0.1:0', handBin: handBin() },
  })
  const post = rt.projector.postCard.bind(rt.projector), upd = rt.projector.updateCard.bind(rt.projector)
  vi.spyOn(rt.projector, 'postCard').mockImplementation(async (b, r, card) => { cards.push(card); return post(b, r, card) })
  vi.spyOn(rt.projector, 'updateCard').mockImplementation(async (m, card) => { cards.push(card); return upd(m, card) })
})
afterAll(async () => { await rt?.close(); await mock?.close(); await end(); await t?.drop() })

test('ask_user có lựa chọn: thẻ hiện, người ngoài space không trả lời được, chọn một lựa chọn thì model nhận đúng câu trả lời', async () => {
  await prompt('r1', 'hỏi màu')
  await until(() => !!askCard())
  const card = askCard()!
  expect(card).toMatchObject({ botId: 'b1', question: 'Bạn thích màu nào?', options: ['Đỏ', 'Xanh'], multiple: false, allowText: false })
  await expect(rt.human.answer({ cardId: card.id, userId: 'u9', answer: 'Xanh' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(rt.human.answer({ cardId: card.id, userId: 'u1', answer: 'Tím' })).rejects.toMatchObject({ code: 'BAD_PARAMS' })
  await rt.human.answer({ cardId: card.id, userId: 'u1', answer: 'Xanh' })
  await waitRun('r1', 'completed')
  expect(toolTexts()).toContain('Xanh')
  expect(lastState(card.id)).toMatchObject({ state: 'answered', answer: 'Xanh', answeredBy: 'u1' })
})

test('nhắn tin khác khi thẻ hỏi đang chờ: thẻ cancelled, model được báo', async () => {
  const from = cards.length
  await prompt('r2', 'hỏi tên')
  await until(() => !!askCard(from))
  const card = askCard(from)!
  expect(card).toMatchObject({ allowText: true, options: [] })
  await prompt('r3', 'thôi bỏ đi')
  await until(() => lastState(card.id)?.state === 'cancelled')
  await waitRun('r3', 'completed')
  expect(toolTexts()).toContain('nhắn tin khác')
})

test('message_user: tin của bot xuất hiện giữa lượt, trước câu trả lời cuối', async () => {
  await prompt('r4', 'báo tiến độ')
  await waitRun('r4', 'completed')
  const msgs = await db.transaction((tx) => listMessages(tx, master, { threadId: 'th1', limit: 200 }))
  const mine = msgs.filter((m) => m.runId === 'r4' && m.role === 'bot').map((m) => m.blocks.map((b) => (b.type === 'text' ? b.text : '')).join(''))
  expect(mine[0]).toBe('Đang làm bước 1')
  expect(mine.at(-1)).toBe('Đã xong.')
})

test('runner khởi động lại khi thẻ hỏi còn chờ: thẻ "cần hỏi lại" và session có ghi chú để bot hỏi lại', async () => {
  const from = cards.length
  await prompt('r5', 'hỏi tên')
  await until(() => !!askCard(from))
  const card = askCard(from)!
  const pid = rt.supervisor.runnerOf('s1')!.pid
  process.kill(pid, 'SIGKILL')
  await until(() => lastState(card.id)?.state === 'stale')
  await prompt('r6', 'tiếp đi')
  await waitRun('r6', 'completed')
  expect(allTexts()).toContain('cần hỏi lại')
  const [d] = await db.select().from(schema.run).where(and(eq(schema.run.id, 'r5')))
  expect(d.status).toBe('failed')
}, 90_000)
