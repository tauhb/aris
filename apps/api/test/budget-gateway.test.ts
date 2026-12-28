import { randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { and, eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { schema, seal, setBudget } from '@aris/db'
import { rpcClient, seedRunner, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, provider: Server, orgId: string, spaceId: string, botId: string, userId: string, runId: string, otherRunId: string, token: string
let providerCalls = 0
let providerStatus = 200
const call = (headers: Record<string, string> = {}, model = 'credX/deepseek-flash') => api.request('/llm/v1/chat/completions', {
  method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...headers },
  body: JSON.stringify({ model, messages: [{ role: 'user', content: 'chào' }] }),
})
const month = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Ho_Chi_Minh', year: 'numeric', month: '2-digit' }).format(new Date()).slice(0, 7)

beforeAll(async () => {
  provider = createServer((req, res) => {
    providerCalls++
    req.resume()
    res.writeHead(providerStatus, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'xin chào' } }] }))
  })
  await new Promise<void>((ok) => provider.listen(0, '127.0.0.1', ok))
  const baseUrl = `http://127.0.0.1:${(provider.address() as AddressInfo).port}/v1`

  api = await startTestApi()
  const a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  const b = rpcClient(api, await api.signUp('b@khac.vn', 'Người Khác'))
  const me = await a.me.get()
  orgId = me.org.id; userId = me.user.id
  const bot = (await a.bots.list({}))[0]
  botId = bot.id; spaceId = bot.spaceId
  const db = api.deps.systemDb
  await db.insert(schema.modelCredential).values({
    id: 'credX', orgId, ownerId: userId, label: 'credX', baseUrl, apiKey: seal(api.deps.env.masterKey, 'sk-test', 'model_credential:credX'), models: ['deepseek-flash', 'la-hoac'],
  })
  token = await seedRunner(api, { orgId, spaceId })
  const [th] = await db.select({ id: schema.thread.id }).from(schema.thread).where(eq(schema.thread.botId, botId))
  runId = randomUUID()
  await db.insert(schema.run).values({ id: runId, orgId, spaceId, botId, threadId: th!.id, status: 'running', userId })

  // Lượt của công ty khác: header trỏ tới lượt không thuộc công ty/space của runner phải bị bỏ qua.
  const meB = await b.me.get()
  const botB = (await b.bots.list({}))[0]
  const [thB] = await db.select({ id: schema.thread.id }).from(schema.thread).where(eq(schema.thread.botId, botB.id))
  otherRunId = randomUUID()
  await db.insert(schema.run).values({ id: otherRunId, orgId: meB.org.id, spaceId: botB.spaceId, botId: botB.id, threadId: thB!.id, status: 'running', userId: meB.user.id })
}, 60_000)
afterAll(async () => { await api?.close(); await new Promise((ok) => provider?.close(ok)) })

describe('gateway kiểm trần', () => {
  it('chưa có trần: chuyển đi bình thường', async () => {
    // Đổi theo anh 25/11/2026: không đặt ARIS_DEFAULT_ORG_BUDGET_USD thì công ty mới không có trần nào.
    expect(await api.deps.systemDb.select().from(schema.budget).where(eq(schema.budget.orgId, orgId))).toHaveLength(0)
    const r = await call({ 'x-aris-run-id': runId })
    expect(r.status).toBe(200)
    expect(await r.text()).toContain('xin chào')
  })
  it('chạm trần bot: 402 có dấu ARIS_BUDGET_EXCEEDED và số liệu, không gọi nhà cung cấp', async () => {
    await setBudget(api.deps.systemDb, { orgId, scope: 'bot', scopeId: botId, monthlyUsd: 1, by: userId })
    await api.deps.systemDb.insert(schema.spendMonth).values({ orgId, month: month(), scope: 'bot', scopeId: botId, usd: '1.5' })
    const before = providerCalls
    const r = await call({ 'x-aris-run-id': runId })
    expect(r.status).toBe(402)
    const j = await r.json() as { error: { code: string; message: string; scope: string; limitUsd: number } }
    expect(j.error).toMatchObject({ code: 'BUDGET_EXCEEDED', scope: 'bot', limitUsd: 1 })
    expect(j.error.message).toContain('ARIS_BUDGET_EXCEEDED')
    expect(providerCalls).toBe(before)
  })
  it('header lượt không thuộc runner hoặc không có: bỏ qua, chỉ kiểm công ty', async () => {
    expect((await call({ 'x-aris-run-id': 'run-khong-ton-tai' })).status).toBe(200)
    expect((await call({ 'x-aris-run-id': otherRunId })).status).toBe(200)
    expect((await call({})).status).toBe(200)
  })
  it('model chưa có giá không bị chặn vì thiếu giá (đổi theo anh 25/11/2026): dưới trần thì đi, chạm trần thì chặn như mọi model', async () => {
    let r = await call({ 'x-aris-run-id': runId }, 'credX/la-hoac')
    expect(r.status).toBe(402)
    expect(await r.json()).toMatchObject({ error: { code: 'BUDGET_EXCEEDED', scope: 'bot' } })
    const bot = and(eq(schema.spendMonth.orgId, orgId), eq(schema.spendMonth.scope, 'bot'), eq(schema.spendMonth.scopeId, botId))
    await api.deps.systemDb.update(schema.spendMonth).set({ usd: '0.5' }).where(bot)
    try {
      r = await call({ 'x-aris-run-id': runId }, 'credX/la-hoac')
      expect(r.status).toBe(200)
      expect(await r.text()).toContain('xin chào')
    } finally { await api.deps.systemDb.update(schema.spendMonth).set({ usd: '1.5' }).where(bot) }
  })
  it('gói (plan) không bị chặn trần dù công ty đã vượt', async () => {
    await api.deps.systemDb.insert(schema.modelCredential).values({
      id: 'credPlan', orgId, ownerId: userId, label: 'credPlan', baseUrl: 'http://127.0.0.1:9/v1', authKind: 'supergrok', apiKey: seal(api.deps.env.masterKey, 'tok', 'model_credential:credPlan'), models: ['grok-x'],
    })
    const r = await call({ 'x-aris-run-id': runId }, 'credPlan/grok-x')
    expect(r.status).not.toBe(402)
    expect(r.status).not.toBe(503)
  })
  it('không kiểm được trần: 503 chặn lại, không lộ lỗi DB, không gọi nhà cung cấp', async () => {
    const before = providerCalls
    const quiet = vi.spyOn(console, 'error').mockImplementation(() => {})
    await api.deps.systemDb.execute(sql`alter table budget rename to budget_tam`)
    try {
      const r = await call({ 'x-aris-run-id': runId })
      expect(r.status).toBe(503)
      const j = await r.json() as { error: { code: string; message: string } }
      expect(j.error).toEqual({ code: 'BUDGET_CHECK_FAILED', message: 'Không kiểm được trần chi tiêu, thử lại sau.' })
      expect(quiet).toHaveBeenCalledWith('[budget] kiểm trần lỗi:', expect.stringContaining('budget'))
    } finally {
      await api.deps.systemDb.execute(sql`alter table budget_tam rename to budget`)
      quiet.mockRestore()
    }
    expect(providerCalls).toBe(before)
  })
})

describe('gateway giữ chỗ', () => {
  const holds = () => api.deps.systemDb.select().from(schema.budgetHold)
  const big = (headers: Record<string, string>) => api.request('/llm/v1/chat/completions', {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ model: 'credX/deepseek-flash', max_tokens: 126_000, messages: [{ role: 'user', content: 'chào' }] }),
  })
  const reset = async (limitUsd: number) => {
    const db = api.deps.systemDb
    providerStatus = 200
    await db.delete(schema.budgetHold); await db.delete(schema.spendMonth); await db.delete(schema.budget)
    await db.delete(schema.modelPrice).where(eq(schema.modelPrice.orgId, orgId))
    // 1000 USD mỗi triệu token ra: 8.192 token = 8,192 USD.
    await db.insert(schema.modelPrice).values({ orgId, model: 'deepseek-flash', input: '0', output: '1000' })
    await setBudget(db, { orgId, scope: 'bot', scopeId: botId, monthlyUsd: limitUsd, by: userId })
  }

  it('giữ theo mức dsh khai, mã lời gọi của bridge; không khai thì 8.192', async () => {
    await reset(100)
    const callId = randomUUID()
    expect((await big({ 'x-aris-run-id': runId, 'x-aris-call-id': callId, 'x-aris-max-output': 'none' })).status).toBe(200)
    expect((await holds()).map((h) => [h.callId, h.scope, h.runId, h.usd])).toEqual([[callId, 'bot', runId, '8.192000']])
  })

  it('hai lời gọi song song đủ tiền cho một: một 200, một 402 không gọi hãng; ghi số cần lên lượt', async () => {
    await reset(10)
    const before = providerCalls
    const headers = () => ({ 'x-aris-run-id': runId, 'x-aris-call-id': randomUUID(), 'x-aris-max-output': 'none' })
    const got = await Promise.all([big(headers()), big(headers())])
    expect(got.map((r) => r.status).sort()).toEqual([200, 402])
    expect(await got.find((r) => r.status === 402)!.json()).toMatchObject({ error: { code: 'BUDGET_EXCEEDED', heldUsd: 8.192, needUsd: 8.192 } })
    expect(providerCalls).toBe(before + 1)
    const [run] = await api.deps.systemDb.select().from(schema.run).where(eq(schema.run.id, runId))
    expect(run!.budgetNeedUsd).toBe('8.192000')
  })

  it.each([500, 401])('hãng trả %s thì trả chỗ ngay', async (status) => {
    await reset(100)
    providerStatus = status
    await big({ 'x-aris-run-id': runId, 'x-aris-call-id': randomUUID(), 'x-aris-max-output': 'none' })
    expect(await holds()).toEqual([])
  })

  it('lượt của công ty khác không nhận số cần; chỗ giữ không gắn lượt đó', async () => {
    await reset(100)
    await setBudget(api.deps.systemDb, { orgId, scope: 'org', monthlyUsd: 1, by: userId })
    expect((await big({ 'x-aris-run-id': otherRunId, 'x-aris-call-id': randomUUID(), 'x-aris-max-output': 'none' })).status).toBe(402)
    const [run] = await api.deps.systemDb.select().from(schema.run).where(eq(schema.run.id, otherRunId))
    expect(run!.budgetNeedUsd).toBeNull()
  })
})
