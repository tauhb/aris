// Trang quản trị (GĐ 5D) phần B: kết nối dùng chung, chính sách app, Đồ của nhân sự → Kết nối, nhật ký ở Kết nối công ty và Tìm kiếm web.
import { request as httpsRequest } from 'node:https'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { putConnection, resolveBotCapabilities, schema, setBotConnection, withTenant } from '@aris/db'
import { startFakeOAuth, startFakeSearch, type FakeOAuth, type FakeSearch } from '@aris/testkit'
import { rpcClient, runtimeCalls, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, fake: FakeOAuth, search: FakeSearch
let minh: ReturnType<typeof rpcClient>, hung: ReturnType<typeof rpcClient>, tuan: ReturnType<typeof rpcClient>, lan: ReturnType<typeof rpcClient>, other: ReturnType<typeof rpcClient>
let minhId: string, hungId: string, tuanId: string, lanId: string, orgId: string, ketoan: string, salesBot: string, otherDept: string
let drive: string, slack: string, gmail: string, mcpLan: string
let minhDrive: string, tuanDrive: string, tuanSlack: string, lanGmail: string, lanMcp: string, minhSlack: string, hungDrive: string
let lanBot: string, minhBot: string
const ALL = { all: true, spaceIds: [], departmentIds: [] }

const viaFake = (cas: Record<string, string>) => (url: string, init: { method?: string; headers?: unknown; body?: unknown }) => new Promise<Response>((resolve, reject) => {
  const u = new URL(url)
  const req = httpsRequest({ host: '127.0.0.1', servername: u.hostname, port: u.port, path: u.pathname + u.search, method: init.method ?? 'GET', headers: init.headers as Record<string, string>, ca: cas[u.port] }, (res) => {
    const chunks: Buffer[] = []
    res.on('data', (c: Buffer) => chunks.push(c)); res.on('end', () => resolve(new Response(Buffer.concat(chunks), { status: res.statusCode })))
  })
  req.on('error', reject); req.end(init.body as string | undefined)
})
const connect = (userId: string, connectorId: string, account: string, tag: string) => withTenant(api.deps.appDb, { userId, orgId }, (tx) =>
  putConnection(tx, api.deps.env.masterKey, { orgId, connectorId, userId, accountLabel: account, access: `AT-${tag}`, refresh: `RT-${tag}`, expiresAt: null, scopes: [] })).then((r) => r.id)
const connector = async (v: { kind: 'composio_app' | 'mcp'; label: string; composioApp?: string; ownerUserId?: string }) =>
  (await api.deps.systemDb.insert(schema.connector).values({ orgId, createdBy: minhId, ...v }).returning({ id: schema.connector.id }))[0]!.id
const audit = (action: string) => api.deps.systemDb.select().from(schema.auditEvent).where(and(eq(schema.auditEvent.orgId, orgId), eq(schema.auditEvent.action, action)))
const conn = async (id: string) => (await api.deps.systemDb.select().from(schema.connection).where(eq(schema.connection.id, id)))[0]!

beforeAll(async () => {
  fake = await startFakeOAuth()
  search = await startFakeSearch()
  api = await startTestApi({ env: { ARIS_GOOGLE_REVOKE_URL: fake.revokeUrl, ARIS_BRAVE_URL: search.url, ARIS_TAVILY_URL: search.url } })
  api.deps.env.modelEgress = { internalHosts: [`api.test.vn:${fake.port}`, `api.test.vn:${search.port}`], fetch: viaFake({ [fake.port]: fake.ca, [search.port]: search.ca }) as never }
  minh = rpcClient(api, await api.signUp('minh@anphat.vn', 'Minh'))
  for (const e of ['hung@anphat.vn', 'tuan@anphat.vn', 'lan@anphat.vn']) await minh.members.invite({ email: e, role: 'member' })
  hung = rpcClient(api, await api.signUp('hung@anphat.vn', 'Hùng'))
  tuan = rpcClient(api, await api.signUp('tuan@anphat.vn', 'Tuấn'))
  lan = rpcClient(api, await api.signUp('lan@anphat.vn', 'Lan'))
  other = rpcClient(api, await api.signUp('chu@khac.vn', 'Chủ khác'))
  minhId = (await minh.me.get()).user.id; hungId = (await hung.me.get()).user.id; tuanId = (await tuan.me.get()).user.id; lanId = (await lan.me.get()).user.id
  orgId = (await minh.me.get()).org.id
  await minh.admin.members.setRole({ userId: hungId, role: 'admin' })
  ketoan = (await minh.admin.departments.create({ name: 'Kế toán' })).id
  otherDept = (await other.admin.departments.create({ name: 'Kế toán' })).id
  salesBot = (await minh.spaces.create({ name: 'Bán hàng', userIds: [lanId, tuanId] })).id
  await minh.orgConnect.set({ googleClientId: 'client-cong-ty', googleClientSecret: 'gcs-bi-mat' })
  gmail = (await api.deps.systemDb.select().from(schema.connector).where(and(eq(schema.connector.orgId, orgId), eq(schema.connector.kind, 'google_gmail'))))[0]!.id
  drive = await connector({ kind: 'composio_app', label: 'Google Drive', composioApp: 'googledrive' })
  slack = await connector({ kind: 'composio_app', label: 'Slack', composioApp: 'slack' })
  mcpLan = await connector({ kind: 'mcp', label: 'MCP của Lan', ownerUserId: lanId })
  minhDrive = await connect(minhId, drive, 'ketoan@anphat.vn', 'minh-drive')
  hungDrive = await connect(hungId, drive, 'hung@anphat.vn', 'hung-drive')
  tuanDrive = await connect(tuanId, drive, 'tuan@anphat.vn', 'tuan-drive')
  tuanSlack = await connect(tuanId, slack, 'tuan@anphat.vn', 'tuan-slack')
  minhSlack = await connect(minhId, slack, 'minh@anphat.vn', 'minh-slack')
  lanGmail = await connect(lanId, gmail, 'lan@anphat.vn', 'lan-gmail')
  lanMcp = await connect(lanId, mcpLan, 'lan@anphat.vn', 'lan-mcp')
  lanBot = (await lan.bots.create({ spaceId: salesBot, name: 'Mai', mascot: 'lam' })).id
  minhBot = (await minh.bots.create({ spaceId: salesBot, name: 'Kiên', mascot: 'aris' })).id
}, 180_000)
afterAll(async () => { await api?.close(); await fake?.close(); await search?.close() })

test('đặt dùng chung kết nối của chính mình, quyền mặc định đọc, phạm vi phòng ban; nhật ký connection.share; runtime làm mới cả công ty', async () => {
  expect((await minh.admin.connections.shareable({})).map((c) => c.id).sort()).toEqual([minhDrive, minhSlack].sort())
  const before = runtimeCalls(api).length
  await minh.admin.connections.setShared({ connectionId: minhDrive, shared: true, permissions: ['read'], scope: { all: false, spaceIds: [], departmentIds: [ketoan] } })
  const [row] = await minh.admin.connections.shared({})
  expect(row).toMatchObject({ id: minhDrive, label: 'Google Drive', account: 'ketoan@anphat.vn', creatorName: 'Minh', status: 'ok', permissions: ['read'], canSend: false, scope: { all: false, spaceIds: [], departmentIds: [ketoan] }, scopeText: 'Phòng Kế toán' })
  expect((await minh.admin.connections.shareable({})).map((c) => c.id)).toEqual([minhSlack])
  const [a] = await audit('connection.share')
  expect(a).toMatchObject({ actorUserId: minhId, targetKind: 'connection', targetId: minhDrive, detail: { permissions: ['read'], scope: { all: false, spaceIds: [], departmentIds: [ketoan] } } })
  expect(runtimeCalls(api).slice(before).some(([k, x]) => k === 'connectors.changed' && x.orgId === orgId && !x.botIds)).toBe(true)
  // Không tích gì lần đầu: Toàn công ty.
  await hung.admin.connections.setShared({ connectionId: hungDrive, shared: true, permissions: ['read', 'write'], scope: { all: false, spaceIds: [], departmentIds: [] } })
  expect((await minh.admin.connections.shared({})).find((r) => r.id === hungDrive)).toMatchObject({ creatorName: 'Hùng', permissions: ['read', 'write'], scope: ALL, scopeText: 'Toàn công ty' })
})

test('không đặt dùng chung được kết nối của người khác (lần đầu), kết nối trên nguồn MCP riêng, kết nối đã thu hồi; Gửi ở app không có gửi; phạm vi công ty khác', async () => {
  await expect(minh.admin.connections.setShared({ connectionId: tuanDrive, shared: true, permissions: ['read'], scope: ALL })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(minh.admin.connections.setShared({ connectionId: lanMcp, shared: true, permissions: ['read'], scope: ALL })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await expect(minh.admin.connections.setShared({ connectionId: minhSlack, shared: true, permissions: ['read', 'send'], scope: ALL })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'App này không có thao tác gửi.' })
  await expect(minh.admin.connections.setShared({ connectionId: minhSlack, shared: true, permissions: ['read'], scope: { all: false, spaceIds: [], departmentIds: [otherDept] } })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await api.deps.systemDb.update(schema.connection).set({ status: 'revoked' }).where(eq(schema.connection.id, minhSlack))
  await expect(minh.admin.connections.setShared({ connectionId: minhSlack, shared: true, permissions: ['read'], scope: ALL })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await api.deps.systemDb.update(schema.connection).set({ status: 'ok' }).where(eq(schema.connection.id, minhSlack))
  // Kết nối của công ty khác: NOT_FOUND.
  await expect(other.admin.connections.setShared({ connectionId: minhDrive, shared: false, permissions: ['read'], scope: ALL })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(other.admin.connections.revoke({ id: lanGmail })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect((await conn(tuanDrive)).shared).toBe(false)
  expect((await audit('connection.share')).map((a) => a.targetId).sort()).toEqual([hungDrive, minhDrive].sort())
})

test('quản trị khác sửa quyền, phạm vi, thôi dùng chung được; nhật ký connection.update, connection.unshare; bot người khác thôi trỏ tới', async () => {
  await hung.admin.connections.setShared({ connectionId: minhDrive, shared: true, permissions: ['read', 'write'], scope: { all: false, spaceIds: [salesBot], departmentIds: [ketoan] } })
  expect((await minh.admin.connections.shared({})).find((r) => r.id === minhDrive)).toMatchObject({ permissions: ['read', 'write'], scope: { all: false, spaceIds: [salesBot], departmentIds: [ketoan] }, scopeText: 'Phòng Kế toán, space Bán hàng' })
  const [u] = await audit('connection.update')
  expect(u).toMatchObject({ actorUserId: hungId, targetId: minhDrive, detail: { permissions: ['read', 'write'] } })
  // Sửa mà bỏ trống phạm vi đang có: BAD_REQUEST, không tự nới thành Toàn công ty.
  await expect(hung.admin.connections.setShared({ connectionId: minhDrive, shared: true, permissions: ['read'], scope: { all: false, spaceIds: [], departmentIds: [] } })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await api.deps.systemDb.transaction(async (tx) => {
    await setBotConnection(tx, { botId: lanBot, connectorId: drive, connectionId: minhDrive, setBy: lanId })
    await setBotConnection(tx, { botId: minhBot, connectorId: drive, connectionId: minhDrive, setBy: minhId })
  })
  await hung.admin.connections.setShared({ connectionId: minhDrive, shared: false, permissions: ['read'], scope: ALL })
  expect((await minh.admin.connections.shared({})).some((r) => r.id === minhDrive)).toBe(false)
  expect(await conn(minhDrive)).toMatchObject({ shared: false, connectionAll: false })
  expect(await api.deps.systemDb.select().from(schema.connectionSpace).where(eq(schema.connectionSpace.connectionId, minhDrive))).toEqual([])
  expect((await api.deps.systemDb.select().from(schema.botConnection).where(eq(schema.botConnection.connectionId, minhDrive))).map((r) => r.botId)).toEqual([minhBot])
  const [x] = await audit('connection.unshare')
  expect(x).toMatchObject({ actorUserId: hungId, targetId: minhDrive, detail: { removedBotIds: [lanBot] } })
  // Kết nối không còn dùng chung: quản trị khác không đặt lại được (không phải của Hùng).
  await expect(hung.admin.connections.setShared({ connectionId: minhDrive, shared: true, permissions: ['read'], scope: ALL })).rejects.toMatchObject({ code: 'FORBIDDEN' })
})

test('Đồ của nhân sự → Kết nối: thấy metadata mọi kết nối, không có token (kể cả dạng đã mã hoá)', async () => {
  await minh.admin.policies.set({ appKey: 'composio:slack', label: 'Slack', blocked: false, companyOnly: false, noMemberConnect: true })
  const rows = await minh.admin.people.connections({})
  const text = JSON.stringify(rows)
  for (const raw of await api.deps.systemDb.select({ a: schema.connection.accessToken, r: schema.connection.refreshToken }).from(schema.connection)) {
    if (raw.a) expect(text).not.toContain(raw.a)
    if (raw.r) expect(text).not.toContain(raw.r)
  }
  expect(text).not.toMatch(/AT-|RT-/)
  for (const r of rows) expect(Object.keys(r).sort()).toEqual(['account', 'appKey', 'disabled', 'id', 'kind', 'label', 'note', 'ownerId', 'ownerName', 'shared', 'status'])
  expect(rows.find((r) => r.ownerName === 'Tuấn' && r.label === 'Slack')?.note).toBe('Công ty đã cấm tự kết nối Slack')
  // Quản trị không bị cấm tự kết nối.
  expect(rows.find((r) => r.ownerName === 'Minh' && r.label === 'Slack')?.note).toBeNull()
  expect(rows.find((r) => r.id === lanMcp)).toMatchObject({ kind: 'mcp', label: 'MCP của Lan', appKey: `mcp:${mcpLan}`, account: 'lan@anphat.vn' })
  expect((await minh.admin.people.connections({ userId: tuanId })).map((r) => r.id).sort()).toEqual([tuanDrive, tuanSlack].sort())
  expect((await minh.admin.people.connections({ appKey: 'composio:slack' })).map((r) => r.id).sort()).toEqual([minhSlack, tuanSlack].sort())
})

test('tắt/bật kết nối cá nhân: bot thôi dùng ngay, nhật ký; thu hồi: trạng thái revoked, token xoá, gọi thu hồi phía Google, nhật ký', async () => {
  const gmailOf = async () => (await resolveBotCapabilities(api.deps.systemDb, { botId: lanBot, personId: lanId, builtins: [] }))!.connections.find((c) => c.connectorId === gmail)
  expect(await gmailOf()).toMatchObject({ reason: 'person', connectionId: lanGmail })
  await minh.admin.connections.setDisabled({ id: lanGmail, disabled: true })
  expect((await gmailOf())?.connectionId ?? null).toBeNull()
  expect(await conn(lanGmail)).toMatchObject({ disabledBy: minhId })
  const [d] = await audit('connection.disable')
  expect(d).toMatchObject({ targetKind: 'connection', targetId: lanGmail, detail: { ownerUserId: lanId, label: 'Gmail' } })
  expect((await minh.admin.people.connections({ userId: lanId })).find((r) => r.id === lanGmail)?.disabled).toBe(true)
  await minh.admin.connections.setDisabled({ id: lanGmail, disabled: false })
  expect(await gmailOf()).toMatchObject({ reason: 'person', connectionId: lanGmail })
  expect(await audit('connection.enable')).toHaveLength(1)

  await minh.admin.connections.revoke({ id: lanGmail })
  expect(await conn(lanGmail)).toMatchObject({ status: 'revoked', accessToken: null, refreshToken: null, toolsCache: null })
  expect(fake.revoked).toContain('RT-lan-gmail')
  const [r] = await audit('connection.revoke')
  expect(r).toMatchObject({ actorUserId: minhId, targetId: lanGmail, detail: { ownerUserId: lanId, label: 'Gmail' } })
  expect(JSON.stringify(r)).not.toContain('RT-lan-gmail')
  expect((await minh.admin.audit({ action: 'connection.revoke', limit: 50 })).items[0]).toMatchObject({ targetName: 'Gmail · lan@anphat.vn' })
})

test('chính sách app: chặn, bắt buộc kết nối công ty, không cho tự kết nối; chặn thì hai cờ kia bị bỏ qua; nhật ký policy.set', async () => {
  const list = await minh.admin.policies.list({})
  expect(list.map((p) => p.appKey)).toEqual(expect.arrayContaining(['google_gmail', 'google_calendar', 'composio:googledrive', 'composio:slack']))
  expect(list.some((p) => p.appKey === `mcp:${mcpLan}`)).toBe(false) // nguồn MCP riêng không có chính sách công ty
  expect(list.find((p) => p.appKey === 'composio:slack')).toMatchObject({ label: 'Slack', kind: 'composio_app', noMemberConnect: true, blocked: false })
  await minh.admin.policies.set({ appKey: 'composio:googledrive', label: 'x', blocked: false, companyOnly: true, noMemberConnect: false })
  await minh.admin.policies.set({ appKey: 'composio:hubspot', label: 'HubSpot', blocked: true, companyOnly: true, noMemberConnect: true })
  const after = await minh.admin.policies.list({})
  expect(after.find((p) => p.appKey === 'composio:googledrive')).toMatchObject({ label: 'Google Drive', companyOnly: true })
  // App Composio chưa có nguồn: bảng chính sách dựng nhãn từ tên app (bảng chính sách không lưu nhãn); nhật ký giữ nhãn quản trị chọn.
  expect(after.find((p) => p.appKey === 'composio:hubspot')).toMatchObject({ label: 'Hubspot', kind: 'composio_app', blocked: true, companyOnly: true, noMemberConnect: true })
  const [p] = await api.deps.systemDb.select().from(schema.orgAppPolicy).where(and(eq(schema.orgAppPolicy.orgId, orgId), eq(schema.orgAppPolicy.appKey, 'composio:hubspot')))
  expect(p).toMatchObject({ blocked: true, companyOnly: true, noMemberConnect: true, updatedBy: minhId })
  // Chặn: bot không thấy app dù có kết nối và các cờ khác bật.
  await minh.admin.policies.set({ appKey: 'google_gmail', label: 'Gmail', blocked: true, companyOnly: true, noMemberConnect: false })
  const cap = await resolveBotCapabilities(api.deps.systemDb, { botId: lanBot, personId: lanId, builtins: [] })
  expect(cap!.connections.find((c) => c.connectorId === gmail)?.reason ?? 'blocked').toBe('blocked')
  const rows = await audit('policy.set')
  expect(rows.find((r) => r.targetId === 'composio:hubspot')).toMatchObject({ targetKind: 'app', detail: { appKey: 'composio:hubspot', label: 'HubSpot', blocked: true, companyOnly: true, noMemberConnect: true } })
  expect((await minh.admin.audit({ action: 'policy.set', limit: 50 })).items.map((i) => i.targetName)).toEqual(expect.arrayContaining(['HubSpot', 'Gmail']))
  // app_key lạ hay MCP riêng của nhân sự: BAD_REQUEST.
  await expect(minh.admin.policies.set({ appKey: 'khong-co', label: 'x', blocked: true, companyOnly: false, noMemberConnect: false })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await expect(minh.admin.policies.set({ appKey: `mcp:${mcpLan}`, label: 'x', blocked: true, companyOnly: false, noMemberConnect: false })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  for (const appKey of ['__proto__', 'constructor', 'toString', 'composio:Slack', 'mcp:__proto__']) {
    await expect(minh.admin.policies.set({ appKey, label: 'x', blocked: true, companyOnly: false, noMemberConnect: false })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  }
  await minh.admin.policies.set({ appKey: 'google_gmail', label: 'Gmail', blocked: false, companyOnly: false, noMemberConnect: false })
  expect((await minh.admin.policies.list({})).every((p) => ['google_gmail', 'google_calendar', 'composio_app', 'mcp'].includes(p.kind))).toBe(true)
})

test('Kết nối công ty (orgConnect.set, removeServer) và Tìm kiếm web (orgSearch.setKey, setChain) ghi nhật ký cùng giao dịch; detail không chứa khoá', async () => {
  await minh.orgConnect.set({ googleClientSecret: 'gcs-moi-bi-mat', allowMemberMcp: true })
  const connectRows = await audit('org.connect')
  expect(connectRows.at(-1)).toMatchObject({ actorUserId: minhId, targetKind: 'org', targetId: orgId, detail: { fields: ['allowMemberMcp', 'googleClientSecret'] } })
  expect(JSON.stringify(connectRows)).not.toContain('gcs-')
  const mcpCo = await connector({ kind: 'mcp', label: 'MCP công ty' })
  await minh.orgConnect.removeServer({ id: mcpCo })
  expect((await audit('org.connect')).at(-1)).toMatchObject({ detail: { removedServer: mcpCo, label: 'MCP công ty' } })
  await minh.orgSearch.setKey({ source: 'brave', key: 'BSA-khoa-that-dai-123' })
  await minh.orgSearch.setKey({ source: 'brave', key: null })
  await minh.orgSearch.setChain({ chain: (['tavily', 'brave', 'deepseek', 'duckduckgo'] as const).map((source) => ({ source, enabled: true })) })
  const rows = await audit('org.search')
  expect(rows.map((r) => r.detail)).toEqual([{ source: 'brave', removed: false }, { source: 'brave', removed: true }, { chain: ['tavily', 'brave', 'deepseek', 'duckduckgo'].map((source) => ({ source, enabled: true })) }])
  expect(JSON.stringify(rows)).not.toContain('BSA-khoa-that-dai-123')
  expect((await minh.admin.audit({ action: 'org.search', limit: 50 })).items[0]).toMatchObject({ targetKind: 'org', targetName: expect.any(String), actorName: 'Minh' })
  // Thành viên: FORBIDDEN, không ghi nhật ký.
  await expect(tuan.orgSearch.setChain({ chain: (['tavily', 'brave', 'deepseek', 'duckduckgo'] as const).map((source) => ({ source, enabled: true })) })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect(await audit('org.search')).toHaveLength(3)
})

test('thành viên gọi mọi admin.connections/policies/people/bots/usage/audit: FORBIDDEN', async () => {
  const calls: Array<() => Promise<unknown>> = [
    () => tuan.admin.connections.shared({}), () => tuan.admin.connections.shareable({}),
    () => tuan.admin.connections.setShared({ connectionId: tuanDrive, shared: true, permissions: ['read'], scope: ALL }),
    () => tuan.admin.connections.setDisabled({ id: tuanDrive, disabled: true }), () => tuan.admin.connections.revoke({ id: tuanDrive }),
    () => tuan.admin.policies.list({}), () => tuan.admin.policies.set({ appKey: 'google_gmail', label: 'Gmail', blocked: true, companyOnly: false, noMemberConnect: false }),
    () => tuan.admin.people.skills({}), () => tuan.admin.people.connections({}), () => tuan.admin.people.bots({}),
    () => tuan.admin.bots.transferPreview({ botId: lanBot, newOwnerId: tuanId }), () => tuan.admin.bots.transfer({ botId: lanBot, newOwnerId: tuanId }),
    () => tuan.admin.usage({ month: '2026-11' }), () => tuan.admin.audit({ limit: 10 }),
  ]
  for (const c of calls) await expect(c()).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect(await conn(tuanDrive)).toMatchObject({ shared: false, disabledAt: null, status: 'ok' })
})
