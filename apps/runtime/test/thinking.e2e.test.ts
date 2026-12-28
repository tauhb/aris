// Mức suy luận của bot (thinking) tới được DeepSeek qua dsh: null không đổi gì, off/high/max đổi body request.
// Mock gateway không nằm ở api.deepseek.com nên test khai host của nó là DeepSeek qua tuỳ chọn deepseekHosts của runtime.
import { mkdtempSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, startMockGateway, type MockGateway, type RecordedRequest, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, runMigrations, schema, seal, type Db } from '@aris/db'
import { startRuntime, type Runtime } from '../src/index.ts'
import { privateSession } from '../src/session-key.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, rt: Runtime, mock: MockGateway
let seq = 0, runSeq = 0

const until = (f: () => boolean | Promise<boolean>, timeout = 60_000) => vi.waitFor(async () => expect(await f()).toBe(true), { timeout, interval: 100 })
const said = (text: string) => (r: RecordedRequest) => r.lastRole === 'user' && r.lastUserText === text
const childAsked = (text: string) => (r: RecordedRequest) => r.lastRole === 'user' && r.lastUserText.startsWith(text)
/** Phần body liên quan tới suy luận. */
const wire = (r: RecordedRequest) => ({ thinking: r.body.thinking, reasoning_effort: r.body.reasoning_effort })

async function mkBot(o: { credential?: string; model?: string; thinking?: string | null } = {}) {
  const n = ++seq
  const botId = `b${n}`, threadId = `th${n}`
  await db.insert(schema.bot).values({ id: botId, orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: `Bot${n}`, modelProvider: o.credential ?? 'c1', modelId: o.model ?? 'mock-a', thinking: o.thinking ?? null, approvalMode: 'never' })
  await db.insert(schema.thread).values({ id: threadId, orgId: 'o1', spaceId: 's1', botId })
  return { botId, threadId, n }
}
type TBot = Awaited<ReturnType<typeof mkBot>>
/** Gửi một lượt, chờ trả lời. Trả các request của lượt đó. */
async function say(b: TBot, text: string) {
  const id = `r${b.n}-${++runSeq}`
  const from = mock.requests.length
  mock.script({ when: said(text), reply: { text: `đã nghe ${text}` } })
  await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: b.threadId, botId: b.botId })
  await rt.supervisor.prompt({ botId: privateSession(b.botId), runId: id, text, mode: 'followup' })
  await until(async () => (await db.select().from(schema.run).where(eq(schema.run.id, id)))[0]?.status === 'completed')
  return mock.requests.slice(from)
}
const mainOf = (reqs: RecordedRequest[], text: string) => reqs.find(said(text))!
async function setThinking(b: TBot, thinking: string | null) {
  await db.update(schema.bot).set({ thinking }).where(eq(schema.bot.id, b.botId))
  await rt.supervisor.botUpdated(b.botId)
}

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  mock = await startMockGateway()
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  // c1 khai là DeepSeek (deepseekHosts bên dưới); c2 cùng endpoint nhưng cũng là mock khác host? Dùng 127.0.0.1 vs localhost để tách.
  const url = new URL(mock.url)
  const other = `${url.protocol}//localhost:${url.port}${url.pathname}`
  await db.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'u1', label: 'DeepSeek giả', baseUrl: mock.url, apiKey: seal(master, 'sk', 'model_credential:c1'), models: ['mock-a', 'mock-b'] })
  await db.insert(schema.modelCredential).values({ id: 'c2', orgId: 'o1', ownerId: 'u1', label: 'Không phải DeepSeek', baseUrl: other, apiKey: seal(master, 'sk', 'model_credential:c2'), models: ['mock-a'] })
  rt = await startRuntime({ db, master, dataDir: mkdtempSync(join(tmpdir(), 'aris-think-')), gatewayUrl: mock.url, internalSecret: 's', routineTickMs: 3_600_000, deepseekHosts: [url.host] })
})
afterAll(async () => { await rt?.close(); await mock?.close(); await end(); await t?.drop() })

test('thinking null: không đổi gì so với hiện nay', async () => {
  const b = await mkBot()
  const r = mainOf(await say(b, 'chào null'), 'chào null')
  expect(wire(r)).toEqual({ thinking: undefined, reasoning_effort: undefined })
}, 120_000)

test('thinking high: request có thinking enabled và reasoning_effort high', async () => {
  const b = await mkBot({ thinking: 'high' })
  const r = mainOf(await say(b, 'chào high'), 'chào high')
  expect(wire(r)).toEqual({ thinking: { type: 'enabled' }, reasoning_effort: 'high' })
}, 120_000)

test('thinking max: reasoning_effort max', async () => {
  const b = await mkBot({ thinking: 'max' })
  const r = mainOf(await say(b, 'chào max'), 'chào max')
  expect(wire(r)).toEqual({ thinking: { type: 'enabled' }, reasoning_effort: 'max' })
}, 120_000)

test('thinking off: request có thinking disabled', async () => {
  const b = await mkBot({ thinking: 'off' })
  const r = mainOf(await say(b, 'chào off'), 'chào off')
  expect(wire(r)).toEqual({ thinking: { type: 'disabled' }, reasoning_effort: undefined })
}, 120_000)

test('đổi mức ở lượt sau: đúng mức mới, phiên cũ vẫn đọc được lịch sử', async () => {
  const b = await mkBot()
  await say(b, 'trước khi đổi')
  await setThinking(b, 'max')
  const r = mainOf(await say(b, 'sau khi đổi'), 'sau khi đổi')
  expect(wire(r)).toEqual({ thinking: { type: 'enabled' }, reasoning_effort: 'max' })
  // Lịch sử cũ được mang sang phiên mới.
  expect(JSON.stringify(r.messages)).toContain('trước khi đổi')
  await setThinking(b, null)
  const back = mainOf(await say(b, 'về mặc định'), 'về mặc định')
  expect(wire(back)).toEqual({ thinking: undefined, reasoning_effort: undefined })
  expect(JSON.stringify(back.messages)).toContain('trước khi đổi')
}, 180_000)

test('subagent dùng cùng mức với bot', async () => {
  const b = await mkBot({ thinking: 'high' })
  mock.script({ when: said('giao việc suy luận'), reply: { toolCall: { name: 'subagent', args: { description: 'việc con suy luận', prompt: 'việc con suy luận' } } } })
  mock.script({ when: childAsked('việc con suy luận'), reply: { text: 'con xong' } })
  // Run của lượt có con xong theo cách khác (con báo về sau), nên chỉ chờ request của con.
  const id = `r${b.n}-${++runSeq}`
  await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: b.threadId, botId: b.botId })
  await rt.supervisor.prompt({ botId: privateSession(b.botId), runId: id, text: 'giao việc suy luận', mode: 'followup' })
  await until(() => mock.requests.some(childAsked('việc con suy luận')))
  const parent = mock.requests.find(said('giao việc suy luận'))!
  const child = mock.requests.find(childAsked('việc con suy luận'))!
  expect(wire(parent)).toEqual({ thinking: { type: 'enabled' }, reasoning_effort: 'high' })
  expect(wire(child)).toEqual({ thinking: { type: 'enabled' }, reasoning_effort: 'high' })
}, 120_000)

test('kết nối không phải DeepSeek có thinking: không gửi tham số', async () => {
  const b = await mkBot({ credential: 'c2', thinking: 'high' })
  const r = mainOf(await say(b, 'chào lạ'), 'chào lạ')
  expect(wire(r)).toEqual({ thinking: undefined, reasoning_effort: undefined })
}, 120_000)

const segmentOf = async (b: TBot) => (await db.select().from(schema.bot).where(eq(schema.bot.id, b.botId)))[0]!.segment

test('hồi quy A: đổi mức lúc runner đã tắt: lượt sau có mức mới, lịch sử còn', async () => {
  const b = await mkBot()
  await say(b, 'trước khi tắt')
  await rt.supervisor.restartRunners('o1')
  await setThinking(b, 'high')
  const r = mainOf(await say(b, 'sau khi tắt'), 'sau khi tắt')
  expect(wire(r)).toEqual({ thinking: { type: 'enabled' }, reasoning_effort: 'high' })
  expect(JSON.stringify(r.messages)).toContain('trước khi tắt')
  // Về Mặc định lúc runner tắt cũng phải tới nơi.
  await rt.supervisor.restartRunners('o1')
  await setThinking(b, null)
  expect(wire(mainOf(await say(b, 'về null lúc tắt'), 'về null lúc tắt'))).toEqual({ thinking: undefined, reasoning_effort: undefined })
}, 180_000)

test('hồi quy A: đổi model lúc runner đã tắt: lượt sau gọi đúng model mới', async () => {
  const b = await mkBot()
  await say(b, 'model trước khi tắt')
  await rt.supervisor.restartRunners('o1')
  await db.update(schema.bot).set({ modelId: 'mock-b' }).where(eq(schema.bot.id, b.botId))
  await rt.supervisor.botUpdated(b.botId)
  const r = mainOf(await say(b, 'model sau khi tắt'), 'model sau khi tắt')
  expect(r.model).toBe('c1/mock-b')
  expect(JSON.stringify(r.messages)).toContain('model trước khi tắt')
}, 180_000)

test.each([null, 'off', 'high', 'max'])('hồi quy A: runner tắt rồi mở, mức %s không đổi: giữ nguyên session, không xoay', async (thinking) => {
  const b = await mkBot({ thinking })
  const text = `giữ ${thinking}`
  const first = wire(mainOf(await say(b, text), text))
  const segment = await segmentOf(b)
  await rt.supervisor.restartRunners('o1')
  const again = `${text} lần hai`
  expect(wire(mainOf(await say(b, again), again))).toEqual(first)
  expect(await segmentOf(b)).toBe(segment)
}, 180_000)

test('hồi quy I: bấm Tối đa rồi Cao trong một lượt dài: dây và DB cùng là Cao', async () => {
  const b = await mkBot({ thinking: 'high' })
  const id = `r${b.n}-${++runSeq}`
  mock.script({ when: said('lượt dài I'), delayMs: 2_500, reply: { text: 'xong dài' } })
  await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: b.threadId, botId: b.botId })
  await rt.supervisor.prompt({ botId: privateSession(b.botId), runId: id, text: 'lượt dài I', mode: 'followup' })
  await until(() => mock.requests.some(said('lượt dài I')))
  await setThinking(b, 'max')
  await new Promise((r) => setTimeout(r, 200))
  await setThinking(b, 'high')
  await until(async () => (await db.select().from(schema.run).where(eq(schema.run.id, id)))[0]?.status === 'completed')
  await new Promise((r) => setTimeout(r, 1_000))
  expect(wire(mainOf(await say(b, 'sau hai lần'), 'sau hai lần'))).toEqual({ thinking: { type: 'enabled' }, reasoning_effort: 'high' })
}, 180_000)

test('hồi quy I: hai lần đổi trong một lượt dài chỉ xoay một session, theo lần sau cùng', async () => {
  const b = await mkBot({ thinking: 'high' })
  const before = await segmentOf(b)
  const id = `r${b.n}-${++runSeq}`
  mock.script({ when: said('lượt dài I2'), delayMs: 2_500, reply: { text: 'xong dài' } })
  await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: b.threadId, botId: b.botId })
  await rt.supervisor.prompt({ botId: privateSession(b.botId), runId: id, text: 'lượt dài I2', mode: 'followup' })
  await until(() => mock.requests.some(said('lượt dài I2')))
  await setThinking(b, 'max')
  await new Promise((r) => setTimeout(r, 200))
  await setThinking(b, 'off')
  await until(async () => (await db.select().from(schema.run).where(eq(schema.run.id, id)))[0]?.status === 'completed')
  await new Promise((r) => setTimeout(r, 1_000))
  expect(wire(mainOf(await say(b, 'sau hai lần I2'), 'sau hai lần I2'))).toEqual({ thinking: { type: 'disabled' }, reasoning_effort: undefined })
  expect(await segmentOf(b)).toBe(before + 1)
}, 180_000)

// Hồi quy: DeepSeek trả 422 "unknown variant developer" vì pi-ai dùng role developer cho model có suy luận.
test.each([null, 'off', 'high', 'max'])('role đầu tiên là system (không phải developer) khi mức = %s', async (thinking) => {
  const b = await mkBot({ thinking })
  const text = `role đầu ${thinking}`
  const r = mainOf(await say(b, text), text)
  expect(r.messages[0]!.role).toBe('system')
  expect(r.messages.some((m) => m.role === 'developer')).toBe(false)
}, 120_000)

test('mức null: không gửi thinking, role đầu vẫn là system như hiện nay', async () => {
  const b = await mkBot()
  const r = mainOf(await say(b, 'null giữ nguyên'), 'null giữ nguyên')
  expect(r.body.thinking).toBeUndefined()
  expect(r.messages[0]!.role).toBe('system')
}, 120_000)

test('mức high có tool call: lượt gọi thứ hai gửi lại reasoning_content của assistant', async () => {
  const b = await mkBot({ thinking: 'high' })
  const id = `r${b.n}-${++runSeq}`
  const from = mock.requests.length
  mock.script({ when: said('suy luận rồi gọi tool'), reply: { reasoning: 'tôi cần chạy tool', toolCall: { name: 'subagent', args: { description: 'việc rất nhỏ', prompt: 'việc rất nhỏ' } } } })
  mock.script({ when: childAsked('việc rất nhỏ'), reply: { text: 'con xong' } })
  await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: b.threadId, botId: b.botId })
  await rt.supervisor.prompt({ botId: privateSession(b.botId), runId: id, text: 'suy luận rồi gọi tool', mode: 'followup' })
  await until(() => mock.requests.slice(from).some((r) => r.lastRole === 'tool' && r.messages.some((m) => m.role === 'assistant' && (m as { reasoning_content?: unknown }).reasoning_content === 'tôi cần chạy tool')))
  const second = mock.requests.slice(from).find((r) => r.lastRole === 'tool')!
  expect(second.messages[0]!.role).toBe('system')
  const asst = second.messages.find((m) => m.role === 'assistant') as { reasoning_content?: unknown }
  expect(asst.reasoning_content).toBe('tôi cần chạy tool')
}, 120_000)
