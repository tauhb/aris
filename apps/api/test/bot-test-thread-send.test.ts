// NC16: gửi tin vào thread thử của nháp (khung Chạy thử): run trigger 'test', sàn Hỏi; chỉ người điều khiển bot gửi được.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { eq } from 'drizzle-orm'
import { createTestThread, schema } from '@aris/db'
import { rpcClient, runtimeCalls, seedCredential, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, a: ReturnType<typeof rpcClient>, c: ReturnType<typeof rpcClient>
let botId: string, testThreadId: string

beforeAll(async () => {
  api = await startTestApi()
  a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  const me = await a.me.get()
  const spaceId = (await a.spaces.create({ name: 'Phòng Kế toán' })).id
  botId = (await a.bots.create({ spaceId, name: 'Kiểm Kho', mascot: 'lam' })).id
  await seedCredential(api, { id: 'c1', orgId: me.org.id, ownerId: me.user.id, models: ['mock-a'] })
  await a.bots.setModels({ id: botId, chain: [{ credentialId: 'c1', modelId: 'mock-a' }] })
  await a.members.invite({ email: 'c@anphat.vn', role: 'member' })
  c = rpcClient(api, await api.signUp('c@anphat.vn', 'Bảo'))
  await api.deps.systemDb.insert(schema.spaceMember).values({ spaceId, userId: (await c.me.get()).user.id, orgId: me.org.id, role: 'member' })
  testThreadId = (await a.bots.draft.create({ botId })).testThreadId!
})
afterAll(async () => { await api?.close() })

test('người điều khiển bot gửi được vào thread thử: run trigger test, sàn Hỏi, phiên <bot>+<thread>', async () => {
  const r = await a.threads.send({ botId, text: 'Chào, thử nhé', clientNonce: 't1', testThreadId })
  const [run] = await api.deps.systemDb.select().from(schema.run).where(eq(schema.run.id, r.runId))
  expect(run).toMatchObject({ trigger: 'test', approvalFloor: 'ask', threadId: testThreadId })
  expect(runtimeCalls(api).some(([k, v]) => k === 'prompt' && v.runId === r.runId && v.botId === `${botId}+${testThreadId}`)).toBe(true)
  const h = await a.threads.history({ botId, testThreadId })
  expect(h.threadId).toBe(testThreadId)
  expect(h.messages.some((m) => m.role === 'user')).toBe(true)
  // Thread riêng của người gửi không bị lẫn tin thử.
  expect((await a.threads.history({ botId })).threadId).not.toBe(testThreadId)
})

test('thành viên không điều khiển được bot thì FORBIDDEN, và không có run nào', async () => {
  await expect(c.threads.send({ botId, text: 'Lén thử', clientNonce: 't2', testThreadId })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  const runs = await api.deps.systemDb.select().from(schema.run).where(eq(schema.run.threadId, testThreadId))
  expect(runs).toHaveLength(1)
})

test('thành viên không điều khiển được bot: history, subscribe, stop với thread thử của người khác đều bị chặn', async () => {
  await expect(c.threads.history({ botId, testThreadId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(c.threads.stop({ botId, testThreadId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect((async () => { for await (const _ of await c.threads.subscribe({ botId, afterSeq: 0, testThreadId })) break })()).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('thread thử của bot khác: send, history, stop đều NOT_FOUND', async () => {
  const me = await a.me.get()
  const spaceId = (await a.bots.list({})).find((x) => x.id === botId)!.spaceId
  const other = (await a.bots.create({ spaceId, name: 'Bot Khác', mascot: 'mai' })).id
  await a.bots.setModels({ id: other, chain: [{ credentialId: 'c1', modelId: 'mock-a' }] })
  await expect(a.threads.send({ botId: other, text: 'x', clientNonce: 'k1', testThreadId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(a.threads.history({ botId: other, testThreadId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(a.threads.stop({ botId: other, testThreadId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  void me
})

test('thread thử của bộ thử hoặc thread cũ không phải luồng nháp hiện tại: send và stop NOT_FOUND', async () => {
  const sys = api.deps.systemDb
  const draft = (await a.bots.draft.get({ botId }))!
  const me = await a.me.get()
  const create = (purpose: 'draft' | 'run') => createTestThread(sys, api.deps.env.masterKey, { botId, userId: me.user.id, purpose, spec: draft.spec, skillOverrides: {}, autoDeny: false })
  const suite = await create('run'); const stale = await create('draft')
  for (const t of [suite, stale]) {
    await expect(a.threads.send({ botId, text: 'x', clientNonce: `s-${t}`, testThreadId: t })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(a.threads.stop({ botId, testThreadId: t })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  }
})

test('Dừng lượt thử đang chạy rồi nhắn ngay: báo bận để gửi lại, không nhận tin rồi làm mất', async () => {
  const sys = api.deps.systemDb
  const r = await a.threads.send({ botId, text: 'thử tiếp', clientNonce: 'stop-1', testThreadId })
  await sys.update(schema.run).set({ status: 'running' }).where(eq(schema.run.id, r.runId))
  expect(await a.threads.stop({ botId, testThreadId })).toEqual({ stopped: true })
  await expect(a.threads.send({ botId, text: 'đổi ý', clientNonce: 'stop-2', testThreadId })).rejects.toMatchObject({ code: 'CONFLICT' })
  expect(JSON.stringify((await a.threads.history({ botId, testThreadId })).messages)).not.toContain('đổi ý')
})
