import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, putConnection, runMigrations, schema, withTenant, type Db } from '../src/index.ts'
import { sql } from 'drizzle-orm'

const master = randomBytes(32)
const put = (p: Parameters<typeof putConnection>[2]) => sys.transaction((tx) => putConnection(tx, master, p))
let t: TestDatabase, sys: Db, app: Db
const ends: Array<() => Promise<void>> = []
let gmail = '', mine = ''
const asUser = <T>(userId: string, fn: Parameters<typeof withTenant<T>>[2], orgId = 'o1') => withTenant(app, { userId, orgId }, fn)
const rlsError = (e: unknown) => String((e as { cause?: { message?: string } })?.cause?.message ?? e)

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const a = createDb(t.ownerUrl), b = createDb(t.appUrl)
  sys = a.db; app = b.db; ends.push(() => a.pool.end(), () => b.pool.end())
  await sys.insert(schema.user).values(['minh', 'lan', 'quan', 'qt'].map((id) => ({ id, name: id, email: `${id}@x.vn` })))
  await sys.insert(schema.organization).values([{ id: 'o1', name: 'O1', slug: 'o1' }, { id: 'o2', name: 'O2', slug: 'o2' }])
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Kho', ownerId: 'minh' })
  await sys.insert(schema.spaceMember).values([
    { spaceId: 's1', userId: 'minh', orgId: 'o1', role: 'owner' }, { spaceId: 's1', userId: 'lan', orgId: 'o1', role: 'member' },
    { spaceId: 's1', userId: 'qt', orgId: 'o1', role: 'admin' },
  ])
  await sys.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await sys.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'minh', name: 'B1' })
  const cs = await sys.insert(schema.connector).values([
    { orgId: 'o1', kind: 'google_gmail', label: 'Gmail', createdBy: 'qt' },
    { orgId: 'o1', kind: 'mcp', label: 'Riêng của Lan', url: 'https://mcp.x.vn', ownerUserId: 'lan', createdBy: 'lan' },
    { orgId: 'o2', kind: 'google_gmail', label: 'Gmail O2', createdBy: 'x' },
  ]).returning()
  gmail = cs[0]!.id
  mine = (await put( { orgId: 'o1', connectorId: gmail, userId: 'lan', accountLabel: 'lan@x.vn', access: 'A', refresh: 'R', expiresAt: null, scopes: [] })).id
  await sys.insert(schema.botConnection).values({ botId: 'b1', connectorId: gmail, connectionId: mine, setBy: 'minh' })
})
afterAll(async () => { for (const e of ends) await e(); await t.drop() })

test('RLS: người chỉ đọc kết nối của mình; quản trị không đọc được kết nối người khác', async () => {
  expect(await asUser('quan', (tx) => tx.select().from(schema.connection))).toEqual([])
  expect(await asUser('qt', (tx) => tx.select().from(schema.connection))).toEqual([])
  expect((await asUser('lan', (tx) => tx.select().from(schema.connection))).map((r) => r.userId)).toEqual(['lan'])
})

test('RLS: kết nối chỉ ghi cho chính mình', async () => {
  const err = await asUser('quan', (tx) => tx.insert(schema.connection).values({ orgId: 'o1', connectorId: gmail, userId: 'lan' })).catch((e) => e)
  expect(rlsError(err)).toMatch(/row-level security/)
})

test('RLS: connector đọc theo công ty; nguồn thành viên tự thêm chỉ chủ nguồn thấy; không ghi được', async () => {
  expect((await asUser('quan', (tx) => tx.select().from(schema.connector))).map((r) => r.label)).toEqual(['Gmail'])
  expect((await asUser('lan', (tx) => tx.select().from(schema.connector))).map((r) => r.label).sort()).toEqual(['Gmail', 'Riêng của Lan'])
  expect((await asUser('qt', (tx) => tx.select().from(schema.connector))).map((r) => r.label)).toEqual(['Gmail'])
  const err = await asUser('qt', (tx) => tx.insert(schema.connector).values({ orgId: 'o1', kind: 'mcp', label: 'x', createdBy: 'qt' })).catch((e) => e)
  expect(String(err.cause?.message ?? err)).toMatch(/permission denied|row-level security/)
})

test('RLS: bot_connection đi theo bot, không ghi được; oauth_state không cấp cho aris_app', async () => {
  expect(await asUser('lan', (tx) => tx.select().from(schema.botConnection))).toHaveLength(1)
  expect(await asUser('quan', (tx) => tx.select().from(schema.botConnection))).toEqual([])
  const w = await asUser('lan', (tx) => tx.insert(schema.botConnection).values({ botId: 'b1', connectorId: gmail, connectionId: mine, setBy: 'lan' })).catch((e) => e)
  expect(String(w.cause?.message ?? w)).toMatch(/permission denied|row-level security/)
  const o = await asUser('lan', (tx) => tx.execute(sql`select * from oauth_state`)).catch((e) => e)
  expect(String(o.cause?.message ?? o)).toMatch(/permission denied/)
})
