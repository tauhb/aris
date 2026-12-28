import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, orgKeyFor, runMigrations, schema, withTenant, type Db } from '../src/index.ts'

const master = randomBytes(32)
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); const a = createDb(t.appUrl)
  sys = s.db; app = a.db; ends.push(() => s.pool.end(), () => a.pool.end())
  await sys.insert(schema.organization).values([{ id: 'o1', name: 'O1', slug: 'o1' }, { id: 'o2', name: 'O2', slug: 'o2' }])
})
afterAll(async () => { for (const e of ends) await e(); await t?.drop() })

test('orgKeyFor tạo khoá một lần, gọi lại và gọi đồng thời trả cùng khoá; công ty khác khoá khác', async () => {
  const [a, b] = await Promise.all([sys.transaction((tx) => orgKeyFor(tx, master, 'o1')), sys.transaction((tx) => orgKeyFor(tx, master, 'o1'))])
  expect(a.equals(b)).toBe(true)
  expect(a).toHaveLength(32)
  expect((await sys.transaction((tx) => orgKeyFor(tx, master, 'o1'))).equals(a)).toBe(true)
  expect((await sys.transaction((tx) => orgKeyFor(tx, master, 'o2'))).equals(a)).toBe(false)
  expect(await sys.select().from(schema.orgKey)).toHaveLength(2)
})

test('tenant cùng công ty lấy được khoá qua aris_org_key, đúng khoá hệ thống tạo', async () => {
  const k = await sys.transaction((tx) => orgKeyFor(tx, master, 'o1'))
  expect((await withTenant(app, { userId: 'x', orgId: 'o1' }, (tx) => orgKeyFor(tx, master, 'o1'))).equals(k)).toBe(true)
})

test('tenant công ty khác không lấy được khoá của o1 qua aris_org_key', async () => {
  await expect(withTenant(app, { userId: 'x', orgId: 'o2' }, (tx) => orgKeyFor(tx, master, 'o1'))).rejects.toThrow(/chưa có khoá công ty/)
})

test('tenant không tạo được khoá công ty khi chưa có', async () => {
  await sys.insert(schema.organization).values({ id: 'o3', name: 'O3', slug: 'o3' })
  await expect(withTenant(app, { userId: 'x', orgId: 'o3' }, (tx) => orgKeyFor(tx, master, 'o3'))).rejects.toThrow(/chưa có khoá công ty/)
  expect(await sys.select().from(schema.orgKey)).toHaveLength(2)
})
