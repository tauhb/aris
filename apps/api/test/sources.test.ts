import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { apiSecretOf, schema } from '@aris/db'
import { rpcClient, runtimeCalls, startTestApi, type TestApi } from './helpers.ts'

// Máy chủ API giả tối thiểu cùng dạng startFakeApi của @aris/testkit (Task 5 thêm vào testkit; gộp xong có thể đổi sang bản đó).
interface FakeCall { method: string; path: string; headers: Record<string, string | string[] | undefined>; body: string }
interface FakeApi { port: number; calls: FakeCall[]; reply(fn: (c: FakeCall) => { status: number; body: string } | undefined): void; close(): Promise<void> }
async function startFakeApi(): Promise<FakeApi> {
  const calls: FakeCall[] = []
  let fn: Parameters<FakeApi['reply']>[0] = () => undefined
  const srv = createServer((req, res) => {
    const chunks: Buffer[] = []
    req.on('data', (b: Buffer) => chunks.push(b))
    req.on('end', () => {
      const c: FakeCall = { method: req.method ?? 'GET', path: new URL(req.url ?? '/', 'http://x').pathname, headers: req.headers, body: Buffer.concat(chunks).toString('utf8') }
      calls.push(c)
      const r = fn(c) ?? { status: 200, body: JSON.stringify({ ok: true, path: c.path }) }
      res.writeHead(r.status, { 'content-type': 'application/json' }).end(r.body)
    })
  })
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok))
  return { port: (srv.address() as AddressInfo).port, calls, reply: (f) => { fn = f }, close: () => new Promise((ok) => srv.close(() => ok())) }
}

let api: TestApi, fake: FakeApi
let minh: ReturnType<typeof rpcClient>, lan: ReturnType<typeof rpcClient>, thao: ReturnType<typeof rpcClient>
let orgId: string, lanId: string, lanCookie: string
const ORIGINAL = readFileSync(join(import.meta.dirname, 'fixtures/openapi/kho-3.0.json'), 'utf8')
let spec = ORIGINAL
const introspection = readFileSync(join(import.meta.dirname, 'fixtures/graphql/introspection.json'), 'utf8')
const KEY = 'sk-kho-9f8e7d6c1234'
const url = (p: string) => `http://api.thu.test:${fake.port}${p}`

beforeAll(async () => {
  api = await startTestApi()
  api.deps.env.sourceTesting = { lookup: async () => ['127.0.0.1'], alwaysBlocked: () => false }
  api.deps.env.sourcePreviewPerMinute = 1000
  fake = await startFakeApi()
  fake.reply((c) => {
    if (c.path === '/openapi.json') return { status: 200, body: spec }
    if (c.path === '/graphql-sau') return { status: 413, body: '{"errors":[{"message":"Query depth limit exceeded."}]}' }
    if (c.path === '/graphql') return c.headers['x-api-key'] === 'gql-1234' ? { status: 200, body: introspection } : { status: 401, body: '{}' }
    return undefined
  })
  const cookie = await api.signUp('minh@anphat.vn', 'Minh'); minh = rpcClient(api, cookie)
  await minh.members.invite({ email: 'lan@anphat.vn', role: 'member' })
  await minh.members.invite({ email: 'thao@anphat.vn', role: 'member' })
  lanCookie = await api.signUp('lan@anphat.vn', 'Lan'); lan = rpcClient(api, lanCookie)
  thao = rpcClient(api, await api.signUp('thao@anphat.vn', 'Thảo'))
  orgId = (await minh.me.get()).org.id; lanId = (await lan.me.get()).user.id
  await api.deps.systemDb.insert(schema.orgPolicy).values({ orgId, internalAllow: ['127.0.0.1/32'] })
})
afterAll(async () => { await fake?.close(); await api?.close() })

const save = (enabled: string[], extra: Record<string, unknown> = {}) => lan.sources.save({ kind: 'openapi', url: url('/openapi.json'), label: 'Kho hàng nội bộ', auth: { type: 'api_key', in: 'header', name: 'X-Api-Key' }, enabled, key: KEY, ...extra })

test('xem trước: địa chỉ nội bộ chưa mở bị chặn; tệp hợp lệ trả thao tác Đọc/Ghi, kiểu đăng nhập từ securitySchemes', async () => {
  await expect(lan.sources.preview({ kind: 'openapi', url: 'https://10.0.3.12/openapi.json' })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Địa chỉ nội bộ bị chặn' })
  const p = await lan.sources.preview({ kind: 'openapi', url: url('/openapi.json') })
  expect(p.name).toBe('Kho hàng nội bộ')
  expect(p.auth).toEqual({ type: 'api_key', in: 'header', name: 'X-Api-Key' })
  expect(p.operations.map((o) => [o.id, o.kind, o.method, o.path])).toEqual([
    ['get_stock_by_sku', 'read', 'GET', '/stock/{sku}'], ['list_warehouses', 'read', 'GET', '/warehouses'],
    ['create_export', 'write', 'POST', '/exports'], ['cancel_export', 'write', 'DELETE', '/exports/{id}'],
  ])
  expect(p.tooMany).toBeNull()
  expect(p.skipped.map((s) => s.reason)).toContain('multipart / tải tệp lên chưa hỗ trợ')
})

test('xem trước: nội dung dán quá 2 MB bị từ chối; tệp sai báo lỗi kèm vị trí', async () => {
  await expect(lan.sources.preview({ kind: 'openapi', text: `{"a":"${'é'.repeat(1_100_000)}"}` })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Tệp mô tả quá 2 MB' })
  await expect(lan.sources.preview({ kind: 'openapi', text: 'openapi: 3.0.0\npaths: [\n' })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: expect.stringMatching(/^YAML sai ở dòng/) })
})

test('lưu: nguồn cá nhân, công tắc theo lựa chọn, khoá mã hoá bằng khoá công ty; không RPC nào trả khoá', async () => {
  const { connectorId } = await save(['get_stock_by_sku', 'list_warehouses', 'create_export'])
  const [c] = await api.deps.systemDb.select().from(schema.connector).where(eq(schema.connector.id, connectorId))
  expect(c).toMatchObject({ kind: 'openapi', ownerUserId: lanId, specSourceUrl: url('/openapi.json'), scope: null })
  expect(c!.spec!.operations.map((o) => [o.id, o.enabled])).toEqual([['get_stock_by_sku', true], ['list_warehouses', true], ['create_export', true], ['cancel_export', false]])
  const [conn] = await api.deps.systemDb.select().from(schema.connection).where(eq(schema.connection.connectorId, connectorId))
  expect(conn!.accessToken).not.toContain(KEY)
  expect(await apiSecretOf(api.deps.systemDb, api.deps.env.masterKey, conn!.id)).toBe(KEY)
  const list = await lan.connections.list({})
  expect(list.apiSources).toContainEqual(expect.objectContaining({ connectorId, label: 'Kho hàng nội bộ', kind: 'openapi', authType: 'api_key', keyHint: '•••• 1234', mine: true, company: false, operations: 3, reloadable: true }))
  expect(list.mine.some((m) => m.connectorId === connectorId)).toBe(false)
  for (const out of [list, await lan.sources.get({ connectorId })]) expect(JSON.stringify(out)).not.toContain(KEY)
  // Nguồn cá nhân không phải thao tác quản trị: không có dòng nhật ký (R10).
  expect(await api.deps.systemDb.select().from(schema.auditEvent).where(eq(schema.auditEvent.targetKind, 'connector'))).toEqual([])
})

test('khoá: nhập lại thì đè và báo runtime giải thẻ Nối; nguồn không cần khoá thì từ chối; người khác không thấy nguồn cá nhân', async () => {
  const { connectorId } = await save([], { label: 'Kho 2' })
  const before = runtimeCalls(api).length
  expect(await lan.sources.setKey({ connectorId, key: 'sk-moi-123456abcd' })).toEqual({ keyHint: '•••• abcd' })
  expect(runtimeCalls(api).slice(before).some(([k]) => k === 'connectors.connected')).toBe(true)
  await expect(thao.sources.get({ connectorId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(thao.sources.setKey({ connectorId, key: 'x-khoa-cua-thao' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(minh.sources.remove({ connectorId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('GraphQL: endpoint đòi khoá thì needsKey; có khoá thì introspection ra thao tác; khoá dùng xem trước không lưu', async () => {
  const p1 = await lan.sources.preview({ kind: 'graphql', url: url('/graphql') })
  expect(p1).toMatchObject({ needsKey: true, operations: [] })
  const p2 = await lan.sources.preview({ kind: 'graphql', url: url('/graphql'), auth: { type: 'api_key', in: 'header', name: 'X-Api-Key' }, key: 'gql-1234' })
  expect(p2.needsKey).toBe(false)
  expect(p2.operations.map((o) => [o.id, o.kind])).toEqual([['rate', 'read'], ['currencies', 'read'], ['now', 'read'], ['set_alert', 'write']])
  expect(await api.deps.systemDb.select().from(schema.connection).where(eq(schema.connection.accessToken, 'gql-1234'))).toEqual([])
})

test('GraphQL: máy chủ từ chối câu đọc schema (413) thì báo rõ lý do', async () => {
  await expect(lan.sources.preview({ kind: 'graphql', url: url('/graphql-sau') })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Máy chủ GraphQL từ chối câu đọc schema (HTTP 413). Có thể máy chủ giới hạn độ sâu hoặc tắt introspection.' })
})

test('nạp lại: giữ công tắc thao tác cũ theo id, thao tác mới bật, báo thêm/bỏ; tệp không đổi thì changed false', async () => {
  const { connectorId } = await save(['get_stock_by_sku'], { label: 'Kho nạp lại' })
  expect(await lan.sources.reload({ connectorId })).toEqual({ changed: false, added: 0, removed: 0, baseUrlChanged: null })
  const doc = JSON.parse(spec) as { paths: Record<string, unknown> }
  delete doc.paths['/warehouses']
  doc.paths['/transfers'] = { get: { operationId: 'listTransfers', summary: 'Phiếu chuyển kho' } }
  spec = JSON.stringify(doc)
  expect(await lan.sources.reload({ connectorId })).toEqual({ changed: true, added: 1, removed: 1, baseUrlChanged: null })
  const d = await lan.sources.get({ connectorId })
  expect(d.operations.map((o) => [o.id, o.enabled])).toEqual([['get_stock_by_sku', true], ['create_export', false], ['cancel_export', false], ['list_transfers', true]])
  spec = ORIGINAL
})

test('sửa thao tác và gỡ: chỉ chủ; gỡ thì nguồn lưu trữ, không còn trong danh sách', async () => {
  const { connectorId } = await save(['get_stock_by_sku'], { label: 'Kho gỡ' })
  await lan.sources.setOperations({ connectorId, enabled: ['list_warehouses'] })
  expect((await lan.sources.get({ connectorId })).operations.filter((o) => o.enabled).map((o) => o.id)).toEqual(['list_warehouses'])
  await lan.sources.remove({ connectorId })
  expect((await lan.connections.list({})).apiSources.some((s) => s.connectorId === connectorId)).toBe(false)
  expect((await api.deps.systemDb.select().from(schema.connector).where(eq(schema.connector.id, connectorId)))[0]!.archivedAt).not.toBeNull()
})

test('member_install tắt: nhân sự không xem trước, không lưu được (kiểm ở server); chủ sở hữu vẫn được; nguồn cũ vẫn còn', async () => {
  await api.deps.systemDb.update(schema.orgPolicy).set({ memberInstall: false }).where(eq(schema.orgPolicy.orgId, orgId))
  await expect(lan.sources.preview({ kind: 'openapi', url: url('/openapi.json') })).rejects.toMatchObject({ code: 'FORBIDDEN', message: 'Công ty chưa cho nhân sự tự cài plugin và thêm nguồn API.' })
  await expect(save([])).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect((await lan.connections.list({})).canInstall).toBe(false)
  expect((await minh.connections.list({})).canInstall).toBe(true)
  expect((await minh.sources.preview({ kind: 'openapi', url: url('/openapi.json') })).operations.length).toBeGreaterThan(0)
  expect((await lan.connections.list({})).apiSources.length).toBeGreaterThan(0)
  await api.deps.systemDb.update(schema.orgPolicy).set({ memberInstall: true }).where(eq(schema.orgPolicy.orgId, orgId))
})

test('/api/connect/start với nguồn API: 400, hướng dẫn nhập khoá trong Kết nối', async () => {
  const { connectorId } = await save([], { label: 'Kho start' })
  const res = await api.request(`/api/connect/start?connector=${connectorId}`, { headers: { cookie: lanCookie } })
  expect(res.status).toBe(400)
  expect(await res.text()).toContain('Nguồn API nhập khoá trong Skills và Kết nối → Kết nối của tôi')
})

test('nguồn không cần khoá: setKey từ chối; nguồn dán nội dung không nạp lại được', async () => {
  const { connectorId } = await lan.sources.save({ kind: 'openapi', text: ORIGINAL, label: 'Kho dán', auth: { type: 'none' }, enabled: ['list_warehouses'] })
  await expect(lan.sources.setKey({ connectorId, key: 'sk-khong-can-123456' })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Nguồn này không cần khoá' })
  await expect(lan.sources.reload({ connectorId })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  expect((await lan.connections.list({})).apiSources.find((s) => s.connectorId === connectorId)).toMatchObject({ authType: 'none', keyHint: null, reloadable: false })
})

test('nguồn công ty: ngoài phạm vi thì nhân sự không thấy; trong phạm vi thì thấy, nhập khoá được, không sửa được', async () => {
  const minhId = (await minh.me.get()).user.id
  const [cr] = await api.deps.systemDb.select({ spec: schema.connector.spec }).from(schema.connector).where(eq(schema.connector.label, 'Kho hàng nội bộ'))
  const base = { orgId, kind: 'openapi' as const, createdBy: minhId, ownerUserId: null, spec: cr!.spec, specSourceUrl: url('/openapi.json') }
  const out = crypto.randomUUID(), inside = crypto.randomUUID()
  await api.deps.systemDb.insert(schema.connector).values([
    { ...base, id: out, label: 'Kho phòng khác', scope: { all: false, spaceIds: ['khong-co-space-nay'], departmentIds: [] } },
    { ...base, id: inside, label: 'Kho công ty', scope: null },
  ])
  const rows = (await lan.connections.list({})).apiSources
  expect(rows.some((s) => s.connectorId === out)).toBe(false)
  expect(rows.find((s) => s.connectorId === inside)).toMatchObject({ company: true, mine: false, keyHint: null })
  await expect(lan.sources.get({ connectorId: out })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect(await lan.sources.get({ connectorId: inside })).toMatchObject({ company: true, canManage: false })
  expect(await lan.sources.setKey({ connectorId: inside, key: 'sk-cua-lan-778899' })).toEqual({ keyHint: '•••• 8899' })
  await expect(lan.sources.setOperations({ connectorId: inside, enabled: [] })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect(await minh.sources.get({ connectorId: out })).toMatchObject({ canManage: true })
})

test('xoá khoá: nguồn công ty đã ra ngoài phạm vi vẫn xoá được khoá của chính mình', async () => {
  const [c] = await api.deps.systemDb.select({ id: schema.connector.id }).from(schema.connector).where(eq(schema.connector.label, 'Kho công ty'))
  await api.deps.systemDb.update(schema.connector).set({ scope: { all: false, spaceIds: ['khong-co-space-nay'], departmentIds: [] } }).where(eq(schema.connector.id, c!.id))
  await expect(lan.sources.get({ connectorId: c!.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(thao.sources.clearKey({ connectorId: c!.id })).rejects.toMatchObject({ code: 'NOT_FOUND' }) // không có khoá, không thấy nguồn
  expect(await lan.sources.clearKey({ connectorId: c!.id })).toEqual({ ok: true })
  expect(await api.deps.systemDb.select().from(schema.connection).where(and(eq(schema.connection.connectorId, c!.id), eq(schema.connection.userId, lanId)))).toEqual([])
  await api.deps.systemDb.update(schema.connector).set({ scope: null }).where(eq(schema.connector.id, c!.id))
})

test('xoá khoá: xoá kết nối của mình và gán bot dùng chung theo kết nối đó; báo runtime', async () => {
  const { connectorId } = await save([], { label: 'Kho xoá khoá' })
  const [conn] = await api.deps.systemDb.select().from(schema.connection).where(eq(schema.connection.connectorId, connectorId))
  const [bot] = await api.deps.systemDb.select({ id: schema.bot.id }).from(schema.bot).where(eq(schema.bot.orgId, orgId)).limit(1)
  expect(bot).toBeDefined()
  if (bot) await api.deps.systemDb.insert(schema.botConnection).values({ botId: bot.id, connectorId, connectionId: conn!.id, setBy: lanId })
  const before = runtimeCalls(api).length
  await thao.sources.clearKey({ connectorId }).then(() => { throw new Error('không được') }, (e) => expect(e).toMatchObject({ code: 'NOT_FOUND' }))
  expect(await lan.sources.clearKey({ connectorId })).toEqual({ ok: true })
  expect(await api.deps.systemDb.select().from(schema.connection).where(eq(schema.connection.connectorId, connectorId))).toEqual([])
  expect(await api.deps.systemDb.select().from(schema.botConnection).where(eq(schema.botConnection.connectorId, connectorId))).toEqual([])
  expect(runtimeCalls(api).slice(before)).toContainEqual(['connectors.changed', expect.objectContaining({ orgId, userId: lanId, botIds: bot ? [bot.id] : [] })])
  expect((await lan.connections.list({})).apiSources.find((s) => s.connectorId === connectorId)).toMatchObject({ keyHint: null, status: null })
})

test('gỡ: xoá mọi kết nối (ciphertext) của nguồn trong cùng giao dịch', async () => {
  const { connectorId } = await save([], { label: 'Kho gỡ sạch' })
  expect(await api.deps.systemDb.select().from(schema.connection).where(eq(schema.connection.connectorId, connectorId))).toHaveLength(1)
  await lan.sources.remove({ connectorId })
  expect(await api.deps.systemDb.select().from(schema.connection).where(eq(schema.connection.connectorId, connectorId))).toEqual([])
})

test('địa chỉ gốc: lưu khác bản xem trước thì báo lỗi; nạp lại thấy đổi thì không tự nhận, acceptBaseUrl mới nhận', async () => {
  await expect(save([], { label: 'Kho gốc lạ', baseUrl: 'https://kho.khac.test/v1' })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: expect.stringContaining('Địa chỉ gốc trong tệp mô tả vừa đổi') })
  const { connectorId } = await save(['get_stock_by_sku'], { label: 'Kho gốc', baseUrl: 'https://kho.anphat.test/v1' })
  const doc = JSON.parse(ORIGINAL) as { servers: unknown }
  doc.servers = [{ url: 'https://ke-gian.test/v1' }]
  spec = JSON.stringify(doc)
  try {
    const r = await lan.sources.reload({ connectorId })
    expect(r).toEqual({ changed: false, added: 0, removed: 0, baseUrlChanged: { from: 'https://kho.anphat.test/v1', to: 'https://ke-gian.test/v1' } })
    expect((await lan.sources.get({ connectorId })).baseUrl).toBe('https://kho.anphat.test/v1')
    expect(await lan.sources.reload({ connectorId, acceptBaseUrl: true })).toMatchObject({ changed: true, baseUrlChanged: { from: 'https://kho.anphat.test/v1', to: 'https://ke-gian.test/v1' } })
    expect((await lan.sources.get({ connectorId })).baseUrl).toBe('https://ke-gian.test/v1')
  } finally { spec = ORIGINAL }
})

test('member_install tắt: nhân sự không nạp lại, không bật thêm thao tác; vẫn tắt thao tác, đặt/xoá khoá và gỡ được', async () => {
  const { connectorId } = await save(['get_stock_by_sku', 'list_warehouses'], { label: 'Kho khi tắt' })
  await api.deps.systemDb.update(schema.orgPolicy).set({ memberInstall: false }).where(eq(schema.orgPolicy.orgId, orgId))
  try {
    const off = { code: 'FORBIDDEN', message: 'Công ty chưa cho nhân sự tự cài plugin và thêm nguồn API.' }
    await expect(lan.sources.reload({ connectorId })).rejects.toMatchObject(off)
    await expect(lan.sources.setOperations({ connectorId, enabled: ['get_stock_by_sku', 'create_export'] })).rejects.toMatchObject(off)
    await lan.sources.setOperations({ connectorId, enabled: ['get_stock_by_sku'] })
    expect((await lan.sources.get({ connectorId })).operations.filter((o) => o.enabled).map((o) => o.id)).toEqual(['get_stock_by_sku'])
    expect(await lan.sources.setKey({ connectorId, key: 'sk-khi-tat-112233' })).toEqual({ keyHint: '•••• 2233' })
    await lan.sources.clearKey({ connectorId })
    await lan.sources.remove({ connectorId })
  } finally { await api.deps.systemDb.update(schema.orgPolicy).set({ memberInstall: true }).where(eq(schema.orgPolicy.orgId, orgId)) }
})

test('chi tiết nguồn công ty: nhân sự thấy đường dẫn tệp đã che query; quản trị thấy nguyên', async () => {
  const minhId = (await minh.me.get()).user.id
  const [cr] = await api.deps.systemDb.select({ spec: schema.connector.spec }).from(schema.connector).where(eq(schema.connector.label, 'Kho hàng nội bộ'))
  const id = crypto.randomUUID(), raw = 'https://kho.anphat.test/openapi.json?token=bi-mat-123&v=2'
  await api.deps.systemDb.insert(schema.connector).values({ id, orgId, kind: 'openapi', label: 'Kho có token', createdBy: minhId, ownerUserId: null, spec: cr!.spec, specSourceUrl: raw })
  expect((await lan.sources.get({ connectorId: id })).specSourceUrl).toBe('https://kho.anphat.test/openapi.json?token=***&v=***')
  expect((await minh.sources.get({ connectorId: id })).specSourceUrl).toBe(raw)
})

test('xem trước quá số lần mỗi phút: TOO_MANY_REQUESTS', async () => {
  api.deps.env.sourcePreviewPerMinute = 1
  try {
    await expect(lan.sources.preview({ kind: 'openapi', url: url('/openapi.json') })).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' })
    await expect(save([], { label: 'Nhanh quá' })).rejects.toMatchObject({ code: 'TOO_MANY_REQUESTS' })
  } finally { api.deps.env.sourcePreviewPerMinute = 1000 }
})

test('địa chỉ gốc trỏ vào địa chỉ nội bộ chưa mở: xem trước và lưu đều báo "Địa chỉ nội bộ bị chặn"', async () => {
  const text = JSON.stringify({ openapi: '3.0.0', info: { title: 'Nội bộ' }, servers: [{ url: 'http://10.1.2.3/api' }], paths: { '/x': { get: { operationId: 'getX' } } } })
  await expect(lan.sources.preview({ kind: 'openapi', text })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Địa chỉ nội bộ bị chặn' })
  await expect(lan.sources.save({ kind: 'openapi', text, label: 'Nội bộ', auth: { type: 'none' }, enabled: ['get_x'] })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Địa chỉ nội bộ bị chặn' })
  const ok = JSON.stringify({ openapi: '3.0.0', info: { title: 'Ngoài' }, servers: [{ url: 'https://api.ngoai.test/v1' }], paths: { '/x': { get: { operationId: 'getX' } } } })
  expect((await lan.sources.preview({ kind: 'openapi', text: ok })).baseUrl).toBe('https://api.ngoai.test/v1')
})
