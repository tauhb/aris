// Máy chủ MCP dán tay: thử kết nối, khám phá máy chủ uỷ quyền theo chuẩn MCP, đăng ký client động, OAuth với client đó.
import { request as httpsRequest } from 'node:https'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { connectionTokens, open, schema, withTenant } from '@aris/db'
import { startFakeMcp, startFakeOAuth, type FakeMcp, type FakeOAuth, type McpTool } from '@aris/testkit'
import { rpcClient, runtimeCalls, startTestApi, type TestApi } from './helpers.ts'

const TOOLS: McpTool[] = [{ name: 'tra_don', description: 'Tra đơn', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }]
const CALLBACK = 'http://localhost:3100/api/connect/callback'
const NEEDS_CLIENT = 'Máy chủ này cần client đăng ký sẵn'

let api: TestApi
/** dcr: máy chủ uỷ quyền có đăng ký client động; preset: không có; httpTok: khai token_endpoint http; noibo: khai đường dẫn trỏ IP nội bộ. */
let dcr: FakeOAuth, preset: FakeOAuth, httpTok: FakeOAuth, internalOnly: FakeOAuth, mixTok: FakeOAuth, mixIss: FakeOAuth, noPkce: FakeOAuth, issFake: FakeOAuth
let open1: FakeMcp, guarded: FakeMcp, guardedPreset: FakeMcp, guardedHttp: FakeMcp, guardedNoibo: FakeMcp, guardedInternalOnly: FakeMcp
let guardedMixTok: FakeMcp, guardedMixIss: FakeMcp, guardedNoPkce: FakeMcp, guardedIss: FakeMcp
let lan: ReturnType<typeof rpcClient>, binh: ReturnType<typeof rpcClient>
let lanCookie: string, lanId: string, binhId: string, orgId: string

/** Lời gọi model qua bộ lọc mạng của model (Google giả); tên api.test.vn về 127.0.0.1. */
const viaFake = (cas: Record<string, string>) => (url: string, init: { method?: string; headers?: unknown; body?: unknown }) => new Promise<Response>((resolve, reject) => {
  const u = new URL(url)
  const req = httpsRequest({ host: '127.0.0.1', servername: u.hostname, port: u.port, path: u.pathname + u.search, method: init.method ?? 'GET', headers: init.headers as Record<string, string>, ca: cas[u.port] }, (res) => {
    const chunks: Buffer[] = []
    res.on('data', (c: Buffer) => chunks.push(c)); res.on('end', () => resolve(new Response(Buffer.concat(chunks), { status: res.statusCode })))
  })
  req.on('error', reject); req.end(init.body as string | undefined)
})
const connectorsOf = (label: string) => api.deps.systemDb.select().from(schema.connector).where(eq(schema.connector.label, label))
const rpcError = async (p: Promise<unknown>) => { try { await p } catch (e) { return e as { code: string; message: string } } throw new Error('lẽ ra phải lỗi') }

beforeAll(async () => {
  dcr = await startFakeOAuth()
  preset = await startFakeOAuth({ metadata: { registration_endpoint: undefined } })
  httpTok = await startFakeOAuth({ metadata: { token_endpoint: 'http://api.test.vn/token' } })
  internalOnly = await startFakeOAuth()
  // Mix-up: trang đăng nhập thật của máy chủ này, nhưng đổi mã ở máy chủ khác; hay issuer khai khác máy chủ đã hỏi.
  mixTok = await startFakeOAuth({ metadata: { token_endpoint: `${dcr.url}/token` } })
  mixIss = await startFakeOAuth({ metadata: { issuer: 'https://khac.test.vn' } })
  noPkce = await startFakeOAuth({ metadata: { code_challenge_methods_supported: undefined } })
  // RFC 9207 và client mật gửi kiểu Basic.
  issFake = await startFakeOAuth({ metadata: { authorization_response_iss_parameter_supported: true }, register: { token_endpoint_auth_method: 'client_secret_basic' } })
  open1 = await startFakeMcp({ tools: TOOLS })
  guarded = await startFakeMcp({ tools: TOOLS, requireBearer: 'AT-mcp', authServer: dcr.url })
  guardedPreset = await startFakeMcp({ tools: TOOLS, requireBearer: 'AT-mcp', authServer: preset.url })
  guardedHttp = await startFakeMcp({ tools: TOOLS, requireBearer: 'AT-mcp', authServer: httpTok.url })
  guardedNoibo = await startFakeMcp({ tools: TOOLS, requireBearer: 'AT-mcp', authServer: dcr.url.replace('api.test.vn', 'noibo.test.vn') })
  guardedInternalOnly = await startFakeMcp({ tools: TOOLS, requireBearer: 'AT-mcp', authServer: internalOnly.url })
  guardedMixTok = await startFakeMcp({ tools: TOOLS, requireBearer: 'AT-mcp', authServer: mixTok.url })
  guardedMixIss = await startFakeMcp({ tools: TOOLS, requireBearer: 'AT-mcp', authServer: mixIss.url })
  guardedNoPkce = await startFakeMcp({ tools: TOOLS, requireBearer: 'AT-mcp', authServer: noPkce.url })
  guardedIss = await startFakeMcp({ tools: TOOLS, requireBearer: 'AT-mcp', authServer: issFake.url })
  api = await startTestApi()
  api.deps.env.mcpProbePerMinute = 1000
  const all = [dcr, preset, httpTok, open1, guarded, guardedPreset, guardedHttp, guardedNoibo, guardedInternalOnly, mixTok, mixIss, noPkce, issFake, guardedMixTok, guardedMixIss, guardedNoPkce, guardedIss]
  // Bộ lọc mạng của kết nối: api.test.vn về 127.0.0.1 (coi là công khai), noibo.test.vn về dải nội bộ; chỉ cổng của các máy chủ giả.
  // Máy chủ `internalOnly` chỉ được mở trong internalHosts của model: kết nối không được coi đó là chỗ được phép.
  api.deps.env.connectorEgress = {
    lookup: async (h) => (h === 'noibo.test.vn' ? ['10.0.0.5'] : ['127.0.0.1']), ca: [...all, internalOnly].map((s) => s.ca).join('\n'),
    ports: all.map((s) => s.port), isBlocked: (ip) => ip !== '127.0.0.1',
  }
  api.deps.env.modelEgress = { internalHosts: [`api.test.vn:${internalOnly.port}`], fetch: viaFake({ [internalOnly.port]: internalOnly.ca }) as never }
  lanCookie = await api.signUp('lan@anphat.vn', 'Lan')
  lan = rpcClient(api, lanCookie)
  await lan.members.invite({ email: 'binh@anphat.vn', role: 'member' })
  binh = rpcClient(api, await api.signUp('binh@anphat.vn', 'Bình'))
  const me = await lan.me.get(); lanId = me.user.id; orgId = me.org.id
  binhId = (await binh.me.get()).user.id
}, 120_000)
afterAll(async () => {
  await api?.close()
  for (const s of [dcr, preset, httpTok, internalOnly, open1, guarded, guardedPreset, guardedHttp, guardedNoibo, guardedInternalOnly, mixTok, mixIss, noPkce, issFake, guardedMixTok, guardedMixIss, guardedNoPkce, guardedIss]) await s?.close()
})

test('máy chủ không cần đăng nhập: thử báo ok_no_auth, thêm thì oauth null và nối thẳng không token', async () => {
  expect(await lan.connections.probeMcp({ url: `${open1.url}/mcp` })).toEqual({ status: 'ok_no_auth', message: 'Kết nối được, máy chủ không cần đăng nhập' })
  const r = await lan.connections.addMcp({ label: 'Sổ mở', url: `${open1.url}/mcp` })
  expect(r).toMatchObject({ kind: 'mcp', label: 'Sổ mở', company: true, probe: { status: 'ok_no_auth' } })
  const [c] = await connectorsOf('Sổ mở')
  expect(c!.oauth).toBeNull()
  // Quản trị thêm máy chủ của công ty: một dòng nhật ký org.connect cùng giao dịch, detail chỉ id và tên.
  const logs = await api.deps.systemDb.select().from(schema.auditEvent).where(eq(schema.auditEvent.orgId, orgId))
  expect(logs.filter((l) => l.action === 'org.connect')).toEqual([expect.objectContaining({ actorUserId: lanId, targetKind: 'org', targetId: orgId, detail: { addedServer: c!.id, label: 'Sổ mở' } })])
  const [conn] = await api.deps.systemDb.select().from(schema.connection).where(eq(schema.connection.connectorId, c!.id))
  expect(conn).toMatchObject({ userId: lanId, status: 'ok', accessToken: null, refreshToken: null, accountLabel: 'api.test.vn' })
  expect(runtimeCalls(api)).toContainEqual(['connectors.connected', { connectionId: conn!.id }])
  // Bấm Nối (người khác trong công ty, hay nối lại): nối thẳng, không chuyển sang trang đăng nhập nào.
  const again = await api.request(`/api/connect/start?connector=${c!.id}`, { headers: { cookie: lanCookie } })
  expect(again.status).toBe(200)
  expect(await again.text()).toContain('aris-connected')
})

test('máy chủ cần đăng nhập có đăng ký động: lưu client (secret mã hoá), OAuth dùng client đó, thu hồi khi ngắt', async () => {
  expect(await lan.connections.probeMcp({ url: `${guarded.url}/mcp` })).toEqual({ status: 'needs_login', message: 'Kết nối được, máy chủ cần đăng nhập' })
  expect(dcr.registrations).toHaveLength(0) // Chỉ thử: chưa đăng ký client.
  const r = await lan.connections.addMcp({ label: 'Giao hàng Nhanh', url: `${guarded.url}/mcp` })
  expect(r).toMatchObject({ company: true, probe: { status: 'needs_login' } })
  expect(dcr.registrations).toHaveLength(1)
  expect(dcr.registrations[0]).toMatchObject({ redirect_uris: [CALLBACK], grant_types: ['authorization_code', 'refresh_token'], response_types: ['code'] })
  const secret = 'fake-secret-1'
  expect(JSON.stringify(r)).not.toContain(secret)
  const [c] = await connectorsOf('Giao hàng Nhanh')
  const o = c!.oauth as Record<string, unknown>
  expect(o).toMatchObject({ authorizeUrl: dcr.authorizeUrl, tokenUrl: dcr.tokenUrl, clientId: 'fake-client-1', revokeUrl: dcr.revokeUrl, resource: guarded.url })
  expect(JSON.stringify(o)).not.toContain(secret)
  expect(open(api.deps.env.masterKey, o.clientSecret as string, `connector:${c!.id}:client_secret`)).toBe(secret)
  // Không nối thẳng: chưa có kết nối cho tới khi đăng nhập xong.
  expect(await api.deps.systemDb.select().from(schema.connection).where(eq(schema.connection.connectorId, c!.id))).toHaveLength(0)
  const list = await lan.connections.list({})
  expect(JSON.stringify(list)).not.toContain(secret)
  expect(JSON.stringify(await lan.orgConnect.get({}))).not.toContain(secret)

  const start = await api.request(`/api/connect/start?connector=${c!.id}`, { headers: { cookie: lanCookie } })
  expect(start.status).toBe(302)
  const loc = new URL(start.headers.get('location')!)
  expect(loc.origin + loc.pathname).toBe(dcr.authorizeUrl)
  expect(loc.searchParams.get('client_id')).toBe('fake-client-1')
  expect(loc.searchParams.get('code_challenge_method')).toBe('S256')
  expect(loc.searchParams.get('resource')).toBe(guarded.url)
  expect(loc.searchParams.has('client_secret')).toBe(false)
  dcr.issue('code-mcp', { access_token: 'AT-mcp', refresh_token: 'RT-mcp' }, { challenge: loc.searchParams.get('code_challenge')! })
  const cb = await api.request(`/api/connect/callback?state=${loc.searchParams.get('state')}&code=code-mcp`, { headers: { cookie: lanCookie } })
  expect(cb.status).toBe(200)
  expect(await cb.text()).not.toContain(secret)
  expect(dcr.tokenRequests.at(-1)).toMatchObject({ grant_type: 'authorization_code', client_id: 'fake-client-1', client_secret: secret, redirect_uri: CALLBACK, resource: guarded.url })
  expect(dcr.tokenRequests.at(-1)!.authorization).toBeUndefined()
  const [conn] = await api.deps.systemDb.select().from(schema.connection).where(eq(schema.connection.connectorId, c!.id))
  expect(await withTenant(api.deps.appDb, { userId: lanId, orgId }, (tx) => connectionTokens(tx, api.deps.env.masterKey, conn!.id))).toMatchObject({ access: 'AT-mcp', refresh: 'RT-mcp' })

  expect(await lan.connections.disconnect({ id: conn!.id })).toEqual({ ok: true })
  expect(dcr.revoked).toContain('RT-mcp')
})

test('máy chủ không cho đăng ký động: báo cần client đăng ký sẵn; quản trị nhập client (secret mã hoá), thành viên không nhập được', async () => {
  expect(await lan.connections.probeMcp({ url: `${guardedPreset.url}/mcp` })).toEqual({ status: 'needs_client', message: NEEDS_CLIENT })
  const e = await rpcError(lan.connections.addMcp({ label: 'Kho cũ', url: `${guardedPreset.url}/mcp` }))
  expect(e.code).toBe('PRECONDITION_FAILED')
  expect(e.message).toContain(NEEDS_CLIENT)
  expect(await connectorsOf('Kho cũ')).toHaveLength(0)

  const r = await lan.connections.addMcp({ label: 'Kho cũ', url: `${guardedPreset.url}/mcp`, clientId: 'cid-dang-ky-san', clientSecret: 'cs-dang-ky-san' })
  expect(r).toMatchObject({ probe: { status: 'needs_client' } })
  expect(JSON.stringify(r)).not.toContain('cs-dang-ky-san')
  const [c] = await connectorsOf('Kho cũ')
  const o = c!.oauth as Record<string, unknown>
  expect(o).toMatchObject({ clientId: 'cid-dang-ky-san', tokenUrl: preset.tokenUrl, authorizeUrl: preset.authorizeUrl })
  expect(JSON.stringify(o)).not.toContain('cs-dang-ky-san')
  expect(open(api.deps.env.masterKey, o.clientSecret as string, `connector:${c!.id}:client_secret`)).toBe('cs-dang-ky-san')
  const start = await api.request(`/api/connect/start?connector=${c!.id}`, { headers: { cookie: lanCookie } })
  expect(new URL(start.headers.get('location')!).searchParams.get('client_id')).toBe('cid-dang-ky-san')

  // Thành viên (công ty cho tự thêm): không nhập được client, không ghi được cấu hình OAuth.
  await lan.orgConnect.set({ allowMemberMcp: true })
  const m = await rpcError(binh.connections.addMcp({ label: 'Của Bình', url: `${guardedPreset.url}/mcp`, clientId: 'cid-binh', clientSecret: 'cs-binh' }))
  expect(m.code).toBe('FORBIDDEN')
  const m2 = await rpcError(binh.connections.addMcp({ label: 'Của Bình', url: `${guardedPreset.url}/mcp` }))
  expect(m2.message).toContain(NEEDS_CLIENT)
  expect(await connectorsOf('Của Bình')).toHaveLength(0)
  // Máy chủ có đăng ký động: thành viên thêm được, nguồn riêng; cấu hình chỉ do khám phá ghi.
  const own = await binh.connections.addMcp({ label: 'Của Bình', url: `${guarded.url}/mcp` })
  expect(own).toMatchObject({ company: false, probe: { status: 'needs_login' } })
  // Máy chủ riêng của thành viên: không phải thao tác quản trị, không ghi nhật ký.
  expect((await api.deps.systemDb.select().from(schema.auditEvent).where(eq(schema.auditEvent.actorUserId, binhId)))).toHaveLength(0)
  const [bc] = await connectorsOf('Của Bình')
  expect(bc!.ownerUserId).toBe(binhId)
  expect((bc!.oauth as Record<string, unknown>).clientId).toMatch(/^fake-client-/)
  await lan.orgConnect.set({ allowMemberMcp: false })
  expect((await rpcError(binh.connections.probeMcp({ url: `${open1.url}/mcp` }))).code).toBe('FORBIDDEN')
})

test('đường dẫn khám phá không an toàn bị từ chối: http, IP nội bộ, host chỉ mở cho model; không ghi gì', async () => {
  const before = (await api.deps.systemDb.select().from(schema.connector)).length
  const cases: Array<[string, RegExp]> = [
    [`${guardedHttp.url}/mcp`, /không an toàn/],
    [`${guardedNoibo.url}/mcp`, /không an toàn/],
    [`${guardedInternalOnly.url}/mcp`, /không an toàn/],
    ['https://127.0.0.1/mcp', /không được phép/],
    [`${open1.url.replace('api.test.vn', 'noibo.test.vn')}/mcp`, /không được phép/],
  ]
  for (const [url, msg] of cases) {
    const p = await lan.connections.probeMcp({ url })
    expect(p.status, url).toBe('error')
    expect(p.message, url).toMatch(msg)
    const e = await rpcError(lan.connections.addMcp({ label: 'Xấu', url }))
    expect(e.message, url).toMatch(msg)
  }
  expect((await api.deps.systemDb.select().from(schema.connector)).length).toBe(before)
  expect(internalOnly.registrations).toHaveLength(0)
})

test('mix-up: đổi mã ở máy chủ khác hay issuer không khớp thì từ chối; không khai PKCE S256 thì từ chối; không đăng ký client nào', async () => {
  const before = (await api.deps.systemDb.select().from(schema.connector)).length
  for (const [srv, msg] of [[guardedMixTok, /không khớp/], [guardedMixIss, /không khớp/], [guardedNoPkce, /PKCE/]] as const) {
    const p = await lan.connections.probeMcp({ url: `${srv.url}/mcp` })
    expect(p).toMatchObject({ status: 'error', message: expect.stringMatching(msg) })
    expect((await rpcError(lan.connections.addMcp({ label: 'Lẫn', url: `${srv.url}/mcp` }))).message).toMatch(msg)
  }
  expect((await api.deps.systemDb.select().from(schema.connector)).length).toBe(before)
  for (const o of [mixTok, mixIss, noPkce, dcr]) expect(o.registrations.filter((r) => JSON.stringify(r).includes('Lẫn'))).toHaveLength(0)
  expect(mixTok.registrations).toHaveLength(0); expect(mixIss.registrations).toHaveLength(0); expect(noPkce.registrations).toHaveLength(0)
})

test('RFC 9207: máy chủ khai iss thì trang trả về phải có iss đúng; client mật gửi kiểu Basic theo đăng ký', async () => {
  await lan.connections.addMcp({ label: 'Có iss', url: `${guardedIss.url}/mcp` })
  const [c] = await connectorsOf('Có iss')
  expect(c!.oauth).toMatchObject({ issuer: issFake.url, issParam: true, tokenAuth: 'client_secret_basic' })
  const startOnce = async () => {
    const r = await api.request(`/api/connect/start?connector=${c!.id}`, { headers: { cookie: lanCookie } })
    const loc = new URL(r.headers.get('location')!)
    return { state: loc.searchParams.get('state')!, challenge: loc.searchParams.get('code_challenge')! }
  }
  const cb = (q: string) => api.request(`/api/connect/callback?${q}`, { headers: { cookie: lanCookie } })
  let s = await startOnce()
  issFake.issue('iss-1', { access_token: 'AT-iss', refresh_token: 'RT-iss' }, { challenge: s.challenge })
  expect((await cb(`state=${s.state}&code=iss-1`)).status).toBe(400)
  s = await startOnce()
  issFake.issue('iss-2', { access_token: 'AT-iss', refresh_token: 'RT-iss' }, { challenge: s.challenge })
  expect((await cb(`state=${s.state}&code=iss-2&iss=${encodeURIComponent(dcr.url)}`)).status).toBe(400)
  expect(issFake.tokenRequests).toHaveLength(0)
  s = await startOnce()
  issFake.issue('iss-3', { access_token: 'AT-iss', refresh_token: 'RT-iss' }, { challenge: s.challenge })
  expect((await cb(`state=${s.state}&code=iss-3&iss=${encodeURIComponent(issFake.url)}`)).status).toBe(200)
  const tr = issFake.tokenRequests.at(-1)!
  // Máy chủ giả này đăng ký client đầu tiên: fake-client-1 / fake-secret-1.
  expect(tr.authorization).toBe(`Basic ${Buffer.from('fake-client-1:fake-secret-1').toString('base64')}`)
  expect(tr.client_secret).toBeUndefined(); expect(tr.client_id).toBeUndefined()
})

test('trang Nối mở từ trang lạ (Sec-Fetch-Site cross-site) bị từ chối, không nối', async () => {
  const [c] = await connectorsOf('Sổ mở')
  const [g] = await connectorsOf('Giao hàng Nhanh')
  const count = async () => (await api.deps.systemDb.select().from(schema.connection)).length
  const n = await count()
  for (const id of [c!.id, g!.id]) {
    const r = await api.request(`/api/connect/start?connector=${id}`, { headers: { cookie: lanCookie, 'sec-fetch-site': 'cross-site' } })
    expect(r.status).toBe(403)
    expect(await r.text()).toContain('phải mở từ trong aris')
  }
  // Cùng site khác origin (subdomain khác của cùng tên miền) cũng bị từ chối.
  const same = await api.request(`/api/connect/start?connector=${c!.id}`, { headers: { cookie: lanCookie, 'sec-fetch-site': 'same-site' } })
  expect(same.status).toBe(403)
  expect(await count()).toBe(n)
  // Gõ thẳng địa chỉ (none) và trình duyệt cũ không gửi header thì cho qua: thử bằng máy chủ cần đăng nhập (chuyển hướng, chưa ghi gì).
  expect((await api.request(`/api/connect/start?connector=${g!.id}`, { headers: { cookie: lanCookie, 'sec-fetch-site': 'none' } })).status).not.toBe(403)
  expect((await api.request(`/api/connect/start?connector=${g!.id}`, { headers: { cookie: lanCookie } })).status).not.toBe(403)
  // Cùng trang (same-origin) vẫn nối được.
  expect((await api.request(`/api/connect/start?connector=${c!.id}`, { headers: { cookie: lanCookie, 'sec-fetch-site': 'same-origin' } })).status).toBe(200)
})

test('nguồn không cần đăng nhập mà máy chủ giờ đòi đăng nhập: Nối báo nhờ quản trị thêm lại, không nối, không tự khám phá', async () => {
  const [c] = await api.deps.systemDb.insert(schema.connector).values({ orgId, kind: 'mcp', label: 'Đổi ý', url: `${guarded.url}/doi`, createdBy: lanId, oauth: null }).returning()
  const regs = dcr.registrations.length
  const r = await api.request(`/api/connect/start?connector=${c!.id}`, { headers: { cookie: lanCookie } })
  expect(r.status).toBe(409)
  expect(await r.text()).toContain('Nhờ quản trị thêm lại máy chủ')
  expect(await api.deps.systemDb.select().from(schema.connection).where(eq(schema.connection.connectorId, c!.id))).toHaveLength(0)
  expect(dcr.registrations.length).toBe(regs)
  const [after] = await connectorsOf('Đổi ý')
  expect(after!.oauth).toBeNull()
})

test('client nhập cho máy chủ không cần đăng nhập: báo không dùng; thử quá nhiều trong một phút bị chặn', async () => {
  const r = await lan.connections.addMcp({ label: 'Mở có client', url: `${open1.url}/co-client`, clientId: 'cid-thua', clientSecret: 'cs-thua' })
  expect(r.probe).toEqual({ status: 'ok_no_auth', message: 'Kết nối được, máy chủ không cần đăng nhập. Client đã nhập không được dùng.' })
  const [c] = await connectorsOf('Mở có client')
  expect(c!.oauth).toBeNull()
  api.deps.env.mcpProbePerMinute = 1
  try {
    expect((await rpcError(lan.connections.probeMcp({ url: `${open1.url}/mcp` }))).code).toBe('TOO_MANY_REQUESTS')
    expect((await rpcError(lan.connections.addMcp({ label: 'Nhanh quá', url: `${open1.url}/mcp` }))).code).toBe('TOO_MANY_REQUESTS')
  } finally { api.deps.env.mcpProbePerMinute = 1000 }
  expect(await connectorsOf('Nhanh quá')).toHaveLength(0)
})
