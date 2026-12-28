import { afterAll, beforeAll, expect, test } from 'vitest'
import { appendMessage, createApiThread } from '@aris/db'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, a: ReturnType<typeof rpcClient>, b: ReturnType<typeof rpcClient>, botId: string, th: string

beforeAll(async () => {
  api = await startTestApi()
  a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  await a.members.invite({ email: 'b@anphat.vn', role: 'member' })
  b = rpcClient(api, await api.signUp('b@anphat.vn', 'Bảo'))
  const me = await a.me.get()
  const spaceId = (await a.spaces.create({ name: 'Kế toán' })).id
  await a.spaces.addMembers({ spaceId, userIds: [(await b.me.get()).user.id], role: 'admin' })
  botId = (await a.bots.create({ spaceId, name: 'Tín' })).id
  th = (await createApiThread(api.deps.systemDb, { orgId: me.org.id, spaceId, botId, userId: me.user.id })).id
  await api.deps.systemDb.transaction((tx) => appendMessage(tx, api.deps.env.masterKey, { threadId: th, role: 'user', blocks: [{ type: 'text', text: 'Báo giá cho đơn #4821, 120 áo thun in logo' }] }))
})
afterAll(async () => { await api?.close() })

test('apiList chỉ trả thread api của chính mình; history đọc được bằng apiThreadId; admin space khác người thì NOT_FOUND', async () => {
  const l = await a.threads.apiList({ botId })
  expect(l).toHaveLength(1); expect(l[0]!.title).toContain('Báo giá cho đơn #4821')
  expect(await b.threads.apiList({ botId })).toEqual([])
  const h = await a.threads.history({ botId, apiThreadId: th })
  expect(h.threadId).toBe(th); expect(h.readOnly).toBe(false)
  await expect(b.threads.history({ botId, apiThreadId: th })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect((await a.threads.history({ botId })).threadId).not.toBe(th)
})
