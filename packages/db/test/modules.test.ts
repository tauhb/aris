import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { botModules, createDb, ModuleGate, orgModules, runMigrations, schema, setFeature, type Db } from '../src/index.ts'

let t: TestDatabase, db: Db, end: () => Promise<void>
beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'S', ownerId: 'u1' })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'B', instructions: '', modelProvider: 'c', modelId: 'm' })
})
afterAll(async () => { await end(); await t.drop() })

test('mặc định: công ty và bot có mọi module', async () => {
  expect(Object.values(await orgModules(db, 'o1')).every(Boolean)).toBe(true)
  expect([...await botModules(db, 'b1')].sort()).toEqual(['apps', 'customer_care', 'email_channel', 'kb', 'office', 'tables', 'workflows'])
})

test('dòng bot_module ghi đè; công ty tắt thì bot không có dù có dòng bật', async () => {
  await db.insert(schema.botModule).values({ botId: 'b1', orgId: 'o1', spaceId: 's1', moduleKey: 'tables', enabled: false })
  expect((await botModules(db, 'b1')).has('tables')).toBe(false)
  await db.update(schema.botModule).set({ enabled: true })
  await db.transaction((tx) => setFeature(tx, { orgId: 'o1', key: 'tables', enabled: false, userId: 'u1' }))
  expect((await botModules(db, 'b1')).has('tables')).toBe(false)
  await db.transaction((tx) => setFeature(tx, { orgId: 'o1', key: 'tables', enabled: true, userId: 'u1' }))
  expect((await botModules(db, 'b1')).has('tables')).toBe(true)
})

test('bot không có: tập rỗng', async () => {
  expect((await botModules(db, 'khong-co')).size).toBe(0)
})

test('ModuleGate đệm theo ttl, invalidate xoá đệm của công ty', async () => {
  let now = new Date('2026-12-07T00:00:00Z')
  const g = new ModuleGate(db, () => now, 5_000)
  expect(await g.on('o1', 'kb')).toBe(true)
  await db.transaction((tx) => setFeature(tx, { orgId: 'o1', key: 'kb', enabled: false, userId: 'u1' }))
  expect(await g.on('o1', 'kb')).toBe(true)
  expect((await g.bot('b1')).has('kb')).toBe(true)
  g.invalidate('o1')
  expect(await g.on('o1', 'kb')).toBe(false)
  expect((await g.bot('b1')).has('kb')).toBe(false)
  await db.transaction((tx) => setFeature(tx, { orgId: 'o1', key: 'kb', enabled: true, userId: 'u1' }))
  now = new Date(now.getTime() + 6_000)
  expect(await g.on('o1', 'kb')).toBe(true)
})

test('ModuleGate: lần đọc công ty đang dở lúc invalidate không được đệm', async () => {
  await db.transaction((tx) => setFeature(tx, { orgId: 'o1', key: 'kb', enabled: true, userId: 'u1' }))
  const g = new ModuleGate(db, () => new Date('2026-12-07T00:00:00Z'), 5_000)
  const reading = g.org('o1')
  g.invalidate('o1')
  await reading
  await db.transaction((tx) => setFeature(tx, { orgId: 'o1', key: 'kb', enabled: false, userId: 'u1' }))
  expect(await g.on('o1', 'kb')).toBe(false)
  await db.transaction((tx) => setFeature(tx, { orgId: 'o1', key: 'kb', enabled: true, userId: 'u1' }))
})

test('ModuleGate: lần đọc bot đang dở lúc invalidate không được đệm', async () => {
  await db.insert(schema.bot).values({ id: 'b-gate', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'G', instructions: '', modelProvider: 'c', modelId: 'm' })
  const g = new ModuleGate(db, () => new Date('2026-12-07T00:00:00Z'), 5_000)
  const reading = g.bot('b-gate')
  g.invalidate('o1')
  expect((await reading).has('tables')).toBe(true)
  await db.insert(schema.botModule).values({ botId: 'b-gate', orgId: 'o1', spaceId: 's1', moduleKey: 'tables', enabled: false })
  expect((await g.bot('b-gate')).has('tables')).toBe(false)
})
