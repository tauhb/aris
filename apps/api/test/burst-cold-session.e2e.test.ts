// Gửi dồn nhiều tin lúc phiên còn lạnh: hai lời ensure chạy đua từng làm bridge ghi đè phiên, lượt lỗi "bot chưa ensure" và phiên hỏng tới khi runner tắt.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { eq, inArray } from 'drizzle-orm'
import { schema } from '@aris/db'
import { startMockGateway, type MockGateway } from '@aris/testkit'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, mock: MockGateway, owner: ReturnType<typeof rpcClient>, botId: string
const ENDED = ['completed', 'failed', 'cancelled']

beforeAll(async () => {
  mock = await startMockGateway()
  mock.script({ when: (r) => r.lastRole === 'user', reply: { text: 'Xong.' }, delayMs: 500 })
  api = await startTestApi({ runtime: 'real' })
  owner = rpcClient(api, await api.signUp('m@anphat.vn', 'Lan'))
  const cred = await owner.models.connect({ label: 'Mock', baseUrl: mock.url, apiKey: 'sk', models: ['mock-a'] })
  botId = (await owner.bots.list({}))[0]!.id
  await owner.bots.update({ id: botId, patch: { modelProvider: cred.id, modelId: 'mock-a' } })
})
afterAll(async () => { await api?.close(); await mock?.close() })

/** Gửi cùng lúc, chờ mọi lượt kết thúc; trả trạng thái lượt và các tin mà model chưa từng nhận. */
async function sendTogether(texts: string[]) {
  const sent = await Promise.all(texts.map((text) => owner.threads.send({ botId, text, clientNonce: crypto.randomUUID() })))
  const ids = [...new Set(sent.map((s) => s.runId))]
  const rows = () => api.deps.systemDb.select().from(schema.run).where(inArray(schema.run.id, ids))
  await expect.poll(async () => (await rows()).every((r) => ENDED.includes(r.status)), { timeout: 40_000, interval: 200 }).toBe(true)
  // Tin dồn có thể vào chung một lời gọi model nên tìm trong toàn bộ nội dung gửi đi, không chỉ tin cuối.
  const missing = () => { const all = mock.requests.map((r) => JSON.stringify(r.body)).join('\n'); return texts.filter((t) => !all.includes(t)) }
  await expect.poll(missing, { timeout: 5_000 }).toEqual([])
  return (await rows()).map((r) => ({ status: r.status, error: r.error }))
}

test('3 tin cùng lúc khi runner tắt: lượt xong, model nhận đủ, tin sau vẫn chạy', async () => {
  const [b] = await api.deps.systemDb.select({ spaceId: schema.bot.spaceId }).from(schema.bot).where(eq(schema.bot.id, botId))
  expect(api.rt!.supervisor.runnerOf(b!.spaceId)).toBeUndefined()
  for (const r of await sendTogether(['lanh-1.', 'lanh-2.', 'lanh-3.'])) expect(r).toEqual({ status: 'completed', error: null })
  for (const r of await sendTogether(['sau-1.'])) expect(r).toEqual({ status: 'completed', error: null })
}, 120_000)
