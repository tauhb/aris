// Đi hết đường nhóm chat qua API thật, runtime thật, model giả: giao việc, gom kết quả, @Tên, nhiễm, trần chuỗi, chữ @ của bot, khởi động lại.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { and, asc, countDistinct, eq, isNotNull } from 'drizzle-orm'
import { schema } from '@aris/db'
import { startRuntime } from '@aris/runtime'
import { startMockGateway, type MockGateway, type RecordedRequest } from '@aris/testkit'
import { httpRuntimeClient } from '../src/runtime-client.ts'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

type Rpc = ReturnType<typeof rpcClient>
let api: TestApi, mock: MockGateway, a: Rpc, credId: string
const ENDED = ['completed', 'failed', 'cancelled']
const RESULTS = 'Kết quả các việc bạn đã giao'
const sleep = (ms: number) => new Promise((ok) => setTimeout(ok, ms))
const until = <T>(f: () => Promise<T>, ok: (v: T) => boolean, timeout = 60_000) =>
  vi.waitFor(async () => expect(ok(await f())).toBe(true), { timeout, interval: 100 })

/** Request của bot nào: chỉ dẫn riêng nằm trong system prompt. */
const botIs = (name: string) => (r: RecordedRequest) => JSON.stringify(r.messages.filter((m) => m.role === 'system')).includes(`CHI-DAN-${name}`)
const userSaid = (name: string, s: string) => (r: RecordedRequest) => r.lastRole === 'user' && r.lastUserText.includes(s) && botIs(name)(r)
const msg = (to: string, text: string) => ({ name: 'message_bot', args: { to, text } })
const toolTexts = (r: RecordedRequest) => r.messages.filter((m) => m.role === 'tool').map((m) => JSON.stringify(m.content))

const runsOf = (threadId: string) => api.deps.systemDb.select().from(schema.run).where(eq(schema.run.threadId, threadId)).orderBy(asc(schema.run.createdAt))
const runOf = async (id: string) => (await api.deps.systemDb.select().from(schema.run).where(eq(schema.run.id, id)))[0]!
const history = (id: string) => a.groups.history({ id, limit: 200 })
const groupText = async (id: string) => JSON.stringify((await history(id)).messages)
const cards = async (id: string) => (await history(id)).messages.flatMap((m) => m.blocks).flatMap((b) => (b.type === 'card' ? [b.card as Record<string, unknown>] : []))
/** Mọi lượt của thread đã kết thúc và không có lượt mới trong 1,5 giây: kết quả gom mở lượt mới ngay sau lượt trả lời kết thúc. */
const settled = (threadId: string, timeout = 90_000) => until(async () => {
  const x = await runsOf(threadId); await sleep(1500); const y = await runsOf(threadId)
  return x.length === y.length && y.every((r) => ENDED.includes(r.status))
}, (v) => v, timeout)

async function mkBot(space: string, name: string) {
  const id = (await a.bots.create({ spaceId: space, name })).id
  await a.bots.update({ id, patch: { modelProvider: credId, modelId: 'mock-a', instructions: `CHI-DAN-${name}` } })
  return id
}

beforeAll(async () => {
  mock = await startMockGateway()
  api = await startTestApi({ runtime: 'real' })
  a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  credId = (await a.models.connect({ label: 'Mock', baseUrl: mock.url, apiKey: 'sk-that', models: ['mock-a'] })).id
}, 120_000)
afterAll(async () => { await api?.close(); await mock?.close() })

// Bước 8 của kịch bản, tách riêng để không dựa vào trạng thái của các bước khác: `@` trong câu của bot chỉ là chữ.
test('bot gõ @Tên và @everyone trong câu trả lời: không bot nào khác chạy', async () => {
  const spaceId = (await a.spaces.create({ name: 'Chữ không đánh thức' })).id
  const giang = await mkBot(spaceId, 'Giang'), hoa = await mkBot(spaceId, 'Hoa')
  const g = await a.groups.create({ spaceId, name: 'Hai bot', botIds: [giang, hoa] })
  mock.script({ when: userSaid('Giang', 'NHẮC-HOA'), reply: { text: '@Hoa làm tiếp phần còn lại nhé, @everyone xem giúp' } })
  const start = mock.requests.length
  const w = await a.groups.send({ id: g.id, text: '@Giang NHẮC-HOA giúp anh', clientNonce: 'c1' })
  expect(w.wakes).toEqual([{ botId: giang, runId: expect.any(String), mode: 'new' }])
  await until(() => runOf(w.wakes[0]!.runId), (r) => r.status === 'completed')
  // Cho đường đánh thức (nếu có) thời gian chạy, rồi chờ thread yên.
  await sleep(3000)
  await settled(g.threadId)
  const h = await history(g.id)
  expect(h.messages.some((m) => m.role === 'bot' && m.runId === w.wakes[0]!.runId && JSON.stringify(m.blocks).includes('@Hoa làm tiếp'))).toBe(true)
  const runs = await runsOf(g.threadId)
  expect(runs.map((r) => [r.botId, r.trigger])).toEqual([[giang, 'user']])
  expect(mock.requests.slice(start).some(botIs('Hoa'))).toBe(false)
  expect(mock.requests.slice(start).filter(botIs('Giang')).length).toBe(1)
}, 120_000)

test('người giao việc lớn trong nhóm ba bot, Trưởng nhóm phối hợp, trần và cửa duyệt còn nguyên', async () => {
  const sys = api.deps.systemDb
  const spaceId = (await a.spaces.create({ name: 'Đi hết đường' })).id
  const b1 = await mkBot(spaceId, 'An'), b2 = await mkBot(spaceId, 'Binh'), b3 = await mkBot(spaceId, 'Cuong')
  const g = await a.groups.create({ spaceId, name: 'Ba bot', botIds: [b1, b2, b3] })
  expect(g.mainBotId).toBe(b1)
  const threadId = g.threadId
  const byBot = async (botId: string, trigger?: 'user' | 'bot_message') => (await runsOf(threadId)).filter((r) => r.botId === botId && (!trigger || r.trigger === trigger))

  // Bot vừa giao việc nói trung tính: câu "xong" mặc định của model giả sẽ bị DoneGuard nhắc thêm một lượt done_check.
  let neutral = true
  mock.script({ when: (r) => neutral && r.lastRole === 'tool', reply: { text: 'Đã giao, đang chờ kết quả.' } })
  // 1. Không @ ai: bot chính nhận, gọi message_bot cho hai thành viên.
  mock.script({ when: userSaid('An', 'VIỆC-LỚN'), reply: { toolCalls: [msg('Binh', 'VIỆC-CHO-BINH'), msg('Cuong', 'VIỆC-CHO-CUONG')] } })
  // 2. Binh trả lời dài, Cuong trả câu ngắn không gọi tool: cả hai đều là kết quả, không có lời gọi model nào thêm.
  mock.script({ when: userSaid('Binh', 'VIỆC-CHO-BINH'), reply: { text: `KQ-BINH ${'số liệu '.repeat(40)}` } })
  mock.script({ when: userSaid('Cuong', 'VIỆC-CHO-CUONG'), reply: { text: 'KQ-CUONG-NGẮN' } })
  // 3. Đủ hai kết quả: An tổng hợp.
  mock.script({ when: userSaid('An', RESULTS), reply: { text: 'TỔNG-HỢP-MỘT' } })
  const s1 = mock.requests.length
  const w1 = await a.groups.send({ id: g.id, text: 'VIỆC-LỚN: làm báo cáo quý', clientNonce: 'f1' })
  expect(w1.wakes).toEqual([{ botId: b1, runId: expect.any(String), mode: 'new' }])
  await until(() => groupText(g.id), (t) => t.includes('TỔNG-HỢP-MỘT'))
  await settled(threadId)
  const t1 = await groupText(g.id)
  // Lời giao đăng vào nhóm dưới dạng @Tên.
  expect(t1).toContain('@Binh VIỆC-CHO-BINH')
  expect(t1).toContain('@Cuong VIỆC-CHO-CUONG')
  // 2. Hai bot trả lời trong nhóm, mỗi bot đúng một lời gọi model.
  expect(t1).toContain('KQ-BINH')
  expect(t1).toContain('KQ-CUONG-NGẮN')
  expect(mock.requests.slice(s1).filter(botIs('Binh')).length).toBe(1)
  expect(mock.requests.slice(s1).filter(botIs('Cuong')).length).toBe(1)
  // 3. An được đánh thức đúng một lần với đủ hai kết quả.
  expect((await byBot(b1)).map((r) => r.trigger)).toEqual(['user', 'bot_message'])
  expect((await byBot(b2)).map((r) => r.trigger)).toEqual(['bot_message'])
  expect((await byBot(b3)).map((r) => r.trigger)).toEqual(['bot_message'])
  const back = mock.requests.slice(s1).filter(userSaid('An', RESULTS))
  expect(back.length).toBe(1)
  expect(back[0]!.lastUserText).toContain('KQ-BINH')
  expect(back[0]!.lastUserText).toContain('KQ-CUONG-NGẮN')
  expect((await runsOf(threadId)).every((r) => r.status === 'completed')).toBe(true)

  // 4. Người nhắn @Binh: đúng Binh chạy, đọc phần mới gồm các câu vừa rồi, không có lời giao trùng.
  mock.script({ when: userSaid('Binh', 'Ý-KIẾN-BINH'), reply: { text: 'BINH-GÓP-Ý' } })
  const s4 = mock.requests.length
  const w4 = await a.groups.send({ id: g.id, text: '@Binh Ý-KIẾN-BINH về bản tổng hợp?', clientNonce: 'f4' })
  expect(w4.wakes).toEqual([{ botId: b2, runId: expect.any(String), mode: 'new' }])
  await until(() => runOf(w4.wakes[0]!.runId), (r) => r.status === 'completed')
  await settled(threadId)
  const asked = mock.requests.slice(s4).filter(userSaid('Binh', 'Ý-KIẾN-BINH'))
  expect(asked.length).toBe(1)
  expect(mock.requests.slice(s4).every(botIs('Binh'))).toBe(true)
  expect(asked[0]!.lastUserText).toContain('TỔNG-HỢP-MỘT')
  expect(asked[0]!.lastUserText).toContain('KQ-CUONG-NGẮN')
  // Lời giao cho Binh đã tới ở lượt trước: cả phiên chỉ có nó một lần, phần đọc mới không đưa lại.
  expect(asked[0]!.lastUserText).not.toContain('VIỆC-CHO-BINH')
  expect(JSON.stringify(asked[0]!.messages).split('VIỆC-CHO-BINH').length - 1).toBe(1)
  expect((await byBot(b1)).length).toBe(2)
  expect((await byBot(b3)).length).toBe(1)

  // 5. Một bot đọc trang web, câu trả lời vào nhóm; bot khác được @ sau đó: lượt nhiễm, thao tác ghi hiện thẻ dù Không hỏi.
  // Nhóm riêng cho bước này: tin của lượt nhiễm làm nhiễm mọi bot đọc nó, và lượt nhiễm thì message_bot cũng hỏi, nên làm ở nhóm chính sẽ chặn bước 6.
  const gw = await a.groups.create({ spaceId, name: 'Đọc web', botIds: [b1, b2, b3] })
  await sys.update(schema.bot).set({ approvalMode: 'never' }).where(eq(schema.bot.id, b1))
  const spy = vi.spyOn(api.rt!.computers, 'call').mockImplementation(async (_b, method) => (method === 'browser.snapshot'
    ? { url: 'https://anphat.test/', title: 'Trang', elements: [], truncated: false, text: 'NỘI-DUNG-TRANG-NGOÀI' }
    : { size: 1 }) as never)
  try {
    mock.script({ when: userSaid('Cuong', 'ĐỌC-TRANG'), reply: { toolCall: { name: 'browser_snapshot', args: {} } } })
    mock.script({ when: (r) => r.lastRole === 'tool' && botIs('Cuong')(r) && toolTexts(r).some((t) => t.includes('NỘI-DUNG-TRANG-NGOÀI')), reply: { text: 'TRANG-ĐÃ-ĐỌC: giá 100' } })
    mock.script({ when: userSaid('An', 'GHI-LẠI'), reply: { toolCall: { name: 'write_file', args: { path: 'gia.txt', content: '100' } } } })
    const w5 = await a.groups.send({ id: gw.id, text: '@Cuong ĐỌC-TRANG anphat.test', clientNonce: 'f5' })
    expect(w5.wakes.map((w) => w.botId)).toEqual([b3])
    await until(() => runOf(w5.wakes[0]!.runId), (r) => r.status === 'completed')
    expect(await runOf(w5.wakes[0]!.runId)).toMatchObject({ tainted: true, taintSource: 'web' })
    expect(await groupText(gw.id)).toContain('TRANG-ĐÃ-ĐỌC: giá 100')
    const w5b = await a.groups.send({ id: gw.id, text: '@An GHI-LẠI giá vào tệp', clientNonce: 'f5b' })
    expect(w5b.wakes.map((w) => w.botId)).toEqual([b1])
    const card = async () => (await cards(gw.id)).find((c) => c.kind === 'tool-approval' && c.tool === 'write_file')
    // Brief ghi `status: waiting`; thẻ thật dùng trường `state`.
    await until(card, (c) => c?.state === 'waiting', 30_000)
    expect(await card()).toMatchObject({ state: 'waiting', source: 'taint' })
    expect(await runOf(w5b.wakes[0]!.runId)).toMatchObject({ tainted: true, taintSource: 'web', status: 'running' })
    // Đọc lời nhắn của bot nhiễm, chưa có gì ghi xuống máy.
    expect(spy.mock.calls.some((c) => c[1] === 'fs.write')).toBe(false)
    expect(await a.groups.stop({ id: gw.id })).toEqual({ stopped: true })
    await settled(gw.threadId)
    expect((await card())?.state).not.toBe('waiting')
  } finally {
    spy.mockRestore()
    await sys.update(schema.bot).set({ approvalMode: 'ask' }).where(eq(schema.bot.id, b1))
  }
  // Nhóm chính không bị nhiễm bởi bước 5.
  expect((await runsOf(threadId)).some((r) => r.tainted)).toBe(false)

  neutral = false
  // 6. Ba bot gọi nhau bằng message_bot liên tục: chuỗi dừng vì lặp nội dung (LOOP_REPEAT), trước trần 12 lượt; có thẻ chặn trong nhóm.
  // Mỗi bot nhận BÓNG thì giao bốn việc (hai cho mỗi bot kia, nội dung lặp "BÓNG một/hai"). Bộ chống lặp của NC5 chặn trước CHAIN_LIMIT; CHAIN_LIMIT được phủ ở test runtime.
  const others: Record<string, [string, string]> = { An: ['Binh', 'Cuong'], Binh: ['An', 'Cuong'], Cuong: ['An', 'Binh'] }
  for (const [name, [x, y]] of Object.entries(others)) {
    mock.script({ when: userSaid(name, 'BÓNG'), reply: { toolCalls: [msg(x, 'BÓNG một'), msg(x, 'BÓNG hai'), msg(y, 'BÓNG một'), msg(y, 'BÓNG hai')] } })
  }
  // Thêm sau: kết quả gom về thì chỉ tổng hợp, dù phần đọc nhóm có chữ BÓNG.
  mock.script({ when: (r) => r.lastRole === 'user' && r.lastUserText.includes(RESULTS), reply: { text: 'GOM-BÓNG' } })
  const s6 = mock.requests.length
  // Gọi đích danh An: tin trước của người này gọi Binh nên Binh đang giữ lượt nói.
  const w6 = await a.groups.send({ id: g.id, text: '@An BÓNG đầu tiên, chuyền cho nhau đi', clientNonce: 'f6' })
  expect(w6.wakes).toEqual([{ botId: b1, runId: expect.any(String), mode: 'new' }])
  await until(() => groupText(g.id), (t) => t.includes('"direction":"stopped"'))
  await settled(threadId, 180_000)
  expect(mock.requests.slice(s6).some((r) => r.lastRole === 'tool' && toolTexts(r).some((t) => t.includes('[LOOP_REPEAT]')))).toBe(true)
  expect(mock.requests.slice(s6).some((r) => toolTexts(r).some((t) => t.includes('[HOP_LIMIT]')))).toBe(false)
  const stopped = (await cards(g.id)).filter((c) => c.kind === 'bot-message' && c.direction === 'stopped')
  expect(stopped.length).toBeGreaterThan(0)
  expect(stopped.some((c) => c.reason === 'repeat')).toBe(true)
  expect(stopped.every((c) => ['repeat', 'breaker', 'cycle', 'rate', 'runs'].includes(c.reason as string))).toBe(true)
  const bm = schema.botMessage
  const [{ chainId }] = await sys.select({ chainId: bm.chainId }).from(bm).where(eq(bm.fromRunId, w6.wakes[0]!.runId)).limit(1) as [{ chainId: string }]
  const asks = (await sys.select({ n: countDistinct(bm.toRunId) }).from(bm).where(and(eq(bm.chainId, chainId), isNotNull(bm.toRunId), eq(bm.kind, 'ask'))))[0]!.n
  expect(asks).toBeLessThanOrEqual(12)
  expect((await sys.select({ id: bm.id }).from(bm).where(and(eq(bm.chainId, chainId), eq(bm.kind, 'stopped')))).length).toBeGreaterThan(0)

  // 7. Người nhắn một câu: chuỗi mới chạy được.
  mock.script({ when: (r) => r.lastRole === 'tool' && botIs('Binh')(r), reply: { text: 'Đã giao, đang chờ kết quả.' } })
  mock.script({ when: userSaid('Binh', 'CHUỖI-MỚI'), reply: { toolCall: msg('Cuong', 'NHẬN-CHUỖI-MỚI') } })
  mock.script({ when: userSaid('Cuong', 'NHẬN-CHUỖI-MỚI'), reply: { text: `KQ-CHUỖI-MỚI ${'chi tiết '.repeat(30)}` } })
  mock.script({ when: userSaid('Binh', RESULTS), reply: { text: 'TỔNG-HỢP-CHUỖI-MỚI' } })
  const s7 = mock.requests.length
  const cuongBefore = (await byBot(b3)).length
  const w7 = await a.groups.send({ id: g.id, text: '@Binh CHUỖI-MỚI: nhờ Cuong làm tiếp', clientNonce: 'f7' })
  expect(w7.wakes.map((w) => w.botId)).toEqual([b2])
  await until(() => groupText(g.id), (t) => t.includes('TỔNG-HỢP-CHUỖI-MỚI'))
  await settled(threadId)
  expect(await groupText(g.id)).toContain('KQ-CHUỖI-MỚI')
  expect((await byBot(b3)).length).toBe(cuongBefore + 1)
  // Lời gọi message_bot của Binh ở lượt này có kết quả thật, không bị trần chặn (phiên còn giữ các lần bị chặn của bước 6 nên chỉ xét tin tool cuối).
  const after7 = mock.requests.slice(s7).filter((r) => r.lastRole === 'tool' && botIs('Binh')(r))
  expect(after7.length).toBe(1)
  expect(toolTexts(after7[0]!).at(-1)).not.toContain('_LIMIT]')

  // 8. Bot gõ @Tên trong câu trả lời: test riêng bên dưới, trên nhóm mới.

  // 9. Khởi động lại runtime khi còn lượt waiting: lượt chạy tiếp, không mất tin.
  const old = api.rt!, oldClient = api.deps.runtime
  const origInternal = oldClient.internal.bind(oldClient)
  // Lời đánh thức không tới runtime (như runtime chết ngay lúc đó): lượt nằm ở waiting.
  oldClient.internal = (async (path: string, body: unknown) => (path === 'groups/wake' ? { accepted: true } : origInternal(path, body))) as typeof oldClient.internal
  mock.script({ when: userSaid('An', 'TIN-TRƯỚC-KHỞI-ĐỘNG'), reply: { text: 'AN-ĐÃ-NHẬN-SAU-KHỞI-ĐỘNG' } })
  const w9 = await a.groups.send({ id: g.id, text: '@An TIN-TRƯỚC-KHỞI-ĐỘNG lại', clientNonce: 'f9' })
  expect(w9.wakes).toEqual([{ botId: b1, runId: expect.any(String), mode: 'new' }])
  const run9 = w9.wakes[0]!.runId
  expect((await runOf(run9)).status).toBe('waiting')
  await old.close()
  const fresh = await startRuntime({
    db: sys, master: api.deps.env.masterKey, dataDir: mkdtempSync(join(tmpdir(), 'aris-rt-')),
    gatewayUrl: `${api.url}/llm/v1`, internalSecret: 'test-secret', sweepMs: 1_000,
  })
  // Dọn của harness gọi old.close(): trỏ sang runtime mới để nó được đóng một lần, runtime cũ không đóng hai lần.
  old.close = () => fresh.close()
  api.deps.runtime = httpRuntimeClient(fresh.internalUrl, 'test-secret')
  await until(() => runOf(run9), (r) => r.status === 'completed')
  await settled(threadId)
  const h9 = await history(g.id)
  expect(h9.messages.some((m) => m.role === 'user' && JSON.stringify(m.blocks).includes('TIN-TRƯỚC-KHỞI-ĐỘNG'))).toBe(true)
  expect(h9.messages.some((m) => m.role === 'bot' && m.runId === run9 && JSON.stringify(m.blocks).includes('AN-ĐÃ-NHẬN-SAU-KHỞI-ĐỘNG'))).toBe(true)
  expect(mock.requests.filter(userSaid('An', 'TIN-TRƯỚC-KHỞI-ĐỘNG')).length).toBe(1)

  // Không có gì ở thread riêng của các bot.
  for (const botId of [b1, b2, b3]) expect((await a.threads.history({ botId })).messages).toEqual([])
  // Nhóm chính có đủ lượt của cả ba bot, không lượt nào kẹt.
  const all = await runsOf(threadId)
  expect(new Set(all.map((r) => r.botId))).toEqual(new Set([b1, b2, b3]))
  expect(all.filter((r) => !ENDED.includes(r.status))).toEqual([])
}, 600_000)
