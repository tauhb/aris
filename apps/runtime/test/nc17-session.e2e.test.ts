// NC17 Phiên tách: các ca e2e thay cho eval nhóm nc17 (harness NC9 chưa có chat riêng; ghi ở docs/eval.md).
import { mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, startMockGateway, type MockGateway, type RecordedRequest, type TestDatabase } from '@aris/testkit'
import { appendMessage, createDb, listMessages, newWrappedSpaceKey, putConnection, runMigrations, saveSkill, schema, seal, type Db } from '@aris/db'
import { startRuntime, type Runtime } from '../src/index.ts'
import { groupSession, personSession, privateSession } from '../src/session-key.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, rt: Runtime, mock: MockGateway
const cards: Array<Record<string, any>> = []
let seq = 0, runSeq = 0

const said = (text: string) => (r: RecordedRequest) => r.lastRole === 'user' && r.lastUserText === text
const until = (f: () => boolean | Promise<boolean>, timeout = 60_000) => vi.waitFor(async () => expect(await f()).toBe(true), { timeout, interval: 100 })

async function mkBot(instructions = 'CHI-DAN-GOC') {
  const n = ++seq
  const botId = `b${n}`, threadId = `th${n}`, name = `Bot${n}`
  await db.insert(schema.bot).values({ id: botId, orgId: 'o1', spaceId: 's1', ownerId: 'u1', name, instructions, modelProvider: 'c1', modelId: 'mock-a' })
  await db.insert(schema.thread).values({ id: threadId, orgId: 'o1', spaceId: 's1', botId, userId: 'u1' })
  return { botId, threadId, name }
}
type TBot = Awaited<ReturnType<typeof mkBot>>

const statusOf = async (id: string) => (await db.select().from(schema.run).where(eq(schema.run.id, id)))[0]?.status
/** Gửi một lượt, không chờ xong. */
async function send(b: TBot, text: string, userId?: string) {
  const id = `r${++runSeq}`
  await db.transaction((tx) => appendMessage(tx, master, { threadId: b.threadId, role: 'user', blocks: [{ type: 'text', text }] }))
  await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: b.threadId, botId: b.botId, ...(userId ? { userId } : {}) })
  await rt.supervisor.prompt({ botId: privateSession(b.botId), runId: id, text, mode: 'followup' })
  return id
}
/** Gửi một lượt rồi chờ run xong. */
async function turn(b: TBot, text: string, userId?: string) {
  const id = await send(b, text, userId)
  await until(async () => (await statusOf(id)) === 'completed')
}

const systemOf = (r: RecordedRequest) => r.messages.filter((m) => m.role === 'system' || m.role === 'developer').map((m) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n')
const toolsOf = (r: RecordedRequest) => JSON.stringify(r.body.tools)
const historyOf = (r: RecordedRequest) => r.messages.filter((m) => m.role !== 'system' && m.role !== 'developer')
const textOf = (m: { content: unknown }) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))
/** Request của một bot, theo thứ tự gửi. */
const reqsOf = (b: TBot) => mock.requests.filter((r) => systemOf(r).includes(`Bạn là ${b.name},`))
/** Mọi trường còn lại của body. max_completion_tokens bỏ ra: dsh tính theo cửa sổ còn lại nên đổi mỗi lượt, và nó không thuộc prompt nên không ảnh hưởng cache. */
const paramsOf = (r: RecordedRequest) => { const { messages: _m, tools: _t, max_completion_tokens: _x, ...rest } = r.body; return rest }

/** Từng request trong `reqs` giữ nguyên phần đầu của request ngay trước nó: system, tool, tham số, và cả lịch sử. */
function expectStableChain(reqs: RecordedRequest[]) {
  expect(reqs.length).toBeGreaterThan(1)
  for (const [i, r] of reqs.entries()) {
    if (i === 0) continue
    const prev = reqs[i - 1]!
    expect(systemOf(r)).toBe(systemOf(prev))
    expect(toolsOf(r)).toBe(toolsOf(prev))
    expect(paramsOf(r)).toEqual(paramsOf(prev))
    expect(r.messages.slice(0, prev.messages.length)).toEqual(prev.messages)
    expect(r.messages.length).toBeGreaterThan(prev.messages.length)
  }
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
  rt = await startRuntime({ db, master, dataDir: mkdtempSync(join(tmpdir(), 'aris-cache-')), gatewayUrl: mock.url, internalSecret: 'bi-mat', routineTickMs: 3_600_000 })
  const post = rt.projector.postCard.bind(rt.projector), upd = rt.projector.updateCard.bind(rt.projector)
  vi.spyOn(rt.projector, 'postCard').mockImplementation(async (bt, r, card) => { cards.push(card); return post(bt, r, card) })
  vi.spyOn(rt.projector, 'updateCard').mockImplementation(async (m, card) => { cards.push(card); return upd(m, card) })
})
afterAll(async () => { await rt?.close(); await mock?.close(); await end(); await t?.drop() })

const segmentOf = async (b: TBot) => (await db.select().from(schema.bot).where(eq(schema.bot.id, b.botId)))[0]!.segment
const sessionsOf = (b: TBot) => db.select().from(schema.chatSession).where(eq(schema.chatSession.threadId, b.threadId))
const waitSegment = (b: TBot, n: number) => until(async () => (await segmentOf(b)) === n)
/** Thẻ hệ thống trong thread (giải mã). */
async function systemCards(threadId: string): Promise<Array<Record<string, any>>> {
  const msgs = await db.transaction((tx) => listMessages(tx, master, { threadId, limit: 200 }))
  return msgs.filter((m) => m.role === 'system').flatMap((m) => (m.blocks as any[]).filter((x) => x.type === 'card').map((x) => x.card))
}

test('anh bấm Phiên mới: segment tăng, có vạch chia và ghi chú, tin sau vào phiên mới', async () => {
  const b = await mkBot()
  await turn(b, 'Gửi báo giá cho anh Tùng, giá như hôm trước')
  mock.script({ when: (r) => JSON.stringify(r.messages).includes('<doan_tro_chuyen>'), reply: { text: JSON.stringify({ lines: ['Đã gửi báo giá cho anh Tùng', 'Chờ anh Tùng trả lời'] }) } })
  await rt.supervisor.newSession(privateSession(b.botId))
  await waitSegment(b, 2)
  await until(async () => (await systemCards(b.threadId)).some((c) => c.kind === 'session_divider'))
  const rows = await sessionsOf(b)
  expect(rows.find((r) => r.segment === 2)).toMatchObject({ reason: 'user', handoffSource: 'helper' })
  const cards = await systemCards(b.threadId)
  expect(cards.find((c) => c.kind === 'session_divider')).toMatchObject({ reason: 'user', segment: 2, handoff: ['Đã gửi báo giá cho anh Tùng', 'Chờ anh Tùng trả lời'] })
  await turn(b, 'Anh Tùng trả lời chưa?')
  const last = reqsOf(b).at(-1)!
  const hist = historyOf(last).map(textOf).join('\n')
  expect(hist).toContain('<handoff')
  expect(hist).toContain('Chờ anh Tùng trả lời')
  expect(hist).not.toContain('giá như hôm trước') // phiên cũ không còn trong ngữ cảnh
}, 120_000)

test('nghỉ hơn 6 giờ: tin sau tự sang phiên mới (idle)', async () => {
  const b = await mkBot()
  await turn(b, 'Việc A')
  await until(async () => (await sessionsOf(b)).some((r) => r.lastTurnAt !== null))
  await db.update(schema.chatSession).set({ lastTurnAt: new Date(Date.now() - 7 * 3_600_000) }).where(eq(schema.chatSession.threadId, b.threadId))
  await turn(b, 'Việc B')
  await waitSegment(b, 2)
  const rows = await sessionsOf(b)
  expect(rows.map((r) => `${r.segment}:${r.reason}`).sort()).toEqual(['1:first', '2:idle'])
}, 120_000)

test('lượt trước dùng ≥ 60% cửa sổ: tin sau sang phiên mới (full); số đo ghi vào chat_session', async () => {
  const b = await mkBot()
  mock.script({ when: said('Đọc 40 hoá đơn'), reply: { text: 'Xong.' }, usage: { prompt: 100_000, completion: 10 } })
  await turn(b, 'Đọc 40 hoá đơn')
  await until(async () => (await sessionsOf(b)).some((r) => r.lastInputTokens === 100_000))
  const [s1] = await sessionsOf(b)
  expect(s1).toMatchObject({ segment: 1, lastInputTokens: 100_000, contextWindow: 131072 })
  await turn(b, 'Tách nhóm vận chuyển')
  await waitSegment(b, 2)
  expect((await sessionsOf(b)).some((r) => r.segment === 2 && r.reason === 'full')).toBe(true)
}, 120_000)

test('search_history vẫn tìm được tin của phiên cũ', async () => {
  const b = await mkBot()
  await turn(b, 'Mã đơn hàng là DH-7781')
  await rt.supervisor.newSession(privateSession(b.botId))
  await waitSegment(b, 2)
  mock.script({ when: (r) => r.lastRole === 'tool' && r.messages.some((m) => textOf(m).includes('Mã đơn hôm trước là gì?')), reply: { text: 'Mã là DH-7781.' } })
  mock.script({ when: said('Mã đơn hôm trước là gì?'), reply: { toolCall: { name: 'search_history', args: { query: 'DH-7781' } } } })
  await turn(b, 'Mã đơn hôm trước là gì?')
  const toolResult = reqsOf(b).at(-1)!.messages.filter((m) => m.role === 'tool').map(textOf).join('\n')
  expect(toolResult).toContain('DH-7781')
}, 120_000)

test('model phụ lỗi: dự phòng, handoffSource fallback, tin vẫn chạy', async () => {
  const b = await mkBot()
  await turn(b, 'Soạn thư mời họp ngày mai')
  mock.script({ when: (r) => JSON.stringify(r.messages).includes('<doan_tro_chuyen>'), reply: { status: 500 } })
  await rt.supervisor.newSession(privateSession(b.botId))
  await waitSegment(b, 2)
  await until(async () => (await sessionsOf(b)).some((r) => r.segment === 2))
  expect((await sessionsOf(b)).find((r) => r.segment === 2)).toMatchObject({ reason: 'user', handoffSource: 'fallback' })
  await turn(b, 'Làm tiếp việc đang dở')
  expect(historyOf(reqsOf(b).at(-1)!).map(textOf).join('\n')).toContain('Đây là phần tiếp nối')
}, 120_000)

test('bận thì newSession ném BUSY', async () => {
  const b = await mkBot()
  mock.script({ when: said('Việc chạy chậm'), reply: { text: 'Xong việc chậm.' }, delayMs: 4_000 })
  const id = await send(b, 'Việc chạy chậm')
  await until(async () => (await statusOf(id)) === 'running' || (await statusOf(id)) === 'queued')
  await expect(rt.supervisor.newSession(privateSession(b.botId))).rejects.toThrow('BUSY')
  await until(async () => (await statusOf(id)) === 'completed')
  expect(await segmentOf(b)).toBe(1)
}, 120_000)

test('phiên phòng và nhóm không có chat_session', async () => {
  const b = await mkBot()
  await db.insert(schema.channel).values({ id: `ch${b.botId}`, orgId: 'o1', spaceId: 's1', ownerId: 'u1', kind: 'slack', name: 'ch', defaultBotId: b.botId, autoReplyStrangers: false, audience: 'member',
    credential: seal(master, 'x', `channel:ch${b.botId}`), externalRef: `T1:${b.botId}` } as any)
  await db.insert(schema.channelRoom).values({ id: `rm${b.botId}`, orgId: 'o1', spaceId: 's1', platform: 'slack', externalId: `T1:C-${b.botId}`, audience: 'member', title: '#phong', primaryChannelId: `ch${b.botId}`, ownerId: 'u1', ownerAcceptedAt: new Date() })
  const roomThread = `room-${b.botId}`
  await db.insert(schema.thread).values({ id: roomThread, orgId: 'o1', spaceId: 's1', botId: b.botId, userId: 'u1', kind: 'room', roomId: `rm${b.botId}` })
  const id = `r${++runSeq}`
  await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: roomThread, botId: b.botId, userId: 'u1', trigger: 'room', tainted: true, taintSource: 'nhóm', approvalFloor: 'ask' })
  await rt.supervisor.prompt({ botId: personSession(b.botId, roomThread), runId: id, text: 'Tin trong phòng', mode: 'followup' })
  await until(async () => (await statusOf(id)) === 'completed')
  expect(await db.select().from(schema.chatSession).where(eq(schema.chatSession.threadId, roomThread))).toEqual([])
  await expect(rt.supervisor.newSession(personSession(b.botId, roomThread))).rejects.toThrow('NOT_PRIVATE')
  // Phiên nhóm (`~`): không có phiên tách, không ghi chat_session.
  const before = (await db.select().from(schema.chatSession)).length
  await expect(rt.supervisor.newSession(groupSession(b.botId, 'nhom-x'))).rejects.toThrow('NOT_PRIVATE')
  expect((await db.select().from(schema.chatSession)).length).toBe(before)
}, 120_000)

test('bấm Dừng lúc đang viết ghi chú bàn giao: không gửi prompt, lượt vẫn huỷ', async () => {
  const b = await mkBot()
  await turn(b, 'Việc cũ')
  await until(async () => (await sessionsOf(b)).some((r) => r.lastTurnAt !== null))
  await db.update(schema.chatSession).set({ lastTurnAt: new Date(Date.now() - 7 * 3_600_000) }).where(eq(schema.chatSession.threadId, b.threadId))
  mock.script({ when: (r) => JSON.stringify(r.messages).includes('<doan_tro_chuyen>') && JSON.stringify(r.messages).includes('Việc cũ'), reply: { text: JSON.stringify({ lines: ['Việc cũ'] }) }, delayMs: 3_000 })
  // send() chờ cả lúc gửi prompt nên ở đây gửi không chờ, để huỷ được lúc ghi chú đang viết.
  const id = `r${++runSeq}`
  await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: b.threadId, botId: b.botId })
  void rt.supervisor.prompt({ botId: privateSession(b.botId), runId: id, text: 'Việc mới sau khi nghỉ', mode: 'followup' })
  // Chờ yêu cầu viết ghi chú tới model giả, rồi huỷ lượt trong lúc nó chờ.
  await until(() => mock.requests.some((r) => JSON.stringify(r.messages).includes('<doan_tro_chuyen>') && JSON.stringify(r.messages).includes('Việc cũ')))
  await db.update(schema.run).set({ status: 'cancelled' }).where(eq(schema.run.id, id))
  await new Promise((r) => setTimeout(r, 4_000))
  expect(await statusOf(id)).toBe('cancelled')
  expect(reqsOf(b).some((r) => r.lastUserText === 'Việc mới sau khi nghỉ')).toBe(false)
  expect(await segmentOf(b)).toBe(1)
}, 120_000)

test('tin gửi lúc Phiên mới đang viết ghi chú: chạy trong phiên mới, kèm ghi chú', async () => {
  const b = await mkBot()
  await turn(b, 'Việc cũ của chuyện bàn giao chậm')
  mock.script({ when: (r) => JSON.stringify(r.messages).includes('<doan_tro_chuyen>') && JSON.stringify(r.messages).includes('chuyện bàn giao chậm'), reply: { text: JSON.stringify({ lines: ['Ghi chú viết chậm'] }) }, delayMs: 2_000 })
  const renewing = rt.supervisor.newSession(privateSession(b.botId))
  await until(() => mock.requests.some((r) => JSON.stringify(r.messages).includes('<doan_tro_chuyen>') && JSON.stringify(r.messages).includes('chuyện bàn giao chậm')))
  await turn(b, 'Tin gửi lúc ghi chú còn đang viết')
  await renewing
  expect(await segmentOf(b)).toBe(2)
  const last = reqsOf(b).at(-1)!
  expect(last.lastUserText).toBe('Tin gửi lúc ghi chú còn đang viết')
  const hist = historyOf(last).map(textOf).join('\n')
  expect(hist).toContain('<handoff')
  expect(hist).toContain('Ghi chú viết chậm')
  expect(hist).not.toContain('Việc cũ của chuyện')
}, 120_000)

test('Phiên mới ở thread chưa có tin của người: không làm gì', async () => {
  const b = await mkBot()
  const before = mock.requests.length
  await rt.supervisor.newSession(privateSession(b.botId))
  await new Promise((r) => setTimeout(r, 500))
  expect(await segmentOf(b)).toBe(1)
  expect(mock.requests.length).toBe(before)
})

test('bấm Phiên mới hai lần liền: chỉ một lần viết ghi chú, một phiên mới', async () => {
  const b = await mkBot()
  await turn(b, 'Việc của ca bấm hai lần liền')
  const helperCalls = () => mock.requests.filter((r) => JSON.stringify(r.messages).includes('<doan_tro_chuyen>') && JSON.stringify(r.messages).includes('ca bấm hai lần liền')).length
  await rt.supervisor.newSession(privateSession(b.botId))
  await rt.supervisor.newSession(privateSession(b.botId))
  await waitSegment(b, 2)
  await new Promise((r) => setTimeout(r, 500))
  expect(helperCalls()).toBe(1)
  expect(await segmentOf(b)).toBe(2)
}, 120_000)
