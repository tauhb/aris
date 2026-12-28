import { afterAll, beforeAll, expect, test } from 'vitest'
import { eq } from 'drizzle-orm'
import { schema } from '@aris/db'
import { rpcClient, runtimeCalls, seedCredential, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, a: ReturnType<typeof rpcClient>, b: ReturnType<typeof rpcClient>, botId: string
beforeAll(async () => {
  api = await startTestApi()
  a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  b = rpcClient(api, await api.signUp('b@khac.vn', 'Người Khác'))
  const [bot] = await a.bots.list({})
  botId = bot.id
  const me = await a.me.get()
  await seedCredential(api, { id: 'c', orgId: me.org.id, ownerId: me.user.id, models: ['m'] })
  await api.deps.systemDb.update(schema.bot).set({ modelProvider: 'c', modelId: 'm' }).where(eq(schema.bot.id, botId))
})
afterAll(async () => { await api?.close() })

const calls = () => runtimeCalls(api).filter(([k]) => k === 'prewarm')

test('người nhắn được bot: runtime nhận prewarm cho phiên chat riêng, không tạo lượt', async () => {
  expect(await a.threads.prewarm({ botId })).toEqual({ ok: true })
  expect(calls()).toHaveLength(1)
  expect(await api.deps.systemDb.select().from(schema.run)).toHaveLength(0)
})

test('người không nhắn được bot nhận đúng lỗi như gửi tin', async () => {
  await expect(b.threads.prewarm({ botId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(b.threads.send({ botId, text: 'x', clientNonce: 'n' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect(calls()).toHaveLength(1)
})

test('runtime lỗi thì API vẫn trả ok', async () => {
  const old = api.deps.runtime.prewarm
  api.deps.runtime.prewarm = async () => { throw new Error('runtime tắt') }
  try { expect(await a.threads.prewarm({ botId })).toEqual({ ok: true }) } finally { api.deps.runtime.prewarm = old }
})
