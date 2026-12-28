// Chính sách app của công ty ở phía nhân sự (GĐ 5D): chặn tự kết nối, app bị chặn, danh sách Nối có khoá, tab Công ty.
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { putConnection, schema, seal, withTenant } from '@aris/db'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi
let minh: ReturnType<typeof rpcClient>, lan: ReturnType<typeof rpcClient>, thao: ReturnType<typeof rpcClient>
let minhCookie: string, lanCookie: string, thaoCookie: string
let minhId: string, lanId: string, thaoId: string, orgId: string, accountingBot: string, salesBot: string
let gmail: string, cal: string

const NO_SELF = 'Công ty không cho tự kết nối Gmail. Nhờ quản trị dùng kết nối của công ty.'
const start = (cookie: string, connector: string) => api.request(`/api/connect/start?connector=${connector}`, { headers: { cookie } })
const connect = (userId: string, connectorId: string, tag: string) => withTenant(api.deps.appDb, { userId, orgId }, (tx) =>
  putConnection(tx, api.deps.env.masterKey, { orgId, connectorId, userId, accountLabel: `${tag}@anphat.vn`, access: `AT-${tag}`, refresh: `RT-${tag}`, expiresAt: null, scopes: [] })).then((r) => r.id)
const setPolicy = async (appKey: string, p: { blocked?: boolean; companyOnly?: boolean; noMemberConnect?: boolean } | null) => {
  await api.deps.systemDb.delete(schema.orgAppPolicy).where(eq(schema.orgAppPolicy.appKey, appKey))
  if (p) await api.deps.systemDb.insert(schema.orgAppPolicy).values({ orgId, appKey, ...p })
}

beforeAll(async () => {
  api = await startTestApi()
  minhCookie = await api.signUp('minh@anphat.vn', 'Minh'); minh = rpcClient(api, minhCookie)
  await minh.members.invite({ email: 'lan@anphat.vn', role: 'member' })
  await minh.members.invite({ email: 'thao@anphat.vn', role: 'member' })
  lanCookie = await api.signUp('lan@anphat.vn', 'Lan'); lan = rpcClient(api, lanCookie)
  thaoCookie = await api.signUp('thao@anphat.vn', 'Thảo'); thao = rpcClient(api, thaoCookie)
  minhId = (await minh.me.get()).user.id; lanId = (await lan.me.get()).user.id; thaoId = (await thao.me.get()).user.id
  orgId = (await minh.me.get()).org.id
  accountingBot = (await minh.spaces.create({ name: 'Kế toán', userIds: [lanId] })).id
  salesBot = (await minh.spaces.create({ name: 'Bán hàng', userIds: [thaoId] })).id
  await api.deps.systemDb.update(schema.organization).set({ googleClientId: 'client-cong-ty', googleClientSecret: seal(api.deps.env.masterKey, 'bi-mat', `org:${orgId}:google_secret`) }).where(eq(schema.organization.id, orgId))
  const [g, c] = await api.deps.systemDb.insert(schema.connector).values([
    { orgId, kind: 'google_gmail', label: 'Gmail', createdBy: minhId }, { orgId, kind: 'google_calendar', label: 'Lịch Google', createdBy: minhId },
  ]).returning()
  gmail = g!.id; cal = c!.id
})
afterAll(async () => { await api?.close() })

test('no_member_connect: thành viên chưa có kết nối bị chặn; kết nối cũ vẫn nối lại được; chủ sở hữu luôn nối được', async () => {
  await setPolicy('google_gmail', { noMemberConnect: true })
  const res = await start(lanCookie, gmail)
  expect(res.status).toBe(403)
  expect(await res.text()).toContain(NO_SELF)
  expect((await start(minhCookie, gmail)).status).toBe(302)
  // Thảo có kết nối cũ còn chạy: nối lại được. Bị thu hồi hay bị tắt thì không.
  const tc = await connect(thaoId, gmail, 'thao')
  expect((await start(thaoCookie, gmail)).status).toBe(302)
  await api.deps.systemDb.update(schema.connection).set({ status: 'revoked' }).where(eq(schema.connection.id, tc))
  expect((await start(thaoCookie, gmail)).status).toBe(403)
  await api.deps.systemDb.update(schema.connection).set({ status: 'ok', disabledAt: new Date() }).where(eq(schema.connection.id, tc))
  expect((await start(thaoCookie, gmail)).status).toBe(403)
  await api.deps.systemDb.update(schema.connection).set({ disabledAt: null }).where(eq(schema.connection.id, tc))
  // Nguồn khác không bị ảnh hưởng.
  expect((await start(lanCookie, cal)).status).toBe(302)
})

test('blocked: không ai nối được, kể cả chủ sở hữu và người có kết nối cũ', async () => {
  await setPolicy('google_gmail', { blocked: true })
  for (const cookie of [lanCookie, minhCookie, thaoCookie]) {
    const res = await start(cookie, gmail)
    expect(res.status).toBe(403)
    expect(await res.text()).toContain('Công ty đã chặn ứng dụng này.')
  }
  await setPolicy('google_gmail', null)
})

test('connectComposio: app bị cấm thì FORBIDDEN với câu chính sách, không gọi Composio', async () => {
  await setPolicy('composio:slack', { noMemberConnect: true })
  await expect(lan.connections.connectComposio({ app: 'slack' })).rejects.toMatchObject({ code: 'FORBIDDEN', message: 'Công ty không cho tự kết nối Slack. Nhờ quản trị dùng kết nối của công ty.' })
  await setPolicy('composio:slack', { blocked: true })
  await expect(minh.connections.connectComposio({ app: 'Slack' })).rejects.toMatchObject({ code: 'FORBIDDEN', message: 'Công ty đã chặn ứng dụng này.' })
  // Owner với no_member_connect: qua cổng (rồi hỏng ở bước Composio vì công ty chưa có khoá).
  await setPolicy('composio:slack', { noMemberConnect: true })
  await expect(minh.connections.connectComposio({ app: 'slack' })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' })
  await setPolicy('composio:slack', null)
})

test('connections.list: nguồn chưa nối có locked theo chính sách và vai trò', async () => {
  await setPolicy('google_gmail', { noMemberConnect: true })
  await setPolicy('google_calendar', { blocked: true })
  const forLan = await lan.connections.list({})
  expect(forLan.available.map((c) => [c.label, c.locked])).toEqual([['Gmail', 'no_member_connect'], ['Lịch Google', 'blocked']])
  expect((await minh.connections.list({})).available.map((c) => [c.label, c.locked])).toEqual([['Gmail', null], ['Lịch Google', 'blocked']])
  await setPolicy('google_gmail', null); await setPolicy('google_calendar', null)
  expect((await lan.connections.list({})).available.map((c) => c.locked)).toEqual([null, null])
})

test('connections.company: kết nối chung khớp phạm vi của người gọi kèm quyền và phạm vi; quy định app', async () => {
  const sys = api.deps.systemDb
  const mg = await connect(minhId, gmail, 'ho-tro'), mc = await connect(minhId, cal, 'lich-kt')
  await sys.update(schema.connection).set({ shared: true, connectionAll: true, permissions: ['read', 'write', 'send'] }).where(eq(schema.connection.id, mg))
  await sys.update(schema.connection).set({ shared: true, permissions: ['read', 'write'] }).where(eq(schema.connection.id, mc))
  await sys.insert(schema.connectionSpace).values({ connectionId: mc, spaceId: accountingBot, orgId })
  await setPolicy('composio:slack', { noMemberConnect: true })
  await setPolicy('composio:hubspot', { blocked: true })
  const forLan = await lan.connections.company({})
  expect(forLan.shared).toEqual([
    { id: mg, kind: 'google_gmail', label: 'Gmail', account: 'ho-tro@anphat.vn', permissions: ['read', 'write', 'send'], scopeText: 'Toàn công ty' },
    { id: mc, kind: 'google_calendar', label: 'Lịch Google', account: 'lich-kt@anphat.vn', permissions: ['read', 'write'], scopeText: 'space Kế toán' },
  ])
  expect(forLan.policies).toEqual([
    { appKey: 'composio:hubspot', kind: 'composio_app', label: 'Hubspot', blocked: true, companyOnly: false, noMemberConnect: false },
    { appKey: 'composio:slack', kind: 'composio_app', label: 'Slack', blocked: false, companyOnly: false, noMemberConnect: true },
  ])
  // Thảo ở space Bán hàng: chỉ thấy kết nối toàn công ty.
  expect((await thao.connections.company({})).shared.map((s) => s.id)).toEqual([mg])
  // Kết nối bị tắt hay app bị chặn: không hiện.
  await sys.update(schema.connection).set({ disabledAt: new Date() }).where(eq(schema.connection.id, mg))
  await setPolicy('google_calendar', { blocked: true })
  expect((await lan.connections.company({})).shared).toEqual([])
  expect(JSON.stringify(forLan)).not.toContain('AT-')
  expect(salesBot).toBeTruthy()
})
