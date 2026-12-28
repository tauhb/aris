import { randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { schema, seal } from '@aris/db'
import { rpcClient, seedRunner, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, provider: Server, orgId: string, spaceId: string, botId: string, userId: string, threadId: string, token: string
let providerCalls = 0
const call = (headers: Record<string, string> = {}) => api.request('/llm/v1/chat/completions', {
  method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...headers },
  body: JSON.stringify({ model: 'credT/deepseek-flash', messages: [{ role: 'user', content: 'chào' }] }),
})
const newRun = async (max: number | null, over: Partial<typeof schema.run.$inferInsert> = {}) => {
  const id = randomUUID()
  await api.deps.systemDb.insert(schema.run).values({ id, orgId, spaceId, botId, threadId, status: 'running', userId, maxModelCalls: max, ...over })
  return id
}
const callsOf = async (id: string) => (await api.deps.systemDb.select({ n: schema.run.modelCalls }).from(schema.run).where(eq(schema.run.id, id)))[0]!.n

beforeAll(async () => {
  provider = createServer((req, res) => {
    providerCalls++
    req.resume()
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'xin chào' } }] }))
  })
  await new Promise<void>((ok) => provider.listen(0, '127.0.0.1', ok))
  const baseUrl = `http://127.0.0.1:${(provider.address() as AddressInfo).port}/v1`
  api = await startTestApi()
  const a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  const me = await a.me.get()
  orgId = me.org.id; userId = me.user.id
  const bot = (await a.bots.list({}))[0]
  botId = bot.id; spaceId = bot.spaceId
  const db = api.deps.systemDb
  await db.insert(schema.modelCredential).values({
    id: 'credT', orgId, ownerId: userId, label: 'credT', baseUrl, apiKey: seal(api.deps.env.masterKey, 'sk-test', 'model_credential:credT'), models: ['deepseek-flash'],
  })
  token = await seedRunner(api, { orgId, spaceId })
  threadId = (await db.select({ id: schema.thread.id }).from(schema.thread).where(eq(schema.thread.botId, botId)))[0]!.id
}, 60_000)
afterAll(async () => { await api?.close(); await new Promise((ok) => provider?.close(ok)) })

describe('gateway giới hạn lượt model (NC21b)', () => {
  it('trần 2: hai lời gọi đầu qua, lời gọi thứ ba bị chặn 400 TURN_LIMIT và không tới nhà cung cấp', async () => {
    const id = await newRun(2)
    expect((await call({ 'x-aris-run-id': id })).status).toBe(200)
    expect((await call({ 'x-aris-run-id': id })).status).toBe(200)
    const before = providerCalls
    const r = await call({ 'x-aris-run-id': id })
    expect(r.status).toBe(400)
    const j = await r.json() as { error: { code: string; message: string } }
    expect(j.error.code).toBe('TURN_LIMIT')
    expect(j.error.message).toContain('ARIS_TURN_LIMIT')
    expect(providerCalls).toBe(before)
    expect(await callsOf(id)).toBe(2)
  })
  it('lượt không có trần: gọi 5 lần đều qua và không đếm', async () => {
    const id = await newRun(null)
    for (let i = 0; i < 5; i++) expect((await call({ 'x-aris-run-id': id })).status).toBe(200)
    expect(await callsOf(id)).toBe(0)
  })
  it('không có x-aris-run-id: không đếm, không chặn', async () => {
    for (let i = 0; i < 3; i++) expect((await call()).status).toBe(200)
  })
  it('lượt của space khác với runner: bỏ qua, không đếm, không chặn', async () => {
    const otherSpace = randomUUID()
    await api.deps.systemDb.insert(schema.space).values({ id: otherSpace, orgId, name: 'Space khác', ownerId: userId })
    const id = await newRun(1, { spaceId: otherSpace })
    expect((await call({ 'x-aris-run-id': id })).status).toBe(200)
    expect((await call({ 'x-aris-run-id': id })).status).toBe(200)
    expect(await callsOf(id)).toBe(0)
  })
})
