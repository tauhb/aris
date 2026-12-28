import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { sql } from 'drizzle-orm'
import { createDb, listPages, newWrappedSpaceKey, pageDetail, publishVersion, runMigrations, schema, withTenant, type Db } from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
const u1 = { userId: 'u1', orgId: 'o1' }, u2 = { userId: 'u2', orgId: 'o1' }, u3 = { userId: 'u3', orgId: 'o2' }
let pageId = ''

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn' }, { id: 'u2', name: 'U2', email: 'u2@x.vn' }, { id: 'u3', name: 'U3', email: 'u3@y.vn' }])
  await sys.insert(schema.organization).values([{ id: 'o1', name: 'O1', slug: 'o1' }, { id: 'o2', name: 'O2', slug: 'o2' }])
  await sys.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 'Chung', ownerId: 'u1' }, { id: 's2', orgId: 'o1', name: 'Riêng U2', ownerId: 'u2' }, { id: 's3', orgId: 'o2', name: 'Khác', ownerId: 'u3' }])
  await sys.insert(schema.spaceMember).values([{ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' }, { spaceId: 's2', userId: 'u2', orgId: 'o1', role: 'owner' }, { spaceId: 's3', userId: 'u3', orgId: 'o2', role: 'owner' }])
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Lan' })
  pageId = (await sys.transaction((tx) => publishVersion(tx, master, { botId: 'b1', slug: 'rls', title: 'RLS', html: '<p/>', assets: [], runId: null, userId: null }))).pageId
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

const denied = async (fn: Promise<unknown>) => {
  const e = (await fn.then(() => null, (x: unknown) => x)) as { cause?: { message?: string } } | null
  expect(e?.cause?.message).toMatch(/permission denied/)
}

const rows = (who: typeof u1) => withTenant(app, who, async (tx) => ({ p: await tx.select({ id: schema.appPage.id }).from(schema.appPage), v: await tx.select().from(schema.appVersion) }))

test('thành viên space đọc được trang và bản; người space khác hoặc công ty khác không thấy', async () => {
  const a = await rows(u1)
  expect(a.p.map((x) => x.id)).toEqual([pageId]); expect(a.v).toHaveLength(1)
  for (const who of [u2, u3]) { const r = await rows(who); expect(r.p).toEqual([]); expect(r.v).toEqual([]) }
})

test('aris_app không insert, update, delete được hai bảng', async () => {
  await denied(withTenant(app, u1, (tx) => tx.insert(schema.appPage).values({ orgId: 'o1', spaceId: 's1', botId: 'b1', slug: 'len', title: 'x' })))
  await denied(withTenant(app, u1, (tx) => tx.insert(schema.appVersion).values({ pageId, orgId: 'o1', spaceId: 's1', n: 9, html: 'x', sha256: 'x', size: 1 })))
  await denied(withTenant(app, u1, (tx) => tx.update(schema.appPage).set({ title: 'sửa' })))
  await denied(withTenant(app, u1, (tx) => tx.update(schema.appVersion).set({ html: 'sửa' })))
  await denied(withTenant(app, u1, (tx) => tx.delete(schema.appPage)))
  await denied(withTenant(app, u1, (tx) => tx.delete(schema.appVersion)))
})

test('aris_app dùng được listPages/pageDetail, không đọc được password_hash', async () => {
  await sys.update(schema.appPage).set({ passwordHash: 'scrypt$bi-mat' }).where(eq(schema.appPage.id, pageId))
  const l = await withTenant(app, u1, (tx) => listPages(tx, 's1', {}))
  expect(l).toHaveLength(1)
  expect(l[0]!.page).toMatchObject({ id: pageId, hasPassword: true })
  expect(l[0]!.page).not.toHaveProperty('passwordHash')
  const d = await withTenant(app, u1, (tx) => pageDetail(tx, pageId))
  expect(d!.page.hasPassword).toBe(true); expect(d!.page).not.toHaveProperty('passwordHash'); expect(d!.versions).toHaveLength(1)
  await denied(withTenant(app, u1, (tx) => tx.execute(sql`select password_hash from app_page`)))
  await denied(withTenant(app, u1, (tx) => tx.select().from(schema.appPage)))
})
