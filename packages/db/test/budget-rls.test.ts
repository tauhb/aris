import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb, runMigrations, schema, withTenant, type Db } from '../src/index.ts'
import { eq } from 'drizzle-orm'

let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const rlsError = (e: unknown) => String((e as { cause?: { message?: string } })?.cause?.message ?? e)
beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl); sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await sys.insert(schema.organization).values([{ id: 'o1', name: 'O1', slug: 'o1' }, { id: 'o2', name: 'O2', slug: 'o2' }])
  await sys.insert(schema.modelPrice).values([{ orgId: 'o1', model: 'qwen-local', input: '0.05', output: '0.1' }, { orgId: 'o2', model: 'x', input: '1', output: '1' }])
  await sys.insert(schema.budget).values({ orgId: 'o1', scope: 'org', monthlyUsd: '100' })
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

describe('RLS ngân sách', () => {
  it('thành viên đọc giá của công ty mình, không ghi được', async () => {
    const rows = await withTenant(app, { userId: 'u1', orgId: 'o1' }, (tx) => tx.select().from(schema.modelPrice))
    expect(rows.map((r) => r.model)).toEqual(['qwen-local'])
    const err = await withTenant(app, { userId: 'u1', orgId: 'o1' }, (tx) => tx.insert(schema.modelPrice).values({ orgId: 'o1', model: 'y' })).then(() => 'ok', rlsError)
    expect(err).toMatch(/permission denied/)
  })
  it('budget và spend_month không đọc được bằng aris_app', async () => {
    for (const tbl of [schema.budget, schema.spendMonth]) {
      const r = await withTenant(app, { userId: 'u1', orgId: 'o1' }, (tx) => tx.select().from(tbl)).then((x) => x.length, rlsError)
      expect(String(r)).toMatch(/permission denied/)
    }
  })
  it('ràng buộc trần: > 0, unlimited chỉ cho user', async () => {
    await expect(sys.insert(schema.budget).values({ orgId: 'o1', scope: 'bot', scopeId: 'b1', monthlyUsd: '0' })).rejects.toThrow()
    await expect(sys.insert(schema.budget).values({ orgId: 'o1', scope: 'bot', scopeId: 'b1', unlimited: true })).rejects.toThrow()
    await expect(sys.insert(schema.budget).values({ orgId: 'o1', scope: 'org', unlimited: false })).rejects.toThrow()
    await expect(sys.insert(schema.budget).values({ orgId: 'o1', scope: 'user_default', unlimited: true })).rejects.toThrow()
    await sys.insert(schema.budget).values({ orgId: 'o1', scope: 'user', scopeId: 'u1', unlimited: true })
  })
  it('cột mặc định', async () => {
    await sys.insert(schema.orgPolicy).values({ orgId: 'o2' })
    const [p] = await sys.select().from(schema.orgPolicy).where(eq(schema.orgPolicy.orgId, 'o2'))
    expect(p).toMatchObject({ currency: 'USD', vndPerUsd: null, budgetNudgeDismissed: false })
  })
})
