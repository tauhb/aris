// Một bot ở space chung, hai người nhắn: mỗi người một thread riêng, một phiên riêng trong runner, một thư mục session riêng.
import { mkdtempSync, readdirSync } from 'node:fs'
import { randomBytes } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createTestDatabase, startMockGateway, type MockGateway, type RecordedRequest, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, openJson, readMemory, runMigrations, schema, seal, unwrapSpaceKey, type Db } from '@aris/db'
import { startRuntime, type Runtime } from '../src/index.ts'
import { sessionsRoots } from '../src/session-dirs.ts'
import { personSession, privateSession, type SessionKey } from '../src/session-key.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, rt: Runtime, mock: MockGateway, dataDir: string
let n = 0
const said = (text: string) => (r: RecordedRequest) => r.lastRole === 'user' && r.lastUserText === text
const has = (text: string) => (r: RecordedRequest) => r.lastRole === 'user' && r.lastUserText.includes(text)

/** Lượt người nhắn trong một thread riêng, như API ghi. */
async function send(thread: string, botId: string, userId: string, key: SessionKey, text: string) {
  const id = `r${++n}`
  await db.insert(schema.run).values({ id, orgId: 'o1', spaceId: 's1', threadId: thread, botId, userId })
  await rt.supervisor.prompt({ botId: key, runId: id, text, mode: 'followup' })
  return id
}
const runOf = async (id: string) => (await db.select().from(schema.run).where(eq(schema.run.id, id)))[0]!
async function until(id: string, status: string) {
  await vi.waitFor(async () => expect((await runOf(id)).status).toBe(status), { timeout: 60_000, interval: 100 })
}
const done = (id: string) => until(id, 'completed')
async function botTexts(threadId: string) {
  const key = unwrapSpaceKey(master, (await db.select().from(schema.spaceKey))[0]!.wrappedKey, 's1')
  const rows = await db.select().from(schema.message).where(eq(schema.message.threadId, threadId)).orderBy(schema.message.seq)
  return rows.filter((m) => m.role === 'bot').map((m) => openJson<any[]>(key, m.blocks, `message:${m.id}:${m.spaceId}`).map((b) => b.text ?? '').join(''))
}
const dirs = () => sessionsRoots(dataDir).flatMap((r) => readdirSync(r))

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  mock = await startMockGateway()
  await db.insert(schema.user).values([{ id: 'minh', name: 'Minh Anh', email: 'm@x.vn' }, { id: 'lan', name: 'Lan', email: 'l@x.vn' }])
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.member).values(['minh', 'lan'].map((u) => ({ id: `m-${u}`, organizationId: 'o1', userId: u, role: 'member' })))
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Kho', ownerId: 'minh' })
  await db.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'minh', orgId: 'o1', role: 'owner' }, { spaceId: 's1', userId: 'lan', orgId: 'o1', role: 'member' }])
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.modelCredential).values({ id: 'c1', orgId: 'o1', ownerId: 'minh', label: 'Mock', baseUrl: mock.url, apiKey: seal(master, 'sk', 'model_credential:c1'), models: ['mock-a'] })
  await db.insert(schema.bot).values([
    { id: 'kho', orgId: 'o1', spaceId: 's1', ownerId: 'minh', name: 'Kho', modelProvider: 'c1', modelId: 'mock-a', approvalMode: 'never' },
    { id: 'bin', orgId: 'o1', spaceId: 's1', ownerId: 'minh', name: 'Bin', modelProvider: 'c1', modelId: 'mock-a', approvalMode: 'never' },
  ])
  await db.insert(schema.thread).values([
    { id: 'th-minh', orgId: 'o1', spaceId: 's1', botId: 'kho', userId: 'minh' },
    { id: 'th-lan', orgId: 'o1', spaceId: 's1', botId: 'kho', userId: 'lan' },
    { id: 'th-bin', orgId: 'o1', spaceId: 's1', botId: 'bin', userId: 'minh' },
  ])
  dataDir = mkdtempSync(join(tmpdir(), 'aris-thread-'))
  rt = await startRuntime({ db, master, dataDir, gatewayUrl: mock.url, internalSecret: 's', routineTickMs: 3_600_000 })
  await rt.started
})
afterAll(async () => { await rt?.close(); await mock?.close(); await end(); await t?.drop() })

test('hai người nhắn cùng một bot cùng lúc: hai phiên chạy song song, tin về đúng thread, hai thư mục session', async () => {
  mock.script({ when: said('Minh hỏi tồn kho'), pauseAfterFirstChunkMs: 1500, reply: { text: 'Tồn kho cho Minh Anh: 120 thùng.' } })
  mock.script({ when: said('Lan hỏi đơn nhập'), pauseAfterFirstChunkMs: 1500, reply: { text: 'Đơn nhập cho Lan: 4 đơn.' } })
  const [a, b] = await Promise.all([
    send('th-minh', 'kho', 'minh', privateSession('kho'), 'Minh hỏi tồn kho'),
    send('th-lan', 'kho', 'lan', personSession('kho', 'th-lan'), 'Lan hỏi đơn nhập'),
  ])
  await Promise.all([done(a), done(b)])
  // Không xếp hàng nối đuôi nhau: mỗi lượt bắt đầu trước khi lượt kia kết thúc.
  const [ra, rb] = [await runOf(a), await runOf(b)]
  expect(ra.startedAt!.getTime()).toBeLessThan(rb.endedAt!.getTime())
  expect(rb.startedAt!.getTime()).toBeLessThan(ra.endedAt!.getTime())
  expect(await botTexts('th-minh')).toEqual(['Tồn kho cho Minh Anh: 120 thùng.'])
  expect(await botTexts('th-lan')).toEqual(['Đơn nhập cho Lan: 4 đơn.'])
  // Lan không thấy câu của Minh Anh trong ngữ cảnh model.
  const lanReq = mock.requests.find(said('Lan hỏi đơn nhập'))!
  expect(JSON.stringify(lanReq.body.messages)).not.toContain('Minh hỏi tồn kho')
  expect(dirs()).toEqual(expect.arrayContaining(['bot-kho~00231', 'bot-kho~002Bth-lan~00231']))
}, 120_000)

test('remember trong thread Lan ghi vào ghi chú của Lan; khối memory của Minh Anh không có', async () => {
  mock.script({ when: said('Lan nhờ nhớ'), reply: { toolCall: { name: 'remember', args: { text: 'Lan nhận hàng ở kho Bình Dương' } } } })
  mock.script({ when: (r) => r.lastRole === 'tool' && JSON.stringify(r.messages).includes('Lan nhờ nhớ'), reply: { text: 'Đã nhớ.' } })
  mock.script({ when: said('Minh hỏi kho'), reply: { text: 'Minh hỏi kho: đã nhận.' } })
  await done(await send('th-lan', 'kho', 'lan', personSession('kho', 'th-lan'), 'Lan nhờ nhớ'))
  const lan = await db.transaction((tx) => readMemory(tx, master, { spaceId: 's1', scope: 'bot', botId: 'kho', userId: 'lan' }))
  expect(lan.items.map((i) => i.text)).toEqual(['Lan nhận hàng ở kho Bình Dương'])
  const minh = await db.transaction((tx) => readMemory(tx, master, { spaceId: 's1', scope: 'bot', botId: 'kho', userId: 'minh' }))
  expect(minh.items).toEqual([])
  await done(await send('th-minh', 'kho', 'minh', privateSession('kho'), 'Minh hỏi kho'))
  expect(JSON.stringify(mock.requests.find(said('Minh hỏi kho'))!.body.messages)).not.toContain('kho Bình Dương')
}, 120_000)

test('Dừng ở thread Lan không huỷ lượt đang chạy ở thread Minh Anh', async () => {
  mock.script({ when: said('Minh chờ lâu'), pauseAfterFirstChunkMs: 3000, reply: { text: 'Minh xong.' } })
  mock.script({ when: said('Lan chờ lâu'), delayMs: 30_000, reply: { text: 'Lan xong.' } })
  const a = await send('th-minh', 'kho', 'minh', privateSession('kho'), 'Minh chờ lâu')
  const b = await send('th-lan', 'kho', 'lan', personSession('kho', 'th-lan'), 'Lan chờ lâu')
  await vi.waitFor(() => expect(mock.requests.some(said('Lan chờ lâu'))).toBe(true), { timeout: 30_000 })
  await rt.supervisor.cancel(personSession('kho', 'th-lan'), { stop: true })
  await until(b, 'cancelled')
  await done(a)
}, 120_000)

test('Chủ bot Dừng ở thread của mình không huỷ lượt đang chạy ở thread của Lan', async () => {
  mock.script({ when: said('Minh dừng giữa chừng'), delayMs: 30_000, reply: { text: 'KHÔNG-TỚI' } })
  mock.script({ when: said('Lan làm tiếp'), pauseAfterFirstChunkMs: 3000, reply: { text: 'Lan vẫn xong.' } })
  const a = await send('th-minh', 'kho', 'minh', privateSession('kho'), 'Minh dừng giữa chừng')
  const b = await send('th-lan', 'kho', 'lan', personSession('kho', 'th-lan'), 'Lan làm tiếp')
  await vi.waitFor(() => expect(['Minh dừng giữa chừng', 'Lan làm tiếp'].every((x) => mock.requests.some(said(x)))).toBe(true), { timeout: 30_000 })
  await rt.supervisor.cancel(privateSession('kho'), { stop: true })
  await until(a, 'cancelled')
  await done(b)
  expect(await botTexts('th-lan')).toContain('Lan vẫn xong.')
}, 120_000)

test('Dừng phạm vi cả bot (lưu trữ, xoá bot) dừng lượt của mọi người, không đụng bot khác', async () => {
  mock.script({ when: said('Minh việc dài'), delayMs: 30_000, reply: { text: 'KHÔNG-TỚI' } })
  mock.script({ when: said('Lan việc dài'), delayMs: 30_000, reply: { text: 'KHÔNG-TỚI' } })
  mock.script({ when: said('Bin việc ngắn'), pauseAfterFirstChunkMs: 3000, reply: { text: 'Bin xong.' } })
  const a = await send('th-minh', 'kho', 'minh', privateSession('kho'), 'Minh việc dài')
  const b = await send('th-lan', 'kho', 'lan', personSession('kho', 'th-lan'), 'Lan việc dài')
  const c = await send('th-bin', 'bin', 'minh', privateSession('bin'), 'Bin việc ngắn')
  await vi.waitFor(() => expect(['Minh việc dài', 'Lan việc dài', 'Bin việc ngắn'].every((x) => mock.requests.some(said(x)))).toBe(true), { timeout: 30_000 })
  expect(rt.supervisor.privateSessionsOf('kho').sort()).toEqual([privateSession('kho'), personSession('kho', 'th-lan')].sort())
  await rt.supervisor.cancel(privateSession('kho'), { stop: true, all: true })
  await Promise.all([until(a, 'cancelled'), until(b, 'cancelled')])
  await done(c)
}, 120_000)

test('chuỗi giao việc bắt đầu từ Lan: Bin chạy ở thread Bin của Lan, kết quả về thread Kho của Lan', async () => {
  mock.script({ when: said('Lan giao Bin'), reply: { toolCall: { name: 'message_bot', args: { to: 'Bin', text: 'Đếm đơn nhập tuần này' } } } })
  mock.script({ when: has('Đếm đơn nhập tuần này'), reply: { text: 'Bin đếm: 9 đơn.' } })
  mock.script({ when: has('Kết quả các việc bạn đã giao'), reply: { text: 'Kho báo Lan: 9 đơn.' } })
  await done(await send('th-lan', 'kho', 'lan', personSession('kho', 'th-lan'), 'Lan giao Bin'))
  await vi.waitFor(async () => expect(await botTexts('th-lan')).toContain('Kho báo Lan: 9 đơn.'), { timeout: 60_000, interval: 200 })
  const [binLan] = await db.select().from(schema.thread).where(and(eq(schema.thread.botId, 'bin'), eq(schema.thread.userId, 'lan')))
  expect(binLan).toBeTruthy()
  expect(await botTexts(binLan!.id)).toContain('Bin đếm: 9 đơn.')
  expect(await botTexts('th-bin')).not.toContain('Bin đếm: 9 đơn.')
  const [ask] = await db.select().from(schema.botMessage).where(eq(schema.botMessage.kind, 'ask'))
  expect(ask?.originUserId).toBe('lan')
  expect(await botTexts('th-minh')).not.toContain('Kho báo Lan: 9 đơn.')
}, 120_000)

test('xoá hẳn bot: đóng phiên của chủ bot và của từng người, xoá cả hai dạng thư mục, bot khác còn', async () => {
  expect(dirs()).toEqual(expect.arrayContaining(['bot-kho~00231', 'bot-kho~002Bth-lan~00231']))
  await db.update(schema.bot).set({ archivedAt: new Date() }).where(eq(schema.bot.id, 'kho'))
  const out = await rt.purgeBot('kho')
  expect(out.stopped).toBe(true)
  expect(out.removed).toBeGreaterThanOrEqual(2)
  expect(dirs().filter((d) => d.startsWith('bot-kho~'))).toEqual([])
  expect(dirs()).toContain('bot-bin~00231')
}, 120_000)
