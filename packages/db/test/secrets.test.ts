import { eq } from 'drizzle-orm'
import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, listSecrets, newWrappedSpaceKey, putSecret, revealSecret, runMigrations, secretValues, schema, withTenant, type Db } from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.user).values([{ id: 'u1', name: 'U1', email: 'u1@x.vn' }, { id: 'u2', name: 'U2', email: 'u2@x.vn' }])
  await sys.insert(schema.organization).values([{ id: 'o1', name: 'O1', slug: 'o1' }, { id: 'o2', name: 'O2', slug: 'o2' }])
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Cá nhân', ownerId: 'u1' })
  await sys.insert(schema.spaceMember).values({ spaceId: 's1', userId: 'u1', orgId: 'o1', role: 'owner' })
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris' })
  await sys.insert(schema.computer).values({ id: 'c1', orgId: 'o1', spaceId: 's1' })
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

test('bí mật mã hoá, liệt kê không lộ giá trị, đọc lại đúng, tên sai bị từ chối', async () => {
  await withTenant(app, { userId: 'u1', orgId: 'o1' }, (tx) => putSecret(tx, master, { spaceId: 's1', name: 'anphat/mat-khau', value: 'Bi-mat#2026', createdBy: 'u1' }))
  const [row] = await sys.select().from(schema.secret)
  expect(row.value).not.toContain('Bi-mat')
  const list = await withTenant(app, { userId: 'u1', orgId: 'o1' }, (tx) => listSecrets(tx, { spaceId: 's1' }))
  expect(list.map((x) => x.name)).toEqual(['anphat/mat-khau'])
  expect(JSON.stringify(list)).not.toContain('Bi-mat')
  expect(await sys.transaction((tx) => revealSecret(tx, master, { spaceId: 's1', name: 'anphat/mat-khau' }))).toBe('Bi-mat#2026')
  await withTenant(app, { userId: 'u1', orgId: 'o1' }, (tx) => putSecret(tx, master, { spaceId: 's1', name: 'anphat/mat-khau', value: 'Moi-2027', createdBy: 'u1' }))
  expect(await sys.transaction((tx) => revealSecret(tx, master, { spaceId: 's1', name: 'anphat/mat-khau' }))).toBe('Moi-2027')
  await expect(withTenant(app, { userId: 'u1', orgId: 'o1' }, (tx) => putSecret(tx, master, { spaceId: 's1', name: 'Tên Có Dấu', value: 'x', createdBy: 'u1' }))).rejects.toThrow()
  expect(await withTenant(app, { userId: 'u2', orgId: 'o2' }, (tx) => listSecrets(tx, { spaceId: 's1' }))).toEqual([])
})


test('secretValues trả mọi giá trị của space để kiểm rò rỉ, không đánh dấu đã dùng', async () => {
  await sys.transaction((tx) => putSecret(tx, master, { spaceId: 's1', name: 'anphat/otp-mau', value: '135790', createdBy: 'u1' }))
  const vals = await sys.transaction((tx) => secretValues(tx, master, { spaceId: 's1' }))
  expect(vals).toEqual(expect.arrayContaining(['135790']))
  const [row] = await sys.select().from(schema.secret).where(eq(schema.secret.name, 'anphat/otp-mau'))
  expect(row.lastUsedAt).toBeNull()
})
