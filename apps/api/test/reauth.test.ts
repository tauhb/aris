import { afterAll, beforeAll, expect, test } from 'vitest'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi
beforeAll(async () => { api = await startTestApi(); api.deps.env.reauthMs = 300 })
afterAll(async () => { await api?.close() })

test('đăng xuất khi đang subscribe → stream kết thúc với UNAUTHORIZED', async () => {
  const cookie = await api.signUp('a@anphat.vn', 'Minh Anh')
  const a = rpcClient(api, cookie)
  const [aris] = await a.bots.list({})
  const it = await a.threads.subscribe({ botId: aris.id, afterSeq: 0 })
  await api.request('/api/auth/sign-out', { method: 'POST', headers: { cookie, origin: 'http://localhost:3100', 'content-type': 'application/json' }, body: '{}' })
  await expect((async () => { for await (const _ of it) { /* chờ */ } })()).rejects.toMatchObject({ code: 'UNAUTHORIZED' })
}, 30_000)
