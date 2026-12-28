import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb, runMigrations, schema, withTenant, type Db } from '../src/index.ts'

let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const as = (userId: string, orgId = 'o1') => ({ userId, orgId })
const err = async (p: Promise<unknown>) => { try { await p; return '' } catch (e) { return String((e as { cause?: { message?: string } })?.cause?.message ?? e) } }

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn' }, { id: 'u2', name: 'U2', email: 'u2@x.vn' }])
  await sys.insert(schema.organization).values([{ id: 'o1', name: 'O1', slug: 'o1' }])
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'S', ownerId: 'u1' })
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Lan' })
  await sys.insert(schema.assistantSuggestion).values([
    { id: 'g1', orgId: 'o1', spaceId: 's1', userId: 'u1', botId: 'b1', title: 'T1', draft: 'D1', evidence: [], night: '2026-11-26', dedupeKey: 'k1' },
    { id: 'g2', orgId: 'o1', spaceId: 's1', userId: 'u2', botId: 'b1', title: 'T2', draft: 'D2', evidence: [], night: '2026-11-26', dedupeKey: 'k2' },
  ])
  await sys.insert(schema.dailyReport).values([{ orgId: 'o1', userId: 'u1', day: '2026-11-26', body: {} }, { orgId: 'o1', userId: 'u2', day: '2026-11-26', body: {} }])
  await sys.insert(schema.proactiveNight).values([{ orgId: 'o1', userId: 'u1', night: '2026-11-26', state: 'done' }])
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

describe('RLS NC21a', () => {
  it('người chỉ thấy đề xuất, báo cáo, đêm của mình', async () => {
    const rows = await withTenant(app, as('u1'), (tx) => tx.select().from(schema.assistantSuggestion))
    expect(rows.map((r) => r.id)).toEqual(['g1'])
    expect((await withTenant(app, as('u1'), (tx) => tx.select().from(schema.dailyReport))).length).toBe(1)
    expect((await withTenant(app, as('u2'), (tx) => tx.select().from(schema.proactiveNight))).length).toBe(0)
  })
  it('người chỉ sửa được trạng thái đề xuất của mình, không chèn', async () => {
    await withTenant(app, as('u1'), (tx) => tx.update(schema.assistantSuggestion).set({ state: 'dismissed', dismissReason: 'done', decidedAt: new Date() }).where(eq(schema.assistantSuggestion.id, 'g2')))
    const [g2] = await sys.select().from(schema.assistantSuggestion).where(eq(schema.assistantSuggestion.id, 'g2'))
    expect(g2.state).toBe('open')
    expect(await err(withTenant(app, as('u1'), (tx) => tx.update(schema.assistantSuggestion).set({ title: 'x' }).where(eq(schema.assistantSuggestion.id, 'g1'))))).toMatch(/permission denied/)
    expect(await err(withTenant(app, as('u1'), (tx) => tx.insert(schema.assistantSuggestion).values({ orgId: 'o1', spaceId: 's1', userId: 'u1', botId: 'b1', title: 'x', draft: 'x', evidence: [], night: '2026-11-27', dedupeKey: 'k3' })))).toMatch(/permission denied/)
    expect(await err(withTenant(app, as('u1'), (tx) => tx.insert(schema.dailyReport).values({ orgId: 'o1', userId: 'u1', day: '2026-11-27', body: {} })))).toMatch(/permission denied/)
  })
  it('proactive_pref: tự ghi dòng của mình, không ghi được của người khác', async () => {
    await withTenant(app, as('u1'), (tx) => tx.insert(schema.proactivePref).values({ orgId: 'o1', userId: 'u1', enabled: false }))
    expect(await err(withTenant(app, as('u1'), (tx) => tx.insert(schema.proactivePref).values({ orgId: 'o1', userId: 'u2', enabled: false })))).toMatch(/row-level security/)
  })
  it('cột mới có mặc định đúng', async () => {
    await sys.insert(schema.orgPolicy).values({ orgId: 'o1' })
    const [p] = await sys.select().from(schema.orgPolicy)
    expect(p.proactiveEnabled).toBe(false); expect(p.proactiveVerifierModel).toBeNull()
  })
})
