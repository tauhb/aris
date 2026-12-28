import { request as httpsRequest } from 'node:https'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { open, putConnection, schema, withTenant } from '@aris/db'
import { startFakeComposio, startFakeMcp, startFakeOAuth, type FakeComposio, type FakeMcp, type FakeOAuth } from '@aris/testkit'
import { connectionsRefreshTools } from '../src/connections.ts'
import { rpcClient, runtimeCalls, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, fake: FakeOAuth, composio: FakeComposio, mcpSrv: FakeMcp
let lan: ReturnType<typeof rpcClient>, binh: ReturnType<typeof rpcClient>, mai: ReturnType<typeof rpcClient>, other: ReturnType<typeof rpcClient>
let lanId: string, binhId: string, maiId: string, orgId: string, spaceId: string, lanBot: string
let gmail: string, mcpCo: string
let gmailLan: string, gmailBinh: string
let binhCookie: string
const SECRETS = ['AT-lan', 'RT-lan', 'AT-binh', 'RT-binh', 'gcs-bi-mat', 'ck-composio']

/** Bộ lọc mạng tới các máy chủ giả: chọn chứng chỉ theo cổng. */
const viaFake = (cas: Record<string, string>) => (url: string, init: { method?: string; headers?: unknown; body?: unknown }) => new Promise<Response>((resolve, reject) => {
  const u = new URL(url)
  const req = httpsRequest({ host: '127.0.0.1', servername: u.hostname, port: u.port, path: u.pathname + u.search, method: init.method ?? 'GET', headers: init.headers as Record<string, string>, ca: cas[u.port] }, (res) => {
    const chunks: Buffer[] = []
    res.on('data', (c: Buffer) => chunks.push(c)); res.on('end', () => resolve(new Response(Buffer.concat(chunks), { status: res.statusCode })))
  })
  req.on('error', reject); req.end(init.body as string | undefined)
})
const connect = (userId: string, connectorId: string, tag: string) => withTenant(api.deps.appDb, { userId, orgId }, (tx) =>
  putConnection(tx, api.deps.env.masterKey, { orgId, connectorId, userId, accountLabel: `${tag}@test.vn`, access: `AT-${tag}`, refresh: `RT-${tag}`, expiresAt: null, scopes: [] })).then((r) => r.id)
const noSecrets = (v: unknown) => { const s = JSON.stringify(v); for (const x of SECRETS) expect(s).not.toContain(x) }

beforeAll(async () => {
  fake = await startFakeOAuth()
  composio = await startFakeComposio({ keys: ['ck-composio'] })
  // Máy chủ MCP cần đăng nhập, máy chủ uỷ quyền có đăng ký client động: thêm máy chủ không nối thẳng.
  mcpSrv = await startFakeMcp({ tools: [], requireBearer: 'khong-dung', authServer: fake.url })
  api = await startTestApi({ env: { ARIS_GOOGLE_REVOKE_URL: fake.revokeUrl, ARIS_COMPOSIO_URL: composio.url } })
  api.deps.env.modelEgress = { internalHosts: [`api.test.vn:${fake.port}`, `api.test.vn:${composio.port}`], fetch: viaFake({ [fake.port]: fake.ca, [composio.port]: composio.ca }) as never }
  api.deps.env.connectorEgress = { lookup: async () => ['127.0.0.1'], ca: [fake.ca, mcpSrv.ca].join('\n'), ports: [fake.port, mcpSrv.port], isBlocked: (ip) => ip !== '127.0.0.1' }
  lan = rpcClient(api, await api.signUp('lan@anphat.vn', 'Lan'))
  await lan.members.invite({ email: 'binh@anphat.vn', role: 'member' })
  binhCookie = await api.signUp('binh@anphat.vn', 'Bình')
  binh = rpcClient(api, binhCookie)
  await lan.members.invite({ email: 'mai@anphat.vn', role: 'member' })
  mai = rpcClient(api, await api.signUp('mai@anphat.vn', 'Mai'))
  other = rpcClient(api, await api.signUp('khac@khac.vn', 'Khác'))
  const me = await lan.me.get(); lanId = me.user.id; orgId = me.org.id
  binhId = (await binh.me.get()).user.id; maiId = (await mai.me.get()).user.id
  spaceId = (await lan.spaces.create({ name: 'Kế toán' })).id
  lanBot = (await lan.bots.create({ spaceId, name: 'Kiểm Kho', mascot: 'lam' })).id
  await api.deps.systemDb.insert(schema.spaceMember).values([{ spaceId, userId: binhId, orgId, role: 'member' }, { spaceId, userId: maiId, orgId, role: 'member' }])
})
afterAll(async () => { await api?.close(); await fake?.close(); await composio?.close(); await mcpSrv?.close() })

test('orgConnect: chỉ quản trị; get không trả bí mật; đặt Google tạo Gmail và Lịch dựng sẵn', async () => {
  await expect(binh.orgConnect.get({})).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(binh.orgConnect.set({ allowMemberMcp: true })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  const before = await lan.orgConnect.get({})
  expect(before).toMatchObject({ googleClientId: null, hasGoogleSecret: false, hasComposioKey: false, allowMemberMcp: false, redirectUri: 'http://localhost:3100/api/connect/callback', servers: [] })
  const after = await lan.orgConnect.set({ googleClientId: 'client-cong-ty', googleClientSecret: 'gcs-bi-mat', composioKey: 'ck-composio' })
  expect(after).toMatchObject({ googleClientId: 'client-cong-ty', hasGoogleSecret: true, hasComposioKey: true })
  noSecrets(after); noSecrets(await lan.orgConnect.get({}))
  // Ghi mã hoá với AAD theo công ty, đọc lại được bằng khoá chính.
  const [o] = await api.deps.systemDb.select().from(schema.organization).where(eq(schema.organization.id, orgId))
  expect(o!.googleClientSecret).not.toContain('gcs-bi-mat')
  expect(open(api.deps.env.masterKey, o!.googleClientSecret!, `org:${orgId}:google_secret`)).toBe('gcs-bi-mat')
  expect(open(api.deps.env.masterKey, o!.composioKey!, `org:${orgId}:composio`)).toBe('ck-composio')
  // Đặt lại không nhân đôi nguồn dựng sẵn.
  await lan.orgConnect.set({ googleClientId: 'client-cong-ty' })
  const g = await api.deps.systemDb.select().from(schema.connector).where(eq(schema.connector.orgId, orgId))
  expect(g.map((c) => c.kind).sort()).toEqual(['google_calendar', 'google_drive', 'google_gmail'])
  gmail = g.find((c) => c.kind === 'google_gmail')!.id
  // Xoá khoá Composio bằng null.
  expect(await lan.orgConnect.set({ composioKey: null })).toMatchObject({ hasComposioKey: false, hasGoogleSecret: true })
})

test('addMcp: quản trị thêm nguồn công ty; thành viên bị chặn khi công tắc tắt, được khi bật (nguồn riêng); http bị từ chối', async () => {
  await expect(lan.connections.addMcp({ label: 'Kho', url: 'http://mcp.kho.vn/mcp' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  await expect(lan.connections.addMcp({ label: 'Kho', url: 'https://u:p@mcp.kho.vn/mcp' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  const co = await lan.connections.addMcp({ label: 'Kho hàng', url: `${mcpSrv.url}/kho` })
  expect(co).toMatchObject({ kind: 'mcp', label: 'Kho hàng', company: true })
  mcpCo = co.id
  await expect(binh.connections.addMcp({ label: 'Của Bình', url: `${mcpSrv.url}/binh` })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect((await binh.connections.list({})).canAddMcp).toBe(false)
  await lan.orgConnect.set({ allowMemberMcp: true })
  expect((await binh.connections.list({})).canAddMcp).toBe(true)
  const mine = await binh.connections.addMcp({ label: 'Của Bình', url: `${mcpSrv.url}/binh` })
  expect(mine.company).toBe(false)
  const [row] = await api.deps.systemDb.select().from(schema.connector).where(eq(schema.connector.id, mine.id))
  expect(row!.ownerUserId).toBe(binhId)
  // Nguồn riêng của Bình: Mai và Lan không thấy.
  for (const c of [mai, lan]) expect((await c.connections.list({})).available.map((x) => x.id)).not.toContain(mine.id)
  expect((await binh.connections.list({})).available.map((x) => x.id)).toContain(mine.id)
  await lan.orgConnect.set({ allowMemberMcp: false })
  await expect(binh.connections.addMcp({ label: 'Nữa', url: `${mcpSrv.url}/2` })).rejects.toMatchObject({ code: 'FORBIDDEN' })
})

test('list: mine có nhãn, trạng thái, số thao tác; available bỏ nguồn đã nối; không lộ token', async () => {
  gmailLan = await connect(lanId, gmail, 'lan')
  gmailBinh = await connect(binhId, gmail, 'binh')
  await api.deps.systemDb.update(schema.connection).set({ toolsCache: { tools: [{ name: 'a', kind: 'read' }, { name: 'b', kind: 'write' }, { name: 'c', kind: 'read' }], fetchedAt: new Date().toISOString() } }).where(eq(schema.connection.id, gmailLan))
  const l = await lan.connections.list({})
  expect(l.mine).toHaveLength(1)
  expect(l.mine[0]).toMatchObject({ id: gmailLan, connectorId: gmail, kind: 'google_gmail', label: 'Gmail', accountLabel: 'lan@test.vn', status: 'ok', operations: 3 })
  expect(l.available.map((x) => x.label)).toEqual(expect.arrayContaining(['Lịch Google', 'Kho hàng']))
  expect(l.available.map((x) => x.id)).not.toContain(gmail)
  expect(l.canAddMcp).toBe(true)
  const b = await binh.connections.list({})
  expect(b.mine[0]).toMatchObject({ id: gmailBinh, operations: 0, accountLabel: 'binh@test.vn' })
  expect(b.mine).toHaveLength(1)
  noSecrets(l); noSecrets(b)
  // Công ty khác không thấy gì của công ty này.
  expect(await other.connections.list({})).toMatchObject({ mine: [], available: [] })
})

test('orgConnect.get đếm số người đã nối từng máy chủ MCP của công ty', async () => {
  await connect(maiId, mcpCo, 'mai'); await connect(lanId, mcpCo, 'lan2')
  const g = await lan.orgConnect.get({})
  expect(g.servers).toEqual([expect.objectContaining({ id: mcpCo, label: 'Kho hàng', connected: 2 })])
  noSecrets(g)
})

test('refreshTools: chỉ của mình, gọi runtime', async () => {
  await expect(binh.connections.refreshTools({ id: gmailLan })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await lan.connections.refreshTools({ id: gmailLan })
  expect(runtimeCalls(api)).toContainEqual(['connectors.refresh', { connectionId: gmailLan }])
})

test('refreshTools best-effort (R1): runtime lỗi hay quá chậm vẫn ok kèm ghi chú, không thành lỗi RPC', async () => {
  const rt = api.deps.runtime as { connectorsRefresh(id: string): Promise<void> }
  const saved = rt.connectorsRefresh
  try {
    rt.connectorsRefresh = async () => { throw new Error('runtime → 500') }
    expect(await lan.connections.refreshTools({ id: gmailLan })).toEqual({ ok: true, note: expect.stringContaining('Chưa làm mới được') })
    rt.connectorsRefresh = () => new Promise(() => {})
    const ctx = { deps: api.deps, tenant: { userId: lanId, orgId }, user: { id: lanId }, orgId, role: 'owner' as const }
    const t0 = Date.now()
    expect(await connectionsRefreshTools(ctx, { id: gmailLan }, 50)).toEqual({ ok: true, note: expect.any(String) })
    expect(Date.now() - t0).toBeLessThan(5_000)
  } finally { rt.connectorsRefresh = saved }
})

test('setBotShared: chỉ chủ bot hoặc quản trị; kết nối phải của chính mình và đúng nguồn', async () => {
  // Bình là thành viên thường, không phải chủ bot.
  await expect(binh.connections.setBotShared({ botId: lanBot, connectorId: gmail, connectionId: gmailBinh })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  // Chủ bot gắn kết nối của người khác: bị chặn.
  await expect(lan.connections.setBotShared({ botId: lanBot, connectorId: gmail, connectionId: gmailBinh })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  // Kết nối của mình nhưng sai nguồn.
  const [cal] = await api.deps.systemDb.select().from(schema.connector).where(eq(schema.connector.kind, 'google_calendar'))
  await expect(lan.connections.setBotShared({ botId: lanBot, connectorId: cal!.id, connectionId: gmailLan })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  // Người ngoài công ty không thấy bot.
  await expect(other.connections.setBotShared({ botId: lanBot, connectorId: gmail, connectionId: null })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect(await api.deps.systemDb.select().from(schema.botConnection)).toHaveLength(0)
  const before = runtimeCalls(api).length
  expect(await lan.connections.setBotShared({ botId: lanBot, connectorId: gmail, connectionId: gmailLan })).toEqual({ ok: true })
  const rows = await api.deps.systemDb.select().from(schema.botConnection)
  expect(rows).toEqual([expect.objectContaining({ botId: lanBot, connectorId: gmail, connectionId: gmailLan, setBy: lanId })])
  // Persona của bot nêu tài khoản dùng chung: gắn xong thì báo runtime làm mới đúng bot này, không kèm token.
  expect(runtimeCalls(api).slice(before)).toEqual([['connectors.changed', { orgId, botIds: [lanBot], only: true }]])
  noSecrets(runtimeCalls(api))
})

test('botList: người xem thấy kết nối bot dùng cho mình; nhãn tài khoản chung chỉ hiện cho người điều khiển', async () => {
  const find = (r: Awaited<ReturnType<typeof lan.connections.botList>>) => r.items.find((i) => i.connectorId === gmail)!
  const forLan = await lan.connections.botList({ botId: lanBot })
  expect(forLan.canEdit).toBe(true)
  expect(find(forLan)).toMatchObject({ effective: 'shared', shared: { connectionId: gmailLan, accountLabel: 'lan@test.vn', ownerName: 'Lan', mine: true } })
  const forBinh = await binh.connections.botList({ botId: lanBot })
  expect(forBinh.canEdit).toBe(false)
  expect(find(forBinh)).toMatchObject({ effective: 'shared', shared: { connectionId: gmailLan, accountLabel: null, ownerName: 'Lan', mine: false }, mine: { connectionId: gmailBinh } })
  const forMai = await mai.connections.botList({ botId: lanBot })
  expect(find(forMai)).toMatchObject({ effective: 'shared', mine: null })
  noSecrets([forLan, forBinh, forMai])
  // Bỏ kết nối chung: Bình quay về kết nối của mình, Mai không còn gì.
  await lan.connections.setBotShared({ botId: lanBot, connectorId: gmail, connectionId: null })
  expect(runtimeCalls(api).at(-1)).toEqual(['connectors.changed', { orgId, botIds: [lanBot], only: true }])
  expect(find(await binh.connections.botList({ botId: lanBot }))).toMatchObject({ effective: 'mine', shared: null })
  expect(find(await mai.connections.botList({ botId: lanBot }))).toMatchObject({ effective: null, shared: null })
  await expect(other.connections.botList({ botId: lanBot })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('disconnect: chỉ xoá của mình, thu hồi ở nhà cung cấp, kéo theo kết nối dùng chung; lỗi thu hồi không chặn', async () => {
  await expect(binh.connections.disconnect({ id: gmailLan })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await lan.connections.setBotShared({ botId: lanBot, connectorId: gmail, connectionId: gmailLan })
  expect(await lan.connections.disconnect({ id: gmailLan })).toEqual({ ok: true })
  expect(fake.revoked).toEqual(['RT-lan'])
  // Persona của bot đang gắn kết nối và các bot người đó dùng phải đổi: báo runtime, không kèm token.
  expect(runtimeCalls(api)).toContainEqual(['connectors.changed', { orgId, userId: lanId, botIds: [lanBot] }])
  noSecrets(runtimeCalls(api))
  expect(await api.deps.systemDb.select().from(schema.connection).where(eq(schema.connection.id, gmailLan))).toHaveLength(0)
  expect(await api.deps.systemDb.select().from(schema.botConnection)).toHaveLength(0)
  expect((await lan.connections.list({})).available.map((x) => x.id)).toContain(gmail)
  // Máy chủ thu hồi hỏng: vẫn xoá được.
  const saved = api.deps.env.modelEgress
  api.deps.env.modelEgress = { ...saved, fetch: (async () => { throw new Error('mạng hỏng AT-binh') }) as never }
  expect(await binh.connections.disconnect({ id: gmailBinh })).toEqual({ ok: true })
  api.deps.env.modelEgress = saved
  expect(await api.deps.systemDb.select().from(schema.connection).where(eq(schema.connection.id, gmailBinh))).toHaveLength(0)
})

test('setBotShared: chủ bot gắn được nguồn MCP riêng của mình (5D); nguồn đã lưu trữ thì không', async () => {
  await lan.orgConnect.set({ allowMemberMcp: true })
  const priv = await binh.connections.addMcp({ label: 'Riêng Bình', url: `${mcpSrv.url}/rieng` })
  const privConn = await connect(binhId, priv.id, 'binh-rieng')
  const bSpace = (await binh.spaces.create({ name: 'Của Bình' })).id
  const bBot = (await binh.bots.create({ spaceId: bSpace, name: 'Bot Bình', mascot: 'lam' })).id
  expect(await binh.connections.setBotShared({ botId: bBot, connectorId: priv.id, connectionId: privConn })).toEqual({ ok: true })
  expect(await api.deps.systemDb.select().from(schema.botConnection).where(eq(schema.botConnection.botId, bBot))).toHaveLength(1)
  await binh.connections.setBotShared({ botId: bBot, connectorId: priv.id, connectionId: null })
  // Nguồn công ty đã lưu trữ: cũng bị từ chối, và kết nối vẫn hiện trong mine để ngắt.
  const maiConn = (await mai.connections.list({})).mine.find((m) => m.connectorId === mcpCo)!.id
  await api.deps.systemDb.update(schema.connector).set({ archivedAt: new Date() }).where(eq(schema.connector.id, mcpCo))
  await expect(mai.connections.setBotShared({ botId: lanBot, connectorId: mcpCo, connectionId: maiConn })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect((await mai.connections.list({})).mine).toEqual([expect.objectContaining({ id: maiConn, connectorId: mcpCo, label: 'Kho hàng' })])
  expect(await mai.connections.disconnect({ id: maiConn })).toEqual({ ok: true })
  await api.deps.systemDb.update(schema.connector).set({ archivedAt: null }).where(eq(schema.connector.id, mcpCo))
})

test('setBotShared: quản trị space không phải chủ bot không gắn được kết nối riêng của mình (5D: bot chỉ dùng kết nối riêng của chủ bot)', async () => {
  await api.deps.systemDb.update(schema.spaceMember).set({ role: 'admin' }).where(eq(schema.spaceMember.userId, maiId))
  const mc = await connect(maiId, gmail, 'mai-gm')
  await expect(mai.connections.setBotShared({ botId: lanBot, connectorId: gmail, connectionId: mc })).rejects.toMatchObject({ code: 'FORBIDDEN', message: 'Chỉ chủ bot gán được kết nối riêng của mình cho bot.' })
  expect(await api.deps.systemDb.select().from(schema.botConnection)).toEqual([])
  expect(await mai.connections.setBotShared({ botId: lanBot, connectorId: gmail, connectionId: null })).toEqual({ ok: true })
})

test('disconnect và refreshTools của người công ty khác: NOT_FOUND, kết nối còn nguyên', async () => {
  const id = await connect(lanId, gmail, 'lan-moi')
  await expect(other.connections.disconnect({ id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(other.connections.refreshTools({ id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  expect(await api.deps.systemDb.select().from(schema.connection).where(eq(schema.connection.id, id))).toHaveLength(1)
})

test('orgConnect.removeServer: chỉ quản trị, chỉ máy chủ MCP của công ty; nguồn lưu trữ và bỏ dùng chung qua bot', async () => {
  const [c] = await api.deps.systemDb.insert(schema.connector).values({ orgId, kind: 'mcp', label: 'Sắp gỡ', url: 'https://mcp.sap-go.vn/mcp', createdBy: lanId }).returning()
  expect((await lan.orgConnect.get({})).servers.map((s) => s.id)).toContain(c!.id)
  await expect(binh.orgConnect.removeServer({ id: c!.id })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(lan.orgConnect.removeServer({ id: gmail })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  const lc = await connect(lanId, c!.id, 'lan-sap-go')
  await lan.connections.setBotShared({ botId: lanBot, connectorId: c!.id, connectionId: lc })
  const after = await lan.orgConnect.removeServer({ id: c!.id })
  expect(await api.deps.systemDb.select().from(schema.botConnection).where(eq(schema.botConnection.connectorId, c!.id))).toHaveLength(0)
  // Nguồn của công ty: persona của mọi bot trong tổ chức có thể đổi (không có userId), kèm bot đã gắn nó.
  expect(runtimeCalls(api)).toContainEqual(['connectors.changed', { orgId, botIds: [lanBot] }])
  expect(after.servers.map((s) => s.id)).not.toContain(c!.id)
  expect((await lan.connections.list({})).available.map((a) => a.id)).not.toContain(c!.id)
  await expect(lan.orgConnect.removeServer({ id: c!.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('declineConnect: chuyển cho runtime kèm người bấm; bot không thấy thì NOT_FOUND', async () => {
  await binh.connections.declineConnect({ botId: lanBot, cardId: 'the-noi-1' })
  expect(runtimeCalls(api)).toContainEqual(['connectors.decline', { cardId: 'the-noi-1', userId: binhId }])
  await expect(other.connections.declineConnect({ botId: lanBot, cardId: 'the-noi-1' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('danh sách luật: "Luôn cho phép" của use_tool đọc thành tên nguồn và thao tác; khoá lạ hay nguồn công ty khác giữ nguyên', async () => {
  await api.deps.systemDb.insert(schema.approvalRule).values([
    { orgId, spaceId, botId: lanBot, effect: 'allow', tool: 'use_tool', pattern: `${gmail}:send_message`, createdBy: lanId },
    { orgId, spaceId, botId: lanBot, effect: 'allow', tool: 'use_tool', pattern: `${mcpCo}:tao_don`, createdBy: lanId },
    { orgId, spaceId, botId: lanBot, effect: 'allow', tool: 'use_tool', pattern: 'khong-co:x', createdBy: lanId },
    // Gmail riêng của Lan (R14): khoá gắn tên người sở hữu.
    { orgId, spaceId, botId: lanBot, effect: 'allow', tool: 'use_tool', pattern: `${gmail}:send_message@${lanId}`, createdBy: lanId },
  ])
  const { rules } = await lan.approvals.rules.list({ botId: lanBot })
  const of = (p: string) => rules.find((r) => r.pattern === p)
  expect(of(`${gmail}:send_message`)?.patternLabel).toBe('Gmail · Gửi thư')
  const me = await lan.me.get()
  expect(of(`${gmail}:send_message@${lanId}`)?.patternLabel).toBe(`Gmail · Gửi thư · kết nối riêng của ${me.user.name}`)
  expect(of(`${mcpCo}:tao_don`)?.patternLabel).toBe('Kho hàng · tao_don')
  expect(of('khong-co:x')?.patternLabel).toBeUndefined()
})

test('MCP công ty có phạm vi: ngoài phạm vi thì không có ở Thêm kết nối, ngăn bot, và không bắt đầu nối được', async () => {
  const hep = (await lan.spaces.create({ name: 'Ban giám đốc' })).id
  const [c] = await api.deps.systemDb.insert(schema.connector).values({ orgId, kind: 'mcp', label: 'crm-pham-vi', url: `https://api.test.vn:${mcpSrv.port}/mcp`, oauth: null, ownerUserId: null, scope: { all: false, spaceIds: [hep], departmentIds: [] }, createdBy: lanId }).returning()
  expect((await lan.connections.list({})).available.map((a) => a.id)).toContain(c!.id)
  expect((await binh.connections.list({})).available.map((a) => a.id)).not.toContain(c!.id)
  expect((await binh.connections.botList({ botId: lanBot })).items.map((i) => i.connectorId)).not.toContain(c!.id)
  expect((await lan.connections.botList({ botId: lanBot })).items.map((i) => i.connectorId)).toContain(c!.id)
  const r = await api.request(`/api/connect/start?connector=${c!.id}`, { headers: { cookie: binhCookie } })
  expect(r.status).toBe(404)
  await api.deps.systemDb.update(schema.connector).set({ archivedAt: new Date() }).where(eq(schema.connector.id, c!.id))
})

test('lưu ứng dụng Google thì có connector Drive; Drive không gán được cho bot và bot không thấy', async () => {
  const drive = (await lan.connections.list({})).available.find((c) => c.kind === 'google_drive')
  expect(drive).toMatchObject({ label: 'Google Drive' })
  const driveConn = await connect(lanId, drive!.id, 'drive')
  await expect(lan.connections.setBotShared({ botId: lanBot, connectorId: drive!.id, connectionId: driveConn })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Google Drive chỉ dùng cho Kho kiến thức, không gán cho bot.' })
  expect((await lan.connections.botList({ botId: lanBot })).items.some((i) => i.kind === 'google_drive')).toBe(false)
  expect((await lan.connections.list({})).mine.some((m) => m.kind === 'google_drive')).toBe(true)
  // Người sở hữu kết nối Drive ok, bot chưa gán gì: Drive không lọt vào năng lực bot qua đường dự phòng.
  await expect(lan.botCaps.setConnections({ botId: lanBot, picks: [{ connectorId: drive!.id, connectionId: driveConn }] })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  expect((await lan.botCaps.connections({ botId: lanBot })).items.some((i: { kind: string }) => i.kind === 'google_drive')).toBe(false)
  expect((await lan.botCaps.connectionChoices({ botId: lanBot })).some((g: { connectorId: string }) => g.connectorId === drive!.id)).toBe(false)
})
