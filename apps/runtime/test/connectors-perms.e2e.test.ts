// Quyền của kết nối dùng chung của công ty (5D): tool ngoài quyền không hiện ở find_tool và bị chặn khi gọi, đọc thẳng DB mỗi lượt.
import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { createTestDatabase, startFakeMcp, type FakeMcp, type McpTool, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, putConnection, runMigrations, schema, type Db } from '@aris/db'
import { Connectors } from '../src/connectors/service.ts'
import { privateSession } from '../src/session-key.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, gmail: FakeMcp, c: Connectors, adminConn: string
let seq = 0

const GMAIL_TOOLS: McpTool[] = [
  { name: 'search_messages', description: 'Tìm thư theo câu truy vấn Gmail', inputSchema: { type: 'object', properties: { q: { type: 'string' } } } },
  { name: 'send_message', description: 'Gửi một thư mới', inputSchema: { type: 'object', properties: { to: { type: 'string' } } } },
]
const session = privateSession('b2')
const sends = () => gmail.calls.filter((x) => x.name === 'send_message').length

/** Như runtime: cửa duyệt (resolveOp) rồi use_tool cho cùng mã lời gọi. */
async function call(name: string, args: Record<string, unknown> = {}) {
  const runId = `r${++seq}`, toolCallId = `tc${seq}`
  const op = await c.resolveOp({ botId: 'b2', session, runId, toolCallId, name })
  const out = await c.use('b2', session, runId, { name, args, toolCallId })
  return { op, out }
}
const find = async () => JSON.parse(await c.find('b2', session, undefined, { connector: 'gmail' })) as { results: Array<{ name: string }>; unavailable?: string[] }

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const d = createDb(t.ownerUrl); db = d.db; end = () => d.pool.end()
  gmail = await startFakeMcp({ tools: GMAIL_TOOLS })
  for (const [id, email] of [['u1', 'quantri@x.vn'], ['u2', 'lan@x.vn']]) await db.insert(schema.user).values({ id: id!, name: id!, email: email! })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.member).values([{ id: 'm1', organizationId: 'o1', userId: 'u1', role: 'owner' }, { id: 'm2', organizationId: 'o1', userId: 'u2', role: 'member' }])
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Chung', ownerId: 'u1' })
  await db.insert(schema.spaceMember).values([{ spaceId: 's1', orgId: 'o1', userId: 'u1', role: 'owner' }, { spaceId: 's1', orgId: 'o1', userId: 'u2', role: 'member' }])
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  // Bot của thành viên Lan (chưa nối Gmail).
  await db.insert(schema.bot).values({ id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'u2', name: 'Bot Lan' })
  await db.insert(schema.connector).values({ id: 'cn-gmail', orgId: 'o1', kind: 'google_gmail', label: 'Gmail', createdBy: 'u1' })
  adminConn = (await db.transaction((tx) => putConnection(tx, master, { orgId: 'o1', connectorId: 'cn-gmail', userId: 'u1', accountLabel: 'chung@x.vn', access: 'AT-chung', refresh: null, expiresAt: new Date(Date.now() + 3_600_000), scopes: [] }))).id
  const net = { timeoutMs: 5000, maxBytes: 1 << 20, lookup: async () => ['127.0.0.1'], ca: gmail.ca, ports: [gmail.port], isBlocked: (ip: string) => ip !== '127.0.0.1', google: { mcpUrls: { google_gmail: `${gmail.url}/mcp` } } }
  c = new Connectors({ db, master, net, redact: async () => (text: string) => text, taint: async () => {} })
}, 120_000)
afterAll(async () => { await gmail?.close(); await end?.(); await t?.drop() })

beforeEach(async () => {
  // Kết nối dùng chung của quản trị: toàn công ty, chỉ đọc. Lan chưa nối, công tắc tắt.
  await db.update(schema.connection).set({ shared: true, permissions: ['read'], connectionAll: true, disabledAt: null, toolsCache: null, toolsFetchedAt: null }).where(eq(schema.connection.id, adminConn))
  await db.delete(schema.connection).where(eq(schema.connection.userId, 'u2'))
  await db.update(schema.bot).set({ connectorsOnlyAssigned: false }).where(eq(schema.bot.id, 'b2'))
})

test('chỉ đọc: find_tool có search_messages, không có send_message; gọi gửi bị chặn, máy chủ không nhận tools/call', async () => {
  const names = (await find()).results.map((r) => r.name)
  expect(names).toContain('gmail.search_messages')
  expect(names).not.toContain('gmail.send_message')
  const before = sends()
  const { op, out } = await call('gmail.send_message', { to: 'khach@y.vn' })
  expect(op).toMatchObject({ callable: false })
  expect(out.ok).toBe(false)
  expect(out.text.startsWith('[CONNECTOR_DENIED]')).toBe(true)
  expect(out.text).toBe('[CONNECTOR_DENIED] Kết nối Gmail của công ty chỉ cho chỉ đọc, không cho thao tác send_message.')
  expect(sends()).toBe(before)
  // Đọc vẫn gọi được, bằng kết nối dùng chung.
  const read = await call('gmail.search_messages', { q: 'x' })
  expect(read.out).toMatchObject({ ok: true })
  expect(gmail.calls.at(-1)).toMatchObject({ name: 'search_messages', auth: 'Bearer AT-chung' })
  // Gợi ý tên gần nhất không lộ tool ngoài quyền.
  const typo = await call('gmail.send_mesage', {})
  expect(typo.out.text).not.toContain('send_message')
})

test('đổi quyền giữa hai lượt: lượt sau gọi được (đọc thẳng DB, không lưu sẵn)', async () => {
  expect((await call('gmail.send_message', { to: 'a@y.vn' })).out.text).toMatch(/^\[CONNECTOR_DENIED\]/)
  await db.update(schema.connection).set({ permissions: ['read', 'send'] }).where(eq(schema.connection.id, adminConn))
  expect((await find()).results.map((r) => r.name)).toContain('gmail.send_message')
  const before = sends()
  const { op, out } = await call('gmail.send_message', { to: 'b@y.vn' })
  expect(op).toMatchObject({ callable: true })
  expect(out).toMatchObject({ ok: true })
  expect(sends()).toBe(before + 1)
})

test('bản lưu thao tác cũ nói send_message là đọc nhưng bảng Gmail nói gửi: vẫn chặn', async () => {
  await db.update(schema.connection).set({ toolsCache: { tools: [{ name: 'search_messages', kind: 'read' }, { name: 'send_message', kind: 'read' }], fetchedAt: new Date().toISOString() }, toolsFetchedAt: new Date() }).where(eq(schema.connection.id, adminConn))
  expect((await find()).results.map((r) => r.name)).toEqual(['gmail.search_messages'])
  const before = sends()
  const { op, out } = await call('gmail.send_message', { to: 'c@y.vn' })
  expect(op).toMatchObject({ callable: false })
  expect(out.text).toMatch(/^\[CONNECTOR_DENIED\]/)
  expect(sends()).toBe(before)
})

test('kết nối của chính người nhắn (không phải dùng chung): send_message gọi được', async () => {
  await db.transaction((tx) => putConnection(tx, master, { orgId: 'o1', connectorId: 'cn-gmail', userId: 'u2', accountLabel: 'lan@x.vn', access: 'AT-lan', refresh: null, expiresAt: new Date(Date.now() + 3_600_000), scopes: [] }))
  expect((await find()).results.map((r) => r.name)).toContain('gmail.send_message')
  const { op, out } = await call('gmail.send_message', { to: 'd@y.vn' })
  expect(op).toMatchObject({ callable: true })
  expect(out).toMatchObject({ ok: true })
  expect(gmail.calls.at(-1)).toMatchObject({ name: 'send_message', auth: 'Bearer AT-lan' })
})

test('quản trị tắt kết nối dùng chung giữa lúc duyệt và lúc gọi: CHANGED, không gọi', async () => {
  const runId = 'r-tat', toolCallId = 'tc-tat', name = 'gmail.search_messages'
  expect(await c.resolveOp({ botId: 'b2', session, runId, toolCallId, name })).toMatchObject({ callable: true })
  await db.update(schema.connection).set({ disabledAt: new Date() }).where(eq(schema.connection.id, adminConn))
  const before = gmail.calls.length
  const out = await c.use('b2', session, runId, { name, args: { q: 'tat' }, toolCallId })
  expect(out).toMatchObject({ ok: false, text: expect.stringContaining('đã đổi từ lúc kiểm duyệt') })
  expect(gmail.calls.length).toBe(before)
})

test('công tắc "Chỉ dùng kết nối được gán" bật, chưa gán: find_tool không có Gmail, use_tool báo không có thao tác', async () => {
  await db.update(schema.bot).set({ connectorsOnlyAssigned: true }).where(eq(schema.bot.id, 'b2'))
  const f = await find()
  expect(f.results).toEqual([])
  expect(f.unavailable ?? []).toEqual([])
  const before = gmail.calls.length
  const { op, out } = await call('gmail.search_messages', { q: 'x' })
  expect(op).toMatchObject({ callable: false })
  expect(out).toMatchObject({ ok: false, text: expect.stringContaining('Không có thao tác gmail.search_messages') })
  expect(gmail.calls.length).toBe(before)
})

test('thu hẹp quyền trên cùng kết nối giữa lúc duyệt và lúc gọi: chặn bằng CONNECTOR_DENIED, không gọi', async () => {
  await db.update(schema.connection).set({ permissions: ['read', 'send'] }).where(eq(schema.connection.id, adminConn))
  const runId = 'r-hep', toolCallId = 'tc-hep', name = 'gmail.send_message'
  expect(await c.resolveOp({ botId: 'b2', session, runId, toolCallId, name })).toMatchObject({ callable: true })
  await db.update(schema.connection).set({ permissions: ['read'] }).where(eq(schema.connection.id, adminConn))
  const before = sends()
  const out = await c.use('b2', session, runId, { name, args: { to: 'hep@y.vn' }, toolCallId })
  expect(out).toEqual({ ok: false, text: '[CONNECTOR_DENIED] Kết nối Gmail của công ty chỉ cho chỉ đọc, không cho thao tác send_message.' })
  expect(sends()).toBe(before)
})
