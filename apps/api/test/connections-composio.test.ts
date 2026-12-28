// Nguồn Composio ở api: khoá công ty, danh mục app, tạo liên kết nối theo người, trang trả về, ngắt. Khoá không bao giờ ra web.
import { request as httpsRequest } from 'node:https'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { schema, seal } from '@aris/db'
import { appConfigOf } from '../src/composio.ts'
import { startFakeComposio, type FakeComposio } from '@aris/testkit'
import { rpcClient, runtimeCalls, startTestApi, type TestApi } from './helpers.ts'

const KEY = 'ck-cong-ty-bi-mat-123', KEY2 = 'ck-cong-ty-moi-456'
let api: TestApi, fake: FakeComposio
let lan: ReturnType<typeof rpcClient>, binh: ReturnType<typeof rpcClient>
let lanCookie: string, binhCookie: string, lanId: string, binhId: string, orgId: string
/** Mọi thứ api trả cho web trong file này: phải không có khoá. */
const seen: unknown[] = []
const keep = <T>(v: T) => { seen.push(v); return v }

const viaFake = (ca: string) => (url: string, init: { method?: string; headers?: unknown; body?: unknown }) => new Promise<Response>((resolve, reject) => {
  const u = new URL(url)
  const req = httpsRequest({ host: '127.0.0.1', servername: u.hostname, port: u.port, path: u.pathname + u.search, method: init.method ?? 'GET', headers: init.headers as Record<string, string>, ca }, (res) => {
    const chunks: Buffer[] = []
    res.on('data', (c: Buffer) => chunks.push(c)); res.on('end', () => resolve(new Response(Buffer.concat(chunks), { status: res.statusCode })))
  })
  req.on('error', reject); req.end(init.body as string | undefined)
})
const get = async (cookie: string, path: string) => {
  const res = await api.request(path, { headers: { cookie } })
  const text = await res.text()
  seen.push(text, Object.fromEntries(res.headers))
  return { status: res.status, text }
}
/** Đường dẫn của trang trả về (bỏ origin) từ URL Composio chuyển trình duyệt về. */
const pathOf = (url: string) => { const u = new URL(url); return u.pathname + u.search }
const connectorsOf = () => api.deps.systemDb.select().from(schema.connector).where(and(eq(schema.connector.orgId, orgId), eq(schema.connector.kind, 'composio_app')))

beforeAll(async () => {
  fake = await startFakeComposio({ keys: [KEY, KEY2] })
  api = await startTestApi({ env: { ARIS_COMPOSIO_URL: fake.url } })
  api.deps.env.modelEgress = { internalHosts: [`api.test.vn:${fake.port}`], fetch: viaFake(fake.ca) as never }
  lanCookie = await api.signUp('lan@anphat.vn', 'Lan'); lan = rpcClient(api, lanCookie)
  await lan.members.invite({ email: 'binh@anphat.vn', role: 'member' })
  binhCookie = await api.signUp('binh@anphat.vn', 'Bình'); binh = rpcClient(api, binhCookie)
  const me = await lan.me.get(); lanId = me.user.id; orgId = me.org.id
  binhId = (await binh.me.get()).user.id
})
afterAll(async () => {
  const all = JSON.stringify(seen)
  expect(all).not.toContain(KEY); expect(all).not.toContain(KEY2)
  await api?.close(); await fake?.close()
})

test('chưa có khoá: không có danh mục, không nối được, list báo composioReady false; không gọi Composio', async () => {
  expect(keep(await binh.connections.composioApps({}))).toEqual([])
  expect(keep(await binh.connections.list({}))).toMatchObject({ composioReady: false })
  await expect(binh.connections.connectComposio({ app: 'notion' })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED', message: expect.stringContaining('quản trị') })
  expect(fake.apiKeys).toEqual([])
})

test('quản trị lưu khoá: aris thử khoá ngay; Composio không nhận thì báo lỗi và không lưu', async () => {
  await expect(lan.orgConnect.set({ composioKey: 'ck-sai' })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Composio không nhận khoá này. Kiểm lại khoá rồi lưu lại.' })
  expect(keep(await lan.orgConnect.get({}))).toMatchObject({ hasComposioKey: false })
  expect(keep(await lan.orgConnect.set({ composioKey: KEY }))).toMatchObject({ hasComposioKey: true })
  expect(fake.apiKeys.at(-1)).toBe(KEY)
})

test('danh mục: tên, biểu tượng, mô tả ngắn; tìm theo q; thành viên xem được', async () => {
  const apps = keep(await binh.connections.composioApps({}))
  expect(apps.map((a) => a.slug)).toEqual(fake.apps.map((a) => a.slug))
  expect(apps.find((a) => a.slug === 'notion')).toEqual({ slug: 'notion', name: 'Notion', logo: 'https://logos.composio.dev/notion.png', description: 'Trang và cơ sở dữ liệu Notion', connected: false, locked: null })
  expect(keep(await binh.connections.composioApps({ q: 'git' })).map((a) => a.slug)).toEqual(['github'])
  // Chính sách công ty (5D): app chưa nối có khoá theo chính sách; chủ sở hữu không bị no_member_connect.
  await api.deps.systemDb.insert(schema.orgAppPolicy).values([{ orgId, appKey: 'composio:notion', noMemberConnect: true }, { orgId, appKey: 'composio:github', blocked: true }])
  const locked = (list: Array<{ slug: string; locked?: string | null }>) => Object.fromEntries(list.filter((a) => a.slug === 'notion' || a.slug === 'github').map((a) => [a.slug, a.locked]))
  expect(locked(keep(await binh.connections.composioApps({})))).toEqual({ notion: 'no_member_connect', github: 'blocked' })
  expect(locked(keep(await lan.connections.composioApps({})))).toEqual({ notion: null, github: 'blocked' })
  await api.deps.systemDb.delete(schema.orgAppPolicy).where(eq(schema.orgAppPolicy.orgId, orgId))
  expect(keep(await binh.connections.list({}))).toMatchObject({ composioReady: true })
  expect(fake.apiKeys.every((k) => k === KEY)).toBe(true)
})

test('nối app: liên kết theo id nội bộ của người dùng, trang trả về ghi kết nối không token, báo runtime; state một lần, gắn người', async () => {
  const { redirectUrl } = keep(await binh.connections.connectComposio({ app: 'notion' }))
  expect(redirectUrl).toMatch(new RegExp(`^${fake.url}/link/`))
  const link = fake.links.at(-1)!
  expect(link).toMatchObject({ userId: binhId, app: 'notion' })
  expect(JSON.stringify(fake.links)).not.toContain('binh@anphat.vn')
  expect(link.callbackUrl).toMatch(/^http:\/\/localhost:3100\/api\/connect\/composio\/callback\?state=[\w-]{20,}$/)
  // Nguồn của công ty cho app, kèm cấu hình Composio (không bí mật).
  const [c] = await connectorsOf()
  expect(c).toMatchObject({ kind: 'composio_app', composioApp: 'notion', label: 'Notion', ownerUserId: null, archivedAt: null })
  expect(c!.oauth).toEqual({ composio: { authConfigId: fake.authConfigs[0]!.id, mcpServerId: fake.servers[0]!.id, keyFp: expect.stringMatching(/^[0-9a-f]{32}$/) } })
  expect(JSON.stringify(c)).not.toContain(KEY)

  const back = fake.complete(link.accountId, { email: 'binh.notion@test.vn' })
  // Người khác dùng state của Bình: bị từ chối, state vẫn còn cho Bình.
  expect((await get(lanCookie, pathOf(back))).status).toBe(400)
  const ok = await get(binhCookie, pathOf(back))
  expect(ok.status).toBe(200)
  expect(ok.text).toContain('aris-connected')
  expect((await get(binhCookie, pathOf(back))).status).toBe(400)

  const rows = await api.deps.systemDb.select().from(schema.connection).where(eq(schema.connection.userId, binhId))
  expect(rows).toHaveLength(1)
  expect(rows[0]).toMatchObject({ connectorId: c!.id, accountLabel: 'binh.notion@test.vn', status: 'ok', accessToken: null, refreshToken: null })
  expect(runtimeCalls(api)).toContainEqual(['connectors.connected', expect.objectContaining({ connectionId: rows[0]!.id })])

  const list = keep(await binh.connections.list({}))
  expect(list.mine).toEqual([expect.objectContaining({ kind: 'composio_app', label: 'Notion', accountLabel: 'binh.notion@test.vn', status: 'ok' })])
  expect(list.available.some((a) => a.kind === 'composio_app')).toBe(false)
  expect(keep(await binh.connections.composioApps({ q: 'notion' }))).toEqual([expect.objectContaining({ slug: 'notion', connected: true })])
  expect(keep(await lan.connections.composioApps({ q: 'notion' }))).toEqual([expect.objectContaining({ slug: 'notion', connected: false })])

  // Lan nối cùng app: dùng lại nguồn và cấu hình Composio, không tạo thêm.
  keep(await lan.connections.connectComposio({ app: 'notion' }))
  expect(fake.links.at(-1)).toMatchObject({ userId: lanId, app: 'notion' })
  expect(await connectorsOf()).toHaveLength(1)
  expect(fake.authConfigs).toHaveLength(1); expect(fake.servers).toHaveLength(1)
  // Không có thông tin tài khoản thì nhãn là tên app.
  expect((await get(lanCookie, pathOf(fake.complete(fake.links.at(-1)!.accountId)))).status).toBe(200)
  const [lanRow] = await api.deps.systemDb.select().from(schema.connection).where(eq(schema.connection.userId, lanId))
  expect(lanRow).toMatchObject({ accountLabel: 'Notion', accessToken: null })
})

test('trang trả về: huỷ ở Composio, tài khoản lạ, app lạ', async () => {
  await expect(binh.connections.connectComposio({ app: 'khong-co' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(binh.connections.connectComposio({ app: '../x' })).rejects.toMatchObject({ code: 'BAD_REQUEST' })

  keep(await binh.connections.connectComposio({ app: 'github' }))
  const failed = await get(binhCookie, pathOf(fake.complete(fake.links.at(-1)!.accountId, { status: 'failed' })))
  expect(failed.status).toBe(400)
  expect(failed.text).toContain('huỷ')

  // Trang trả về mang id tài khoản khác với tài khoản aris đã tạo liên kết: từ chối, không ghi.
  keep(await binh.connections.connectComposio({ app: 'github' }))
  const link = fake.links.at(-1)!
  const other = fake.links.find((l) => l.userId === lanId)!
  const forged = new URL(fake.complete(link.accountId)); forged.searchParams.set('connected_account_id', other.accountId)
  expect((await get(binhCookie, pathOf(forged.toString()))).status).toBe(400)
  const rows = await api.deps.systemDb.select().from(schema.connection).where(eq(schema.connection.userId, binhId))
  expect(rows).toHaveLength(1)
})

test('ngắt kết nối Composio: xoá ở aris và xoá tài khoản ở Composio', async () => {
  const [row] = await api.deps.systemDb.select().from(schema.connection).where(eq(schema.connection.userId, binhId))
  const account = fake.links.find((l) => l.userId === binhId && l.app === 'notion')!.accountId
  // Composio bỏ qua bộ lọc và trả cả tài khoản của người khác, không ghi người, app khác: chỉ xoá đúng tài khoản của Bình với Notion.
  fake.listFilters = false
  for (const a of [{ id: 'ca_lan_khac', userId: lanId, app: 'notion' }, { id: 'ca_khong_nguoi', userId: '', app: 'notion' }, { id: 'ca_binh_github', userId: binhId, app: 'github' }]) {
    fake.accounts.set(a.id, { ...a, authConfigId: 'ac_x', status: 'ACTIVE' })
  }
  const deletedBefore = fake.deleted.length
  keep(await binh.connections.disconnect({ id: row!.id }))
  fake.listFilters = true
  expect(await api.deps.systemDb.select().from(schema.connection).where(eq(schema.connection.userId, binhId))).toHaveLength(0)
  expect(fake.deleted.slice(deletedBefore)).toEqual([account])
  for (const id of ['ca_lan_khac', 'ca_khong_nguoi', 'ca_binh_github']) expect(fake.accounts.has(id)).toBe(true)
})

test('đổi khoá công ty: cấu hình Composio cũ bỏ, kết nối Composio cần nối lại; lưu lại cùng khoá thì giữ', async () => {
  keep(await lan.orgConnect.set({ composioKey: KEY }))
  // Gỡ khoá rồi nhập lại đúng khoá cũ: không ai phải nối lại.
  keep(await lan.orgConnect.set({ composioKey: null }))
  keep(await lan.orgConnect.set({ composioKey: KEY }))
  const [lanRow] = await api.deps.systemDb.select().from(schema.connection).where(eq(schema.connection.userId, lanId))
  expect(lanRow!.status).toBe('ok')
  expect(appConfigOf((await connectorsOf())[0]!.oauth)).not.toBeNull()
  await api.deps.systemDb.update(schema.connection).set({ toolsCache: { tools: [{ name: 'NOTION_SEARCH', kind: 'read' }], fetchedAt: new Date().toISOString() }, toolsFetchedAt: new Date() }).where(eq(schema.connection.id, lanRow!.id))
  keep(await lan.orgConnect.set({ composioKey: KEY2 }))
  const [after] = await api.deps.systemDb.select().from(schema.connection).where(eq(schema.connection.userId, lanId))
  expect(after!.status).toBe('needs_reauth')
  expect(after!.toolsCache).toBeNull()
  expect((await connectorsOf()).every((c) => c.oauth === null)).toBe(true)
  // Nối lại tạo cấu hình mới bằng khoá mới.
  keep(await lan.connections.connectComposio({ app: 'notion' }))
  expect(fake.apiKeys.at(-1)).toBe(KEY2)
  expect((await connectorsOf())[0]!.oauth).toMatchObject({ composio: { authConfigId: expect.any(String) } })
  // Thẻ Nối dùng /api/connect/start?connector=…: với app Composio thì chuyển sang trang nối của Composio cho đúng người.
  const [c] = await connectorsOf()
  const res = await api.request(`/api/connect/start?connector=${c!.id}`, { headers: { cookie: lanCookie } })
  seen.push(Object.fromEntries(res.headers), await res.text())
  expect(res.status).toBe(302)
  expect(res.headers.get('location')).toMatch(new RegExp(`^${fake.url}/link/`))
  expect(fake.links.at(-1)).toMatchObject({ userId: lanId, app: 'notion' })
  expect((await get(lanCookie, pathOf(fake.complete(fake.links.at(-1)!.accountId)))).status).toBe(200)
  const [again] = await api.deps.systemDb.select().from(schema.connection).where(eq(schema.connection.userId, lanId))
  expect(again!.status).toBe('ok')
})

test('khoá đã lưu không mở được: báo quản trị nhập lại, không lỗi 500; nhập khoá mới vẫn được', async () => {
  await api.deps.systemDb.update(schema.organization).set({ composioKey: seal(api.deps.env.masterKey, KEY2, 'org:khac:composio') }).where(eq(schema.organization.id, orgId))
  await expect(binh.connections.composioApps({})).rejects.toMatchObject({ code: 'PRECONDITION_FAILED', message: expect.stringContaining('nhập lại khoá') })
  await expect(binh.connections.connectComposio({ app: 'notion' })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED', message: expect.stringContaining('nhập lại khoá') })
  const [c] = await connectorsOf()
  const start = await get(lanCookie, `/api/connect/start?connector=${c!.id}`)
  expect(start.status).toBe(409); expect(start.text).toContain('nhập lại khoá')
  expect(keep(await lan.orgConnect.set({ composioKey: KEY2 }))).toMatchObject({ hasComposioKey: true })
  expect(keep(await binh.connections.composioApps({ q: 'notion' }))).toHaveLength(1)
})
