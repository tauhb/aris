import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { canManageCredential, canRemoveCredential, createDb, runMigrations, schema, usableBySpace, withTenant, type Db } from '../src/index.ts'

const org = { spaceId: null, ownerId: 'u1' }, ha = { spaceId: 's-ha', ownerId: 'ha' }

test('usableBySpace: công ty dùng mọi nơi, riêng chỉ đúng space và khi công ty còn cho phép', () => {
  expect(usableBySpace(org, 's-chung', false)).toBe(true)
  expect(usableBySpace(ha, 's-ha', true)).toBe(true)
  expect(usableBySpace(ha, 's-chung', true)).toBe(false)
  expect(usableBySpace(ha, 's-ha', false)).toBe(false)
})

test('canManageCredential theo bảng quy tắc', () => {
  expect(canManageCredential(org, { userId: 'x', role: 'admin' })).toBe(true)
  expect(canManageCredential(org, { userId: 'u1', role: 'member' })).toBe(false)
  expect(canManageCredential(ha, { userId: 'ha', role: 'member' })).toBe(true)
  expect(canManageCredential(ha, { userId: 'x', role: 'owner' })).toBe(false)
})

test('admin xoá được nhà cung cấp riêng, thành viên khác thì không', () => {
  expect(canRemoveCredential(ha, { userId: 'x', role: 'admin' })).toBe(true)
  expect(canRemoveCredential(ha, { userId: 'x', role: 'member' })).toBe(false)
})

let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  for (const u of ['a', 'b']) {
    await sys.insert(schema.user).values({ id: u, name: u, email: `${u}@x.vn` })
    await sys.insert(schema.member).values({ id: `m${u}`, organizationId: 'o1', userId: u, role: 'member' })
    await sys.insert(schema.space).values({ id: `s${u}`, orgId: 'o1', name: 'Cá nhân', ownerId: u, isPersonal: true })
    await sys.insert(schema.spaceMember).values({ spaceId: `s${u}`, userId: u, orgId: 'o1', role: 'owner' })
  }
  const row = (id: string, ownerId: string, spaceId: string | null) => ({ id, orgId: 'o1', ownerId, spaceId, label: id, baseUrl: 'https://x.vn/v1', apiKey: 'k', models: ['m'] })
  await sys.insert(schema.modelCredential).values([row('cong-ty', 'a', null), row('rieng-a', 'a', 'sa'), row('rieng-b', 'b', 'sb')])
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

test('RLS: mỗi người chỉ đọc được của công ty và của mình', async () => {
  const ids = await withTenant(app, { userId: 'a', orgId: 'o1' }, (tx) => tx.select({ id: schema.modelCredential.id }).from(schema.modelCredential))
  expect(ids.map((x) => x.id).sort()).toEqual(['cong-ty', 'rieng-a'])
})

test('RLS: không tạo được nhà cung cấp gắn vào space cá nhân của người khác', async () => {
  await expect(withTenant(app, { userId: 'a', orgId: 'o1' }, (tx) => tx.insert(schema.modelCredential).values({ orgId: 'o1', ownerId: 'a', spaceId: 'sb', label: 'x', baseUrl: 'https://x.vn/v1', apiKey: 'k', models: ['m'] }))).rejects.toThrow()
})

test('xoá space thì xoá nhà cung cấp riêng của nó; công tắc mặc định bật', async () => {
  const [o] = await sys.select().from(schema.organization).where(eq(schema.organization.id, 'o1'))
  expect(o.allowPersonalProviders).toBe(true)
  await sys.delete(schema.space).where(eq(schema.space.id, 'sb'))
  expect(await sys.select().from(schema.modelCredential).where(eq(schema.modelCredential.id, 'rieng-b'))).toEqual([])
})
