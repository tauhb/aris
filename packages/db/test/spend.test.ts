import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { and, eq } from 'drizzle-orm'
import { checkBudget, createDb, monthOf, recordSpend, resolveUnpricedReminders, runMigrations, schema, notifyBudgetBlocked, usagePerson, type Db } from '../src/index.ts'

let t: TestDatabase, sys: Db
const ends: Array<() => Promise<void>> = []
beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); sys = s.db; ends.push(() => s.pool.end())
  await sys.insert(schema.user).values([{ id: 'boss', name: 'Sếp', email: 'boss@x.vn' }, { id: 'u1', name: 'U1', email: 'u1@x.vn' }])
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.member).values([{ id: 'm1', organizationId: 'o1', userId: 'boss', role: 'owner', createdAt: new Date() }, { id: 'm2', organizationId: 'o1', userId: 'u1', role: 'member', createdAt: new Date() }])
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Chung', ownerId: 'boss' })
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Tín' })
  await sys.insert(schema.department).values([{ id: 'd1', orgId: 'o1', name: 'Kinh doanh' }, { id: 'd2', orgId: 'o1', name: 'Ban giám đốc' }])
  await sys.insert(schema.memberDepartment).values([{ orgId: 'o1', userId: 'u1', departmentId: 'd1' }, { orgId: 'o1', userId: 'u1', departmentId: 'd2' }])
  await sys.insert(schema.modelPrice).values({ orgId: 'o1', model: 'm', input: '1', output: '1' })
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })
beforeEach(async () => { await sys.delete(schema.spendMonth); await sys.delete(schema.usageRecord); await sys.delete(schema.notification); await sys.delete(schema.budget) })

const row = (o: Partial<Parameters<typeof recordSpend>[1]> = {}) => ({ orgId: 'o1', spaceId: 's1', botId: 'b1', kind: 'turn', model: 'c/m', inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, userId: 'u1', at: new Date('2026-11-25T03:00:00Z'), ...o })
const spend = async (scope: string, scopeId: string, month = '2026-11') => Number((await sys.select().from(schema.spendMonth).where(and(eq(schema.spendMonth.scope, scope as 'org'), eq(schema.spendMonth.scopeId, scopeId), eq(schema.spendMonth.month, month))))[0]?.usd ?? 0)

describe('GĐ 4: việc nền', () => {
  it('lượt work tính cho người bấm dù bot của người khác; hai việc cùng chạm một trần chỉ báo một lần', async () => {
    await sys.insert(schema.thread).values({ id: 'tw', orgId: 'o1', spaceId: 's1', kind: 'work', botId: 'b1', userId: 'boss' }).onConflictDoNothing()
    const [r] = await sys.insert(schema.run).values({ orgId: 'o1', spaceId: 's1', botId: 'b1', threadId: 'tw', userId: 'boss', startedBy: 'boss', trigger: 'work' }).returning()
    expect(await usagePerson(sys, { botId: 'b1', runId: r!.id })).toBe('boss')
    for (let i = 0; i < 2; i++) await sys.transaction((tx) => notifyBudgetBlocked(tx, { orgId: 'o1', scope: 'user', scopeId: 'boss' }))
    expect((await sys.select().from(schema.notification)).filter((n) => n.userId === 'boss')).toHaveLength(1)
  })
})

describe('GĐ 4: lời hứa', () => {
  it('lượt promise_check tính cho người của việc, không cho chủ bot', async () => {
    await sys.insert(schema.thread).values({ id: 'tp', orgId: 'o1', spaceId: 's1', kind: 'work', botId: 'b1', userId: 'boss' }).onConflictDoNothing()
    const [r] = await sys.insert(schema.run).values({ orgId: 'o1', spaceId: 's1', botId: 'b1', threadId: 'tp', userId: 'boss', trigger: 'promise_check' }).returning()
    expect(await usagePerson(sys, { botId: 'b1', runId: r!.id })).toBe('boss')
  })
})

describe('recordSpend', () => {
  it('tháng theo múi giờ công ty', () => {
    expect(monthOf(new Date('2026-11-30T17:30:00Z'), 'Asia/Ho_Chi_Minh')).toBe('2026-12')
    expect(monthOf(new Date('2026-11-30T16:30:00Z'), 'Asia/Ho_Chi_Minh')).toBe('2026-11')
  })
  it('ghi tiền vào dòng sổ, cộng bốn cấp, người hai phòng thì cộng cả hai', async () => {
    await recordSpend(sys, row())
    const [u] = await sys.select().from(schema.usageRecord)
    expect(Number(u!.costUsd)).toBe(1); expect(u!.priced).toBe(true)
    for (const [s, id] of [['org', 'o1'], ['user', 'u1'], ['department', 'd1'], ['department', 'd2'], ['bot', 'b1']]) expect(await spend(s!, id!)).toBe(1)
  })
  it('dòng gói ghi sổ nhưng không cộng; model chưa có giá: priced false', async () => {
    await recordSpend(sys, row({ billing: 'plan' }))
    await recordSpend(sys, row({ model: 'c/la' }))
    const rows = await sys.select().from(schema.usageRecord)
    expect(rows).toHaveLength(2)
    expect(rows.find((r) => r.model === 'c/la')!.priced).toBe(false)
    expect(await spend('org', 'o1')).toBe(0)
  })
  it('khoá gói (ChatGPT/SuperGrok/Copilot): dòng không mang billing vẫn ghi plan, tiền 0, không cộng, không bị chặn dù trần nhỏ', async () => {
    await sys.insert(schema.modelCredential).values({ id: 'goi', orgId: 'o1', ownerId: 'boss', spaceId: null, label: 'ChatGPT', baseUrl: 'https://chatgpt.com', apiKey: 'x', models: ['gpt-5.4'], authKind: 'chatgpt' }).onConflictDoNothing()
    await sys.insert(schema.budget).values({ orgId: 'o1', scope: 'org', monthlyUsd: '0.000001' })
    await recordSpend(sys, row({ model: 'goi/gpt-5.4' }))
    const [u] = await sys.select().from(schema.usageRecord)
    expect(u!.billing).toBe('plan'); expect(Number(u!.costUsd)).toBe(0)
    expect(await spend('org', 'o1')).toBe(0)
    expect(await checkBudget(sys, { orgId: 'o1', botId: 'b1', userId: 'u1', model: 'goi/gpt-5.4' })).toEqual({ ok: true })
    // Khoá API thường, model chưa có giá: cũng không bị chặn (đổi theo anh 25/11/2026).
    expect(await checkBudget(sys, { orgId: 'o1', botId: 'b1', userId: 'u1', model: 'c/la' })).toEqual({ ok: true })
  })
  it('chưa có giá dưới trần rất nhỏ: được chạy, ghi sổ priced false, không đổi spend_month (đổi theo anh 25/11/2026)', async () => {
    await sys.insert(schema.budget).values({ orgId: 'o1', scope: 'org', monthlyUsd: '0.000001' })
    expect(await checkBudget(sys, { orgId: 'o1', botId: 'b1', userId: 'u1', model: 'c/la' })).toEqual({ ok: true })
    await recordSpend(sys, row({ model: 'c/la' }))
    const [u] = await sys.select().from(schema.usageRecord)
    expect(u!.priced).toBe(false); expect(Number(u!.costUsd)).toBe(0)
    expect(await sys.select().from(schema.spendMonth)).toHaveLength(0)
    expect(await checkBudget(sys, { orgId: 'o1', botId: 'b1', userId: 'u1', model: 'c/la' })).toEqual({ ok: true })
  })
  it('nhắc admin thêm giá: một lần mỗi model mỗi tháng, chỉ admin/chủ, không cho dòng gói; giọng có link tab giọng', async () => {
    await recordSpend(sys, row({ model: 'c/la' }))
    await recordSpend(sys, row({ model: 'c2/la' }))
    await recordSpend(sys, row({ model: 'c/la' }))
    let n = await sys.select().from(schema.notification)
    expect(n.map((x) => [x.userId, x.type, x.dedupeKey])).toEqual([['boss', 'budget.unpriced', 'budget:unpriced:la:2026-11']])
    expect(n[0]!.title).toBe('Model chưa có giá: la')
    expect(n[0]!.body).toBe('Lượt dùng la tháng 11 chưa được tính tiền và không tính vào trần. Thêm giá ở Quản trị → Bảng giá.')
    expect(n[0]!.severity).toBe('info')
    expect(n[0]!.link).toBe('/admin/pricing?missing=1')
    // Tháng sau (theo múi giờ công ty): nhắc lại.
    await recordSpend(sys, row({ model: 'c/la', at: new Date('2026-11-30T17:30:00Z') }))
    // Dòng gói và model đã có giá không nhắc.
    await sys.insert(schema.modelCredential).values({ id: 'goi', orgId: 'o1', ownerId: 'boss', spaceId: null, label: 'ChatGPT', baseUrl: 'https://chatgpt.com', apiKey: 'x', models: ['gpt-5.4'], authKind: 'chatgpt' }).onConflictDoNothing()
    await recordSpend(sys, row({ model: 'goi/khong-gia' }))
    await recordSpend(sys, row({ model: 'c/khong-gia-2', billing: 'plan' }))
    await recordSpend(sys, row({ model: 'c/m' }))
    // FPT không có giá có sẵn: đọc giọng (ký tự) là chưa có giá.
    await recordSpend(sys, row({ kind: 'tts_read', model: 'fpt', inputTokens: 0, units: 100, unit: 'char' }))
    n = await sys.select().from(schema.notification)
    expect(n.map((x) => x.dedupeKey).sort()).toEqual(['budget:unpriced:fpt:2026-11', 'budget:unpriced:la:2026-11', 'budget:unpriced:la:2026-12'])
    const v = n.find((x) => x.dedupeKey.startsWith('budget:unpriced:fpt'))!
    expect(v.title).toBe('Giọng nói chưa có giá: fpt'); expect(v.link).toBe('/admin/pricing?missing=1&tab=voice')
  })
  it('thêm giá công ty resolve lời nhắc của model đó (mọi tháng), không đụng model khác', async () => {
    await recordSpend(sys, row({ model: 'c/vendor/la-2026-01-01' }))
    await recordSpend(sys, row({ model: 'c/khac' }))
    expect(await resolveUnpricedReminders(sys, { orgId: 'o1', model: 'la' })).toBe(1)
    const n = await sys.select().from(schema.notification)
    expect(n.find((x) => x.dedupeKey === 'budget:unpriced:vendor/la-2026-01-01:2026-11')!.resolvedAt).not.toBeNull()
    expect(n.find((x) => x.dedupeKey === 'budget:unpriced:khac:2026-11')!.resolvedAt).toBeNull()
  })
  it('gói dùng khoá riêng (Kimi Code): dòng không mang billing ghi plan, tiền 0, không cộng, không nhắc thêm giá, không bị chặn dù trần nhỏ', async () => {
    await sys.insert(schema.modelCredential).values({ id: 'kimi-code', orgId: 'o1', ownerId: 'boss', spaceId: null, label: 'Kimi Code', baseUrl: 'https://api.kimi.com/coding/v1', apiKey: 'x', models: ['kimi-for-coding'] }).onConflictDoNothing()
    await sys.insert(schema.budget).values({ orgId: 'o1', scope: 'org', monthlyUsd: '0.000001' })
    await sys.insert(schema.spendMonth).values({ orgId: 'o1', month: '2026-11', scope: 'org', scopeId: 'o1', usd: '5' })
    expect(await checkBudget(sys, { orgId: 'o1', botId: 'b1', userId: 'u1', model: 'kimi-code/kimi-k3', now: new Date('2026-11-25T03:00:00Z') })).toEqual({ ok: true })
    await recordSpend(sys, row({ model: 'kimi-code/kimi-k3' }))
    await recordSpend(sys, row({ model: 'kimi-code/kimi-for-coding' }))
    const rows = await sys.select().from(schema.usageRecord)
    expect(rows.map((r) => [r.billing, Number(r.costUsd), r.priced])).toEqual([['plan', 0, true], ['plan', 0, true]])
    expect(await spend('org', 'o1')).toBe(5)
    expect(await sys.select().from(schema.notification)).toHaveLength(0)
  })
  it('thiếu userId thì lấy người của dòng (chủ bot)', async () => {
    await recordSpend(sys, row({ userId: undefined }))
    expect((await sys.select().from(schema.usageRecord))[0]!.userId).toBe('u1')
  })
  it('vượt 80% báo một lần cho chủ bot + admin; vượt 100% báo chạm trần', async () => {
    await sys.insert(schema.budget).values({ orgId: 'o1', scope: 'bot', scopeId: 'b1', monthlyUsd: '2' })
    await recordSpend(sys, row({ inputTokens: 1_700_000 }))
    let n = await sys.select().from(schema.notification)
    expect(n.map((x) => [x.userId, x.type, x.dedupeKey]).sort()).toEqual([['boss', 'budget.warning', 'budget:bot:b1:2026-11:80'], ['u1', 'budget.warning', 'budget:bot:b1:2026-11:80']])
    await recordSpend(sys, row({ inputTokens: 100_000 }))
    expect(await sys.select().from(schema.notification)).toHaveLength(2)
    await recordSpend(sys, row({ inputTokens: 300_000 }))
    n = await sys.select().from(schema.notification)
    expect(n.filter((x) => x.type === 'budget.exceeded').map((x) => x.userId).sort()).toEqual(['boss', 'u1'])
    expect(n.find((x) => x.type === 'budget.exceeded')!.title).toContain('Tín')
  })
  it('lỗi ghi sổ không ném ra ngoài', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await expect(recordSpend(sys, row({ orgId: 'khong-co' }))).resolves.toBeUndefined()
      expect(err).toHaveBeenCalledTimes(1)
    } finally { err.mockRestore() }
  })
})
