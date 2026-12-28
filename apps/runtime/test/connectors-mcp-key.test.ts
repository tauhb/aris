// Máy chủ MCP xác thực bằng khoá API: header đúng kiểu, khoá không đi sang origin khác, 401 không làm mới OAuth, không lộ khoá.
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:https'
import type { AddressInfo } from 'node:net'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { createDb, putConnection, runMigrations, schema, type Db } from '@aris/db'
import { createTestDatabase, selfSigned, startFakeMcp, type FakeMcp, type McpRequireHeader, type McpTool, type TestDatabase } from '@aris/testkit'
import { connectionSecrets, ConnectorError, withConnection, type ConnectorNet } from '../src/connectors/client.ts'
import { refreshToolsCache } from '../src/connectors/tools-cache.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>
const closers: Array<() => Promise<void> | void> = []
let n = 0
const TOOLS: McpTool[] = [{ name: 'search', description: 'Tìm', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }]
const KEY = 'sk-khoa-bi-mat/+=123'

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
}, 120_000)
afterAll(async () => { for (const c of closers) await c(); await end?.(); await t?.drop() })

const netFor = (...servers: Array<{ ca: string; port: number }>): ConnectorNet =>
  ({ timeoutMs: 5000, maxBytes: 1 << 20, lookup: async () => ['127.0.0.1'], ca: servers.map((s) => s.ca).join('\n'), ports: servers.map((s) => s.port), isBlocked: (ip) => ip !== '127.0.0.1' })
async function mcp(requireHeader: McpRequireHeader, o: { echoAuth?: boolean; failList?: string } = {}): Promise<FakeMcp> {
  const m = await startFakeMcp({ tools: TOOLS, requireHeader, ...o }); closers.push(m.close); return m
}
async function connection(url: string, keyAuth: { kind: 'bearer' | 'header'; headerName: string }, key = KEY): Promise<string> {
  const connectorId = `cn-${++n}`
  await db.insert(schema.connector).values({ id: connectorId, orgId: 'o1', kind: 'mcp', label: `Nguồn ${n}`, url, createdBy: 'u1', oauth: { keyAuth } })
  return (await db.transaction((tx) => putConnection(tx, master, { orgId: 'o1', connectorId, userId: 'u1', accountLabel: 'x', access: key, refresh: null, expiresAt: null, scopes: [] }))).id
}
const statusOf = async (id: string) => (await db.select({ s: schema.connection.status }).from(schema.connection).where(eq(schema.connection.id, id)))[0]!.s
const call = (id: string, net: ConnectorNet) => withConnection(db, master, net, id, (c) => c.callTool({ name: 'search', arguments: {} }))
async function rejection(p: Promise<unknown>): Promise<ConnectorError> {
  try { await p } catch (e) { return e as ConnectorError }
  throw new Error('lẽ ra phải lỗi')
}
const dump = (e: ConnectorError) => [String(e), e.message, e.stack, JSON.stringify(e)].join('\n')

test('kiểu bearer: gửi Authorization: Bearer <khoá>; liệt kê và gọi tool', async () => {
  const m = await mcp({ name: 'authorization', value: `Bearer ${KEY}` })
  const id = await connection(`${m.url}/mcp`, { kind: 'bearer', headerName: 'Authorization' })
  expect((await refreshToolsCache(db, master, netFor(m), id)).map((x) => x.name)).toEqual(['search'])
  await call(id, netFor(m))
  expect(m.calls.at(-1)!.auth).toBe(`Bearer ${KEY}`)
})

test('kiểu header tuỳ tên: gửi đúng header, không kèm Authorization', async () => {
  const m = await mcp({ name: 'X-API-Key', value: KEY })
  const id = await connection(`${m.url}/mcp`, { kind: 'header', headerName: 'X-API-Key' })
  await call(id, netFor(m))
  expect(m.seen.length).toBeGreaterThan(0)
  expect(m.seen.every((h) => h['x-api-key'] === KEY && h.authorization === undefined)).toBe(true)
})

test('401: needs_reauth, không gọi máy chủ OAuth nào; lần sau không gọi ra mạng', async () => {
  const require = { name: 'x-api-key', value: KEY }
  const m = await mcp(require)
  const id = await connection(`${m.url}/mcp`, { kind: 'header', headerName: 'X-API-Key' })
  require.value = 'khoa-moi'
  const e = await rejection(call(id, netFor(m)))
  expect(e.code).toBe('NEEDS_REAUTH')
  expect(dump(e)).not.toContain(KEY)
  expect(await statusOf(id)).toBe('needs_reauth')
  expect(m.seen).toHaveLength(1)
  expect((await rejection(call(id, netFor(m)))).code).toBe('NEEDS_REAUTH')
  expect(m.seen).toHaveLength(1)
})

/** Máy chủ trả `status` cho mọi yêu cầu, kèm header tuỳ chọn; thân chép lại header đã nhận. */
async function rawServer(status: number, location?: () => string) {
  const tls = selfSigned()
  const seen: Array<Record<string, unknown>> = []
  const srv = createServer(tls, (req, res) => {
    seen.push(req.headers)
    req.resume()
    res.writeHead(status, location ? { location: location() } : { 'content-type': 'text/plain' })
    res.end(`nhận: ${JSON.stringify(req.headers)}`)
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
  closers.push(() => new Promise<void>((r) => { srv.closeAllConnections(); srv.close(() => r()) }))
  const port = (srv.address() as AddressInfo).port
  return { url: `https://api.test.vn:${port}`, ca: tls.cert, port, seen }
}

test('chuyển hướng sang origin khác: bị từ chối, máy chủ đích không nhận yêu cầu nào (khoá không lộ)', async () => {
  const other = await rawServer(200)
  const first = await rawServer(307, () => `${other.url}/mcp`)
  for (const keyAuth of [{ kind: 'header' as const, headerName: 'X-API-Key' }, { kind: 'bearer' as const, headerName: 'Authorization' }]) {
    const id = await connection(`${first.url}/mcp`, keyAuth)
    const e = await rejection(call(id, netFor(first, other)))
    expect(dump(e)).not.toContain(KEY)
    expect(await statusOf(id)).toBe('ok')
  }
  expect(first.seen.length).toBeGreaterThan(0)
  expect(other.seen).toHaveLength(0)
})

test('403 không kèm insufficient_scope: không coi là khoá hỏng; lỗi chép header không lộ khoá', async () => {
  const s = await rawServer(403)
  const id = await connection(`${s.url}/mcp`, { kind: 'header', headerName: 'X-API-Key' })
  const e = await rejection(call(id, netFor(s)))
  expect(e.code).not.toBe('NEEDS_REAUTH')
  expect(dump(e)).not.toContain(KEY)
  expect(await statusOf(id)).toBe('ok')
})

test('máy chủ chép khoá vào lỗi và kết quả: che; connectionSecrets trả khoá', async () => {
  const m = await mcp({ name: 'authorization', value: `Bearer ${KEY}` }, { failList: `khoá sai: Bearer ${KEY}` })
  const id = await connection(`${m.url}/mcp`, { kind: 'bearer', headerName: 'Authorization' })
  const e = await rejection(refreshToolsCache(db, master, netFor(m), id))
  expect(dump(e)).not.toContain(KEY)
  expect(e.message).toContain('[đã che]')
  expect(await connectionSecrets(db, master, id)).toEqual([KEY])
})

test('cấu hình header cấm trong DB: không gửi gì', async () => {
  const m = await mcp({ name: 'host', value: 'x' })
  const id = await connection(`${m.url}/mcp`, { kind: 'header', headerName: 'Host' })
  expect((await rejection(call(id, netFor(m)))).code).toBe('UNSUPPORTED')
  expect(m.seen).toHaveLength(0)
})

/** Người dùng nhập khoá mới (cùng kết nối). `hold`: giữ giao dịch chừng ấy ms sau khi ghi, khoá hàng chưa nhả. */
function rekey(id: string, key: string, hold = 0): { written: Promise<void>; done: Promise<unknown> } {
  let wrote!: () => void
  const written = new Promise<void>((r) => { wrote = r })
  const done = db.transaction(async (tx) => {
    const [c] = await tx.select().from(schema.connection).where(eq(schema.connection.id, id))
    await putConnection(tx, master, { orgId: 'o1', connectorId: c!.connectorId, userId: 'u1', accountLabel: 'x', access: key, refresh: null, expiresAt: null, scopes: [] })
    wrote()
    if (hold) await new Promise((r) => setTimeout(r, hold))
  })
  return { written, done }
}
const NEW_KEY = 'sk-khoa-moi-456789'
/** Lời gọi tool mà khoá đổi giữa chừng: `before` chạy trước lần gọi đầu. Trả số lần fn chạy. */
function racing(id: string, net: ConnectorNet, before: () => Promise<unknown>) {
  const count = { runs: 0 }
  const p = withConnection(db, master, net, id, async (c) => {
    if (count.runs++ === 0) await before()
    return c.callTool({ name: 'search', arguments: {} })
  })
  return { p, count }
}

test('khoá đổi giữa lúc gọi rồi 401: chạy lại đúng một lần bằng khoá mới, kết nối vẫn ok', async () => {
  const require = { name: 'x-api-key', value: KEY }
  const m = await mcp(require)
  const id = await connection(`${m.url}/mcp`, { kind: 'header', headerName: 'X-API-Key' })
  const { p, count } = racing(id, netFor(m), async () => { require.value = NEW_KEY; await rekey(id, NEW_KEY).done })
  await p
  expect(count.runs).toBe(2)
  expect(m.seen.at(-1)!['x-api-key']).toBe(NEW_KEY)
  expect(await statusOf(id)).toBe('ok')
})

test('khoá mới đang ghi dở (giữ khoá hàng) lúc 401: chờ, không đánh hỏng khoá mới', async () => {
  const require = { name: 'x-api-key', value: KEY }
  const m = await mcp(require)
  const id = await connection(`${m.url}/mcp`, { kind: 'header', headerName: 'X-API-Key' })
  let done: Promise<unknown> = Promise.resolve()
  const { p } = racing(id, netFor(m), async () => { require.value = NEW_KEY; const w = rekey(id, NEW_KEY, 700); done = w.done; await w.written })
  await p
  await done
  expect(await statusOf(id)).toBe('ok')
})

test('khoá mới cũng sai: chỉ thử lại một lần rồi needs_reauth', async () => {
  const require = { name: 'x-api-key', value: KEY }
  const m = await mcp(require)
  const id = await connection(`${m.url}/mcp`, { kind: 'header', headerName: 'X-API-Key' })
  const { p, count } = racing(id, netFor(m), async () => { require.value = 'khong-ai-co'; await rekey(id, NEW_KEY).done })
  expect((await rejection(p)).code).toBe('NEEDS_REAUTH')
  expect(count.runs).toBe(1)
  expect(await statusOf(id)).toBe('needs_reauth')
})

test('tools/call đã qua chuyển hướng rồi 401: không chạy lại dù khoá đã đổi', async () => {
  const tls = selfSigned()
  let redirected = 0
  const srv = createServer(tls, (req, res) => {
    let body = ''
    req.on('data', (c: Buffer) => { body += c.toString() })
    req.on('end', () => {
      if (req.url === '/sau') { res.writeHead(401); return void res.end() }
      const msg = JSON.parse(body) as { id?: number; method: string }
      if (msg.id === undefined) { res.writeHead(202); return void res.end() }
      if (msg.method === 'tools/call') { redirected++; res.writeHead(307, { location: '/sau' }); return void res.end() }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'x', version: '1' } } }))
    })
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
  closers.push(() => new Promise<void>((r) => { srv.closeAllConnections(); srv.close(() => r()) }))
  const port = (srv.address() as AddressInfo).port
  const id = await connection(`https://api.test.vn:${port}/mcp`, { kind: 'header', headerName: 'X-API-Key' })
  const { p, count } = racing(id, netFor({ ca: tls.cert, port }), () => rekey(id, NEW_KEY).done)
  const e = await rejection(p)
  expect(e).toMatchObject({ code: 'NEEDS_REAUTH', passed: true })
  expect([count.runs, redirected]).toEqual([1, 1])
  expect(await statusOf(id)).toBe('ok')
})

test.each([
  ['bị ngắt', (id: string) => db.delete(schema.connection).where(eq(schema.connection.id, id))],
  ['bị thu hồi', (id: string) => db.update(schema.connection).set({ status: 'revoked', accessToken: null }).where(eq(schema.connection.id, id))],
])('kết nối %s trong lúc gọi rồi 401: NEEDS_REAUTH', async (_, drop) => {
  const require = { name: 'x-api-key', value: KEY }
  const m = await mcp(require)
  const id = await connection(`${m.url}/mcp`, { kind: 'header', headerName: 'X-API-Key' })
  const { p } = racing(id, netFor(m), async () => { require.value = 'khac'; await drop(id) })
  expect((await rejection(p)).code).toBe('NEEDS_REAUTH')
})
