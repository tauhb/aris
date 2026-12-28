import { afterAll, beforeAll, expect, test } from 'vitest'
import { eq } from 'drizzle-orm'
import { appendEvent, appendMessage, schema, withTenant } from '@aris/db'
import { rpcClient, seedCredential, startTestApi, type TestApi, runtimeCalls } from './helpers.ts'

let api: TestApi, a: ReturnType<typeof rpcClient>, b: ReturnType<typeof rpcClient>
beforeAll(async () => {
  api = await startTestApi()
  a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  b = rpcClient(api, await api.signUp('b@khac.vn', 'Người Khác'))
})
afterAll(async () => { await api?.close() })

test('history trả tin đã giải mã theo thứ tự seq', async () => {
  const me = await a.me.get()
  const [aris] = await a.bots.list({})
  const tenant = { userId: me.user.id, orgId: me.org.id }
  const [th] = await api.deps.systemDb.select().from(schema.thread).where(eq(schema.thread.botId, aris.id))
  await withTenant(api.deps.appDb, tenant, (tx) => appendMessage(tx, api.deps.env.masterKey, { threadId: th.id, role: 'user', blocks: [{ type: 'text', text: 'Xin chào Aris' }] }))
  await withTenant(api.deps.appDb, tenant, (tx) => appendMessage(tx, api.deps.env.masterKey, { threadId: th.id, role: 'bot', blocks: [{ type: 'text', text: 'Dạ, chào chị' }] }))
  const h = await a.threads.history({ botId: aris.id })
  expect(h.threadId).toBe(th.id)
  expect(h.eventSeq).toBe(0)
  expect(h.messages.map((m) => [m.seq, m.role, m.blocks[0]])).toEqual([
    [1, 'user', { type: 'text', text: 'Xin chào Aris' }],
    [2, 'bot', { type: 'text', text: 'Dạ, chào chị' }],
  ])
})

test('người tổ chức khác không đọc được lịch sử', async () => {
  const [aris] = await a.bots.list({})
  await expect(b.threads.history({ botId: aris.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

async function botWithModel() {
  const [bot] = await a.bots.list({})
  const me = await a.me.get()
  await seedCredential(api, { id: 'c', orgId: me.org.id, ownerId: me.user.id, models: ['m'] })
  await api.deps.systemDb.update(schema.bot).set({ modelProvider: 'c', modelId: 'm' }).where(eq(schema.bot.id, bot.id))
  return bot.id
}

test('reply: lưu replyToId, bot nhận tin có trích dẫn', async () => {
  const botId = await botWithModel()
  const first = await a.threads.send({ botId, text: 'Đơn DH-20931 giao chưa em?', clientNonce: 'r-1' })
  const res = await a.threads.send({ botId, text: 'Kiểm tra lại giúp chị', clientNonce: 'r-2', replyToId: first.messageId })
  const h = await a.threads.history({ botId })
  expect(h.messages.find((m) => m.id === res.messageId)?.replyToId).toBe(first.messageId)
  const call = runtimeCalls(api).filter(([k]) => k === 'prompt').at(-1)![1]
  expect(call.text).toBe('> Đơn DH-20931 giao chưa em?\n\nKiểm tra lại giúp chị')
})

test('reply tới tin không thuộc luồng bị từ chối', async () => {
  const botId = await botWithModel()
  await expect(a.threads.send({ botId, text: 'x', clientNonce: 'r-3', replyToId: 'khong-ton-tai' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('react: bật, tắt; người tổ chức khác không thả được', async () => {
  const botId = await botWithModel()
  const { messageId } = await a.threads.send({ botId, text: 'thả tim nhé', clientNonce: 'x-1' })
  const me = await a.me.get()
  expect((await a.threads.react({ botId, messageId, emoji: '❤️', on: true })).reactions).toEqual([{ emoji: '❤️', userIds: [me.user.id] }])
  expect((await a.threads.history({ botId })).messages.find((m) => m.id === messageId)?.reactions).toHaveLength(1)
  expect((await a.threads.react({ botId, messageId, emoji: '❤️', on: false })).reactions).toEqual([])
  await expect(b.threads.react({ botId, messageId, emoji: '👍', on: true })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('history trả bản nháp đầy đủ của run đang chạy', async () => {
  const botId = await botWithModel()
  const [th] = await api.deps.systemDb.select().from(schema.thread).where(eq(schema.thread.botId, botId))
  // Runtime trong test là noop: các test trước để lại run 'queued'; đóng chúng để run mới là run đang chạy duy nhất.
  await api.deps.systemDb.update(schema.run).set({ status: 'completed' }).where(eq(schema.run.threadId, th.id))
  const [run] = await api.deps.systemDb.insert(schema.run).values({ orgId: th.orgId, spaceId: th.spaceId, threadId: th.id, botId, status: 'running' }).returning()
  await api.deps.systemDb.transaction(async (tx) => {
    await appendEvent(tx, api.deps.env.masterKey, { threadId: th.id, runId: run.id, event: { type: 'thread.progress', runId: run.id, delta: 'Dạ, ' } })
    await appendEvent(tx, api.deps.env.masterKey, { threadId: th.id, runId: run.id, event: { type: 'thread.progress', runId: run.id, delta: 'em đang kiểm tra' } })
  })
  expect((await a.threads.history({ botId })).active).toEqual({ runId: run.id, draft: 'Dạ, em đang kiểm tra' })
  await api.deps.systemDb.update(schema.run).set({ status: 'completed' }).where(eq(schema.run.threadId, th.id))
  expect((await a.threads.history({ botId })).active).toBeNull()
})

test('NC5 skipModel: chủ thread có lượt đang chạy thì runtime nhận skipModel; không có lượt chạy thì không gọi; người khác không đổi được', async () => {
  const botId = await botWithModel()
  const [th] = await api.deps.systemDb.select().from(schema.thread).where(eq(schema.thread.botId, botId))
  await api.deps.systemDb.update(schema.run).set({ status: 'completed' }).where(eq(schema.run.threadId, th.id))
  const skips = () => runtimeCalls(api).filter(([k]) => k === 'skipModel')
  const before = skips().length
  expect(await a.threads.skipModel({ botId })).toEqual({ skipped: false })
  expect(skips().length).toBe(before)
  const [run] = await api.deps.systemDb.insert(schema.run).values({ orgId: th.orgId, spaceId: th.spaceId, threadId: th.id, botId, status: 'running' }).returning()
  expect(await a.threads.skipModel({ botId })).toEqual({ skipped: true })
  expect(skips().at(-1)).toEqual(['skipModel', run.id])
  // Có runId: chỉ đổi đúng lượt đó; lượt khác (đã xong hoặc không thuộc thread) thì không gọi runtime.
  const n = skips().length
  expect(await a.threads.skipModel({ botId, runId: 'khong-ton-tai' })).toEqual({ skipped: false })
  expect(skips().length).toBe(n)
  expect(await a.threads.skipModel({ botId, runId: run.id })).toEqual({ skipped: true })
  expect(skips().at(-1)).toEqual(['skipModel', run.id])
  const [run2] = await api.deps.systemDb.insert(schema.run).values({ orgId: th.orgId, spaceId: th.spaceId, threadId: th.id, botId, status: 'running' }).returning()
  expect(await a.threads.skipModel({ botId, runId: run2.id })).toEqual({ skipped: true })
  expect(skips().at(-1)).toEqual(['skipModel', run2.id])
  await api.deps.systemDb.update(schema.run).set({ status: 'completed' }).where(eq(schema.run.id, run2.id))
  expect(await a.threads.skipModel({ botId, runId: run2.id })).toEqual({ skipped: false })
  const after = skips().length
  await expect(b.threads.skipModel({ botId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect(skips().length).toBe(after)
  await api.deps.systemDb.update(schema.run).set({ status: 'completed' }).where(eq(schema.run.threadId, th.id))
})

test('GĐ 1: lời nhắn được lưu (mã hoá) tới khi lượt chạy; lượt đã chạy thì tin lái không lưu; người gửi không tự đọc được bảng', async () => {
  const botId = await botWithModel()
  const [th] = await api.deps.systemDb.select().from(schema.thread).where(eq(schema.thread.botId, botId))
  await api.deps.systemDb.update(schema.run).set({ status: 'completed' }).where(eq(schema.run.threadId, th.id))
  const rows = (runId: string) => api.deps.systemDb.select().from(schema.runPrompt).where(eq(schema.runPrompt.runId, runId)).orderBy(schema.runPrompt.seq)
  const first = await a.threads.send({ botId, text: 'Lập báo cáo tuần', clientNonce: 'p-1' })
  await a.threads.send({ botId, text: 'thêm cả doanh thu', clientNonce: 'p-2' })
  const saved = await rows(first.runId)
  expect(saved.map((x) => x.seq)).toEqual([1, 2])
  expect(saved[0].payload).not.toContain('báo cáo')
  await api.deps.systemDb.update(schema.run).set({ status: 'running', startedAt: new Date() }).where(eq(schema.run.id, first.runId))
  await a.threads.send({ botId, text: 'gấp nhé', clientNonce: 'p-3' })
  expect(await rows(first.runId)).toHaveLength(2)
  const me = await a.me.get()
  await expect(withTenant(api.deps.appDb, { userId: me.user.id, orgId: me.org.id }, (tx) => tx.select().from(schema.runPrompt))).rejects.toThrow()
})
