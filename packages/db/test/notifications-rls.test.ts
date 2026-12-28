import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createDb, runMigrations, schema, withTenant, type Db } from '../src/index.ts'
import { eq } from 'drizzle-orm'

let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const as = (userId: string, orgId = 'o1') => ({ userId, orgId })
const rlsError = (e: unknown) => String((e as { cause?: { message?: string } })?.cause?.message ?? e)

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn' }, { id: 'u2', name: 'U2', email: 'u2@x.vn' }, { id: 'u3', name: 'U3', email: 'u3@y.vn' }])
  await sys.insert(schema.organization).values([{ id: 'o1', name: 'O1', slug: 'o1' }, { id: 'o2', name: 'O2', slug: 'o2' }])
  await sys.insert(schema.notification).values([
    { id: 'n1', orgId: 'o1', userId: 'u1', type: 'budget.warning', severity: 'warning', title: 'A', body: 'a', dedupeKey: 'k1' },
    { id: 'n2', orgId: 'o1', userId: 'u2', type: 'budget.warning', severity: 'warning', title: 'B', body: 'b', dedupeKey: 'k1' },
    { id: 'n3', orgId: 'o2', userId: 'u3', type: 'budget.warning', severity: 'warning', title: 'C', body: 'c', dedupeKey: 'k1' },
  ])
  await sys.insert(schema.notificationDelivery).values({ notificationId: 'n1', orgId: 'o1', channel: 'email' })
  await sys.insert(schema.notificationPref).values([
    { orgId: 'o1', userId: null, type: 'budget.warning', channel: 'email', enabled: false },
    { orgId: 'o1', userId: 'u2', type: 'budget.warning', channel: 'email', enabled: true },
  ])
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

describe('RLS thông báo', () => {
  it('người chỉ thấy thông báo của mình, trong công ty mình', async () => {
    const seen = await withTenant(app, as('u1'), (tx) => tx.select({ id: schema.notification.id }).from(schema.notification))
    expect(seen.map((r) => r.id)).toEqual(['n1'])
  })
  it('đánh dấu đã đọc được dòng của mình, không sửa được cột khác', async () => {
    await withTenant(app, as('u1'), (tx) => tx.update(schema.notification).set({ readAt: new Date() }).where(eq(schema.notification.id, 'n1')))
    const [n] = await sys.select().from(schema.notification).where(eq(schema.notification.id, 'n1'))
    expect(n!.readAt).not.toBeNull()
    const err = await withTenant(app, as('u1'), (tx) => tx.update(schema.notification).set({ title: 'X' }).where(eq(schema.notification.id, 'n1'))).then(() => 'ok', rlsError)
    expect(err).toMatch(/permission denied/)
  })
  it('không sửa được thông báo người khác', async () => {
    await withTenant(app, as('u1'), (tx) => tx.update(schema.notification).set({ readAt: new Date() }).where(eq(schema.notification.id, 'n2')))
    const [n] = await sys.select().from(schema.notification).where(eq(schema.notification.id, 'n2'))
    expect(n!.readAt).toBeNull()
  })
  it('không tạo được thông báo bằng aris_app', async () => {
    const err = await withTenant(app, as('u1'), (tx) => tx.insert(schema.notification).values({ orgId: 'o1', userId: 'u1', type: 'budget.warning', severity: 'warning', title: 'x', body: 'x', dedupeKey: 'z' })).then(() => 'ok', rlsError)
    expect(err).toMatch(/permission denied/)
  })
  it('hàng đợi gửi không đọc được bằng aris_app', async () => {
    const err = await withTenant(app, as('u1'), (tx) => tx.select().from(schema.notificationDelivery)).then((r) => r.length, rlsError)
    expect(String(err)).toMatch(/permission denied|^0$/)
  })
  it('cài đặt: đọc dòng mình và mặc định công ty, không đọc dòng người khác', async () => {
    const mine = await withTenant(app, as('u1'), (tx) => tx.select().from(schema.notificationPref))
    expect(mine.map((r) => r.userId)).toEqual([null])
    const err = await withTenant(app, as('u1'), (tx) => tx.insert(schema.notificationPref).values({ orgId: 'o1', userId: null, type: 'budget.warning', channel: 'in_app', enabled: false })).then(() => 'ok', rlsError)
    expect(err).toMatch(/row-level security/)
    await withTenant(app, as('u1'), (tx) => tx.insert(schema.notificationPref).values({ orgId: 'o1', userId: 'u1', type: 'budget.warning', channel: 'in_app', enabled: false }))
  })
  it('org_policy có timezone và digest_hour mặc định', async () => {
    await sys.insert(schema.orgPolicy).values({ orgId: 'o1' })
    const [p] = await sys.select().from(schema.orgPolicy).where(eq(schema.orgPolicy.orgId, 'o1'))
    expect(p).toMatchObject({ timezone: 'Asia/Ho_Chi_Minh', digestHour: 8 })
  })
})
