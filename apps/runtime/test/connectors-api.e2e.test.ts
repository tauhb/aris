// Nguồn API qua find_tool/use_tool (GĐ 5E): nguồn không cần đăng nhập, khoá của người, kết nối dùng chung chỉ đọc, 401, 429, internal_allow đọc mỗi lần gọi.
import { randomBytes } from 'node:crypto'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { createTestDatabase, startFakeApi, type FakeApi, type TestDatabase } from '@aris/testkit'
import { createDb, newWrappedSpaceKey, orgPolicyOf, putApiKey, runMigrations, schema, type ApiSpec, type Db } from '@aris/db'
import { Connectors, EXTERNAL_NOTE } from '../src/connectors/service.ts'
import { privateSession } from '../src/session-key.ts'

const master = randomBytes(32)
let t: TestDatabase, db: Db, end: () => Promise<void>, api: FakeApi, c: Connectors, lanKey: string, erpShared: string
let seq = 0
const taints: Array<{ runId: string; source: string }> = []
const session = privateSession('b2')

async function call(name: string, args: Record<string, unknown> = {}) {
  const runId = `r${++seq}`, toolCallId = `tc${seq}`
  const op = await c.resolveOp({ botId: 'b2', session, runId, toolCallId, name })
  const out = await c.use('b2', session, runId, { name, args, toolCallId })
  return { op, out }
}
const find = async (connector?: string) => JSON.parse(await c.find('b2', session, undefined, connector ? { connector } : {})) as { results: Array<{ name: string; description: string; kind: string }>; unavailable?: string[] }

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const d = createDb(t.ownerUrl); db = d.db; end = () => d.pool.end()
  api = await startFakeApi()
  const base = `http://api.thu.test:${api.port}`
  for (const [id, email] of [['u1', 'quantri@x.vn'], ['u2', 'lan@x.vn']]) await db.insert(schema.user).values({ id: id!, name: id!, email: email! })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  await db.insert(schema.member).values([{ id: 'm1', organizationId: 'o1', userId: 'u1', role: 'owner' }, { id: 'm2', organizationId: 'o1', userId: 'u2', role: 'member' }])
  await db.insert(schema.space).values({ id: 's1', orgId: 'o1', name: 'Chung', ownerId: 'u1' })
  await db.insert(schema.spaceMember).values([{ spaceId: 's1', orgId: 'o1', userId: 'u1', role: 'owner' }, { spaceId: 's1', orgId: 'o1', userId: 'u2', role: 'member' }])
  await db.insert(schema.spaceKey).values({ spaceId: 's1', orgId: 'o1', wrappedKey: newWrappedSpaceKey(master, 's1') })
  await db.insert(schema.bot).values({ id: 'b2', orgId: 'o1', spaceId: 's1', ownerId: 'u2', name: 'Bot Lan' })
  const fxRate: ApiSpec = { baseUrl: `${base}/graphql`, auth: { type: 'none' }, operations: [
    { id: 'rate', name: 'rate', description: 'Tỷ giá của một mã tiền', kind: 'read', enabled: true, params: { type: 'object', required: ['code'], properties: { code: { type: 'string' } } }, graphql: { op: 'query', field: 'rate', args: [{ name: 'code', type: 'String!' }], selection: 'code value' } },
  ] }
  const kho: ApiSpec = { baseUrl: `${base}/v1`, auth: { type: 'api_key', in: 'header', name: 'X-Api-Key' }, operations: [
    { id: 'get_stock', name: 'Tra tồn kho theo mã', description: 'Tra tồn', kind: 'read', enabled: true, method: 'GET', path: '/stock/{sku}', params: { type: 'object', required: ['sku'], properties: { sku: { type: 'string' } } }, bind: { path: ['sku'], query: [], header: [], body: false } },
    { id: 'cancel_export', name: 'Huỷ phiếu xuất', description: 'Huỷ', kind: 'write', enabled: false, method: 'DELETE', path: '/exports/{id}', params: { type: 'object' }, bind: { path: ['id'], query: [], header: [], body: false } },
  ] }
  const erp: ApiSpec = { baseUrl: `${base}/erp`, auth: { type: 'bearer' }, operations: [
    { id: 'list_invoices', name: 'Danh sách hoá đơn', description: 'Hoá đơn', kind: 'read', enabled: true, method: 'GET', path: '/invoices', params: { type: 'object' }, bind: { path: [], query: [], header: [], body: false } },
    { id: 'create_invoice', name: 'Tạo hoá đơn', description: 'Tạo', kind: 'write', enabled: true, method: 'POST', path: '/invoices', params: { type: 'object' }, bind: { path: [], query: [], header: [], body: true } },
  ] }
  await db.insert(schema.connector).values([
    { id: 'cn-ty-gia', orgId: 'o1', kind: 'graphql', label: 'Tỷ giá ngoại tệ', createdBy: 'u1', spec: fxRate },
    { id: 'cn-kho', orgId: 'o1', kind: 'openapi', label: 'Kho hàng nội bộ', createdBy: 'u2', ownerUserId: 'u2', spec: kho },
    { id: 'cn-erp', orgId: 'o1', kind: 'openapi', label: 'ERP An Phát', createdBy: 'u1', spec: erp },
    // Nguồn không cần đăng nhập, cá nhân của quản trị (u1): bot của Lan không thấy, không gọi được.
    { id: 'cn-mo-u1', orgId: 'o1', kind: 'openapi', label: 'Nguồn riêng quản trị', createdBy: 'u1', ownerUserId: 'u1', spec: { baseUrl: `${base}/rieng`, auth: { type: 'none' }, operations: [
      { id: 'ping', name: 'ping', description: 'ping', kind: 'read', enabled: true, method: 'GET', path: '/ping', params: { type: 'object' }, bind: { path: [], query: [], header: [], body: false } },
    ] } },
  ])
  lanKey = (await db.transaction((tx) => putApiKey(tx, master, { orgId: 'o1', connectorId: 'cn-kho', userId: 'u2', value: 'sk-kho-1234' }))).id
  erpShared = (await db.transaction((tx) => putApiKey(tx, master, { orgId: 'o1', connectorId: 'cn-erp', userId: 'u1', value: 'tok-erp-5678' }))).id
  await db.update(schema.connection).set({ shared: true, permissions: ['read'], connectionAll: true }).where(eq(schema.connection.id, erpShared))
  await db.insert(schema.orgPolicy).values({ orgId: 'o1', internalAllow: ['127.0.0.1/32'] })
  c = new Connectors({
    db, master, redact: async () => (text: string) => text, taint: async (p) => { taints.push({ runId: p.runId, source: p.source }) },
    sourceNet: async (orgId) => ({ allow: (await orgPolicyOf(db, orgId)).internalAllow, self: { cidrs: [], hostPorts: [] }, alwaysBlocked: () => false, lookup: async () => ['127.0.0.1'] }),
  })
}, 120_000)
afterAll(async () => { await api?.close(); await end?.(); await t?.drop() })
beforeEach(async () => {
  api.reply(null)
  taints.length = 0
  await db.update(schema.connection).set({ status: 'ok' }).where(inArray(schema.connection.id, [lanKey, erpShared]))
  await db.update(schema.orgPolicy).set({ internalAllow: ['127.0.0.1/32'] }).where(eq(schema.orgPolicy.orgId, 'o1'))
})

test('find_tool: thao tác bật của ba nguồn, mô tả đánh dấu nguồn ngoài; thao tác tắt và thao tác ghi của kết nối chỉ đọc không hiện', async () => {
  const r = await find()
  const names = r.results.map((x) => x.name).sort()
  expect(names).toEqual(['erp_an_phat.list_invoices', 'kho_hang_noi_bo.get_stock', 'ty_gia_ngoai_te.rate'])
  expect(r.results.find((x) => x.name === 'ty_gia_ngoai_te.rate')!.description.startsWith(EXTERNAL_NOTE)).toBe(true)
})

test('nguồn không cần đăng nhập: gọi ngay, không có header đăng nhập; GraphQL gửi document và biến', async () => {
  api.reply((x) => (x.path === '/graphql' ? { status: 200, body: '{"data":{"rate":{"code":"USD","value":25400}}}' } : undefined))
  const { op, out } = await call('ty_gia_ngoai_te.rate', { code: 'USD' })
  expect(op).toMatchObject({ kind: 'read', callable: true })
  expect(out).toEqual({ ok: true, text: '{"data":{"rate":{"code":"USD","value":25400}}}' })
  const last = api.calls.at(-1)!
  expect(last.headers.authorization).toBeUndefined()
  expect(JSON.parse(last.body)).toEqual({ query: 'query Aris($code: String!) { rate(code: $code) { code value } }', variables: { code: 'USD' } })
})

test('nguồn có khoá: gắn khoá của người, che khoá nếu máy chủ chép lại; thao tác tắt không gọi được', async () => {
  api.reply((x) => ({ status: 200, body: JSON.stringify({ sku: 'A1', qty: 12, echo: x.headers['x-api-key'] }) }))
  const { out } = await call('kho_hang_noi_bo.get_stock', { sku: 'A1' })
  expect(api.calls.at(-1)!.headers['x-api-key']).toBe('sk-kho-1234')
  expect(out.text).not.toContain('sk-kho-1234')
  expect(out.text).toContain('[đã che]')
  const before = api.calls.length
  expect((await call('kho_hang_noi_bo.cancel_export', { id: 'px-1' })).out.ok).toBe(false)
  expect(api.calls.length).toBe(before)
})

test('kết nối dùng chung chỉ đọc: thao tác ghi bị chặn CONNECTOR_DENIED, không gửi; thao tác đọc dùng khoá chung', async () => {
  const before = api.calls.length
  const w = await call('erp_an_phat.create_invoice', { body: {} })
  expect(w.out.text.startsWith('[CONNECTOR_DENIED]')).toBe(true)
  expect(api.calls.length).toBe(before)
  await call('erp_an_phat.list_invoices')
  expect(api.calls.at(-1)!.headers.authorization).toBe('Bearer tok-erp-5678')
})

test('401: kết nối thành cần nối lại, báo chưa nối lại; lượt sau không gọi nữa', async () => {
  api.reply(() => ({ status: 401, body: '{}' }))
  const { out } = await call('kho_hang_noi_bo.get_stock', { sku: 'A1' })
  expect(out).toEqual({ ok: false, text: 'Người dùng chưa nối lại Kho hàng nội bộ. Nhờ người dùng nối lại Kho hàng nội bộ trong phần Kết nối rồi thử lại.' })
  expect((await db.select().from(schema.connection).where(eq(schema.connection.id, lanKey)))[0]!.status).toBe('needs_reauth')
  const before = api.calls.length
  await call('kho_hang_noi_bo.get_stock', { sku: 'A1' })
  expect(api.calls.length).toBe(before)
})

test('429 trả Retry-After cho bot; internal_allow đọc lại mỗi lần gọi', async () => {
  api.reply(() => ({ status: 429, headers: { 'retry-after': '30' }, body: '' }))
  expect((await call('ty_gia_ngoai_te.rate', { code: 'USD' })).out.text).toContain('Retry-After: 30')
  api.reply(null)
  await db.update(schema.orgPolicy).set({ internalAllow: [] }).where(eq(schema.orgPolicy.orgId, 'o1'))
  expect((await call('ty_gia_ngoai_te.rate', { code: 'USD' })).out).toEqual({ ok: false, text: '[DENIED] Địa chỉ nội bộ bị chặn' })
})

test('nhiễm lượt khi request đã gửi ra ngoài; tham số sai hay bị chặn (không gửi) thì không nhiễm', async () => {
  await call('kho_hang_noi_bo.get_stock', { sku: 'A1' })
  expect(taints).toEqual([{ runId: `r${seq}`, source: 'kết nối Kho hàng nội bộ' }])
  taints.length = 0
  expect((await call('kho_hang_noi_bo.get_stock', {})).out.text).toBe('[BAD_PARAMS] thiếu tham số sku')
  expect((await call('erp_an_phat.create_invoice', { body: {} })).out.text.startsWith('[CONNECTOR_DENIED]')).toBe(true)
  expect(taints).toEqual([])
})

test('nguồn không cần đăng nhập, cá nhân của người khác: không liệt kê, không gọi được', async () => {
  const r = await find()
  expect(r.results.some((x) => x.name.startsWith('nguon_rieng_quan_tri'))).toBe(false)
  const before = api.calls.length
  const { op, out } = await call('nguon_rieng_quan_tri.ping')
  expect(op?.callable).toBe(false)
  expect(out.ok).toBe(false)
  expect(api.calls.length).toBe(before)
})

test('403 trên kết nối dùng chung: báo lỗi quyền, kết nối vẫn ok (không làm hỏng kết nối của cả công ty)', async () => {
  api.reply(() => ({ status: 403, body: '{}' }))
  const { out } = await call('erp_an_phat.list_invoices')
  expect(out.ok).toBe(false)
  expect(out.text).toContain('API từ chối quyền với thao tác này')
  expect((await db.select().from(schema.connection).where(eq(schema.connection.id, erpShared)))[0]!.status).toBe('ok')
})
