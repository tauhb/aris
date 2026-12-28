// Máy chủ MCP xác thực bằng khoá API: thử bằng khoá trước khi lưu, mỗi người một khoá, nối lại bằng khoá mới, không lộ khoá.
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { connectionTokens, schema, withTenant } from '@aris/db'
import { startFakeMcp, type FakeMcp, type McpTool } from '@aris/testkit'
import { startHttps } from '../../../packages/testkit/src/tls.ts'
import { rpcClient, runtimeCalls, startTestApi, type TestApi } from './helpers.ts'

const TOOLS: McpTool[] = [{ name: 'tra_don', description: 'Tra đơn', inputSchema: { type: 'object' } }]
const LAN_KEY = 'sk-lan-bi-mat-0001', BINH_KEY = 'sk-binh-bi-mat-0002'
const BAD = 'Máy chủ không nhận khoá này (hoặc khoá thiếu quyền). Kiểm lại khoá và tên header rồi thử lại.'

let api: TestApi
/** `keyed` đổi được giá trị khoá đúng (giả người khác nối bằng khoá của họ, hay khoá bị thu hồi). */
const require = { name: 'x-api-key', value: LAN_KEY }
const requireBearer = { name: 'authorization', value: `Bearer ${LAN_KEY}` }
let keyed: FakeMcp, bearer: FakeMcp
/** Máy chủ trả lời theo kịch bản của từng ca: khoá "sai" thể hiện bằng lỗi JSON-RPC, SSE, 500, chuyển hướng. */
let odd: Awaited<ReturnType<typeof startHttps>>
let script: (msg: { id?: number; method: string }, session: string | undefined) => { status?: number; headers?: Record<string, string>; body?: string }
const rpc = (id: number | undefined, over: Record<string, unknown>) => JSON.stringify({ jsonrpc: '2.0', id, ...over })
const sse = (body: string) => ({ headers: { 'content-type': 'text/event-stream' }, body: `event: message\ndata: ${body}\n\n` })
const json = (body: string) => ({ headers: { 'content-type': 'application/json' }, body })
const INIT = { result: { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'odd', version: '1' } } }
const SERVER_TEXT = 'noi-dung-cua-may-chu'
let lan: ReturnType<typeof rpcClient>, binh: ReturnType<typeof rpcClient>
let lanCookie: string, lanId: string, binhId: string, orgId: string

const connectorsOf = (label: string) => api.deps.systemDb.select().from(schema.connector).where(eq(schema.connector.label, label))
const connsOf = (connectorId: string) => api.deps.systemDb.select().from(schema.connection).where(eq(schema.connection.connectorId, connectorId))
const rpcError = async (p: Promise<unknown>) => { try { await p } catch (e) { return e as { code: string; message: string } } throw new Error('lẽ ra phải lỗi') }
const tokenOf = (userId: string, id: string) => withTenant(api.deps.appDb, { userId, orgId }, (tx) => connectionTokens(tx, api.deps.env.masterKey, id))
const noKeys = (v: unknown) => { const s = JSON.stringify(v); for (const k of [LAN_KEY, BINH_KEY]) expect(s).not.toContain(k) }

beforeAll(async () => {
  keyed = await startFakeMcp({ tools: TOOLS, requireHeader: require })
  bearer = await startFakeMcp({ tools: TOOLS, requireHeader: requireBearer })
  odd = await startHttps(() => (req, res, body) => {
    const r = script(JSON.parse(body) as { id?: number; method: string }, req.headers['mcp-session-id'] as string | undefined)
    res.writeHead(r.status ?? 200, r.headers); res.end(r.body)
  })
  api = await startTestApi()
  api.deps.env.mcpProbePerMinute = 1000
  api.deps.env.connectorEgress = { lookup: async () => ['127.0.0.1'], ca: [keyed.ca, bearer.ca, odd.ca].join('\n'), ports: [keyed.port, bearer.port, odd.port], isBlocked: (ip) => ip !== '127.0.0.1' }
  lanCookie = await api.signUp('lan@anphat.vn', 'Lan')
  lan = rpcClient(api, lanCookie)
  await lan.members.invite({ email: 'binh@anphat.vn', role: 'member' })
  binh = rpcClient(api, await api.signUp('binh@anphat.vn', 'Bình'))
  const me = await lan.me.get(); lanId = me.user.id; orgId = me.org.id
  binhId = (await binh.me.get()).user.id
}, 120_000)
afterAll(async () => { await api?.close(); await keyed?.close(); await bearer?.close(); await odd?.close() })

test('khoá sai hay header cấm: báo rõ, không lưu gì', async () => {
  const before = (await api.deps.systemDb.select().from(schema.connector)).length
  const e = await rpcError(lan.connections.addMcp({ label: 'Kho', url: `${keyed.url}/mcp`, apiKey: 'sk-sai-hoan-toan', headerName: 'X-API-Key' }))
  expect(e).toMatchObject({ code: 'BAD_REQUEST', message: BAD })
  noKeys(e)
  for (const [headerName, apiKey] of [['Host', LAN_KEY], ['Cookie', LAN_KEY], ['X-API-Key', `${LAN_KEY}\nX: 1`]] as const) {
    const bad = await rpcError(lan.connections.addMcp({ label: 'Kho', url: `${keyed.url}/mcp`, apiKey, headerName }))
    expect(bad.code).toBe('BAD_REQUEST')
    noKeys(bad)
  }
  expect((await api.deps.systemDb.select().from(schema.connector)).length).toBe(before)
  expect(await api.deps.systemDb.select().from(schema.connection)).toHaveLength(0)
})

test('quản trị thêm bằng header tuỳ tên: connector chỉ giữ cách gắn khoá, khoá mã hoá ở kết nối của quản trị', async () => {
  const r = await lan.connections.addMcp({ label: 'Kho', url: `${keyed.url}/mcp`, apiKey: LAN_KEY, headerName: 'X-API-Key' })
  expect(r).toMatchObject({ kind: 'mcp', company: true, keyHeader: 'X-API-Key', probe: { status: 'ok_key' } })
  noKeys(r)
  const [c] = await connectorsOf('Kho')
  expect(c!.oauth).toEqual({ keyAuth: { kind: 'header', headerName: 'X-API-Key' } })
  const conns = await connsOf(c!.id)
  expect(conns).toEqual([expect.objectContaining({ userId: lanId, status: 'ok', refreshToken: null, accountLabel: 'api.test.vn', shared: false })])
  noKeys(conns)
  expect((await tokenOf(lanId, conns[0]!.id)).access).toBe(LAN_KEY)
  expect(runtimeCalls(api)).toContainEqual(['connectors.connected', { connectionId: conns[0]!.id }])
  noKeys([await lan.connections.list({}), await lan.orgConnect.get({}), await api.deps.systemDb.select().from(schema.auditEvent)])
  expect((await lan.orgConnect.get({})).servers).toContainEqual(expect.objectContaining({ label: 'Kho', login: true, keyHeader: 'X-API-Key' }))
})

test('người khác nối bằng khoá của họ: sai thì không lưu, đúng thì mỗi người một kết nối', async () => {
  const [c] = await connectorsOf('Kho')
  expect((await binh.connections.list({})).available).toContainEqual(expect.objectContaining({ id: c!.id, keyHeader: 'X-API-Key' }))
  require.value = BINH_KEY
  const e = await rpcError(binh.connections.setMcpKey({ connectorId: c!.id, apiKey: 'sk-sai-hoan-toan' }))
  expect(e).toMatchObject({ code: 'BAD_REQUEST', message: BAD })
  expect(await connsOf(c!.id)).toHaveLength(1)
  expect(await binh.connections.setMcpKey({ connectorId: c!.id, apiKey: BINH_KEY })).toEqual({ ok: true })
  const mine = (await connsOf(c!.id)).find((x) => x.userId === binhId)!
  expect((await tokenOf(binhId, mine.id)).access).toBe(BINH_KEY)
  noKeys(await binh.connections.list({}))
})

test('nối lại: khoá mới đưa needs_reauth về ok, không xoá nguồn hay kết nối', async () => {
  const [c] = await connectorsOf('Kho')
  const mine = (await connsOf(c!.id)).find((x) => x.userId === binhId)!
  await api.deps.systemDb.update(schema.connection).set({ status: 'needs_reauth' }).where(eq(schema.connection.id, mine.id))
  expect((await binh.connections.list({})).mine).toContainEqual(expect.objectContaining({ id: mine.id, status: 'needs_reauth', keyHeader: 'X-API-Key' }))
  require.value = 'sk-binh-bi-mat-moi'
  await binh.connections.setMcpKey({ connectorId: c!.id, apiKey: 'sk-binh-bi-mat-moi' })
  const after = (await connsOf(c!.id)).find((x) => x.userId === binhId)!
  expect(after).toMatchObject({ id: mine.id, status: 'ok' })
  expect((await tokenOf(binhId, after.id)).access).toBe('sk-binh-bi-mat-moi')
})

test('cửa sổ /api/connect/start không mở OAuth cho nguồn dùng khoá', async () => {
  const [c] = await connectorsOf('Kho')
  const r = await api.request(`/api/connect/start?connector=${c!.id}`, { headers: { cookie: lanCookie } })
  expect(r.status).toBe(400)
  expect(await r.text()).toContain('khoá API')
})

test('thành viên: theo công tắc tự thêm; nguồn riêng không ai khác nối được; Bearer', async () => {
  const e = await rpcError(binh.connections.addMcp({ label: 'Của Bình', url: `${bearer.url}/mcp`, apiKey: LAN_KEY }))
  expect(e.code).toBe('FORBIDDEN')
  await lan.orgConnect.set({ allowMemberMcp: true })
  const r = await binh.connections.addMcp({ label: 'Của Bình', url: `${bearer.url}/mcp`, apiKey: LAN_KEY })
  expect(r).toMatchObject({ company: false, keyHeader: 'Authorization' })
  const [c] = await connectorsOf('Của Bình')
  expect(c!.ownerUserId).toBe(binhId)
  expect((await rpcError(lan.connections.setMcpKey({ connectorId: c!.id, apiKey: LAN_KEY }))).code).toBe('NOT_FOUND')
  await lan.orgConnect.set({ allowMemberMcp: false })
})

const addOdd = (label: string) => lan.connections.addMcp({ label, url: `${odd.url}/mcp`, apiKey: LAN_KEY })
const REFUSED = 'Máy chủ từ chối khi thử bằng khoá này. Kiểm lại khoá và tên header rồi thử lại.'
const fail = { error: { code: -32001, message: SERVER_TEXT } }

test.each([
  ['initialize trả lỗi trong HTTP 200', (m: { id?: number; method: string }) => json(rpc(m.id, fail))],
  ['initialize không có result (SSE)', (m: { id?: number; method: string }) => sse(rpc(m.id, fail))],
  ['tools/list trả lỗi trong HTTP 200', (m: { id?: number; method: string }) => (m.method === 'tools/list' ? json(rpc(m.id, fail)) : json(rpc(m.id, INIT)))],
  ['tools/list trả lỗi qua SSE', (m: { id?: number; method: string }) => sse(rpc(m.id, m.method === 'tools/list' ? fail : INIT))],
  ['tools/list trả 500', (m: { id?: number; method: string }) => (m.method === 'tools/list' ? { status: 500, body: SERVER_TEXT } : json(rpc(m.id, INIT)))],
])('thử khoá: %s thì từ chối bằng câu chung, không lưu gì', async (name, reply) => {
  script = reply
  const e = await rpcError(addOdd(`Lạ ${name}`))
  expect(e).toMatchObject({ code: 'BAD_REQUEST', message: REFUSED })
  expect(JSON.stringify(e)).not.toContain(SERVER_TEXT)
  expect(await connectorsOf(`Lạ ${name}`)).toHaveLength(0)
})

test('thử khoá: gửi notifications/initialized kèm Mcp-Session-Id trước tools/list; đọc được SSE', async () => {
  const seen: Array<[string, string | undefined]> = []
  script = (m, session) => {
    seen.push([m.method, session])
    if (m.method === 'initialize') return { headers: { 'content-type': 'text/event-stream', 'mcp-session-id': 'phien-1' }, body: `: ping\n\ndata: ${rpc(m.id, INIT)}\n\n` }
    if (m.method === 'notifications/initialized') return { status: 202 }
    // Máy chủ có phiên: chưa nhận initialized hay thiếu mã phiên thì báo lỗi.
    if (session !== 'phien-1' || !seen.some(([x]) => x === 'notifications/initialized')) return { status: 400 }
    return sse(rpc(m.id, { result: { tools: [] } }))
  }
  expect(await addOdd('Có phiên')).toMatchObject({ probe: { status: 'ok_key' } })
  expect(seen).toEqual([['initialize', undefined], ['notifications/initialized', 'phien-1'], ['tools/list', 'phien-1']])
})

test('thử khoá: máy chủ không có tool (-32601) vẫn nhận; danh sách tool rất lớn vẫn nhận', async () => {
  script = (m) => json(rpc(m.id, m.method === 'tools/list' ? { error: { code: -32601, message: 'method not found' } } : INIT))
  expect(await addOdd('Không tool')).toMatchObject({ probe: { status: 'ok_key' } })
  script = (m) => json(rpc(m.id, m.method === 'tools/list' ? { result: { tools: [{ name: 'a', description: 'x'.repeat(2 << 20) }] } } : INIT))
  expect(await addOdd('Nhiều tool')).toMatchObject({ probe: { status: 'ok_key' } })
})

test('thử máy chủ chuyển hướng: bảo nhập địa chỉ cuối (cả khoá API lẫn tự nhận diện)', async () => {
  const MOVED = 'Máy chủ chuyển hướng sang địa chỉ khác. Nhập địa chỉ cuối cùng (sau chuyển hướng) rồi thử lại.'
  script = () => ({ status: 308, headers: { location: 'https://khac.test.vn/mcp' } })
  expect((await rpcError(addOdd('Chuyển'))).message).toBe(MOVED)
  expect(await lan.connections.probeMcp({ url: `${odd.url}/mcp` })).toEqual({ status: 'error', message: MOVED })
})

test('setMcpKey chỉ cho nguồn dùng khoá; thử khoá tính vào hạn mức', async () => {
  const [c] = await connectorsOf('Kho')
  expect((await rpcError(lan.connections.setMcpKey({ connectorId: 'khong-co', apiKey: LAN_KEY }))).code).toBe('NOT_FOUND')
  api.deps.env.mcpProbePerMinute = 0
  expect((await rpcError(lan.connections.setMcpKey({ connectorId: c!.id, apiKey: LAN_KEY }))).code).toBe('TOO_MANY_REQUESTS')
})
