// Lượt Theo dõi chỉ được đọc: thao tác ghi bị chặn trước khi gọi máy chủ, thiếu kết nối không đăng thẻ Nối.
import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createTestDatabase, startFakeMcp, type FakeMcp, type McpTool, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, putConnection, runMigrations, schema, WATCH_READONLY_TEXT, type Db } from '@aris/db'
import { Connectors } from '../../src/connectors/service.ts'
import { privateSession } from '../../src/session-key.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, gmail: FakeMcp, c: Connectors, connId: string
let seq = 0
const requests: unknown[] = []
const watching = new Set<string>()
const GMAIL_TOOLS: McpTool[] = [
  { name: 'search_messages', description: 'Tìm thư theo câu truy vấn Gmail', inputSchema: { type: 'object', properties: { q: { type: 'string' } } } },
  { name: 'send_message', description: 'Gửi một thư mới', inputSchema: { type: 'object', properties: { to: { type: 'string' } } } },
]
const session = privateSession('b1')
const sends = () => gmail.calls.filter((x) => x.name === 'send_message').length

async function call(name: string, runId: string, args: Record<string, unknown> = {}) {
  const toolCallId = `tc${++seq}`
  await c.resolveOp({ botId: 'b1', session, runId, toolCallId, name })
  return c.use('b1', session, runId, { name, args, toolCallId })
}

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const d = createDb(t.ownerUrl); db = d.db; end = () => d.pool.end()
  gmail = await startFakeMcp({ tools: GMAIL_TOOLS })
  await db.insert(schema.user).values({ id: 'u1', name: 'u1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.member).values({ id: 'm1', organizationId: 'o1', userId: 'u1', role: 'owner' })
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Chung', ownerId: 'u1' })
  await db.insert(schema.spaceMember).values({ spaceId: 's1', orgId: 'o1', userId: 'u1', role: 'owner' })
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.bot).values({ id: 'b1', orgId: 'o1', spaceId: 's1', ownerId: 'u1', name: 'Aris' })
  await db.insert(schema.connector).values({ id: 'cn-gmail', orgId: 'o1', kind: 'google_gmail', label: 'Gmail', createdBy: 'u1' })
  connId = (await db.transaction((tx) => putConnection(tx, master, { orgId: 'o1', connectorId: 'cn-gmail', userId: 'u1', accountLabel: 'u1@x.vn', access: 'AT-u1', refresh: null, expiresAt: new Date(Date.now() + 3_600_000), scopes: [] }))).id
  const net = { timeoutMs: 5000, maxBytes: 1 << 20, lookup: async () => ['127.0.0.1'], ca: gmail.ca, ports: [gmail.port], isBlocked: (ip: string) => ip !== '127.0.0.1', google: { mcpUrls: { google_gmail: `${gmail.url}/mcp` } } }
  c = new Connectors({
    db, master, net, redact: async () => (text: string) => text, taint: async () => {},
    connect: { request: async (...a: unknown[]) => { requests.push(a); return 'timeout' as never } },
    isWatchRun: (id) => watching.has(id),
  })
}, 120_000)
afterAll(async () => { await gmail?.close(); await end?.(); await t?.drop() })

test('lượt Theo dõi: gửi thư bị chặn, máy chủ không nhận; đọc vẫn đi qua', async () => {
  watching.add('wr1')
  const before = sends()
  const out = await call('gmail.send_message', 'wr1', { to: 'a@y.vn' })
  expect(out).toEqual({ ok: false, text: WATCH_READONLY_TEXT })
  expect(sends()).toBe(before)
  const read = await call('gmail.search_messages', 'wr1', { q: 'x' })
  expect(read.ok).toBe(true)
  expect(gmail.calls.at(-1)).toMatchObject({ name: 'search_messages' })
})

test('lượt thường: gửi thư không bị luật Theo dõi chặn', async () => {
  const before = sends()
  const out = await call('gmail.send_message', 'normal1', { to: 'a@y.vn' })
  expect(out.ok).toBe(true)
  expect(sends()).toBe(before + 1)
})

test('lượt Theo dõi, kết nối cần nối lại: không đăng thẻ Nối', async () => {
  watching.add('wr2')
  await db.update(schema.connection).set({ status: 'needs_reauth' }).where(eq(schema.connection.id, connId))
  try {
    requests.length = 0
    const out = await call('gmail.search_messages', 'wr2', { q: 'x' })
    expect(out).toEqual({ ok: false, text: 'Kết nối Google cần nối lại.' })
    expect(requests).toHaveLength(0)
    // Lượt thường vẫn đăng thẻ.
    await call('gmail.search_messages', 'normal2', { q: 'x' })
    expect(requests).toHaveLength(1)
  } finally {
    await db.update(schema.connection).set({ status: 'ok' }).where(eq(schema.connection.id, connId))
  }
})
