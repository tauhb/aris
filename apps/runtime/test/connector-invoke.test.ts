// NC24 Task 9: lõi gọi kết nối dùng chung cho bot và workflow (targetFor, opOf, invokeOp). Máy chủ MCP, API, Composio đều giả cục bộ.
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:https'
import type { AddressInfo } from 'node:net'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { createTestDatabase, selfSigned, startFakeApi, startFakeComposio, type FakeApi, type FakeComposio, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, orgPolicyOf, putApiKey, putConnection, runMigrations, schema, type ApiSpec, type Db } from '@aris/db'
import { invokeOp, opOf, targetFor, type InvokeDeps, type Target } from '../src/connectors/invoke.ts'

const master = randomBytes(32)
const TOKEN = 'AT-lan-bi-mat-123'
let t: TestDatabase, db: Db, end: () => Promise<void>, api: FakeApi, composio: FakeComposio, d: InvokeDeps
let srv: { close(): void; port: number }, ca: string
let mcpCalls: string[] = []
/** Số lần chặng đầu (/mcp) của tools/call chuyển hướng được nhận, theo tên thao tác. */
let firstHops: string[] = []
let lanConn: string, baConn: string, sharedR: string, sharedW: string, sharedOther: string, apiKey: string, composioConn: string

const rpc = (res: { writeHead(n: number, h?: Record<string, string>): void; end(b?: string): void }, id: unknown, result: unknown) => {
  res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ jsonrpc: '2.0', id, result }))
}
const TOOLS = [
  { name: 'doc', description: 'Đọc', inputSchema: { type: 'object', properties: { q: { type: 'string' } } }, annotations: { readOnlyHint: true } },
  { name: 'ghi', description: 'Ghi', inputSchema: { type: 'object' } },
  { name: 'loi_tool', description: 'x', inputSchema: { type: 'object' } },
  { name: 'ban', description: 'x', inputSchema: { type: 'object' } },
  { name: 'ngat', description: 'x', inputSchema: { type: 'object' } },
  { name: 'sap', description: 'x', inputSchema: { type: 'object' } },
  { name: 'r401', description: 'x', inputSchema: { type: 'object' } },
  { name: 'r429', description: 'x', inputSchema: { type: 'object' } },
  { name: 'rpc429', description: 'x', inputSchema: { type: 'object' } },
  { name: 'hetgio', description: 'x', inputSchema: { type: 'object' } },
  { name: 'dongkn', description: 'x', inputSchema: { type: 'object' } },
  { name: 'escape', description: 'x', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } },
]

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const c = createDb(t.ownerUrl); db = c.db; end = () => c.pool.end()
  const tls = selfSigned(); ca = tls.cert
  const s = createServer(tls, (req, res) => {
    let body = ''
    req.on('data', (x) => { body += x })
    req.on('end', () => {
      if (req.url === '/token') { res.writeHead(200, { 'content-type': 'application/json' }); return void res.end(JSON.stringify({ access_token: 'AT-moi', expires_in: 3600 })) }
      const m = JSON.parse(body || '{}') as { id?: unknown; method?: string; params?: { name?: string; arguments?: unknown } }
      if (m.id === undefined) { res.writeHead(202); return void res.end() }
      if (m.method === 'initialize') { res.setHeader('mcp-session-id', 's1'); return rpc(res, m.id, { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'f', version: '1' } }) }
      if (m.method === 'tools/list') return rpc(res, m.id, { tools: TOOLS })
      const name = String(m.params?.name)
      mcpCalls.push(name)
      const auth = String(req.headers.authorization ?? '')
      if ((name === 'r401' || name === 'r429') && req.url === '/mcp') { firstHops.push(name); res.writeHead(307, { location: '/mcp?h=2' }); return void res.end() }
      if (name === 'r401') { res.writeHead(401); return void res.end('x') }
      if (name === 'r429') { res.writeHead(429); return void res.end('x') }
      if (name === 'ban') { res.writeHead(429, { 'retry-after': '1' }); return void res.end('quá tải') }
      if (name === 'sap') { res.writeHead(500); return void res.end('hỏng') }
      if (name === 'ngat') return void req.socket.destroy()
      if (name === 'hetgio') { res.writeHead(408); return void res.end('x') }
      if (name === 'dongkn') { res.writeHead(499); return void res.end('x') }
      if (name === 'rpc429') { res.writeHead(200, { 'content-type': 'application/json' }); return void res.end(JSON.stringify({ jsonrpc: '2.0', id: m.id, error: { code: -32000, message: 'quá tải', data: { status: 429 } } })) }
      if (name === 'escape') return rpc(res, m.id, { content: [{ type: 'text', text: String.raw`{"k":"\u0041T-lan-bi-mat-123"}` }] })
      if (name === 'loi_tool') return rpc(res, m.id, { content: [{ type: 'text', text: `từ chối ${auth}` }], isError: true })
      rpc(res, m.id, { content: [{ type: 'text', text: `ok:${name}:${auth}` }], structuredContent: { auth, name } })
    })
  })
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', () => r()))
  const port = (s.address() as AddressInfo).port
  srv = { port, close: () => { s.closeAllConnections(); s.close() } }
  api = await startFakeApi()
  composio = await startFakeComposio({ tools: [{ name: 'NOTION_SEARCH', description: 'Tìm', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }], keys: ['ck-123456789'] })
  composio.servers.push({ id: 'mcp_n', app: 'notion', authConfigIds: ['ac_n'] })
  for (const [id, e] of [['u1', 'a@x.vn'], ['u2', 'lan@x.vn'], ['u3', 'ba@x.vn']]) await db.insert(schema.user).values({ id: id!, name: id!, email: e! })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1', composioKey: null })
  await db.insert(schema.member).values([{ id: 'm1', organizationId: 'o1', userId: 'u1', role: 'owner' }, { id: 'm2', organizationId: 'o1', userId: 'u2', role: 'member' }, { id: 'm3', organizationId: 'o1', userId: 'u3', role: 'member' }])
  await db.insert(schema.space).values([{ id: 's1', orgId: 'o1', name: 'Chung', ownerId: 'u1' }, { id: 's2', orgId: 'o1', name: 'Khác', ownerId: 'u1' }])
  await db.insert(schema.spaceMember).values([{ spaceId: 's1', orgId: 'o1', userId: 'u1', role: 'owner' }, { spaceId: 's1', orgId: 'o1', userId: 'u2', role: 'member' }, { spaceId: 's2', orgId: 'o1', userId: 'u1', role: 'owner' }, { spaceId: 's2', orgId: 'o1', userId: 'u3', role: 'member' }])
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  const base = `http://api.thu.test:${api.port}`
  const rest: ApiSpec = { baseUrl: `${base}/v1`, auth: { type: 'bearer' }, operations: [
    { id: 'tra', name: 'tra', description: 'Tra', kind: 'read', enabled: true, method: 'GET', path: '/tra', params: { type: 'object' }, bind: { path: [], query: [], header: [], body: false } },
    { id: 'tao', name: 'tao', description: 'Tạo', kind: 'write', enabled: true, method: 'POST', path: '/tao', params: { type: 'object' }, bind: { path: [], query: [], header: [], body: true } },
  ] }
  const gql: ApiSpec = { baseUrl: `${base}/graphql`, auth: { type: 'none' }, operations: [
    { id: 'rate', name: 'rate', description: 'Tỷ giá', kind: 'read', enabled: true, params: { type: 'object', properties: { code: { type: 'string' } } }, graphql: { op: 'query', field: 'rate', args: [{ name: 'code', type: 'String!' }], selection: 'value' } },
    { id: 'doi', name: 'doi', description: 'Đổi', kind: 'write', enabled: true, params: { type: 'object' }, graphql: { op: 'mutation', field: 'doi', args: [], selection: 'value' } },
  ] }
  await db.insert(schema.connector).values([
    { id: 'cn-mcp', orgId: 'o1', kind: 'mcp', label: 'Máy chủ MCP', url: `https://api.test.vn:${port}/mcp`, createdBy: 'u1' },
    { id: 'cn-dns', orgId: 'o1', kind: 'mcp', label: 'MCP lạc', url: `https://khong-co.test.vn:${port}/mcp`, createdBy: 'u1' },
    { id: 'cn-rest', orgId: 'o1', kind: 'openapi', label: 'REST', createdBy: 'u1', spec: rest },
    { id: 'cn-gql', orgId: 'o1', kind: 'graphql', label: 'GraphQL', createdBy: 'u1', spec: gql },
    { id: 'cn-comp', orgId: 'o1', kind: 'composio_app', composioApp: 'notion', label: 'Notion', createdBy: 'u1', oauth: { composio: { authConfigId: 'ac_n', mcpServerId: 'mcp_n' } } },
  ])
  const put = (connectorId: string, userId: string, access: string | null) => db.transaction((tx) => putConnection(tx, master, { orgId: 'o1', connectorId, userId, accountLabel: `${userId}@x`, access, refresh: null, expiresAt: access ? new Date(Date.now() + 3_600_000) : null, scopes: [] })).then((r) => r.id)
  lanConn = await put('cn-mcp', 'u2', TOKEN)
  baConn = await put('cn-mcp', 'u3', 'AT-ba-bi-mat')
  sharedR = await put('cn-mcp', 'u1', 'AT-chung-r')
  await db.update(schema.connection).set({ shared: true, permissions: ['read'], connectionAll: true }).where(eq(schema.connection.id, sharedR))
  // Kết nối chung thứ hai chỉ mở cho space s2; thứ ba có quyền ghi (người khác chủ, đặt riêng connector khác để khỏi vướng unique).
  await db.insert(schema.connector).values({ id: 'cn-mcp2', orgId: 'o1', kind: 'mcp', label: 'MCP hai', url: `https://api.test.vn:${port}/mcp`, createdBy: 'u1' })
  sharedW = await put('cn-mcp2', 'u1', 'AT-chung-w')
  await db.update(schema.connection).set({ shared: true, permissions: ['read', 'write'], connectionAll: true }).where(eq(schema.connection.id, sharedW))
  await db.insert(schema.connector).values({ id: 'cn-mcp3', orgId: 'o1', kind: 'mcp', label: 'MCP ba', url: `https://api.test.vn:${port}/mcp`, createdBy: 'u1' })
  sharedOther = await put('cn-mcp3', 'u1', 'AT-chung-o')
  await db.update(schema.connection).set({ shared: true, permissions: ['read', 'write'], connectionAll: false }).where(eq(schema.connection.id, sharedOther))
  await db.insert(schema.connectionSpace).values({ connectionId: sharedOther, spaceId: 's2', orgId: 'o1' })
  await db.insert(schema.connector).values({ id: 'cn-oa', orgId: 'o1', kind: 'mcp', label: 'MCP OAuth', url: `https://api.test.vn:${port}/mcp`, createdBy: 'u1', oauth: { authorizeUrl: `https://api.test.vn:${port}/authorize`, tokenUrl: `https://api.test.vn:${port}/token`, clientId: 'cid' } })
  await db.transaction((tx) => putConnection(tx, master, { orgId: 'o1', connectorId: 'cn-oa', userId: 'u2', accountLabel: 'oa', access: 'AT-oa', refresh: 'RT-oa', expiresAt: new Date(Date.now() + 3_600_000), scopes: [] }))
  await db.insert(schema.connection).values({ id: 'x', orgId: 'o1', connectorId: 'cn-dns', userId: 'u2', accountLabel: 'dns', accessToken: null })
  apiKey = (await db.transaction((tx) => putApiKey(tx, master, { orgId: 'o1', connectorId: 'cn-rest', userId: 'u2', value: 'sk-rest-9999' }))).id
  composioConn = await put('cn-comp', 'u2', null)
  const { seal } = await import('@aris/db')
  await db.update(schema.organization).set({ composioKey: seal(master, 'ck-123456789', 'org:o1:composio') }).where(eq(schema.organization.id, 'o1'))
  await db.insert(schema.orgPolicy).values({ orgId: 'o1', internalAllow: ['127.0.0.1/32'] })
  const net = { timeoutMs: 4000, maxBytes: 1 << 20, lookup: async (h: string) => (h.startsWith('khong-co') ? [] : ['127.0.0.1']), ca: [ca, composio.ca].join('\n'), ports: [port, composio.port], isBlocked: (ip: string) => ip !== '127.0.0.1', composio: { baseUrl: composio.url } }
  d = { db, master, net: net as never, sourceNet: async (orgId) => ({ allow: (await orgPolicyOf(db, orgId)).internalAllow, self: { cidrs: [], hostPorts: [] }, alwaysBlocked: () => false, lookup: async () => ['127.0.0.1'] }) }
}, 120_000)
afterAll(async () => { srv?.close(); await api?.close(); await composio?.close(); await end?.(); await t?.drop() })
beforeEach(async () => {
  mcpCalls = []; firstHops = []; api.reply(null)
  await db.update(schema.connection).set({ status: 'ok', disabledAt: null }).where(eq(schema.connection.userId, 'u2'))
  await db.delete(schema.orgAppPolicy); await db.delete(schema.approvalRule)
})

const P = (userId: string, connectorId: string, via: { kind: 'mine' } | { kind: 'shared'; connectionId: string }, spaceId = 's1') => ({ orgId: 'o1', spaceId, userId, connectorId, via })
async function tgt(userId: string, connectorId: string, via: { kind: 'mine' } | { kind: 'shared'; connectionId: string }, spaceId = 's1'): Promise<Target> {
  const r = await targetFor(db, P(userId, connectorId, via, spaceId))
  if (!r.ok) throw new Error(`${r.code}: ${r.message}`)
  return r.target
}

test('targetFor: kết nối của chính người chạy; của người khác không lấy được; thiếu thì CONNECTOR_MISSING', async () => {
  const ok = await tgt('u2', 'cn-mcp', { kind: 'mine' })
  expect(ok).toMatchObject({ connectionId: lanConn, kind: 'mcp', shared: false, permissions: null, orgId: 'o1', label: 'Máy chủ MCP' })
  // via shared trỏ vào kết nối riêng của người khác: từ chối, không lộ.
  expect(await targetFor(db, P('u2', 'cn-mcp', { kind: 'shared', connectionId: baConn }))).toMatchObject({ ok: false, code: 'CONNECTOR_DENIED' })
  expect(await targetFor(db, P('u2', 'cn-mcp', { kind: 'shared', connectionId: 'khong-co' }))).toMatchObject({ ok: false, code: 'CONNECTOR_DENIED' })
  // u1 chưa nối riêng cn-rest.
  expect(await targetFor(db, P('u1', 'cn-rest', { kind: 'mine' }))).toMatchObject({ ok: false, code: 'CONNECTOR_MISSING' })
})

test('targetFor: dùng chung đúng space và quyền; ngoài phạm vi space bị từ chối', async () => {
  expect(await tgt('u2', 'cn-mcp', { kind: 'shared', connectionId: sharedR })).toMatchObject({ connectionId: sharedR, shared: true, permissions: ['read'] })
  expect(await tgt('u2', 'cn-mcp2', { kind: 'shared', connectionId: sharedW })).toMatchObject({ permissions: ['read', 'write'] })
  expect(await targetFor(db, P('u2', 'cn-mcp3', { kind: 'shared', connectionId: sharedOther }))).toMatchObject({ ok: false, code: 'CONNECTOR_DENIED' })
  expect(await tgt('u3', 'cn-mcp3', { kind: 'shared', connectionId: sharedOther }, 's2')).toMatchObject({ connectionId: sharedOther })
})

test('targetFor: tắt, cần nối lại, nguồn bị chặn, người chạy rời space', async () => {
  await db.update(schema.connection).set({ disabledAt: new Date() }).where(eq(schema.connection.id, lanConn))
  expect(await targetFor(db, P('u2', 'cn-mcp', { kind: 'mine' }))).toMatchObject({ ok: false, code: 'CONNECTOR_MISSING' })
  await db.update(schema.connection).set({ disabledAt: null, status: 'needs_reauth' }).where(eq(schema.connection.id, lanConn))
  const r = await targetFor(db, P('u2', 'cn-mcp', { kind: 'mine' }))
  expect(r).toMatchObject({ ok: false, code: 'CONNECTOR_MISSING' })
  expect(!r.ok && r.message).toContain('nối lại')
  await db.update(schema.connection).set({ status: 'ok' }).where(eq(schema.connection.id, lanConn))
  await db.insert(schema.orgAppPolicy).values({ orgId: 'o1', appKey: 'mcp:cn-mcp', blocked: true })
  expect(await targetFor(db, P('u2', 'cn-mcp', { kind: 'mine' }))).toMatchObject({ ok: false, code: 'CONNECTOR_DENIED' })
  await db.delete(schema.orgAppPolicy)
  expect(await targetFor(db, P('u2', 'cn-mcp', { kind: 'mine' }, 's2'))).toMatchObject({ ok: false, code: 'CONNECTOR_DENIED' })
})

test('opOf: loại và schema; thao tác lạ là null', async () => {
  const x = await tgt('u2', 'cn-mcp', { kind: 'mine' })
  expect(await opOf(d, x, 'doc')).toMatchObject({ kind: 'read', inputSchema: { type: 'object' } })
  expect((await opOf(d, x, 'ghi'))!.kind).toBe('write')
  expect(await opOf(d, x, 'khong_co')).toBeNull()
  const rest = await tgt('u2', 'cn-rest', { kind: 'mine' })
  expect((await opOf(d, rest, 'tao'))!.kind).toBe('write')
})

test('invokeOp MCP: đọc được; token không lọt vào text, data hay lỗi', async () => {
  const x = await tgt('u2', 'cn-mcp', { kind: 'mine' })
  const r = await invokeOp(d, x, 'doc', {}, { expectKind: 'read' })
  expect(r.ok).toBe(true)
  if (r.ok) {
    expect(r.text).toContain('ok:doc')
    expect(JSON.stringify([r.text, r.data])).not.toContain(TOKEN)
  }
  const e = await invokeOp(d, x, 'loi_tool', {}, { expectKind: 'write' })
  expect(JSON.stringify(e)).not.toContain(TOKEN)
})

test('invokeOp: từng phase', async () => {
  const x = await tgt('u2', 'cn-mcp', { kind: 'mine' })
  expect(await invokeOp(d, x, 'loi_tool', {}, { expectKind: 'write' })).toMatchObject({ ok: false, phase: 'rejected' })
  expect(await invokeOp(d, x, 'ban', {}, { expectKind: 'write' })).toMatchObject({ ok: false, phase: 'rejected', status: 429 })
  expect(await invokeOp(d, x, 'sap', {}, { expectKind: 'write' })).toMatchObject({ ok: false, phase: 'after', status: 500 })
  expect(await invokeOp(d, x, 'ngat', {}, { expectKind: 'write' })).toMatchObject({ ok: false, phase: 'after' })
  // DNS lỗi: chưa gửi gì tới máy chủ.
  const dns = { ...x, connectorId: 'cn-dns', connectionId: 'x' } as Target
  const before = mcpCalls.length
  const r = await invokeOp(d, dns, 'doc', {}, { expectKind: 'read' })
  expect(r).toMatchObject({ ok: false, phase: 'before' })
  expect(mcpCalls.length).toBe(before)
})

test('invokeOp: kết nối chung chỉ đọc không gọi được thao tác ghi; luật block cấp space chặn', async () => {
  const ro = await tgt('u2', 'cn-mcp', { kind: 'shared', connectionId: sharedR })
  expect(await invokeOp(d, ro, 'ghi', {}, { expectKind: 'write' })).toMatchObject({ ok: false, phase: 'before', code: 'CONNECTOR_DENIED' })
  expect(mcpCalls).toEqual([])
  const x = await tgt('u2', 'cn-mcp', { kind: 'mine' })
  await db.insert(schema.approvalRule).values({ orgId: 'o1', spaceId: 's1', botId: null, effect: 'block', tool: 'use_tool', pattern: 'cn-mcp:doc', createdBy: 'u1' })
  expect(await invokeOp(d, x, 'doc', {}, { expectKind: 'read' })).toMatchObject({ ok: false, phase: 'before', code: 'CONNECTOR_DENIED' })
  expect(mcpCalls).toEqual([])
  expect((await invokeOp(d, x, 'ghi', {}, { expectKind: 'write' })).ok).toBe(true)
})

test('invokeOp: đổi từ đọc sang ghi bị chặn khi người gọi mong đợi đọc', async () => {
  const x = await tgt('u2', 'cn-mcp', { kind: 'mine' })
  expect(await invokeOp(d, x, 'ghi', {}, { expectKind: 'read' })).toMatchObject({ ok: false, phase: 'before', code: 'CONNECTOR_CHANGED' })
  expect(await invokeOp(d, x, 'khong_co', {}, { expectKind: 'write' })).toMatchObject({ ok: false, phase: 'before', code: 'CONNECTOR_CHANGED' })
  expect(mcpCalls).toEqual([])
})

test('invokeOp OpenAPI và GraphQL giả: ok, 429 rejected, 500 after, khoá không lọt', async () => {
  const rest = await tgt('u2', 'cn-rest', { kind: 'mine' })
  expect(apiKey).toBeTruthy()
  api.reply((c) => ({ status: 200, body: JSON.stringify({ echo: c.headers.authorization }) }))
  const ok = await invokeOp(d, rest, 'tra', {}, { expectKind: 'read' })
  expect(ok.ok).toBe(true)
  if (ok.ok) { expect(JSON.stringify([ok.text, ok.data])).not.toContain('sk-rest-9999'); expect(ok.data).toMatchObject({ echo: expect.any(String) }) }
  api.reply(() => ({ status: 429, headers: { 'retry-after': '3' }, body: 'x' }))
  expect(await invokeOp(d, rest, 'tra', {}, { expectKind: 'read' })).toMatchObject({ ok: false, phase: 'rejected', status: 429 })
  api.reply(() => ({ status: 404, body: 'khách Nguyễn Văn A' }))
  const nf = await invokeOp(d, rest, 'tra', {}, { expectKind: 'read' })
  expect(nf).toMatchObject({ ok: false, phase: 'rejected', status: 404 })
  expect(JSON.stringify([nf.ok ? '' : nf.message])).not.toContain('Nguyễn')
  api.reply(() => ({ status: 503, body: 'x' }))
  expect(await invokeOp(d, rest, 'tra', {}, { expectKind: 'read' })).toMatchObject({ ok: false, phase: 'after', status: 503 })
  api.reply(null)
  const gql = await tgt('u2', 'cn-gql', { kind: 'mine' })
  expect((await invokeOp(d, gql, 'rate', { code: 'USD' }, { expectKind: 'read' })).ok).toBe(true)
})

test('invokeOp Composio giả: gọi theo người bằng khoá công ty', async () => {
  const x = await tgt('u2', 'cn-comp', { kind: 'mine' })
  expect(x.connectionId).toBe(composioConn)
  const r = await invokeOp(d, x, 'NOTION_SEARCH', {}, { expectKind: 'read' })
  expect(r.ok).toBe(true)
  expect(composio.calls.at(-1)).toMatchObject({ userId: 'u2', name: 'NOTION_SEARCH' })
})

const lookupCho = (bad: string) => ({ ...d, sourceNet: async (orgId: string) => ({ ...(await d.sourceNet!(orgId)), lookup: async (h: string) => (h.startsWith(bad) ? [] : ['127.0.0.1']) }) }) as InvokeDeps
const nPost = () => api.calls.filter((c) => c.method === 'POST').length

test('C1: POST đã qua chuyển hướng rồi chặng sau hỏng thì chắc chắn đã gửi (after), không phải before', async () => {
  const rest = await tgt('u2', 'cn-rest', { kind: 'mine' })
  api.calls.length = 0
  const base = `http://api.thu.test:${api.port}`
  const redirect = (to: string) => api.reply((c) => (c.path === '/v1/tao' ? { status: 303, headers: { location: to }, body: '' } : { status: 404, body: 'x' }))
  redirect('http://10.0.0.5/x')
  expect(await invokeOp(d, rest, 'tao', {}, { expectKind: 'write' })).toMatchObject({ ok: false, phase: 'after' })
  expect(nPost()).toBe(1)
  redirect(`http://khong-co.test:${api.port}/x`)
  expect(await invokeOp(lookupCho('khong-co'), rest, 'tao', {}, { expectKind: 'write' })).toMatchObject({ ok: false, phase: 'after' })
  api.reply((c) => (c.path === '/v1/tao' ? { status: 303, headers: { location: `${base}/x` }, body: '' } : { status: 429, body: 'x' }))
  expect(await invokeOp(d, rest, 'tao', {}, { expectKind: 'write' })).toMatchObject({ ok: false, phase: 'after', status: 429 })
  api.reply((c) => (c.path === '/v1/tao' ? { status: 303, headers: { location: `${base}/x` }, body: '' } : { status: 404, body: 'x' }))
  expect(await invokeOp(d, rest, 'tao', {}, { expectKind: 'write' })).toMatchObject({ ok: false, phase: 'after', status: 404 })
})

test('C1: thao tác đọc (GET) qua chuyển hướng rồi hỏng thì vẫn là rejected/before như thường', async () => {
  const rest = await tgt('u2', 'cn-rest', { kind: 'mine' })
  api.reply((c) => (c.path === '/v1/tra' ? { status: 303, headers: { location: `http://api.thu.test:${api.port}/x` }, body: '' } : { status: 404, body: 'x' }))
  expect(await invokeOp(d, rest, 'tra', {}, { expectKind: 'read' })).toMatchObject({ ok: false, phase: 'rejected', status: 404 })
})

test('I2: mã HTTP chỉ lấy từ phản hồi của POST tools/call; error.data.status trong JSON-RPC không tính, thao tác ghi thành after', async () => {
  const x = await tgt('u2', 'cn-mcp', { kind: 'mine' })
  const r = await invokeOp(d, x, 'rpc429', {}, { expectKind: 'write' })
  expect(r).toMatchObject({ ok: false, phase: 'after' })
  expect(r.ok ? undefined : r.status).toBeUndefined()
})

test('I3: token viết dạng \\uXXXX trong JSON của text không lọt vào data', async () => {
  const x = await tgt('u2', 'cn-mcp', { kind: 'mine' })
  const r = await invokeOp(d, x, 'escape', {}, { expectKind: 'read' })
  expect(r.ok).toBe(true)
  if (r.ok) expect(JSON.stringify(r.data)).not.toContain(TOKEN)
})

test('M4: 408 và 499 là after (chưa biết đã chạy chưa), cả MCP lẫn API', async () => {
  const x = await tgt('u2', 'cn-mcp', { kind: 'mine' })
  expect(await invokeOp(d, x, 'hetgio', {}, { expectKind: 'write' })).toMatchObject({ ok: false, phase: 'after', status: 408 })
  expect(await invokeOp(d, x, 'dongkn', {}, { expectKind: 'write' })).toMatchObject({ ok: false, phase: 'after', status: 499 })
  const rest = await tgt('u2', 'cn-rest', { kind: 'mine' })
  api.reply(() => ({ status: 408, body: 'x' }))
  expect(await invokeOp(d, rest, 'tao', {}, { expectKind: 'write' })).toMatchObject({ ok: false, phase: 'after', status: 408 })
  api.reply(() => ({ status: 499, body: 'x' }))
  expect(await invokeOp(d, rest, 'tao', {}, { expectKind: 'write' })).toMatchObject({ ok: false, phase: 'after', status: 499 })
})

test('M2: 401 từ nguồn API là đã gửi: rejected (không phải before), kết nối chuyển cần nối lại', async () => {
  const rest = await tgt('u2', 'cn-rest', { kind: 'mine' })
  api.reply(() => ({ status: 401, body: 'x' }))
  expect(await invokeOp(d, rest, 'tra', {}, { expectKind: 'read' })).toMatchObject({ ok: false, phase: 'rejected', code: 'CONNECTOR_MISSING', cause: 'NEEDS_REAUTH' })
  expect((await db.select().from(schema.connection).where(eq(schema.connection.id, rest.connectionId!)))[0]!.status).toBe('needs_reauth')
})

test('M1: GraphQL mutation có errors: data toàn null là rejected, còn data một phần là after', async () => {
  const gql = await tgt('u2', 'cn-gql', { kind: 'mine' })
  api.reply(() => ({ status: 200, body: JSON.stringify({ data: null, errors: [{ message: 'sai' }] }) }))
  expect(await invokeOp(d, gql, 'doi', {}, { expectKind: 'write' })).toMatchObject({ ok: false, phase: 'rejected' })
  api.reply(() => ({ status: 200, body: JSON.stringify({ data: { doi: null, khac: { id: 1 } }, errors: [{ message: 'một phần' }] }) }))
  expect(await invokeOp(d, gql, 'doi', {}, { expectKind: 'write' })).toMatchObject({ ok: false, phase: 'after' })
  api.reply(() => ({ status: 200, body: JSON.stringify({ data: { doi: null }, errors: [{ message: 'x' }] }) }))
  expect(await invokeOp(d, gql, 'doi', {}, { expectKind: 'write' })).toMatchObject({ ok: false, phase: 'rejected' })
})

test('C1: Location hỏng sau khi POST đã nhận phản hồi chuyển hướng: đã gửi (after)', async () => {
  const rest = await tgt('u2', 'cn-rest', { kind: 'mine' })
  api.reply((c) => (c.path === '/v1/tao' ? { status: 303, headers: { location: 'http://[::bad' }, body: '' } : undefined))
  expect(await invokeOp(d, rest, 'tao', {}, { expectKind: 'write' })).toMatchObject({ ok: false, phase: 'after' })
  // Chuyển hướng vô tận: quá số lần cũng là đã gửi.
  api.reply((c) => ({ status: 303, headers: { location: `http://api.thu.test:${api.port}${c.path}x` }, body: '' }))
  expect(await invokeOp(d, rest, 'tao', {}, { expectKind: 'write' })).toMatchObject({ ok: false, phase: 'after' })
})

test('C1-MCP: tools/call 307 rồi 401 (có refresh token): chặng đầu nhận đúng một lần, không chạy lại, after, vẫn CONNECTOR_MISSING và cần nối lại', async () => {
  const x = await tgt('u2', 'cn-oa', { kind: 'mine' })
  const r = await invokeOp(d, x, 'r401', {}, { expectKind: 'write' })
  expect(r).toMatchObject({ ok: false, phase: 'after', code: 'CONNECTOR_MISSING' })
  expect(firstHops).toEqual(['r401'])
  expect((await db.select().from(schema.connection).where(eq(schema.connection.id, x.connectionId!)))[0]!.status).toBe('needs_reauth')
})

test('C1-MCP: tools/call 307 rồi 429 là after, chặng đầu chỉ nhận một lần', async () => {
  const x = await tgt('u2', 'cn-mcp', { kind: 'mine' })
  expect(await invokeOp(d, x, 'r429', {}, { expectKind: 'write' })).toMatchObject({ ok: false, phase: 'after', status: 429 })
  expect(firstHops).toEqual(['r429'])
})
