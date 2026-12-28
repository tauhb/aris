// apps/api/test/budget.test.ts
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { eq } from 'drizzle-orm'
import { notify, recordSpend, schema } from '@aris/db'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, a: ReturnType<typeof rpcClient>, orgId: string
beforeAll(async () => {
  api = await startTestApi({ env: { ARIS_DEFAULT_ORG_BUDGET_USD: '100' } })
  a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  orgId = (await a.me.get()).org.id
})
afterAll(async () => { await api?.close() })

describe('ngân sách', () => {
  it('nhà vận hành đặt ARIS_DEFAULT_ORG_BUDGET_USD thì công ty mới có trần đó (mặc định không đặt)', async () => {
    const o = await a.admin.budget.overview({})
    expect(o.org.limitUsd).toBe(100)
    expect(o.nudge).toBe(false)
  })
  it('đổi sang VND: trần nhập bằng đồng, lưu USD', async () => {
    await a.admin.budget.setMoney({ currency: 'VND', vndPerUsd: 25_500 })
    await a.admin.budget.set({ scope: 'org', amount: 30_000_000 })
    const [b] = await api.deps.systemDb.select().from(schema.budget).where(eq(schema.budget.orgId, orgId))
    expect(Number(b!.monthlyUsd)).toBeCloseTo(1176.470588, 5)
    expect((await a.admin.budget.overview({})).money).toEqual({ currency: 'VND', vndPerUsd: 25_500 })
    await expect(a.admin.budget.setMoney({ currency: 'VND' })).rejects.toThrow(/tỉ giá/)
  })
  it('trần hay tỉ giá quá nhỏ (làm tròn về 0) bị từ chối, không lưu trần 0 hay tỉ giá 0', async () => {
    // Công ty đang dùng VND, tỉ giá 25.500: 0,01 đồng ≈ 0,0000004 USD, lưu 6 số lẻ thành 0.
    await expect(a.admin.budget.set({ scope: 'org', amount: 0.01 })).rejects.toThrow(/quá nhỏ/)
    const [me] = await api.deps.systemDb.select().from(schema.bot).where(eq(schema.bot.orgId, orgId)).limit(1)
    await expect(a.bots.setBudget({ id: me!.id, amount: 0.01 })).rejects.toThrow(/quá nhỏ/)
    await expect(a.admin.budget.setMoney({ currency: 'VND', vndPerUsd: 0.001 })).rejects.toThrow(/Tỉ giá/)
    const o = await a.admin.budget.overview({})
    expect(o.money).toEqual({ currency: 'VND', vndPerUsd: 25_500 })
    expect(o.org.limitUsd).toBeCloseTo(1176.470588, 5)
  })
  it('mức chung, người không giới hạn, xoá trần', async () => {
    await a.admin.budget.set({ scope: 'user_default', amount: 500_000 })
    const me = (await a.me.get()).user.id
    await a.admin.budget.set({ scope: 'user', scopeId: me, amount: null, unlimited: true })
    expect((await a.admin.budget.overview({})).people.find((p) => p.userId === me)?.kind).toBe('unlimited')
    await a.admin.budget.set({ scope: 'org', amount: null })
    expect((await a.admin.budget.overview({})).org.limitUsd).toBeNull()
  })
  it('bảng giá: sửa, liệt kê nguồn, về giá có sẵn; thêm giá công ty thì tắt lời nhắc "chưa có giá"', async () => {
    const me = (await a.me.get()).user.id
    const [bot] = await api.deps.systemDb.select().from(schema.bot).where(eq(schema.bot.ownerId, me))
    await recordSpend(api.deps.systemDb, { orgId, spaceId: bot!.spaceId, botId: bot!.id, kind: 'turn', model: 'c/qwen3-32b-local', inputTokens: 10, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, userId: me })
    await notify(api.deps.systemDb, { orgId, userIds: [me], type: 'budget.unpriced', title: 'x', body: 'y', dedupeKey: 'budget:unpriced:model-khac:2026-11', data: { model: 'model-khac' } })
    const reminders = () => api.deps.systemDb.select().from(schema.notification).where(eq(schema.notification.type, 'budget.unpriced'))
    const open = (r: Awaited<ReturnType<typeof reminders>>) => r.filter((x) => !x.resolvedAt).map((x) => (x.data as { model: string }).model).sort()
    expect(open(await reminders())).toEqual(['model-khac', 'qwen3-32b-local'])
    await a.admin.prices.set({ model: 'qwen3-32b-local', input: 0, output: 0 })
    expect(open(await reminders())).toEqual(['model-khac'])
    let l = await a.admin.prices.list({})
    expect(l.rows.find((r) => r.model === 'qwen3-32b-local')).toMatchObject({ source: 'company', input: 0 })
    await a.admin.prices.reset({ model: 'qwen3-32b-local' })
    l = await a.admin.prices.list({})
    // Model đã có lượt dùng: về lại dòng "chưa có giá" (không còn cờ chặn).
    expect(l.rows.find((r) => r.model === 'qwen3-32b-local')).toEqual({ model: 'qwen3-32b-local', credentialId: null, credentialLabel: null, input: null, output: null, cacheRead: null, cacheWrite: null, source: 'none', calls90d: 1 })
  })
  it('bảng giá giọng: mọi loại giọng đều có dòng (OpenAI có giá sẵn), admin sửa/thêm giá cho FPT và openai_compat, về giá có sẵn', async () => {
    let l = await a.admin.prices.list({})
    expect(l.voice.map((v) => v.kind).sort()).toEqual(['elevenlabs', 'fpt', 'openai', 'openai_compat'])
    expect(l.voice.find((v) => v.kind === 'openai')).toMatchObject({ source: 'builtin', perThousandChars: 0.015, perMinute: 0.006 })
    expect(l.voice.find((v) => v.kind === 'fpt')).toMatchObject({ source: 'none', perThousandChars: null, perMinute: null })
    await a.admin.prices.set({ model: 'fpt', perThousandChars: 0.02, perMinute: 0.01 })
    await a.admin.prices.set({ model: 'openai_compat', perThousandChars: 0, perMinute: 0 })
    l = await a.admin.prices.list({})
    expect(l.voice.find((v) => v.kind === 'fpt')).toMatchObject({ source: 'company', perThousandChars: 0.02, perMinute: 0.01 })
    expect(l.voice.find((v) => v.kind === 'openai_compat')).toMatchObject({ source: 'company', perThousandChars: 0 })
    // Dòng giọng không lẫn vào bảng giá model.
    expect(l.rows.find((r) => r.model === 'fpt')).toBeUndefined()
    await a.admin.prices.reset({ model: 'fpt' })
    expect((await a.admin.prices.list({})).voice.find((v) => v.kind === 'fpt')).toMatchObject({ source: 'none' })
  })
  it('giá riêng cho một khoá không che dòng "Mọi khoá" của cùng model', async () => {
    const [s] = await api.deps.systemDb.select().from(schema.space).where(eq(schema.space.orgId, orgId)).limit(1)
    const me = (await a.me.get()).user.id
    await api.deps.systemDb.insert(schema.modelCredential).values({ id: 'khoa-a', orgId, ownerId: me, label: 'Khoá A', baseUrl: 'https://api.openai.com/v1', apiKey: 'x', models: ['gpt-5.4'] })
    await api.deps.systemDb.insert(schema.usageRecord).values({ orgId, spaceId: s!.id, botId: 'b-x', userId: me, kind: 'turn', model: 'khoa-a/gpt-5.4', inputTokens: 10, outputTokens: 0 })
    await a.admin.prices.set({ model: 'gpt-5.4', credentialId: 'khoa-a', input: 1, output: 2 })
    const l = await a.admin.prices.list({})
    const rows = l.rows.filter((r) => r.model === 'gpt-5.4')
    expect(rows.map((r) => [r.credentialId, r.source])).toEqual(expect.arrayContaining([['khoa-a', 'company'], [null, 'builtin']])); expect(rows).toHaveLength(2)
    await a.admin.prices.reset({ model: 'gpt-5.4', credentialId: 'khoa-a' })
  })
  it('usage.report có tiền; usage.month có trần áp lên mình', async () => {
    const me = await a.me.get()
    const [s] = await api.deps.systemDb.select().from(schema.space).where(eq(schema.space.orgId, orgId)).limit(1)
    await api.deps.systemDb.insert(schema.usageRecord).values({ orgId, spaceId: s!.id, botId: 'b-x', userId: me.user.id, kind: 'turn', model: 'c/m', inputTokens: 10, outputTokens: 0, costUsd: '1.5' })
    const today = new Date().toISOString().slice(0, 10)
    const r = await a.usage.report({ grain: 'month', from: `${today.slice(0, 7)}-01`, to: `${today.slice(0, 7)}-01` })
    expect(r.rows.reduce((n, x) => n + x.costUsd, 0)).toBeCloseTo(1.5, 6)
    await a.admin.budget.set({ scope: 'user', scopeId: me.user.id, amount: 400_000 })
    const m = await a.usage.month({})
    expect(m.limits.some((l) => l.scope === 'user')).toBe(true)
    expect(m.limits.find((l) => l.scope === 'user')).toMatchObject({ kind: 'own', spentUsd: 0 })
  })
  it('thành viên không gọi được admin.budget, không đặt được trần bot của người khác; chủ bot thì được', async () => {
    await a.members.invite({ email: 'm@anphat.vn', role: 'member' })
    const m = rpcClient(api, await api.signUp('m@anphat.vn', 'Lan'))
    await expect(m.admin.budget.overview({})).rejects.toThrow()
    await expect(m.admin.prices.list({})).rejects.toThrow()
    const [aBot] = await api.deps.systemDb.select().from(schema.bot).where(eq(schema.bot.ownerId, (await a.me.get()).user.id))
    const [mBot] = await api.deps.systemDb.select().from(schema.bot).where(eq(schema.bot.ownerId, (await m.me.get()).user.id))
    await expect(m.bots.setBudget({ id: aBot!.id, amount: 100_000 })).rejects.toThrow()
    await m.bots.setBudget({ id: mBot!.id, amount: 100_000 })
    const [row] = await api.deps.systemDb.select().from(schema.budget).where(eq(schema.budget.scopeId, mBot!.id))
    expect(Number(row!.monthlyUsd)).toBeCloseTo(100_000 / 25_500, 5)
    await a.bots.setBudget({ id: mBot!.id, amount: null })
    expect(await api.deps.systemDb.select().from(schema.budget).where(eq(schema.budget.scopeId, mBot!.id))).toHaveLength(0)
  })
  it('threads.runCosts chỉ trả lượt có chi phí của thread mình', async () => {
    const me = await a.me.get()
    const [bot] = await api.deps.systemDb.select().from(schema.bot).where(eq(schema.bot.ownerId, me.user.id))
    const [th] = await api.deps.systemDb.select().from(schema.thread).where(eq(schema.thread.botId, bot!.id))
    const cost = { usd: 0.5, tokens: 10, estimated: false, unpriced: false, share: null, show: true }
    const [r] = await api.deps.systemDb.insert(schema.run).values({ orgId, spaceId: th!.spaceId, botId: bot!.id, threadId: th!.id, status: 'done', cost } as never).returning()
    const out = await a.threads.runCosts({ threadId: th!.id, runIds: [r!.id, 'x'] })
    expect(out.costs).toEqual([{ runId: r!.id, cost }])
    const o = rpcClient(api, await api.signUp('o@khac.vn', 'Ông'))
    expect((await o.threads.runCosts({ threadId: th!.id, runIds: [r!.id] })).costs).toEqual([])
  })
  it('threads.runCosts: thread riêng của người khác trong cùng space thì không thấy; chủ bot và chính người đó thấy', async () => {
    for (const e of ['p1@anphat.vn', 'p2@anphat.vn']) await a.members.invite({ email: e, role: 'member' })
    const p1 = rpcClient(api, await api.signUp('p1@anphat.vn', 'Phúc'))
    const p2 = rpcClient(api, await api.signUp('p2@anphat.vn', 'Phương'))
    const p1Id = (await p1.me.get()).user.id, p2Id = (await p2.me.get()).user.id
    const sp = (await a.spaces.create({ name: 'Chung chi phí', userIds: [p1Id, p2Id] })).id
    const bot = (await a.bots.create({ spaceId: sp, name: 'Chung', mascot: 'aris' })).id
    const [th] = await api.deps.systemDb.insert(schema.thread).values({ orgId, spaceId: sp, botId: bot, userId: p1Id }).returning()
    const cost = { usd: 0.2, tokens: 5, estimated: false, unpriced: false, share: null, show: true }
    const [r] = await api.deps.systemDb.insert(schema.run).values({ orgId, spaceId: sp, botId: bot, threadId: th!.id, userId: p1Id, status: 'done', cost } as never).returning()
    expect((await p2.threads.runCosts({ threadId: th!.id, runIds: [r!.id] })).costs).toEqual([])
    expect((await p1.threads.runCosts({ threadId: th!.id, runIds: [r!.id] })).costs).toEqual([{ runId: r!.id, cost }])
    expect((await a.threads.runCosts({ threadId: th!.id, runIds: [r!.id] })).costs).toEqual([{ runId: r!.id, cost }])
  })
})
