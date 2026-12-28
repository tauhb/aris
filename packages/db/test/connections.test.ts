import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, type TestDatabase } from '@aris/testkit'
import { connectionTokens, createDb, GOOGLE_MCP_URLS, GOOGLE_SCOPES, listConnectionsOf, pickConnection, putConnection, runMigrations, schema, setBotConnection, type Db } from '../src/index.ts'

const master = randomBytes(32)
const put = (p: Parameters<typeof putConnection>[2]) => sys.transaction((tx) => putConnection(tx, master, p))
const tokens = (id: string) => sys.transaction((tx) => connectionTokens(tx, master, id))
let t: TestDatabase, sys: Db
const ends: Array<() => Promise<void>> = []
let gmail = '', lanConn = '', hotroConn = ''
const soon = new Date(Date.now() + 3600_000)

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); sys = s.db; ends.push(() => s.pool.end())
  await sys.insert(schema.user).values(['minh', 'lan', 'quan', 'hotro'].map((id) => ({ id, name: id, email: `${id}@x.vn` })))
  await sys.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await sys.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Kho', ownerId: 'minh' })
  await sys.insert(schema.bot).values([
    { id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'minh', name: 'B1' },
    { id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'minh', name: 'B2' },
  ])
  const [c] = await sys.insert(schema.connector).values({ orgId: 'o1', kind: 'google_gmail', label: 'Gmail', createdBy: 'minh' }).returning()
  gmail = c!.id
})
afterAll(async () => { for (const e of ends) await e(); await t.drop() })

test('putConnection mã hoá token, cùng người cùng nguồn thì ghi đè; connectionTokens giải đúng', async () => {
  const { id } = await put( { orgId: 'o1', connectorId: gmail, userId: 'lan', accountLabel: 'lan@x.vn', access: 'AT1', refresh: 'RT1', expiresAt: soon, scopes: ['gmail.readonly'] })
  lanConn = id
  const raw = await sys.select().from(schema.connection).where(eq(schema.connection.id, id))
  expect(raw[0]!.accessToken).not.toContain('AT1')
  expect(raw[0]!.refreshToken).not.toContain('RT1')
  expect(await tokens( id)).toMatchObject({ access: 'AT1', refresh: 'RT1' })
  const again = await put( { orgId: 'o1', connectorId: gmail, userId: 'lan', accountLabel: 'lan@x.vn', access: 'AT2', refresh: 'RT2', expiresAt: soon, scopes: [] })
  expect(again.id).toBe(id)
  expect((await tokens( id)).access).toBe('AT2')
  expect(await sys.select().from(schema.connection)).toHaveLength(1)
})

test('putConnection ghi đè đưa trạng thái về ok; refresh null giữ refresh cũ; không có access thì connectionTokens báo lỗi rõ', async () => {
  await sys.update(schema.connection).set({ status: 'needs_reauth' }).where(eq(schema.connection.id, lanConn))
  await put( { orgId: 'o1', connectorId: gmail, userId: 'lan', accountLabel: 'lan@x.vn', access: 'AT3', refresh: null, expiresAt: null, scopes: ['a'] })
  const [r] = await sys.select().from(schema.connection).where(eq(schema.connection.id, lanConn))
  expect(r!.status).toBe('ok')
  // Nối lại không có refresh token mới thì giữ refresh token cũ.
  expect(await tokens( lanConn)).toEqual({ access: 'AT3', refresh: 'RT2', expiresAt: null })
  const [co] = await sys.insert(schema.connector).values({ orgId: 'o1', kind: 'composio_app', label: 'Notion', composioApp: 'notion', createdBy: 'minh' }).returning()
  const [bare] = await sys.insert(schema.connection).values({ orgId: 'o1', connectorId: co!.id, userId: 'lan' }).returning()
  await expect(tokens( bare!.id)).rejects.toThrow(/không giữ token/)
})

test('listConnectionsOf trả kết nối của người, không lộ token', async () => {
  const rows = await sys.transaction((tx) => listConnectionsOf(tx, 'lan'))
  expect(rows.map((r) => r.connectorId).sort()).toHaveLength(2)
  expect(JSON.stringify(rows)).not.toMatch(/AT3|accessToken|refreshToken/)
  expect(rows[0]).toHaveProperty('accountLabel')
})

test('pickConnection: kết nối dùng chung của bot trước, rồi của người, không có thì null', async () => {
  expect(await sys.transaction((tx) => pickConnection(tx, { botId: 'b1', connectorId: gmail, personId: 'lan' }))).toMatchObject({ connectionId: lanConn, shared: false })
  hotroConn = (await put( { orgId: 'o1', connectorId: gmail, userId: 'hotro', accountLabel: 'hotro@x.vn', access: 'H', refresh: null, expiresAt: null, scopes: [] })).id
  await sys.transaction((tx) => setBotConnection(tx, { botId: 'b1', connectorId: gmail, connectionId: hotroConn, setBy: 'minh' }))
  expect(await sys.transaction((tx) => pickConnection(tx, { botId: 'b1', connectorId: gmail, personId: 'lan' }))).toMatchObject({ connectionId: hotroConn, shared: true })
  expect(await sys.transaction((tx) => pickConnection(tx, { botId: 'b2', connectorId: gmail, personId: 'quan' }))).toBeNull()
  // đặt lại thì ghi đè, vẫn một dòng
  await sys.transaction((tx) => setBotConnection(tx, { botId: 'b1', connectorId: gmail, connectionId: lanConn, setBy: 'minh' }))
  expect(await sys.select().from(schema.botConnection)).toHaveLength(1)
})

test('pickConnection trả kèm trạng thái để runtime báo nối lại; xoá kết nối thì bot_connection đi theo', async () => {
  await sys.update(schema.connection).set({ status: 'needs_reauth' }).where(eq(schema.connection.id, lanConn))
  expect(await sys.transaction((tx) => pickConnection(tx, { botId: 'b2', connectorId: gmail, personId: 'lan' }))).toMatchObject({ connectionId: lanConn, shared: false, status: 'needs_reauth' })
  expect(await sys.transaction((tx) => pickConnection(tx, { botId: 'b1', connectorId: gmail, personId: 'minh' }))).toMatchObject({ connectionId: lanConn, shared: true, status: 'needs_reauth' })
  await sys.delete(schema.connection).where(eq(schema.connection.id, lanConn))
  expect(await sys.select().from(schema.botConnection)).toEqual([])
})

test('hằng Google: hai nguồn dựng sẵn có scope và URL MCP', () => {
  expect(GOOGLE_SCOPES.google_gmail.length).toBeGreaterThan(0)
  expect(GOOGLE_SCOPES.google_calendar.length).toBeGreaterThan(0)
  expect(GOOGLE_MCP_URLS.google_gmail).toMatch(/^https:\/\//)
  expect(GOOGLE_MCP_URLS.google_calendar).toMatch(/^https:\/\//)
})

test('nối lại không có refresh token mới: giữ refresh token cũ; lần đầu không có thì null', async () => {
  const { id } = await put({ orgId: 'o1', connectorId: gmail, userId: 'quan', accountLabel: 'quan@x.vn', access: 'A1', refresh: 'R1', expiresAt: soon, scopes: [] })
  await put({ orgId: 'o1', connectorId: gmail, userId: 'quan', accountLabel: 'quan@x.vn', access: 'A2', refresh: null, expiresAt: soon, scopes: [] })
  expect(await tokens(id)).toMatchObject({ access: 'A2', refresh: 'R1' })
  await put({ orgId: 'o1', connectorId: gmail, userId: 'quan', accountLabel: 'quan@x.vn', access: 'A3', refresh: 'R3', expiresAt: soon, scopes: [] })
  expect(await tokens(id)).toMatchObject({ access: 'A3', refresh: 'R3' })
  await sys.delete(schema.connection).where(eq(schema.connection.id, id))
  const fresh = await put({ orgId: 'o1', connectorId: gmail, userId: 'quan', accountLabel: 'quan@x.vn', access: 'A4', refresh: null, expiresAt: soon, scopes: [] })
  expect(await tokens(fresh.id)).toMatchObject({ access: 'A4', refresh: null })
  await sys.delete(schema.connection).where(eq(schema.connection.id, fresh.id))
})
