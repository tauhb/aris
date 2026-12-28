import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { addBotMessage, appendEvent, appendMessage, createApiThread, schema, withTenant } from '@aris/db'
import { publicStatus, startRun, streamRun } from '../src/public/run-stream.ts'
import { sseResponse } from '../src/public/run-stream.ts'
import { stopThread } from '../src/stop.ts'
import { rpcClient, runtimeCalls, seedCredential, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, a: ReturnType<typeof rpcClient>
let ctx: any, botId: string, spaceId: string, orgId: string, userId: string

beforeAll(async () => {
  api = await startTestApi()
  a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  const me = await a.me.get(); userId = me.user.id; orgId = me.org.id
  spaceId = (await a.spaces.create({ name: 'Kế toán' })).id
  await seedCredential(api, { id: 'cred-1', orgId, ownerId: userId, models: ['m-1'] })
  botId = (await a.bots.create({ spaceId, name: 'Tín' })).id
  await a.bots.update({ id: botId, patch: { modelProvider: 'cred-1', modelId: 'm-1' } })
  ctx = { deps: api.deps, tenant: { userId, orgId }, user: { id: userId } }
})
afterAll(async () => { await api?.close() })

const d = () => ({ master: api.deps.env.masterKey, events: api.deps.events, baseUrl: api.deps.env.baseUrl, systemDb: api.deps.systemDb })
const read = <T,>(fn: (tx: any) => Promise<T>) => withTenant(api.deps.appDb, ctx.tenant, fn)

test('startRun chạy ở thread api: trigger api, phiên riêng, không đụng thread chat chính', async () => {
  const th = await createApiThread(api.deps.systemDb, { orgId, spaceId, botId, userId })
  const r = await startRun(ctx, { botId, threadId: th.id, input: 'Báo giá đơn #1', clientNonce: 'n1', apiKeyId: undefined })
  const [run] = await api.deps.systemDb.select().from(schema.run).where(eq(schema.run.id, r.runId))
  expect(run).toMatchObject({ threadId: th.id, trigger: 'api' })
  const call = runtimeCalls(api).find(([n]) => n === 'prompt')![1]
  expect(call.botId).toBe(`${botId}+${th.id}`)
  expect((await a.threads.history({ botId })).messages).toHaveLength(0)
})

test('thread api sai bot, hay thread chat thường, thì NOT_FOUND', async () => {
  const bot2 = (await a.bots.create({ spaceId, name: 'Lan' })).id
  const th = await createApiThread(api.deps.systemDb, { orgId, spaceId, botId: bot2, userId })
  await expect(startRun(ctx, { botId, threadId: th.id, input: 'x', clientNonce: 'n2' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  const main = await a.threads.history({ botId })
  await expect(startRun(ctx, { botId, threadId: main.threadId, input: 'x', clientNonce: 'n2b' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('streamRun đổi sự kiện nội bộ sang công khai, lọc theo runId, dừng sau sự kiện kết thúc, đọc tiếp từ afterSeq', async () => {
  const th = await createApiThread(api.deps.systemDb, { orgId, spaceId, botId, userId })
  const r = await startRun(ctx, { botId, threadId: th.id, input: 'chào', clientNonce: 'n3' })
  const master = api.deps.env.masterKey
  await api.deps.systemDb.transaction(async (tx) => {
    await appendEvent(tx, master, { threadId: th.id, runId: r.runId, event: { type: 'run.started', runId: r.runId } })
    await appendEvent(tx, master, { threadId: th.id, runId: r.runId, event: { type: 'thread.progress', runId: r.runId, delta: 'Chào ' } })
    await appendEvent(tx, master, { threadId: th.id, runId: r.runId, event: { type: 'thread.progress', runId: r.runId, delta: 'anh' } })
    await appendEvent(tx, master, { threadId: th.id, runId: r.runId, event: { type: 'memory.revised', spaceId, scope: 'bot', botId, revision: 2 } })
    const m = await appendMessage(tx, master, { threadId: th.id, role: 'bot', blocks: [{ type: 'text', text: 'Chào anh' }], runId: r.runId })
    await appendEvent(tx, master, { threadId: th.id, runId: r.runId, event: { type: 'thread.message.created', message: m } })
    await tx.update(schema.run).set({ status: 'completed', endedAt: new Date() }).where(eq(schema.run.id, r.runId))
    await appendEvent(tx, master, { threadId: th.id, runId: r.runId, event: { type: 'run.completed', runId: r.runId } })
  })
  const ac = new AbortController(); setTimeout(() => ac.abort(), 10_000)
  const got = []
  for await (const it of streamRun(read, d(), { threadId: th.id, afterSeq: r.eventSeq, runId: r.runId, signal: ac.signal })) got.push(it)
  expect(got.map((g) => g.event.event)).toEqual(['run.started', 'message.delta', 'message.delta', 'message.completed', 'run.completed'])
  expect(got.at(-1)!.event).toEqual({ event: 'run.completed', data: { runId: r.runId, output: 'Chào anh' } })
  expect(JSON.stringify(got)).not.toContain('memory')
  // Đọc tiếp từ giữa: không mất, không lặp.
  const again = []
  for await (const it of streamRun(read, d(), { threadId: th.id, afterSeq: got[1]!.id, runId: r.runId, signal: new AbortController().signal })) again.push(it.event.event)
  expect(again).toEqual(['message.delta', 'message.completed', 'run.completed'])
})

test('publicStatus: queued, needs_input kèm actionUrl, completed kèm output, failed kèm lỗi', async () => {
  const th = await createApiThread(api.deps.systemDb, { orgId, spaceId, botId, userId })
  const r = await startRun(ctx, { botId, threadId: th.id, input: 'gửi mail', clientNonce: 'n4' })
  expect((await publicStatus(read, d(), r.runId))!.status).toBe('queued')
  await api.deps.systemDb.update(schema.run).set({ status: 'running' }).where(eq(schema.run.id, r.runId))
  await api.deps.systemDb.transaction(async (tx) => {
    await appendMessage(tx, api.deps.env.masterKey, { threadId: th.id, role: 'bot', runId: r.runId, blocks: [{ type: 'card', card: { kind: 'tool-approval', state: 'waiting', tool: 'mail.send' } }] })
  })
  const s = await publicStatus(read, d(), r.runId)
  expect(s).toMatchObject({ status: 'needs_input', waiting: { kind: 'approval', actionUrl: `${api.deps.env.baseUrl}/app/${botId}?api=${th.id}` } })
  const own = await publicStatus(read, { ...d(), actionUrl: (b, t) => `https://shop.vn/chat#${b}/${t}` }, r.runId)
  expect(own?.waiting?.actionUrl).toBe(`https://shop.vn/chat#${botId}/${th.id}`)
  await api.deps.systemDb.transaction(async (tx) => {
    await appendMessage(tx, api.deps.env.masterKey, { threadId: th.id, role: 'bot', runId: r.runId, blocks: [{ type: 'text', text: 'Đã gửi' }] })
    await tx.update(schema.run).set({ status: 'completed', endedAt: new Date() }).where(eq(schema.run.id, r.runId))
  })
  expect(await publicStatus(read, d(), r.runId)).toMatchObject({ status: 'completed', output: 'Đã gửi', waiting: null })
  await api.deps.systemDb.update(schema.run).set({ status: 'failed', error: { message: 'Hết model' }, endedAt: new Date() }).where(eq(schema.run.id, r.runId))
  expect(await publicStatus(read, d(), r.runId)).toMatchObject({ status: 'failed', error: 'Hết model' })
})

test('stopThread huỷ lượt chờ của thread api, không đụng thread khác', async () => {
  const th = await createApiThread(api.deps.systemDb, { orgId, spaceId, botId, userId })
  const r1 = await startRun(ctx, { botId, threadId: th.id, input: 'một', clientNonce: 'n5' })
  await api.deps.systemDb.update(schema.run).set({ status: 'queued' }).where(eq(schema.run.id, r1.runId))
  expect(await stopThread(ctx, botId, th.id)).toEqual({ stopped: true })
  const [run] = await api.deps.systemDb.select().from(schema.run).where(eq(schema.run.id, r1.runId))
  expect(run!.status).toBe('cancelled')
  expect(runtimeCalls(api).filter(([n]) => n === 'cancel').at(-1)![1]).toBe(`${botId}+${th.id}`)
})

test('stopThread huỷ lượt waiting trigger api; lượt của thread api khác và thread chat chính không bị đụng', async () => {
  const th = await createApiThread(api.deps.systemDb, { orgId, spaceId, botId, userId })
  const th2 = await createApiThread(api.deps.systemDb, { orgId, spaceId, botId, userId })
  const r1 = await startRun(ctx, { botId, threadId: th.id, input: 'một', clientNonce: 'w1' })
  const other = await startRun(ctx, { botId, threadId: th2.id, input: 'khác', clientNonce: 'w3' })
  const main = await a.threads.send({ botId, text: 'chat chính', clientNonce: 'w4' })
  const status = async (id: string) => (await api.deps.systemDb.select().from(schema.run).where(eq(schema.run.id, id)))[0]!
  // Lượt xếp hàng sau lượt của chỗ khác: đặt thẳng trạng thái waiting (gửi cùng thread sẽ lái lượt đang chạy chứ không tạo lượt waiting).
  await api.deps.systemDb.update(schema.run).set({ status: 'waiting' }).where(eq(schema.run.id, r1.runId))
  expect(await status(r1.runId)).toMatchObject({ status: 'waiting', trigger: 'api' })
  expect(await stopThread(ctx, botId, th.id)).toEqual({ stopped: true })
  expect((await status(r1.runId)).status).toBe('cancelled')
  expect((await status(other.runId)).status).toBe('queued')
  expect((await status(main.runId)).status).toBe('queued')
})

test('streamRun nối lại sau sự kiện kết thúc (afterSeq = seq kết thúc) trả ngay sự kiện kết thúc, không treo', async () => {
  const th = await createApiThread(api.deps.systemDb, { orgId, spaceId, botId, userId })
  const r = await startRun(ctx, { botId, threadId: th.id, input: 'xong rồi', clientNonce: 'e1' })
  const master = api.deps.env.masterKey
  let termSeq = 0
  await api.deps.systemDb.transaction(async (tx) => {
    const m = await appendMessage(tx, master, { threadId: th.id, role: 'bot', blocks: [{ type: 'text', text: 'Xong' }], runId: r.runId })
    await appendEvent(tx, master, { threadId: th.id, runId: r.runId, event: { type: 'thread.message.created', message: m } })
    await tx.update(schema.run).set({ status: 'completed', endedAt: new Date() }).where(eq(schema.run.id, r.runId))
    termSeq = (await appendEvent(tx, master, { threadId: th.id, runId: r.runId, event: { type: 'run.completed', runId: r.runId } })).seq
  })
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), 5_000)
  const got: Array<{ id: number; event: any }> = []
  const t0 = Date.now()
  for await (const it of streamRun(read, d(), { threadId: th.id, afterSeq: termSeq, runId: r.runId, signal: ac.signal })) got.push(it)
  clearTimeout(t)
  expect(Date.now() - t0).toBeLessThan(3_000)
  expect(ac.signal.aborted).toBe(false)
  expect(got).toEqual([{ id: termSeq, event: { event: 'run.completed', data: { runId: r.runId, output: 'Xong' } } }])
})

test('streamRun đường trực tiếp: mở luồng trước, sự kiện ghi sau vẫn tới và luồng kết thúc', async () => {
  const th = await createApiThread(api.deps.systemDb, { orgId, spaceId, botId, userId })
  const r = await startRun(ctx, { botId, threadId: th.id, input: 'chờ', clientNonce: 'l1' })
  const master = api.deps.env.masterKey
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), 10_000)
  const done = (async () => {
    const got: string[] = []
    for await (const it of streamRun(read, d(), { threadId: th.id, afterSeq: r.eventSeq, runId: r.runId, signal: ac.signal })) got.push(it.event.event)
    return got
  })()
  await new Promise((res) => setTimeout(res, 300))
  await api.deps.systemDb.transaction(async (tx) => {
    await appendEvent(tx, master, { threadId: th.id, runId: r.runId, event: { type: 'thread.progress', runId: r.runId, delta: 'Chào' } })
  })
  await new Promise((res) => setTimeout(res, 300))
  await api.deps.systemDb.transaction(async (tx) => {
    const m = await appendMessage(tx, master, { threadId: th.id, role: 'bot', blocks: [{ type: 'text', text: 'Chào' }], runId: r.runId })
    await appendEvent(tx, master, { threadId: th.id, runId: r.runId, event: { type: 'thread.message.created', message: m } })
    await tx.update(schema.run).set({ status: 'completed', endedAt: new Date() }).where(eq(schema.run.id, r.runId))
    await appendEvent(tx, master, { threadId: th.id, runId: r.runId, event: { type: 'run.completed', runId: r.runId } })
  })
  expect(await done).toEqual(['message.delta', 'message.completed', 'run.completed'])
  clearTimeout(t)
  expect(ac.signal.aborted).toBe(false)
})

test('sseResponse: huỷ reader giữa chừng gọi onClose đúng một lần và ngắt signal', async () => {
  let sig!: AbortSignal; let closed = 0
  const res = sseResponse(async function* (signal) {
    sig = signal
    yield { id: 1, event: { event: 'run.started' as const, data: { runId: 'r' } } }
    await new Promise((r) => signal.addEventListener('abort', () => r(null)))
  }, { onClose: () => { closed++ } })
  const reader = res.body!.getReader()
  const first = await reader.read()
  expect(new TextDecoder().decode(first.value)).toContain('event: run.started')
  await reader.cancel()
  await new Promise((r) => setTimeout(r, 20))
  expect(sig.aborted).toBe(true)
  expect(closed).toBe(1)
})

test('sseResponse: generator hết thì thân đóng, onClose một lần', async () => {
  let closed = 0
  const res = sseResponse(async function* () {
    yield { id: 1, event: { event: 'run.cancelled' as const, data: { runId: 'r' } } }
  }, { onClose: () => { closed++ } })
  const text = await res.text()
  expect(text).toContain('event: run.cancelled')
  expect(closed).toBe(1)
})

test('sseResponse: recheck lỗi 3 lần liên tiếp thì đóng luồng, log không lộ nội dung lỗi', async () => {
  vi.useFakeTimers()
  try {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    let closed = 0
    const res = sseResponse(async function* (signal) { await new Promise((r) => signal.addEventListener('abort', () => r(null))); yield* [] },
      { recheck: async () => { throw new Error('khoá bí mật') }, onClose: () => { closed++ } })
    const reading = res.text()
    await vi.advanceTimersByTimeAsync(60_000 * 3 + 10)
    await reading
    expect(closed).toBe(1)
    expect(err.mock.calls.flat().join(' ')).not.toContain('khoá bí mật')
    expect(err).toHaveBeenCalledTimes(3)
    err.mockRestore()
  } finally { vi.useRealTimers() }
})

test('waitFor=team: lượt xong mà còn ask giao đồng đội chưa có kết quả thì vẫn running; ask cũ của chuỗi dùng lại không chặn', async () => {
  const master = api.deps.env.masterKey
  const mate = (await a.bots.create({ spaceId, name: 'Đồng đội' })).id
  const th = await createApiThread(api.deps.systemDb, { orgId, spaceId, botId, userId })
  const r = await startRun(ctx, { botId, threadId: th.id, input: 'giao việc', clientNonce: 'tm1' })
  const ask = (p: { chainId?: string; hop: number; fromRunId: string | null; at?: Date }) => api.deps.systemDb.transaction((tx) =>
    addBotMessage(tx, master, { orgId, spaceId, kind: 'ask', fromBotId: botId, toBotId: mate, toRunId: null, text: 'làm giúp', ...p }))
  const [run0] = await api.deps.systemDb.select().from(schema.run).where(eq(schema.run.id, r.runId))
  // Ask cũ chưa trả lời trong một chuỗi từ lượt trước (tạo trước lượt này).
  const old = await ask({ hop: 0, fromRunId: 'run-cu', at: new Date(run0!.createdAt.getTime() - 60_000) })
  const mine = await ask({ chainId: old.chainId, hop: 1, fromRunId: r.runId })
  await api.deps.systemDb.update(schema.run).set({ status: 'completed', endedAt: new Date() }).where(eq(schema.run.id, r.runId))
  expect((await publicStatus(read, d(), r.runId, { team: true }))!.status).toBe('running')
  expect((await publicStatus(read, d(), r.runId))!.status).toBe('completed')
  await api.deps.systemDb.update(schema.botMessage).set({ resultStatus: 'completed', finishedAt: new Date() }).where(eq(schema.botMessage.id, mine.id))
  // Còn ask cũ chưa trả lời nhưng nó có trước lượt này: không chặn.
  expect((await publicStatus(read, d(), r.runId, { team: true }))!.status).toBe('completed')
})
