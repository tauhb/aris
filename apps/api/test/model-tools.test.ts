import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { freshTools, schema } from '@aris/db'
import { startMockGateway, type MockGateway } from '@aris/testkit'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, mock: MockGateway, owner: ReturnType<typeof rpcClient>
beforeAll(async () => {
  mock = await startMockGateway(); api = await startTestApi()
  owner = rpcClient(api, await api.signUp('sep@anphat.vn', 'Sếp'))
})
afterAll(async () => { await api?.close(); await mock?.close() })

const toolsOf = async (id: string) => freshTools((await api.deps.systemDb.select().from(schema.modelCredential).where(eq(schema.modelCredential.id, id)))[0].toolsOk)
const st = (r: Record<string, boolean>) => Object.fromEntries(Object.entries(r).map(([m, ok]) => [m, { ok, at: Date.now() }]))

test('connect và check ghi model nào gọi được tool; web đọc ở models.list và overview', async () => {
  const cred = await owner.models.connect({ label: 'Công ty', baseUrl: mock.url, apiKey: 'sk-x', models: ['mock-a', 'no-tools-x', 'text-only'] })
  expect(await toolsOf(cred.id)).toEqual({ 'mock-a': true, 'no-tools-x': false, 'text-only': false })
  await api.deps.systemDb.update(schema.modelCredential).set({ toolsOk: {} }).where(eq(schema.modelCredential.id, cred.id))
  const r = await owner.models.check({ credentialId: cred.id })
  expect(r.tools).toEqual({ 'mock-a': true, 'no-tools-x': false, 'text-only': false })
  expect(await toolsOf(cred.id)).toEqual(r.tools)
  expect((await owner.models.list()).find((c) => c.id === cred.id)?.noTools).toEqual(['no-tools-x', 'text-only'])
  expect((await owner.models.overview()).credentials.find((c) => c.id === cred.id)?.models.map((m) => [m.id, m.tools])).toEqual([['mock-a', true], ['no-tools-x', false], ['text-only', false]])
})

test('model chỉ trò chuyện đặt được ở mọi vị trí trong chuỗi, không còn khoá model chính', async () => {
  const cred = await owner.models.connect({ label: 'Mọi chỗ', baseUrl: mock.url, apiKey: 'sk-m', models: ['mock-a', 'no-tools-x', 'text-only'] })
  const [sp] = await owner.spaces.list()
  const bot = await owner.bots.create({ spaceId: sp.id, name: 'Bot thử tool', mascot: 'lam' })
  for (const m of ['no-tools-x', 'text-only']) {
    await owner.bots.setModels({ id: bot.id, chain: [{ credentialId: cred.id, modelId: m }, { credentialId: cred.id, modelId: 'mock-a' }] })
    await owner.bots.update({ id: bot.id, patch: { modelProvider: cred.id, modelId: m } })
  }
})

test('Kiểm: lỗi 500 giữ kết quả cũ, khoá thừa bị bỏ, kết quả mới ghi đè kết quả cũ', async () => {
  const cred = await owner.models.connect({ label: 'Lỗi', baseUrl: mock.url, apiKey: 'sk-y', models: ['mock-a', 'boom'] })
  mock.script({ when: (r) => r.model === 'boom', reply: { status: 500 } })
  await api.deps.systemDb.update(schema.modelCredential).set({ toolsOk: { ...st({ boom: true, 'da-xoa': false }), 'mock-a': { ok: false, at: Date.now() - 86400_000 } } }).where(eq(schema.modelCredential.id, cred.id))
  const r = await owner.models.check({ credentialId: cred.id })
  expect(r.tools).toEqual({ boom: true, 'mock-a': true })
  expect(await toolsOf(cred.id)).toEqual(r.tools)
})
