// packages/db/test/budget.test.ts
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { checkBudget, createDb, limitsFor, notify, runMigrations, schema, setBudget, closeBudgetMonths, notifyBudgetBlocked, type Db } from '../src/index.ts'

let t: TestDatabase, sys: Db
const ends: Array<() => Promise<void>> = []
const now = new Date('2026-11-25T03:00:00Z')
beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); sys = s.db; ends.push(() => s.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn' }, { id: 'u2', name: 'U2', email: 'u2@x.vn' }])
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.department).values({ id: 'd1', orgId: 'o1', name: 'Kinh doanh' })
  await sys.insert(schema.memberDepartment).values({ orgId: 'o1', userId: 'u1', departmentId: 'd1' })
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })
beforeEach(async () => { await sys.delete(schema.budget); await sys.delete(schema.spendMonth); await sys.delete(schema.notification) })
const put = (scope: 'org' | 'department' | 'user' | 'bot', scopeId: string, usd: number) => sys.insert(schema.spendMonth).values({ orgId: 'o1', month: '2026-11', scope, scopeId, usd: String(usd) })
const q = (o: object = {}) => checkBudget(sys, { orgId: 'o1', botId: 'b1', userId: 'u1', model: 'c/deepseek-flash', now, ...o })

describe('thông báo có việc đang chờ ngân sách', () => {
  const open = async () => (await sys.select().from(schema.notification)).filter((n) => !n.resolvedAt).length
  const blocked = async (at = now) => { await sys.delete(schema.notification); await sys.transaction((tx) => notifyBudgetBlocked(tx as never, { orgId: 'o1', scope: 'org', scopeId: 'o1', at })) }
  beforeAll(async () => { await sys.insert(schema.member).values({ id: 'mb-n', organizationId: 'o1', userId: 'u1', role: 'owner' }).onConflictDoNothing() })

  it('nâng trần thì đóng, dù chưa ghi sổ đồng nào; tháng sau dọn cái còn mở', async () => {
    await setBudget(sys, { orgId: 'o1', scope: 'org', monthlyUsd: 1, by: 'u1', now })
    await blocked()
    expect(await open()).toBeGreaterThan(0)
    await setBudget(sys, { orgId: 'o1', scope: 'org', monthlyUsd: 100, by: 'u1', now })
    expect(await open()).toBe(0)
    await blocked()
    await closeBudgetMonths(sys, new Date(now.getTime() + 70 * 24 * 3_600_000))
    expect(await open()).toBe(0)
  })
})

describe('checkBudget', () => {
  it('không có trần thì qua; gói luôn qua', async () => {
    expect(await q()).toEqual({ ok: true })
    await setBudget(sys, { orgId: 'o1', scope: 'org', monthlyUsd: 1, by: 'u1' }); await put('org', 'o1', 5)
    expect(await q({ billing: 'plan' })).toEqual({ ok: true })
  })
  it('thứ tự hẹp tới rộng: bot trước công ty', async () => {
    await setBudget(sys, { orgId: 'o1', scope: 'org', monthlyUsd: 10, by: 'u1' }); await put('org', 'o1', 20)
    await setBudget(sys, { orgId: 'o1', scope: 'bot', scopeId: 'b1', monthlyUsd: 2, by: 'u1' }); await put('bot', 'b1', 2)
    expect(await q()).toMatchObject({ ok: false, reason: 'exceeded', scope: 'bot', spentUsd: 2, limitUsd: 2, resetsAt: '2026-12-01' })
  })
  it('mức chung, mức riêng và không giới hạn của người', async () => {
    await setBudget(sys, { orgId: 'o1', scope: 'user_default', monthlyUsd: 1, by: 'u1' }); await put('user', 'u1', 1.5)
    expect(await q()).toMatchObject({ ok: false, scope: 'user' })
    await setBudget(sys, { orgId: 'o1', scope: 'user', scopeId: 'u1', monthlyUsd: 5, by: 'u1' })
    expect(await q()).toEqual({ ok: true })
    await setBudget(sys, { orgId: 'o1', scope: 'user', scopeId: 'u1', monthlyUsd: null, unlimited: true, by: 'u1' })
    expect(await q()).toEqual({ ok: true })
  })
  it('phòng ban của người', async () => {
    await setBudget(sys, { orgId: 'o1', scope: 'department', scopeId: 'd1', monthlyUsd: 3, by: 'u1' }); await put('department', 'd1', 3.1)
    expect(await q()).toMatchObject({ ok: false, scope: 'department', scopeId: 'd1', name: 'Phòng Kinh doanh' })
  })
  it('chưa có giá không bao giờ bị chặn, kể cả khi có trần (đổi theo anh 25/11/2026)', async () => {
    expect(await q({ model: 'c/la-hoac' })).toEqual({ ok: true })
    await setBudget(sys, { orgId: 'o1', scope: 'org', monthlyUsd: 100, by: 'u1' })
    expect(await q({ model: 'c/la-hoac' })).toEqual({ ok: true })
    expect(await q({ model: 'fpt' })).toEqual({ ok: true })
  })
  it('đã chạm trần thì chặn mọi model, kể cả model chưa có giá', async () => {
    await setBudget(sys, { orgId: 'o1', scope: 'org', monthlyUsd: 5, by: 'u1' }); await put('org', 'o1', 1)
    expect(await q({ model: '' })).toEqual({ ok: true })
    await sys.update(schema.spendMonth).set({ usd: '6' })
    expect(await q({ model: '' })).toMatchObject({ ok: false, reason: 'exceeded', scope: 'org' })
    expect(await q({ model: 'c/la-hoac' })).toMatchObject({ ok: false, reason: 'exceeded', scope: 'org' })
  })
  it('thiếu bot và người: chỉ kiểm công ty', async () => {
    await setBudget(sys, { orgId: 'o1', scope: 'bot', scopeId: 'b1', monthlyUsd: 1, by: 'u1' }); await put('bot', 'b1', 9)
    expect(await q({ botId: null, userId: null })).toEqual({ ok: true })
  })
})

describe('setBudget và limitsFor', () => {
  it('nâng trần trên mức đã dùng: tắt cờ, resolve thông báo', async () => {
    await setBudget(sys, { orgId: 'o1', scope: 'org', monthlyUsd: 10, by: 'u1' })
    await sys.insert(schema.spendMonth).values({ orgId: 'o1', month: '2026-11', scope: 'org', scopeId: 'o1', usd: '10', warned80: true, warned100: true })
    await notify(sys, { orgId: 'o1', userIds: ['u1'], type: 'budget.exceeded', title: 'x', body: 'y', dedupeKey: 'budget:org:o1:2026-11:100' })
    await setBudget(sys, { orgId: 'o1', scope: 'org', monthlyUsd: 30, by: 'u1', now })
    const [s] = await sys.select().from(schema.spendMonth)
    expect(s).toMatchObject({ warned80: false, warned100: false })
    const [n] = await sys.select().from(schema.notification)
    expect(n!.resolvedAt).not.toBeNull()
    expect(await q()).toEqual({ ok: true })
  })
  it('limitsFor trả các trần áp lên người kèm tỉ lệ', async () => {
    await setBudget(sys, { orgId: 'o1', scope: 'org', monthlyUsd: 100, by: 'u1' }); await put('org', 'o1', 41)
    await setBudget(sys, { orgId: 'o1', scope: 'user_default', monthlyUsd: 10, by: 'u1' }); await put('user', 'u1', 8.2)
    const l = await limitsFor(sys, { orgId: 'o1', userId: 'u1', now })
    expect(l.map((x) => [x.scope, x.share, x.kind])).toEqual([['user', 0.82, 'default'], ['org', 0.41, undefined]])
  })
  it('đầu vào sai ném lỗi và giữ trần cũ', async () => {
    await setBudget(sys, { orgId: 'o1', scope: 'org', monthlyUsd: 10, by: 'u1' })
    await expect(setBudget(sys, { orgId: 'o1', scope: 'org', monthlyUsd: 0, by: 'u1' })).rejects.toThrow()
    const rows = await sys.select().from(schema.budget)
    expect(rows).toHaveLength(1); expect(Number(rows[0]!.monthlyUsd)).toBe(10)
    await expect(setBudget(sys, { orgId: 'o1', scope: 'bot', scopeId: 'b1', monthlyUsd: null, unlimited: true, by: 'u1' })).rejects.toThrow(/không giới hạn/)
  })
  it('nâng mức chung của người: tắt cờ và resolve cho cả hai người', async () => {
    await setBudget(sys, { orgId: 'o1', scope: 'user_default', monthlyUsd: 5, by: 'u1' })
    for (const u of ['u1', 'u2']) {
      await sys.insert(schema.spendMonth).values({ orgId: 'o1', month: '2026-11', scope: 'user', scopeId: u, usd: '5', warned80: true, warned100: true })
      await notify(sys, { orgId: 'o1', userIds: ['u1'], type: 'budget.exceeded', title: 'x', body: 'y', dedupeKey: `budget:user:${u}:2026-11:100` })
    }
    await setBudget(sys, { orgId: 'o1', scope: 'user_default', monthlyUsd: 50, by: 'u1', now })
    const sp = await sys.select().from(schema.spendMonth)
    expect(sp).toHaveLength(2); for (const r of sp) expect(r).toMatchObject({ warned80: false, warned100: false })
    const ns = await sys.select().from(schema.notification)
    expect(ns).toHaveLength(2); for (const n of ns) expect(n.resolvedAt).not.toBeNull()
  })
  it('xoá trần resolve cả thông báo 80% và 100%', async () => {
    await setBudget(sys, { orgId: 'o1', scope: 'org', monthlyUsd: 10, by: 'u1' })
    await sys.insert(schema.spendMonth).values({ orgId: 'o1', month: '2026-11', scope: 'org', scopeId: 'o1', usd: '9', warned80: true, warned100: true })
    for (const k of ['80', '100']) await notify(sys, { orgId: 'o1', userIds: ['u1'], type: k === '80' ? 'budget.warning' : 'budget.exceeded', title: 'x', body: 'y', dedupeKey: `budget:org:o1:2026-11:${k}` })
    await setBudget(sys, { orgId: 'o1', scope: 'org', monthlyUsd: null, by: 'u1', now })
    const ns = await sys.select().from(schema.notification)
    expect(ns).toHaveLength(2); for (const n of ns) expect(n.resolvedAt).not.toBeNull()
  })
})
