import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { and, eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { backfillSpend, createDb, recordSpend, runMigrations, schema, type Db } from '../src/index.ts'

let t: TestDatabase, sys: Db
const ends: Array<() => Promise<void>> = []
// Dòng ghi trước khi nâng cấp: migration 0082 đánh dấu backfill_pending = true. gpt-5.4 có giá sẵn 2.5 USD / 1M token vào.
const legacy = (o: Partial<typeof schema.usageRecord.$inferInsert> = {}) => ({ orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1', kind: 'turn', model: 'c/gpt-5.4', inputTokens: 1_000_000, outputTokens: 0, backfillPending: true, createdAt: new Date(), ...o })
beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); sys = s.db; ends.push(() => s.pool.end())
  await sys.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Chung', ownerId: 'u1' })
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Tín' })
  await sys.insert(schema.department).values({ id: 'd1', orgId: 'o1', name: 'Kinh doanh' })
  await sys.insert(schema.memberDepartment).values({ orgId: 'o1', userId: 'u1', departmentId: 'd1' })
  // Giá công ty cho gpt-5.4 khác giá sẵn: tính bù không được dùng nó.
  await sys.insert(schema.modelPrice).values({ orgId: 'o1', model: 'gpt-5.4', input: '100', output: '100' })
  await sys.insert(schema.usageRecord).values([legacy(), legacy({ billing: 'plan' })])
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

const spentOf = async (scope: string, id: string) => Number((await sys.select().from(schema.spendMonth).where(and(eq(schema.spendMonth.scope, scope as 'org'), eq(schema.spendMonth.scopeId, id))))[0]?.usd ?? 0)

describe('backfillSpend', () => {
  it('tính tiền sổ cũ theo giá có sẵn (không theo giá công ty), cộng tháng hiện tại (org, user, bot, phòng), dòng plan không vào, chạy hai lần không cộng trùng', async () => {
    await backfillSpend(sys); await backfillSpend(sys)
    const rows = await sys.select().from(schema.usageRecord)
    expect(rows.map((r) => Number(r.costUsd)).sort()).toEqual([0, 2.5])
    expect(rows.every((r) => !r.backfillPending)).toBe(true)
    for (const [s, id] of [['org', 'o1'], ['user', 'u1'], ['bot', 'b1'], ['department', 'd1']]) expect(await spentOf(s!, id!)).toBe(2.5)
    expect(await sys.select().from(schema.spendMonth)).toHaveLength(4)
  })

  it('lần chạy sau không còn dòng chờ thì không đụng spend_month', async () => {
    await sys.update(schema.spendMonth).set({ usd: '7' }).where(eq(schema.spendMonth.scope, 'org'))
    const r = await backfillSpend(sys)
    expect(r.priced).toBe(0)
    expect(await spentOf('org', 'o1')).toBe(7)
  })

  it('dòng ghi trực tiếp sau nâng cấp không bao giờ bị tính lại, kể cả chưa có giá rồi admin thêm giá công ty', async () => {
    await recordSpend(sys, { orgId: 'o1', spaceId: 's1', botId: 'b1', userId: 'u1', kind: 'turn', model: 'c/model-tu-host-k3', inputTokens: 1_000_000, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 })
    await sys.insert(schema.modelPrice).values({ orgId: 'o1', model: 'model-tu-host-k3', input: '3', output: '3' })
    const org = await spentOf('org', 'o1')
    expect((await backfillSpend(sys)).priced).toBe(0)
    const [k] = await sys.select().from(schema.usageRecord).where(eq(schema.usageRecord.model, 'c/model-tu-host-k3'))
    expect(Number(k!.costUsd)).toBe(0); expect(k!.priced).toBe(false); expect(k!.backfillPending).toBe(false)
    expect(await spentOf('org', 'o1')).toBe(org)
  })

  it('tính bù cộng thêm vào spend_month, giữ cờ đã báo 80%/100% của tháng', async () => {
    await sys.update(schema.spendMonth).set({ warned80: true, warned100: true }).where(eq(schema.spendMonth.scope, 'org'))
    const org = await spentOf('org', 'o1')
    await sys.insert(schema.usageRecord).values(legacy())
    expect((await backfillSpend(sys)).priced).toBe(1)
    const [s] = await sys.select().from(schema.spendMonth).where(eq(schema.spendMonth.scope, 'org'))
    expect(Number(s!.usd)).toBe(org + 2.5)
    expect(s!.warned80).toBe(true); expect(s!.warned100).toBe(true)
  })

  it('dòng cũ của khoá gói (ChatGPT) ghi trước NC15b là metered: tính bù thành plan, tiền 0, không cộng spend_month', async () => {
    await sys.insert(schema.modelCredential).values({ id: 'goi', orgId: 'o1', ownerId: 'u1', spaceId: null, label: 'ChatGPT', baseUrl: 'https://chatgpt.com', apiKey: 'x', models: ['gpt-5.4'], authKind: 'chatgpt' })
    const org = await spentOf('org', 'o1')
    await sys.insert(schema.usageRecord).values(legacy({ model: 'goi/gpt-5.4' }))
    expect((await backfillSpend(sys)).priced).toBe(0)
    const [g] = await sys.select().from(schema.usageRecord).where(eq(schema.usageRecord.model, 'goi/gpt-5.4'))
    expect(g).toMatchObject({ billing: 'plan', costUsd: '0.000000', backfillPending: false })
    expect(await spentOf('org', 'o1')).toBe(org)
  })

  it('dòng cũ của gói dùng khoá riêng (Kimi Code, GLM Coding Plan): tính bù thành plan, tiền 0, không cộng; API thường cùng tên miền vẫn tính tiền', async () => {
    await sys.insert(schema.modelCredential).values([
      { id: 'kimi-code', orgId: 'o1', ownerId: 'u1', spaceId: null, label: 'Kimi Code', baseUrl: 'https://api.kimi.com/coding/v1', apiKey: 'x', models: ['kimi-k3'] },
      { id: 'glm-goi', orgId: 'o1', ownerId: 'u1', spaceId: null, label: 'GLM', baseUrl: 'https://api.z.ai/api/coding/paas/v4', apiKey: 'x', models: ['glm-5.3'] },
      { id: 'glm-api', orgId: 'o1', ownerId: 'u1', spaceId: null, label: 'GLM API', baseUrl: 'https://api.z.ai/api/paas/v4', apiKey: 'x', models: ['glm-5.3'] },
    ])
    const org = await spentOf('org', 'o1')
    await sys.insert(schema.usageRecord).values([legacy({ model: 'kimi-code/kimi-k3' }), legacy({ model: 'glm-goi/glm-5.3' }), legacy({ model: 'glm-api/glm-5.3' })])
    expect((await backfillSpend(sys)).priced).toBe(1)
    const rows = await sys.select().from(schema.usageRecord)
    const of = (m: string) => rows.find((r) => r.model === m)!
    expect(of('kimi-code/kimi-k3')).toMatchObject({ billing: 'plan', costUsd: '0.000000', backfillPending: false })
    expect(of('glm-goi/glm-5.3')).toMatchObject({ billing: 'plan', costUsd: '0.000000' })
    expect(of('glm-api/glm-5.3')).toMatchObject({ billing: 'metered', costUsd: '1.400000' })
    expect(await spentOf('org', 'o1')).toBeCloseTo(org + 1.4, 6)
  })

  it('đã có tiến trình khác giữ khoá tính bù thì trả về ngay, không làm gì', async () => {
    await sys.insert(schema.usageRecord).values(legacy())
    let release!: () => void
    const held = new Promise<void>((r) => { release = r })
    let locked!: () => void
    const ready = new Promise<void>((r) => { locked = r })
    const other = sys.transaction(async (tx) => { await tx.execute(sql`select pg_advisory_xact_lock(hashtext('aris_spend_backfill'))`); locked(); await held })
    await ready
    expect(await backfillSpend(sys)).toEqual({ priced: 0 })
    release(); await other
    expect((await backfillSpend(sys)).priced).toBe(1)
  })
})
