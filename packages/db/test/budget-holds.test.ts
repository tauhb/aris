import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { checkBudget, createDb, pruneHolds, recordSpend, releaseHold, reserveBudget, runMigrations, schema, setBudget, withTenant, HOLD_TTL_MS, type Db } from '../src/index.ts'

let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const now = new Date('2026-11-25T03:00:00Z')
const why = (e: unknown) => String((e as { cause?: { message?: string } })?.cause?.message ?? e)
beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl), a = createDb(t.appUrl); sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await sys.insert(schema.organization).values([{ id: 'o1', name: 'O1', slug: 'o1' }, { id: 'o2', name: 'O2', slug: 'o2' }])
  await sys.insert(schema.department).values({ id: 'd1', orgId: 'o1', name: 'Kinh doanh' })
  await sys.insert(schema.memberDepartment).values({ orgId: 'o1', userId: 'u1', departmentId: 'd1' })
  // 1 USD mỗi triệu token ra, 0,5 token vào, ghi cache 2.
  await sys.insert(schema.modelPrice).values({ orgId: 'o1', model: 'm', input: '0.5', output: '1', cacheWrite: '2' })
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })
beforeEach(async () => { for (const x of [schema.budgetHold, schema.budget, schema.spendMonth, schema.usageRecord, schema.notification]) await sys.delete(x) })

const limit = (scope: 'org' | 'department' | 'user' | 'bot', usd: number, scopeId?: string) => setBudget(sys, { orgId: 'o1', scope, scopeId, monthlyUsd: usd, by: 'u1' })
const spent = (scope: 'org' | 'bot', scopeId: string, usd: number) => sys.insert(schema.spendMonth).values({ orgId: 'o1', month: '2026-11', scope, scopeId, usd: String(usd) })
let n = 0
/** `usd` token ra triệu → đúng `usd` đô. */
const reserve = (usd: number, o: { callId?: string; model?: string; at?: Date; billing?: 'plan' } = {}) => reserveBudget(sys, {
  callId: o.callId ?? `c${++n}`, orgId: 'o1', botId: 'b1', userId: 'u1', runId: 'r1', model: o.model ?? 'm', billing: o.billing, estimate: { inputTokens: 0, outputTokens: Math.round(usd * 1e6) }, now: o.at ?? now,
})
const holds = () => sys.select().from(schema.budgetHold)
const usage = (callId: string, outputTokens: number, o: { model?: string; at?: Date } = {}) => recordSpend(sys, { orgId: 'o1', spaceId: 's1', botId: 'b1', runId: null, userId: 'u1', kind: 'chat', model: o.model ?? 'm', inputTokens: 0, outputTokens, cacheReadTokens: 0, cacheWriteTokens: 0, at: o.at ?? now, callId })

describe('giữ chỗ ngân sách', () => {
  it('bằng trần vẫn đi, quá trần thì chặn kèm số đang giữ và số cần; phạm vi không trần không ghi dòng', async () => {
    await limit('org', 1); await spent('org', 'o1', 0.4)
    expect(await reserve(0.61)).toMatchObject({ ok: false, scope: 'org', spentUsd: 0.4, heldUsd: 0, needUsd: 0.61, limitUsd: 1 })
    expect(await holds()).toEqual([])
    expect(await reserve(0.6, { callId: 'a' })).toEqual({ ok: true, held: true })
    expect((await holds()).map((h) => [h.callId, h.scope, h.usd])).toEqual([['a', 'org', '0.600000']])
    expect(await reserve(0.01)).toMatchObject({ ok: false, heldUsd: 0.6 })
    // Lời kiểm thường cũng tính phần đang giữ.
    expect(await checkBudget(sys, { orgId: 'o1', botId: 'b1', userId: 'u1', model: 'm', now })).toMatchObject({ ok: false, scope: 'org' })
  })

  it('token vào tính theo giá cao hơn giữa input và ghi cache', async () => {
    await limit('org', 1)
    await reserveBudget(sys, { callId: 'w', orgId: 'o1', botId: 'b1', userId: 'u1', runId: null, model: 'm', estimate: { inputTokens: 100_000, outputTokens: 0 }, now })
    expect((await holds())[0]!.usd).toBe('0.200000')
  })

  it('20 lời gọi cùng lúc, tiền đủ một: đúng một lời đi (lặp 20 vòng)', async () => {
    await limit('org', 1)
    for (let round = 0; round < 20; round++) {
      await sys.delete(schema.budgetHold)
      const got = await Promise.all(Array.from({ length: 20 }, () => reserve(0.8)))
      expect(got.filter((r) => r.ok)).toHaveLength(1)
      expect(await holds()).toHaveLength(1)
    }
  }, 60_000)

  it.each([['bot', 'b1'], ['user', 'u1'], ['department', 'd1'], ['org', undefined]] as const)('trần %s hết trước thì trả đúng phạm vi, không để dòng giữ dở', async (scope, id) => {
    for (const [s, i] of [['bot', 'b1'], ['user', 'u1'], ['department', 'd1'], ['org', undefined]] as const) await limit(s, s === scope ? 0.5 : 10, i)
    expect(await reserve(1)).toMatchObject({ ok: false, scope, ...(id ? { scopeId: id } : {}) })
    expect(await holds()).toEqual([])
  })

  it('ghi tiền thật và xoá giữ chỗ cùng lúc: không lúc nào hụt', async () => {
    await limit('org', 1)
    expect((await reserve(0.6, { callId: 'x' })).ok).toBe(true)
    const [, second] = await Promise.all([usage('x', 600_000), reserve(0.5)])
    expect(second.ok).toBe(false)
    expect(await holds()).toEqual([])
    const [s] = await sys.select().from(schema.spendMonth).where(eq(schema.spendMonth.scope, 'org'))
    expect(Number(s!.usd)).toBeCloseTo(0.6)
  })

  it('trùng callId bị từ chối, dòng cũ nguyên; trả chỗ sai org hay sai run không xoá gì', async () => {
    await limit('org', 1)
    await reserve(0.2, { callId: 'd' })
    await expect(reserve(0.3, { callId: 'd' })).rejects.toThrow()
    expect((await holds()).map((h) => h.usd)).toEqual(['0.200000'])
    await releaseHold(sys, { callId: 'd', orgId: 'o2' })
    await releaseHold(sys, { callId: 'd', orgId: 'o1', runId: 'khac' })
    expect(await holds()).toHaveLength(1)
    await releaseHold(sys, { callId: 'd', orgId: 'o1', runId: 'r1' })
    expect(await holds()).toEqual([])
  })

  it('quá hạn thì không tính nữa và được dọn; usage về muộn vẫn ghi tiền một lần', async () => {
    await limit('org', 1)
    await reserve(1, { callId: 'e' })
    const later = new Date(now.getTime() + HOLD_TTL_MS + 1)
    expect((await reserve(0.5, { at: later })).ok).toBe(true)
    expect(await pruneHolds(sys, later)).toBe(1)
    await usage('e', 1_000_000, { at: later })
    const [s] = await sys.select().from(schema.spendMonth).where(eq(schema.spendMonth.scope, 'org'))
    expect(Number(s!.usd)).toBeCloseTo(1)
  })

  it('usage 0 đồng hay model vừa mất giá: giữ chỗ vẫn được xoá', async () => {
    await limit('org', 1)
    await reserve(0.2, { callId: 'z' }); await usage('z', 0)
    await reserve(0.2, { callId: 'q' }); await usage('q', 10, { model: 'khong-gia' })
    expect(await holds()).toEqual([])
  })

  it('giữ qua ranh giới tháng vẫn tính là đang giữ', async () => {
    await limit('org', 1)
    await reserve(0.8, { at: new Date('2026-11-30T16:55:00Z') })
    expect((await reserve(0.5, { at: new Date('2026-11-30T17:05:00Z') })).ok).toBe(false)
  })

  it('chưa có giá nhưng trần đã chạm: chặn như luật cũ', async () => {
    await limit('org', 1); await spent('org', 'o1', 1)
    expect(await reserve(5, { model: 'khong-gia' })).toMatchObject({ ok: false, scope: 'org' })
  })

  it('không trần, chưa có giá, gói thuê bao: đi mà không giữ', async () => {
    expect(await reserve(5)).toEqual({ ok: true, held: false })
    await limit('org', 1)
    expect(await reserve(5, { model: 'khong-gia' })).toEqual({ ok: true, held: false })
    expect(await reserve(5, { billing: 'plan' })).toEqual({ ok: true, held: false })
    expect(await holds()).toEqual([])
  })

  it('aris_app không đụng được bảng giữ chỗ lẫn các cột đỗ vì tiền hay model của run; lý do đỗ lạ bị chặn', async () => {
    for (const q of [() => app.select().from(schema.budgetHold), () => app.delete(schema.budgetHold)]) expect(String(await q().then(() => 'ok', why))).toMatch(/permission denied/)
    await sys.insert(schema.member).values({ id: 'mu1', organizationId: 'o1', userId: 'u1', role: 'owner', createdAt: now })
    await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'S', ownerId: 'u1' })
    await sys.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1' })
    await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Lan' })
    await sys.insert(schema.thread).values({ id: 'th1', orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1', kind: 'bot' })
    await sys.insert(schema.run).values({ id: 'r1', orgId: 'o1', spaceId: 's1', threadId: 'th1', botId: 'b1', userId: 'u1' })
    const asMember = (set: Partial<typeof schema.run.$inferInsert>) => withTenant(app, { userId: 'u1', orgId: 'o1' }, (tx) => tx.update(schema.run).set(set).where(eq(schema.run.id, 'r1')).returning({ id: schema.run.id }))
    expect(await asMember({ quiet: true })).toHaveLength(1)
    for (const set of [{ parkReason: 'budget' as const }, { parkExpiresAt: now }, { budgetNeedUsd: '1' }, { outageSince: now }, { outageRetryAt: now }, { outageAttempts: 1 }, { outageChain: 'x' }, { outageCardId: 'x' }]) expect(String(await asMember(set).then(() => 'ok', why)), JSON.stringify(set)).toMatch(/permission denied/)
    expect(String(await sys.update(schema.run).set({ parkReason: 'khac' as never }).where(eq(schema.run.id, 'r1')).then(() => 'ok', why))).toMatch(/check constraint/)
  })
})
