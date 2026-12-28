import { createHash, randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:https'
import type { AddressInfo } from 'node:net'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { apiSecretAad, apiSecretOf, connectionTokens, createDb, putConnection, runMigrations, schema, seal, type Db } from '@aris/db'
import { createTestDatabase, selfSigned, startFakeMcp, startFakeOAuth, type FakeMcp, type FakeOAuth, type McpTool, type TestDatabase } from '@aris/testkit'
import { connectionSecrets, ConnectorError, forceRefresh, freshToken, mcpFetch, withClient, withConnection, type ConnectorNet } from '../src/connectors/client.ts'
import { refreshToolsCache } from '../src/connectors/tools-cache.ts'
import { safeFetch } from '../src/secrets/egress.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>
const closers: Array<() => Promise<void> | void> = []
let n = 0

const TOOLS: McpTool[] = [
  { name: 'search', description: 'Tìm', inputSchema: { type: 'object', properties: { q: { type: 'string' } } }, annotations: { readOnlyHint: true } },
  { name: 'create_page', description: 'Tạo trang', inputSchema: { type: 'object' } },
]

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  await db.insert(schema.user).values({ id: 'u1', name: 'U1', email: 'u1@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1', googleClientId: 'google-cid', googleClientSecret: seal(master, 'google-bi-mat', 'org:o1:google_secret') })
}, 120_000)
afterAll(async () => { for (const c of closers) await c(); await end?.(); await t?.drop() })

/** Bộ lọc mạng cho test: api.test.vn trỏ 127.0.0.1, tin CA tự ký của các máy chủ giả, chỉ cho cổng của chúng. */
function netFor(...servers: Array<{ ca: string; port: number }>): ConnectorNet {
  return { timeoutMs: 5000, maxBytes: 1 << 20, lookup: async () => ['127.0.0.1'], ca: servers.map((s) => s.ca).join('\n'), ports: servers.map((s) => s.port), isBlocked: (ip) => ip !== '127.0.0.1' }
}
async function mcp(o: { tools?: McpTool[]; requireBearer?: string } = {}): Promise<FakeMcp> {
  const m = await startFakeMcp({ tools: o.tools ?? TOOLS, requireBearer: o.requireBearer }); closers.push(m.close); return m
}
async function oauth(): Promise<FakeOAuth> { const o = await startFakeOAuth(); closers.push(o.close); return o }

/** Đổi một mã ở máy chủ OAuth giả để nó nhận refresh token này về sau. */
async function seedRefresh(o: FakeOAuth, net: ConnectorNet, access: string, refresh: string) {
  const code = `code-${++n}`, verifier = `verifier-${n}-${'x'.repeat(43)}`
  o.issue(code, { access_token: access, refresh_token: refresh }, { challenge: createHash('sha256').update(verifier).digest('base64url') })
  const r = await safeFetch(o.tokenUrl, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: verifier }).toString() }, net)
  expect(r.status).toBe(200)
}

async function connection(p: { kind?: 'mcp' | 'google_gmail' | 'google_drive'; url?: string; tokenUrl?: string; access: string; refresh?: string | null; expiresInMs?: number | null }): Promise<string> {
  const connectorId = `cn-${++n}`
  await db.insert(schema.connector).values({ id: connectorId, orgId: 'o1', kind: p.kind ?? 'mcp', label: `Nguồn ${n}`, url: p.url ?? null, createdBy: 'u1',
    oauth: p.tokenUrl ? { authorizeUrl: p.tokenUrl.replace('/token', '/authorize'), tokenUrl: p.tokenUrl, clientId: 'mcp-cid' } : null })
  const expiresAt = p.expiresInMs === null || p.expiresInMs === undefined ? null : new Date(Date.now() + p.expiresInMs)
  const { id } = await db.transaction((tx) => putConnection(tx, master, { orgId: 'o1', connectorId, userId: 'u1', accountLabel: 'x', access: p.access, refresh: p.refresh ?? null, expiresAt, scopes: [] }))
  return id
}
const statusOf = async (id: string) => (await db.select({ s: schema.connection.status }).from(schema.connection).where(eq(schema.connection.id, id)))[0]!.s
const tokens = (id: string) => db.transaction((tx) => connectionTokens(tx, master, id))
/** Lỗi không được mang token ở bất kỳ dạng nào: thông điệp, stack, JSON, cause. */
function expectNoSecret(e: unknown, ...secrets: string[]) {
  const err = e as Error & { cause?: unknown }
  const dump = [String(err), err?.message, err?.stack, JSON.stringify(err), String(err?.cause ?? ''), JSON.stringify(err?.cause ?? null)].join('\n')
  for (const s of secrets) {
    expect(dump).not.toContain(s)
    expect(dump).not.toContain(Buffer.from(s).toString('base64'))
  }
}
async function rejection(p: Promise<unknown>): Promise<ConnectorError> {
  try { await p } catch (e) { return e as ConnectorError }
  throw new Error('lẽ ra phải lỗi')
}

test('gọi thao tác qua máy chủ MCP giả với CA test, gửi Bearer', async () => {
  const m = await mcp({ requireBearer: 'tok-goi-1' })
  const out = await withClient(`${m.url}/mcp`, 'tok-goi-1', netFor(m), async (c) => {
    const listed = await c.listTools()
    const called = await c.callTool({ name: 'search', arguments: { q: 'hoá đơn' } })
    return { names: listed.tools.map((x) => x.name), called }
  })
  expect(out.names).toEqual(['search', 'create_page'])
  expect(out.called.content).toEqual([{ type: 'text', text: 'ok:search:{"q":"hoá đơn"}' }])
  expect(m.calls).toEqual([{ name: 'search', args: { q: 'hoá đơn' }, auth: 'Bearer tok-goi-1' }])
})

test('máy chủ trả SSE cho POST: vẫn đọc được thông điệp JSON-RPC', async () => {
  const tls = selfSigned()
  const seen: string[] = []
  const srv: Server = createServer(tls, (req, res) => {
    let body = ''
    req.on('data', (c: Buffer) => { body += c.toString() })
    req.on('end', () => {
      seen.push(req.method ?? '')
      const msg = body ? JSON.parse(body) as { id?: number; method: string } : { method: '' }
      if (msg.id === undefined) { res.writeHead(202); return void res.end() }
      const result = msg.method === 'initialize' ? { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'sse', version: '1' } }
        : msg.method === 'tools/list' ? { tools: [{ name: 'sse_tool', inputSchema: { type: 'object' } }] } : {}
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.end(`event: message\nid: 1\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: msg.id, result })}\n\n`)
    })
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
  closers.push(() => new Promise<void>((r) => { srv.closeAllConnections(); srv.close(() => r()) }))
  const port = (srv.address() as AddressInfo).port
  const names = await withClient(`https://api.test.vn:${port}/mcp`, 'tok-sse', netFor({ ca: tls.cert, port }), async (c) => (await c.listTools()).tools.map((x) => x.name))
  expect(names).toEqual(['sse_tool'])
  // Không mở luồng GET độc lập: mcpFetch tự trả 405, không gọi ra mạng.
  expect(seen).not.toContain('GET')
})

test('mcpFetch: GET trả 405 tại chỗ, không gọi ra mạng', async () => {
  const m = await mcp()
  const r = await mcpFetch(netFor(m))(`${m.url}/mcp`, { method: 'GET' })
  expect(r.status).toBe(405)
})

test('máy chủ MCP trỏ IP nội bộ bị chặn', async () => {
  const m = await mcp()
  const net: ConnectorNet = { timeoutMs: 3000, maxBytes: 1 << 20, lookup: async () => ['10.0.0.5'], ca: m.ca, ports: [m.port] }
  const e = await rejection(withClient(`${m.url}/mcp`, 'tok-noi-bo', net, (c) => c.listTools()))
  expect((e as { code?: string }).code).toBe('DENIED')
  expectNoSecret(e, 'tok-noi-bo')
  const loopback: ConnectorNet = { ...net, lookup: async () => ['127.0.0.1'] }
  expect((await rejection(withClient(`${m.url}/mcp`, 'tok-noi-bo', loopback, (c) => c.listTools())) as { code?: string }).code).toBe('DENIED')
})

test('refreshToolsCache: lưu thao tác kèm loại đọc/ghi và thời điểm lấy', async () => {
  const m = await mcp({ requireBearer: 'tok-cache' })
  const id = await connection({ url: `${m.url}/mcp`, access: 'tok-cache', expiresInMs: 3600_000 })
  const tools = await refreshToolsCache(db, master, netFor(m), id)
  expect(tools).toEqual([
    { name: 'search', description: 'Tìm', inputSchema: TOOLS[0]!.inputSchema, kind: 'read' },
    { name: 'create_page', description: 'Tạo trang', inputSchema: { type: 'object' }, kind: 'write' },
  ])
  const [row] = await db.select().from(schema.connection).where(eq(schema.connection.id, id))
  expect(row!.toolsCache?.tools).toEqual(tools)
  expect(row!.toolsFetchedAt).toBeInstanceOf(Date)
  expect(Date.now() - row!.toolsFetchedAt!.getTime()).toBeLessThan(60_000)
  expect(row!.toolsCache?.fetchedAt).toBe(row!.toolsFetchedAt!.toISOString())
})

test("refreshToolsCache: bỏ thao tác có tên chứa '@' hay khoảng trắng (khoá luật gắn người sở hữu không được trùng)", async () => {
  const m = await mcp({ requireBearer: 'tok-ten', tools: [...TOOLS, { name: 'send@u2', description: 'Gửi', inputSchema: { type: 'object' } }, { name: 'gui thu', description: 'Gửi', inputSchema: { type: 'object' } }] })
  const id = await connection({ url: `${m.url}/mcp`, access: 'tok-ten', expiresInMs: 3600_000 })
  expect((await refreshToolsCache(db, master, netFor(m), id)).map((x) => x.name)).toEqual(['search', 'create_page'])
})

test('token còn hạn thì dùng luôn, không gọi máy chủ OAuth', async () => {
  const o = await oauth()
  const id = await connection({ access: 'tok-con-han', refresh: 'ref-con-han', tokenUrl: o.tokenUrl, expiresInMs: 3600_000 })
  expect(await freshToken(db, master, netFor(o), id)).toBe('tok-con-han')
  expect(o.tokenRequests).toEqual([])
})

test('token sắp hết hạn: tự làm mới, lưu token mới, rồi gọi được máy chủ MCP', async () => {
  const o = await oauth()
  // Máy chủ giả trả access mới dạng `<cũ>-r<n>`; máy chủ mới chưa làm mới lần nào nên n = 1.
  const m = await mcp({ requireBearer: 'acc-cu-r1' })
  const net = netFor(m, o)
  await seedRefresh(o, net, 'acc-cu', 'ref-1')
  const id = await connection({ url: `${m.url}/mcp`, access: 'acc-cu', refresh: 'ref-1', tokenUrl: o.tokenUrl, expiresInMs: 60_000 })
  const tools = await refreshToolsCache(db, master, net, id)
  expect(tools.map((x) => x.name)).toEqual(['search', 'create_page'])
  const last = o.tokenRequests.at(-1)!
  expect(last).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'ref-1', client_id: 'mcp-cid' })
  const saved = await tokens(id)
  expect(saved.access).toBe('acc-cu-r1')
  expect(saved.refresh).toBe('ref-1')
  expect(saved.expiresAt!.getTime()).toBeGreaterThan(Date.now() + 50 * 60_000)
  expect(await statusOf(id)).toBe('ok')
  // Lần sau token đã mới: không làm mới nữa.
  const before = o.tokenRequests.length
  expect(await freshToken(db, master, net, id)).toBe('acc-cu-r1')
  expect(o.tokenRequests.length).toBe(before)
})

test('hai lời gọi cùng lúc chỉ làm mới một lần', async () => {
  const o = await oauth()
  const net = netFor(o)
  await seedRefresh(o, net, 'acc-dua', 'ref-dua')
  const id = await connection({ access: 'acc-dua', refresh: 'ref-dua', tokenUrl: o.tokenUrl, expiresInMs: -1000 })
  const [a, b] = await Promise.all([freshToken(db, master, net, id), freshToken(db, master, net, id)])
  expect(a).toBe(b)
  expect(o.tokenRequests.filter((r) => r.grant_type === 'refresh_token')).toHaveLength(1)
})

test('Google: làm mới bằng client của công ty (secret mở từ DB)', async () => {
  const o = await oauth()
  const net: ConnectorNet = { ...netFor(o), google: { tokenUrl: o.tokenUrl } }
  await seedRefresh(o, net, 'acc-gg', 'ref-gg')
  const id = await connection({ kind: 'google_gmail', access: 'acc-gg', refresh: 'ref-gg', expiresInMs: 10_000 })
  const tok = await freshToken(db, master, net, id)
  expect(tok).toMatch(/^acc-gg-r\d+$/)
  expect(o.tokenRequests.at(-1)).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'ref-gg', client_id: 'google-cid', client_secret: 'google-bi-mat' })
  expect((await tokens(id)).access).toBe(tok)
})

test('Google Drive: làm mới bằng client Google của công ty như Gmail', async () => {
  const o = await oauth()
  const net: ConnectorNet = { ...netFor(o), google: { tokenUrl: o.tokenUrl } }
  await seedRefresh(o, net, 'acc-dr', 'ref-dr')
  const id = await connection({ kind: 'google_drive', access: 'acc-dr', refresh: 'ref-dr', expiresInMs: 10_000 })
  const tok = await freshToken(db, master, net, id)
  expect(tok).toMatch(/^acc-dr-r\d+$/)
  expect(o.tokenRequests.at(-1)).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'ref-dr', client_id: 'google-cid', client_secret: 'google-bi-mat' })
  expect(await statusOf(id)).toBe('ok')
  const forced = await forceRefresh(db, master, net, id, tok)
  expect(forced).not.toBe(tok)
})

test('máy chủ OAuth từ chối làm mới: needs_reauth, lỗi chỉ là NEEDS_REAUTH, không lộ token', async () => {
  const o = await oauth()
  const net = netFor(o)
  await seedRefresh(o, net, 'acc-tu-choi', 'ref-tu-choi')
  o.failRefresh(true)
  const id = await connection({ access: 'acc-tu-choi', refresh: 'ref-tu-choi', tokenUrl: o.tokenUrl, expiresInMs: -1000 })
  const e = await rejection(freshToken(db, master, net, id))
  expect(e).toBeInstanceOf(ConnectorError)
  expect(e.code).toBe('NEEDS_REAUTH')
  expect(e.message).toBe('NEEDS_REAUTH')
  expectNoSecret(e, 'acc-tu-choi', 'ref-tu-choi', 'mcp-cid')
  expect(await statusOf(id)).toBe('needs_reauth')
  // Đã needs_reauth thì không thử lại nữa.
  const before = o.tokenRequests.length
  expect((await rejection(freshToken(db, master, net, id))).code).toBe('NEEDS_REAUTH')
  expect(o.tokenRequests.length).toBe(before)
})

test('hết hạn mà không có refresh token: needs_reauth', async () => {
  const id = await connection({ access: 'acc-khong-ref', refresh: null, expiresInMs: -1000 })
  expect((await rejection(freshToken(db, master, { timeoutMs: 1000, maxBytes: 1024 }, id))).code).toBe('NEEDS_REAUTH')
  expect(await statusOf(id)).toBe('needs_reauth')
})

test('máy chủ MCP trả 401: needs_reauth, lỗi không mang token', async () => {
  const m = await mcp({ requireBearer: 'tok-dung' })
  const id = await connection({ url: `${m.url}/mcp`, access: 'tok-sai-401', expiresInMs: 3600_000 })
  const e = await rejection(refreshToolsCache(db, master, netFor(m), id))
  expect(e.code).toBe('NEEDS_REAUTH')
  expect(e.message).toBe('NEEDS_REAUTH')
  expectNoSecret(e, 'tok-sai-401')
  expect(await statusOf(id)).toBe('needs_reauth')
})

test('máy chủ trả lại token trong thân lỗi: lỗi ném ra đã che', async () => {
  const tls = selfSigned()
  const srv: Server = createServer(tls, (req, res) => {
    req.resume()
    req.on('end', () => {
      const auth = String(req.headers.authorization ?? '')
      res.writeHead(500, { 'content-type': 'text/plain' })
      res.end(`lỗi, bạn gửi ${auth} / ${Buffer.from(auth.replace('Bearer ', '')).toString('base64')} / ${encodeURIComponent(auth)}`)
    })
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
  closers.push(() => new Promise<void>((r) => { srv.closeAllConnections(); srv.close(() => r()) }))
  const port = (srv.address() as AddressInfo).port
  const e = await rejection(withClient(`https://api.test.vn:${port}/mcp`, 'tok-echo/+=bi-mat', netFor({ ca: tls.cert, port }), (c) => c.listTools()))
  expect(e).toBeInstanceOf(Error)
  expectNoSecret(e, 'tok-echo/+=bi-mat', encodeURIComponent('tok-echo/+=bi-mat'))
})

test('phản hồi quá trần kích thước: lỗi TOO_LARGE', async () => {
  const big: McpTool[] = Array.from({ length: 200 }, (_, i) => ({ name: `t${i}`, description: 'x'.repeat(200), inputSchema: { type: 'object' } }))
  const m = await mcp({ tools: big })
  const e = await rejection(withClient(`${m.url}/mcp`, 'tok-lon', { ...netFor(m), maxBytes: 4096 }, (c) => c.listTools()))
  expect((e as { code?: string }).code).toBe('TOO_LARGE')
})

test('401 khi token chưa tới hạn (không có expires_in): ép làm mới một lần rồi gọi lại', async () => {
  const o = await oauth()
  // Máy chủ chỉ nhận token đã làm mới; token đang lưu không có hạn nên không được làm mới trước.
  const m = await mcp({ requireBearer: 'acc-401-r1' })
  const net = netFor(m, o)
  await seedRefresh(o, net, 'acc-401', 'ref-401')
  const id = await connection({ url: `${m.url}/mcp`, access: 'acc-401', refresh: 'ref-401', tokenUrl: o.tokenUrl, expiresInMs: null })
  const tools = await refreshToolsCache(db, master, net, id)
  expect(tools.map((x) => x.name)).toEqual(['search', 'create_page'])
  expect(o.tokenRequests.filter((r) => r.grant_type === 'refresh_token')).toHaveLength(1)
  expect((await tokens(id)).access).toBe('acc-401-r1')
  expect(await statusOf(id)).toBe('ok')
})

test('401, làm mới được nhưng token mới vẫn 401: needs_reauth, chỉ làm mới một lần', async () => {
  const o = await oauth()
  const m = await mcp({ requireBearer: 'khong-bao-gio-khop' })
  const net = netFor(m, o)
  await seedRefresh(o, net, 'acc-van-401', 'ref-van-401')
  const id = await connection({ url: `${m.url}/mcp`, access: 'acc-van-401', refresh: 'ref-van-401', tokenUrl: o.tokenUrl, expiresInMs: null })
  const e = await rejection(refreshToolsCache(db, master, net, id))
  expect(e.code).toBe('NEEDS_REAUTH')
  expect(e.message).toBe('NEEDS_REAUTH')
  expectNoSecret(e, 'acc-van-401', 'ref-van-401')
  expect(o.tokenRequests.filter((r) => r.grant_type === 'refresh_token')).toHaveLength(1)
  expect(await statusOf(id)).toBe('needs_reauth')
})

test('401 rồi máy chủ OAuth từ chối làm mới ép: needs_reauth', async () => {
  const o = await oauth()
  const m = await mcp({ requireBearer: 'acc-ep-tu-choi-r1' })
  const net = netFor(m, o)
  await seedRefresh(o, net, 'acc-ep-tu-choi', 'ref-ep-tu-choi')
  o.failRefresh(true)
  const id = await connection({ url: `${m.url}/mcp`, access: 'acc-ep-tu-choi', refresh: 'ref-ep-tu-choi', tokenUrl: o.tokenUrl, expiresInMs: null })
  const e = await rejection(refreshToolsCache(db, master, net, id))
  expect(e.code).toBe('NEEDS_REAUTH')
  expectNoSecret(e, 'acc-ep-tu-choi', 'ref-ep-tu-choi')
  expect(await statusOf(id)).toBe('needs_reauth')
})

test('403 insufficient_scope: needs_reauth ngay, không làm mới', async () => {
  const o = await oauth()
  const tls = selfSigned()
  const srv: Server = createServer(tls, (req, res) => {
    req.resume()
    req.on('end', () => {
      res.writeHead(403, { 'content-type': 'application/json', 'www-authenticate': 'Bearer error="insufficient_scope", scope="pages:write", error_description="need more scope"' })
      res.end(JSON.stringify({ error: 'insufficient_scope' }))
    })
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
  closers.push(() => new Promise<void>((r) => { srv.closeAllConnections(); srv.close(() => r()) }))
  const port = (srv.address() as AddressInfo).port
  const net = netFor({ ca: tls.cert, port }, o)
  await seedRefresh(o, net, 'acc-scope', 'ref-scope')
  const id = await connection({ url: `https://api.test.vn:${port}/mcp`, access: 'acc-scope', refresh: 'ref-scope', tokenUrl: o.tokenUrl, expiresInMs: 3600_000 })
  const e = await rejection(refreshToolsCache(db, master, net, id))
  expect(e).toBeInstanceOf(ConnectorError)
  expect(e.code).toBe('NEEDS_REAUTH')
  expect(e.message).toBe('NEEDS_REAUTH')
  expect(e.reason).toBe('insufficient_scope')
  expectNoSecret(e, 'acc-scope', 'ref-scope')
  expect(o.tokenRequests.filter((r) => r.grant_type === 'refresh_token')).toHaveLength(0)
  expect(await statusOf(id)).toBe('needs_reauth')
})

test('MCP có client mật (đăng ký động cấp secret): làm mới gửi secret mở từ connector.oauth, kèm resource; không có secret thì là client công khai', async () => {
  const o = await oauth()
  const net = netFor(o)
  await seedRefresh(o, net, 'acc-mat', 'ref-mat')
  const connectorId = `cn-${++n}`
  await db.insert(schema.connector).values({ id: connectorId, orgId: 'o1', kind: 'mcp', label: 'Mật', url: 'https://api.test.vn/mcp', createdBy: 'u1',
    oauth: { authorizeUrl: o.authorizeUrl, tokenUrl: o.tokenUrl, clientId: 'dcr-cid', clientSecret: seal(master, 'dcr-bi-mat', `connector:${connectorId}:client_secret`), resource: 'https://api.test.vn' } })
  const { id } = await db.transaction((tx) => putConnection(tx, master, { orgId: 'o1', connectorId, userId: 'u1', accountLabel: 'x', access: 'acc-mat', refresh: 'ref-mat', expiresAt: new Date(Date.now() - 1000), scopes: [] }))
  const tok = await freshToken(db, master, net, id)
  expect(tok).toMatch(/^acc-mat-r\d+$/)
  expect(o.tokenRequests.at(-1)).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'ref-mat', client_id: 'dcr-cid', client_secret: 'dcr-bi-mat', resource: 'https://api.test.vn' })
  // Secret mã hoá theo nguồn khác (chép cấu hình sang nguồn khác): không mở được thì không làm mới, cần nối lại.
  const other = `cn-${++n}`
  const [src] = await db.select({ oauth: schema.connector.oauth }).from(schema.connector).where(eq(schema.connector.id, connectorId))
  await db.insert(schema.connector).values({ id: other, orgId: 'o1', kind: 'mcp', label: 'Chép', url: 'https://api.test.vn/mcp', createdBy: 'u1', oauth: src!.oauth })
  await seedRefresh(o, net, 'acc-chep', 'ref-chep')
  const { id: copied } = await db.transaction((tx) => putConnection(tx, master, { orgId: 'o1', connectorId: other, userId: 'u1', accountLabel: 'x', access: 'acc-chep', refresh: 'ref-chep', expiresAt: new Date(Date.now() - 1000), scopes: [] }))
  const before = o.tokenRequests.length
  const e = await rejection(freshToken(db, master, net, copied))
  expect(e.code).toBe('NEEDS_REAUTH')
  expect(o.tokenRequests.length).toBe(before)
  // Client công khai: không có client_secret.
  await seedRefresh(o, net, 'acc-cong-khai', 'ref-cong-khai')
  const pub = await connection({ access: 'acc-cong-khai', refresh: 'ref-cong-khai', tokenUrl: o.tokenUrl, expiresInMs: -1000 })
  await freshToken(db, master, net, pub)
  expect(o.tokenRequests.at(-1)).toMatchObject({ grant_type: 'refresh_token', client_id: 'mcp-cid' })
  expect(o.tokenRequests.at(-1)!.client_secret).toBeUndefined()
})

test('máy chủ MCP không cần đăng nhập (oauth null, kết nối không token): gọi không kèm Authorization', async () => {
  const m = await mcp()
  const connectorId = `cn-${++n}`
  await db.insert(schema.connector).values({ id: connectorId, orgId: 'o1', kind: 'mcp', label: 'Mở', url: `${m.url}/mcp`, createdBy: 'u1', oauth: null })
  const { id } = await db.transaction((tx) => putConnection(tx, master, { orgId: 'o1', connectorId, userId: 'u1', accountLabel: 'api.test.vn', access: null, refresh: null, expiresAt: null, scopes: [] }))
  const out = await withConnection(db, master, netFor(m), id, (c) => c.callTool({ name: 'search', arguments: { q: 'mo' } }))
  expect(out.content).toEqual([{ type: 'text', text: 'ok:search:{"q":"mo"}' }])
  expect(m.calls).toEqual([{ name: 'search', args: { q: 'mo' }, auth: undefined }])
  expect((await refreshToolsCache(db, master, netFor(m), id)).map((x) => x.name)).toEqual(['search', 'create_page'])
  expect(await connectionSecrets(db, master, id)).toEqual([])
  // Máy chủ đổi sang đòi đăng nhập: cần nối lại (không có token nào để làm mới).
  const strict = await mcp({ requireBearer: 'gi-do' })
  await db.update(schema.connector).set({ url: `${strict.url}/mcp` }).where(eq(schema.connector.id, connectorId))
  const e = await rejection(withConnection(db, master, netFor(strict), id, (c) => c.listTools()))
  expect(e.code).toBe('NEEDS_REAUTH')
  expect(await statusOf(id)).toBe('needs_reauth')
})

test('MCP client mật đăng ký kiểu client_secret_basic: làm mới gửi secret trong header Basic, không trong thân', async () => {
  const o = await oauth()
  const net = netFor(o)
  await seedRefresh(o, net, 'acc-basic', 'ref-basic')
  const connectorId = `cn-${++n}`
  await db.insert(schema.connector).values({ id: connectorId, orgId: 'o1', kind: 'mcp', label: 'Basic', url: 'https://api.test.vn/mcp', createdBy: 'u1',
    oauth: { authorizeUrl: o.authorizeUrl, tokenUrl: o.tokenUrl, clientId: 'dcr cid', clientSecret: seal(master, 'bi:mat', `connector:${connectorId}:client_secret`), tokenAuth: 'client_secret_basic' } })
  const { id } = await db.transaction((tx) => putConnection(tx, master, { orgId: 'o1', connectorId, userId: 'u1', accountLabel: 'x', access: 'acc-basic', refresh: 'ref-basic', expiresAt: new Date(Date.now() - 1000), scopes: [] }))
  expect(await freshToken(db, master, net, id)).toMatch(/^acc-basic-r\d+$/)
  const last = o.tokenRequests.at(-1)!
  expect(last).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'ref-basic' })
  // RFC 6749 §2.3.1: id và secret mã hoá form-urlencoded trước khi base64.
  expect(last.authorization).toBe(`Basic ${Buffer.from('dcr+cid:bi%3Amat').toString('base64')}`)
  expect(last.client_secret).toBeUndefined(); expect(last.client_id).toBeUndefined()
})

const slowLookup = async () => { await new Promise((r) => setTimeout(r, 300)); return ['127.0.0.1'] }

test('làm mới thường và làm mới ép cùng lúc trên một kết nối: chỉ dùng refresh token một lần', async () => {
  const o = await oauth()
  const net = netFor(o)
  await seedRefresh(o, net, 'acc-ep', 'ref-ep')
  // Máy chủ OAuth chậm: cả hai lời gọi đã đọc token cũ trước khi lần làm mới nào xong.
  net.lookup = slowLookup
  const id = await connection({ access: 'acc-ep', refresh: 'ref-ep', tokenUrl: o.tokenUrl, expiresInMs: -1000 })
  const [a, b] = await Promise.all([freshToken(db, master, net, id), forceRefresh(db, master, net, id, 'acc-ep')])
  expect(a).toBe(b)
  expect(o.tokenRequests.filter((r) => r.grant_type === 'refresh_token')).toHaveLength(1)
})

test('hai tiến trình (hai bản module, hai pool) làm mới cùng lúc: khoá trong DB, chỉ một lần làm mới', async () => {
  const o = await oauth()
  const net = netFor(o)
  await seedRefresh(o, net, 'acc-hai', 'ref-hai')
  net.lookup = slowLookup
  const id = await connection({ access: 'acc-hai', refresh: 'ref-hai', tokenUrl: o.tokenUrl, expiresInMs: -1000 })
  // Bản module thứ hai: hàng đợi trong bộ nhớ riêng, như một tiến trình khác.
  vi.resetModules()
  const other = await import('../src/connectors/client.ts')
  const c2 = createDb(t.ownerUrl)
  closers.push(() => c2.pool.end())
  const [a, b] = await Promise.all([freshToken(db, master, net, id), other.freshToken(c2.db, master, net, id)])
  expect(a).toBe(b)
  expect(o.tokenRequests.filter((r) => r.grant_type === 'refresh_token')).toHaveLength(1)
})

test('làm mới token: DNS treo không giữ giao dịch quá hạn (một hạn cho cả lời gọi); token hết hạn thì REFRESH_UNAVAILABLE, trạng thái giữ ok', async () => {
  const o = await oauth()
  // DNS không bao giờ trả lời: trước đây thời gian chờ chỉ tính từ lúc nối nên giao dịch (giữ khoá, giữ kết nối pool) treo mãi.
  const hang: ConnectorNet = { ...netFor(o), timeoutMs: 300, lookup: () => new Promise<string[]>(() => {}) }
  const id = await connection({ access: 'tok-dns', refresh: 'ref-dns', tokenUrl: o.tokenUrl, expiresInMs: -1000 })
  const started = Date.now()
  const e = await rejection(freshToken(db, master, hang, id))
  expect(e.code).toBe('REFRESH_UNAVAILABLE')
  expect(Date.now() - started).toBeLessThan(3000)
  expect(await statusOf(id)).toBe('ok')
  // Sắp hết hạn nhưng còn: dùng token cũ.
  const id2 = await connection({ access: 'tok-dns-2', refresh: 'ref-dns-2', tokenUrl: o.tokenUrl, expiresInMs: 60_000 })
  expect(await freshToken(db, master, hang, id2)).toBe('tok-dns-2')
})

test('làm mới token: lần làm mới khác giữ khoá quá lâu thì thôi chờ (lock_timeout trong giao dịch), không treo kết nối pool', async () => {
  const o = await oauth()
  const net: ConnectorNet = { ...netFor(o), timeoutMs: 300 }
  const id = await connection({ access: 'tok-khoa', refresh: 'ref-khoa', tokenUrl: o.tokenUrl, expiresInMs: -1000 })
  const holder = createDb(t.ownerUrl)
  const client = await holder.pool.connect()
  try {
    await client.query('select pg_advisory_lock(hashtext($1))', [`connection-refresh:${id}`])
    const started = Date.now()
    const e = await rejection(freshToken(db, master, net, id))
    expect(e.code).toBe('REFRESH_UNAVAILABLE')
    expect(Date.now() - started).toBeLessThan(5000)
    expect(o.tokenRequests.length).toBe(0)
    // SET LOCAL không rò sang các giao dịch sau trên cùng pool.
    const [row] = (await db.execute<{ v: string }>(sql`select current_setting('lock_timeout') as v`)).rows
    expect(row!.v).toBe('0')
  } finally {
    await client.query('select pg_advisory_unlock_all()').catch(() => {})
    client.release()
    await holder.pool.end()
  }
})

test('kết nối đã tắt: không đường nào lấy được token, không gọi máy chủ', async () => {
  const m = await mcp({ requireBearer: 'tk-tat' })
  const id = await connection({ url: m.url, access: 'tk-tat' })
  await db.update(schema.connection).set({ disabledAt: new Date() }).where(eq(schema.connection.id, id))
  const net = netFor(m)
  await expect(freshToken(db, master, net, id)).rejects.toMatchObject({ code: 'NEEDS_REAUTH' })
  await expect(forceRefresh(db, master, net, id, 'khac')).rejects.toMatchObject({ code: 'NEEDS_REAUTH' })
  await expect(withConnection(db, master, net, id, async () => 'gọi được')).rejects.toMatchObject({ code: 'NEEDS_REAUTH' })
  // Trạng thái không đổi: bật lại là dùng tiếp, không phải nối lại.
  expect(await statusOf(id)).toBe('ok')
  await db.update(schema.connection).set({ accessToken: seal(master, 'khoa-api', apiSecretAad(id)) }).where(eq(schema.connection.id, id))
  expect(await apiSecretOf(db, master, id)).toBeNull()
})
