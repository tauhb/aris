import { request as httpsRequest } from 'node:https'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { connectionTokens, GOOGLE_SCOPES, schema, seal, withTenant } from '@aris/db'
import { startFakeOAuth, type FakeOAuth } from '@aris/testkit'
import { rpcClient, runtimeCalls, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, fakeOAuth: FakeOAuth
let lan: { cookie: string; id: string; orgId: string }, binh: { cookie: string; id: string; orgId: string }, other: { cookie: string; id: string; orgId: string }
let gmail: string, calendar: string, otherGmail: string

/** Lời gọi của bộ lọc mạng tới máy chủ giả: tên api.test.vn về 127.0.0.1, tin chứng chỉ tự ký. */
const viaFake = (ca: string) => (url: string, init: { method?: string; headers?: unknown; body?: unknown }) => new Promise<Response>((resolve, reject) => {
  const u = new URL(url)
  const req = httpsRequest({ host: '127.0.0.1', servername: u.hostname, port: u.port, path: u.pathname + u.search, method: init.method ?? 'GET', headers: init.headers as Record<string, string>, ca }, (res) => {
    const chunks: Buffer[] = []
    res.on('data', (c: Buffer) => chunks.push(c))
    res.on('end', () => resolve(new Response(Buffer.concat(chunks), { status: res.statusCode, headers: res.headers as Record<string, string> })))
  })
  req.on('error', reject); req.end(init.body as string | undefined)
})

async function who(cookie: string, email: string) {
  const [u] = await api.deps.systemDb.select().from(schema.user).where(eq(schema.user.email, email))
  const [m] = await api.deps.systemDb.select().from(schema.member).where(eq(schema.member.userId, u!.id))
  return { cookie, id: u!.id, orgId: m!.organizationId }
}
const get = (cookie: string, path: string) => api.request(path, { headers: { cookie } })
const asLan = { get: (p: string) => get(lan.cookie, p) }
const connectionsOf = async (u: { id: string }) => api.deps.systemDb.select().from(schema.connection).where(eq(schema.connection.userId, u.id))
async function addConnector(orgId: string, kind: 'google_gmail' | 'google_calendar' | 'google_drive', by: string) {
  const [c] = await api.deps.systemDb.insert(schema.connector).values({ orgId, kind, label: kind === 'google_gmail' ? 'Gmail' : kind === 'google_drive' ? 'Google Drive' : 'Lịch Google', createdBy: by }).returning()
  return c!.id
}
const setGoogleClient = (orgId: string, secret: string | null) => api.deps.systemDb.update(schema.organization).set({
  googleClientId: secret ? 'client-cong-ty' : null, googleClientSecret: secret ? seal(api.deps.env.masterKey, secret, `org:${orgId}:google_secret`) : null,
}).where(eq(schema.organization.id, orgId))
async function start(u: { cookie: string }, connector: string) {
  const res = await get(u.cookie, `/api/connect/start?connector=${connector}`)
  expect(res.status).toBe(302)
  const loc = new URL(res.headers.get('location')!)
  return { loc, state: loc.searchParams.get('state')!, challenge: loc.searchParams.get('code_challenge')! }
}

beforeAll(async () => {
  fakeOAuth = await startFakeOAuth()
  api = await startTestApi({ env: {
    ARIS_GOOGLE_AUTHORIZE_URL: fakeOAuth.authorizeUrl, ARIS_GOOGLE_TOKEN_URL: fakeOAuth.tokenUrl, ARIS_GOOGLE_USERINFO_URL: fakeOAuth.userinfoUrl,
  } })
  api.deps.env.modelEgress = { internalHosts: [`api.test.vn:${fakeOAuth.port}`], fetch: viaFake(fakeOAuth.ca) as never }
  lan = await who(await api.signUp('lan@anphat.vn', 'Lan'), 'lan@anphat.vn')
  await rpcClient(api, lan.cookie).members.invite({ email: 'binh@anphat.vn', role: 'member' })
  binh = await who(await api.signUp('binh@anphat.vn', 'Bình'), 'binh@anphat.vn')
  other = await who(await api.signUp('khac@khac.vn', 'Khác'), 'khac@khac.vn')
  expect(binh.orgId).toBe(lan.orgId)
  gmail = await addConnector(lan.orgId, 'google_gmail', lan.id)
  calendar = await addConnector(lan.orgId, 'google_calendar', lan.id)
  otherGmail = await addConnector(other.orgId, 'google_gmail', other.id)
  await setGoogleClient(lan.orgId, 'bi-mat-client')
})
afterAll(async () => { await api?.close(); await fakeOAuth?.close() })

test('start → callback: lưu kết nối mã hoá, state dùng một lần, sai người bị từ chối', async () => {
  const res = await asLan.get(`/api/connect/start?connector=${gmail}`)
  expect(res.status).toBe(302)
  const loc = new URL(res.headers.get('location')!)
  expect(loc.origin + loc.pathname).toBe(fakeOAuth.authorizeUrl)
  expect(loc.searchParams.get('code_challenge_method')).toBe('S256')
  expect(loc.searchParams.get('client_id')).toBe('client-cong-ty')
  expect(loc.searchParams.get('redirect_uri')).toBe('http://localhost:3100/api/connect/callback')
  expect(loc.searchParams.get('access_type')).toBe('offline')
  expect(loc.searchParams.get('prompt')).toBe('consent')
  expect(loc.searchParams.get('response_type')).toBe('code')
  expect(loc.searchParams.get('scope')!.split(' ')).toEqual(expect.arrayContaining([...GOOGLE_SCOPES.google_gmail]))
  expect(loc.searchParams.has('client_secret')).toBe(false)
  const state = loc.searchParams.get('state')!
  fakeOAuth.issue('code-1', { access_token: 'AT', refresh_token: 'RT', expires_in: 3600 }, { challenge: loc.searchParams.get('code_challenge')!, userinfo: { sub: 's-lan', email: 'lan.gmail@test.vn' } })

  // Người khác trong cùng công ty dùng state của Lan: bị từ chối, state vẫn còn cho Lan.
  const wrong = await get(binh.cookie, `/api/connect/callback?state=${state}&code=code-1`)
  expect(wrong.status).toBe(400)
  expect(await connectionsOf(binh)).toHaveLength(0)

  const ok = await asLan.get(`/api/connect/callback?state=${state}&code=code-1`)
  expect(ok.status).toBe(200)
  const html = await ok.text()
  expect(ok.headers.get('content-type')).toMatch(/text\/html/)
  expect(ok.headers.get('cache-control')).toMatch(/no-store/)
  expect(html).toContain('aris-connected')
  expect(html).toContain(JSON.stringify('http://localhost:3100'))
  expect(html).not.toContain("'*'"); expect(html).not.toContain('"*"')
  for (const s of ['AT', 'RT', 'code-1', 'bi-mat-client']) expect(html).not.toContain(s)
  expect((await asLan.get(`/api/connect/callback?state=${state}&code=code-1`)).status).toBe(400)

  const rows = await connectionsOf(lan)
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ connectorId: gmail, accountLabel: 'lan.gmail@test.vn', status: 'ok' })
  expect(rows[0]!.accessToken).not.toContain('AT'); expect(rows[0]!.refreshToken).not.toContain('RT')
  expect(rows[0]!.expiresAt!.getTime()).toBeGreaterThan(Date.now() + 3500_000)
  const tokens = await withTenant(api.deps.appDb, { userId: lan.id, orgId: lan.orgId }, (tx) => connectionTokens(tx, api.deps.env.masterKey, rows[0]!.id))
  expect(tokens).toMatchObject({ access: 'AT', refresh: 'RT' })

  // Đổi mã gửi đúng client, verifier, redirect_uri; không còn state nào sau khi dùng.
  const tr = fakeOAuth.tokenRequests.at(-1)!
  expect(tr).toMatchObject({ grant_type: 'authorization_code', code: 'code-1', client_id: 'client-cong-ty', client_secret: 'bi-mat-client', redirect_uri: 'http://localhost:3100/api/connect/callback' })
  expect(await api.deps.systemDb.select().from(schema.oauthState).where(eq(schema.oauthState.userId, lan.id))).toHaveLength(0)
  expect(runtimeCalls(api)).toContainEqual(['connectors.connected', expect.objectContaining({ connectionId: rows[0]!.id })])
})

test('connect/start Drive xin quyền drive.readonly', async () => {
  const drive = await addConnector(lan.orgId, 'google_drive', lan.id)
  const { loc } = await start(lan, drive)
  const scopes = loc.searchParams.get('scope')!.split(' ')
  expect(scopes).toContain('https://www.googleapis.com/auth/drive.readonly')
  expect(scopes).toEqual(expect.arrayContaining(['openid', 'email']))
  expect(scopes).not.toContain('https://www.googleapis.com/auth/gmail.readonly')
  await api.deps.systemDb.delete(schema.oauthState).where(eq(schema.oauthState.connectorId, drive))
})

test('state lưu dạng băm, verifier mã hoá; state hết hạn bị từ chối', async () => {
  const { state, challenge } = await start(lan, calendar)
  const rows = await api.deps.systemDb.select().from(schema.oauthState).where(eq(schema.oauthState.userId, lan.id))
  expect(rows).toHaveLength(1)
  expect(rows[0]!.state).not.toBe(state)
  expect(rows[0]!.codeVerifier).not.toMatch(/^[A-Za-z0-9_-]{43,128}$/)
  expect(rows[0]!.expiresAt.getTime() - Date.now()).toBeGreaterThan(9 * 60_000)
  expect(rows[0]!.expiresAt.getTime() - Date.now()).toBeLessThanOrEqual(10 * 60_000)
  await api.deps.systemDb.update(schema.oauthState).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(schema.oauthState.userId, lan.id))
  fakeOAuth.issue('code-exp', { access_token: 'AT-exp' }, { challenge })
  const res = await asLan.get(`/api/connect/callback?state=${state}&code=code-exp`)
  expect(res.status).toBe(400)
  expect(await res.text()).toMatch(/hết hạn|không hợp lệ/)
  expect((await connectionsOf(lan)).filter((r) => r.connectorId === calendar)).toHaveLength(0)
  expect(fakeOAuth.tokenRequests.some((r) => r.code === 'code-exp')).toBe(false)
})

test('nguồn của công ty khác: không bắt đầu được', async () => {
  const res = await asLan.get(`/api/connect/start?connector=${otherGmail}`)
  expect(res.status).toBe(404)
  expect(res.headers.get('location')).toBeNull()
  expect((await asLan.get(`/api/connect/start?connector=khong-co`)).status).toBe(404)
})

test('chưa đăng nhập: 401, không tạo state', async () => {
  expect((await api.request(`/api/connect/start?connector=${gmail}`)).status).toBe(401)
  expect((await api.request(`/api/connect/callback?state=x&code=y`)).status).toBe(401)
})

test('công ty chưa cấu hình ứng dụng OAuth Google: báo rõ, không chuyển hướng', async () => {
  const gm = await addConnector(other.orgId, 'google_calendar', other.id)
  const res = await get(other.cookie, `/api/connect/start?connector=${gm}`)
  expect(res.status).toBe(409)
  expect(res.headers.get('location')).toBeNull()
  expect(await res.text()).toContain('chưa cấu hình ứng dụng OAuth Google')
})

test('máy chủ từ chối đổi mã, người dùng huỷ: trang lỗi ngắn, không lộ mã, không lưu', async () => {
  const a = await start(lan, calendar)
  // Không issue mã: máy chủ trả invalid_grant.
  const bad = await asLan.get(`/api/connect/callback?state=${a.state}&code=ma-sai-bi-mat`)
  expect(bad.status).toBe(502)
  const t = await bad.text()
  expect(t).not.toContain('ma-sai-bi-mat'); expect(t).not.toContain('invalid_grant')
  const b = await start(lan, calendar)
  const denied = await asLan.get(`/api/connect/callback?state=${b.state}&error=access_denied`)
  expect(denied.status).toBe(400)
  expect(await denied.text()).toContain('huỷ')
  expect((await connectionsOf(lan)).filter((r) => r.connectorId === calendar)).toHaveLength(0)
  expect(await api.deps.systemDb.select().from(schema.oauthState).where(eq(schema.oauthState.userId, lan.id))).toHaveLength(0)
})

test('runtime lỗi khi báo đã nối: trang trả về vẫn thành công', async () => {
  const rt = api.deps.runtime as unknown as { connectorsConnected: (id: string) => Promise<void> }
  const saved = rt.connectorsConnected
  rt.connectorsConnected = async () => { throw new Error('runtime tắt') }
  try {
    const { state, challenge } = await start(lan, calendar)
    fakeOAuth.issue('code-cal', { access_token: 'AT-cal', refresh_token: 'RT-cal', expires_in: 3600, scope: 'https://www.googleapis.com/auth/calendar' }, { challenge })
    const res = await asLan.get(`/api/connect/callback?state=${state}&code=code-cal`)
    expect(res.status).toBe(200)
    const row = (await connectionsOf(lan)).find((r) => r.connectorId === calendar)!
    expect(row.scopes).toEqual(['https://www.googleapis.com/auth/calendar'])
    expect(row.accountLabel).toBe('nguoi-thu@test.vn')
  } finally { rt.connectorsConnected = saved }
})

test('bấm Nối nhiều lần: chỉ giữ state mới nhất của người với nguồn đó', async () => {
  await start(lan, calendar); await start(lan, calendar)
  const last = await start(lan, calendar)
  const rows = await api.deps.systemDb.select().from(schema.oauthState).where(eq(schema.oauthState.userId, lan.id))
  expect(rows).toHaveLength(1)
  expect(rows[0]!.connectorId).toBe(calendar)
  fakeOAuth.issue('code-last', { access_token: 'AT-last', refresh_token: 'RT-last', expires_in: 3600 }, { challenge: last.challenge })
  expect((await asLan.get(`/api/connect/callback?state=${last.state}&code=code-last`)).status).toBe(200)
})

test('bí mật client hỏng sau khi đã dùng state: trang lỗi tiếng Việt 500, không lộ bí mật', async () => {
  const { state, challenge } = await start(lan, gmail)
  // Ciphertext đúng dạng nhưng sai AAD: open() ném lỗi.
  await api.deps.systemDb.update(schema.organization).set({ googleClientSecret: seal(api.deps.env.masterKey, 'bi-mat-sai-cho', 'org:khac:google_secret') }).where(eq(schema.organization.id, lan.orgId))
  try {
    fakeOAuth.issue('code-hong', { access_token: 'AT-hong' }, { challenge })
    const res = await asLan.get(`/api/connect/callback?state=${state}&code=code-hong`)
    expect(res.status).toBe(500)
    expect(res.headers.get('content-type')).toMatch(/text\/html/)
    const body = await res.text()
    expect(body).toContain('Có lỗi khi nối')
    for (const s of ['bi-mat-sai-cho', 'bi-mat-client', 'code-hong', state]) expect(body).not.toContain(s)
    const st = await get(lan.cookie, `/api/connect/start?connector=${gmail}`)
    expect(st.status).toBe(500)
    expect(await st.text()).toContain('Có lỗi khi nối')
  } finally { await setGoogleClient(lan.orgId, 'bi-mat-client') }
})
