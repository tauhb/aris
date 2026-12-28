// RPC quản lý trang App (NC8b): đọc theo RLS, ghi bằng db hệ thống sau canControl của bot.
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { publishVersion, schema } from '@aris/db'
import { verifyPassword } from '../src/apps/password.ts'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

type Client = ReturnType<typeof rpcClient>
let api: TestApi, owner: Client, ha: Client, ngoai: Client
let botId: string, spaceId: string, otherSpaceId: string, otherBotId: string

const publish = (bot: string, slug: string, html: string) => api.deps.systemDb.transaction((tx) => publishVersion(tx, api.deps.env.masterKey, { botId: bot, slug, title: `Trang ${slug}`, html, assets: [], runId: null, userId: null }))
const row = async (pageId: string) => (await api.deps.systemDb.select().from(schema.appPage).where(eq(schema.appPage.id, pageId)))[0]!

beforeAll(async () => {
  api = await startTestApi()
  owner = rpcClient(api, await api.signUp('sep@anphat.vn', 'Sếp'))
  await owner.members.invite({ email: 'ha@anphat.vn', role: 'member' })
  await owner.members.invite({ email: 'ngoai@anphat.vn', role: 'member' })
  ha = rpcClient(api, await api.signUp('ha@anphat.vn', 'Lê Thu Hà'))
  ngoai = rpcClient(api, await api.signUp('ngoai@anphat.vn', 'Người Ngoài'))
  const space = await owner.spaces.create({ name: 'Kinh doanh' })
  spaceId = space.id
  const other = await owner.spaces.create({ name: 'Kế toán' })
  otherSpaceId = other.id
  const orgId = (await owner.me.get()).org.id
  await api.deps.systemDb.insert(schema.spaceMember).values({ spaceId, userId: (await ha.me.get()).user.id, orgId, role: 'member' })
  botId = (await owner.bots.create({ spaceId, name: 'Tín', mascot: 'lam' })).id
  otherBotId = (await owner.bots.create({ spaceId: otherSpaceId, name: 'Kế', mascot: 'lam' })).id
})
afterAll(async () => { await api?.close() })

it('list: chỉ trang của space; tổng lượt xem cộng từ các trang', async () => {
  const a = await publish(botId, 'bao-cao', '<p>a</p>')
  const b = await publish(botId, 'doanh-so', '<p>b</p>')
  const c = await publish(otherBotId, 'quy', '<p>c</p>')
  await api.deps.systemDb.update(schema.appPage).set({ viewCount: 7 }).where(eq(schema.appPage.id, a.pageId))
  await api.deps.systemDb.update(schema.appPage).set({ viewCount: 5 }).where(eq(schema.appPage.id, b.pageId))
  await api.deps.systemDb.update(schema.appPage).set({ viewCount: 100 }).where(eq(schema.appPage.id, c.pageId))
  const r = await owner.apps.list({ spaceId })
  expect(r.items.map((p) => p.slug).sort()).toEqual(['bao-cao', 'doanh-so'])
  expect(r.totalViews).toBe(12)
  expect(r.items[0]).toMatchObject({ botName: 'Tín', public: false, hasPassword: false, publicUrl: null, latestVersion: 1, pinnedVersion: null })
  expect((await owner.apps.list({ spaceId, q: 'DOANH' })).items.map((p) => p.slug)).toEqual(['doanh-so'])
  expect((await owner.apps.list({ spaceId, botId })).items).toHaveLength(2)
  // Thành viên space đọc được; người ngoài space không thấy gì.
  expect((await ha.apps.list({ spaceId })).items).toHaveLength(2)
  expect((await ngoai.apps.list({ spaceId })).items).toEqual([])
  await expect(ngoai.apps.get({ pageId: a.pageId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

it('get: 20 bản, đánh dấu bản ghim', async () => {
  let id = ''
  for (let i = 1; i <= 22; i++) id = (await publish(botId, 'nhieu-ban', `<p>${i}</p>`)).pageId
  const g1 = await owner.apps.get({ pageId: id })
  expect(g1.versions).toHaveLength(20)
  expect(g1.versions[0]).toMatchObject({ n: 22, pinned: false, by: { kind: 'bot', runId: null }, assetCount: 0, restoredFrom: null })
  expect(g1.page).toMatchObject({ latestVersion: 22, pinnedVersion: null })
  await owner.apps.pin({ pageId: id, n: 10 })
  const g2 = await owner.apps.get({ pageId: id })
  expect(g2.versions.filter((v) => v.pinned).map((v) => v.n)).toEqual([10])
  expect(g2.page.pinnedVersion).toBe(10)
  expect(JSON.stringify(g2)).not.toMatch(/password_?hash|scrypt/i)
})

it('setShare: bật công khai sinh khoá; tắt là thu hồi; mật khẩu băm; origin sai báo dòng', async () => {
  const { pageId } = await publish(botId, 'chia-se', '<p>x</p>')
  const on = await owner.apps.setShare({ pageId, public: true })
  const key = (await row(pageId)).publicKey!
  expect(key).toMatch(/^[A-Za-z0-9_-]{32}$/)
  expect(on.page).toMatchObject({ public: true, publicUrl: `http://localhost:3100/a/${key}/` })
  // Bật lại giữ khoá.
  await owner.apps.setShare({ pageId, public: true })
  expect((await row(pageId)).publicKey).toBe(key)
  // Mật khẩu: băm, không lộ; null là xoá.
  const pw = 'mat-khau-dai-123'
  const withPw = await owner.apps.setShare({ pageId, password: pw })
  expect(withPw.page.hasPassword).toBe(true)
  expect(JSON.stringify(withPw)).not.toContain(pw)
  const h = (await row(pageId)).passwordHash!
  expect(h).toMatch(/^scrypt\$/); expect(await verifyPassword(pw, h)).toBe(true)
  await expect(owner.apps.setShare({ pageId, password: 'ngan' })).rejects.toBeTruthy()
  expect((await owner.apps.setShare({ pageId, password: null })).page.hasPassword).toBe(false)
  expect((await row(pageId)).passwordHash).toBeNull()
  // Hạn.
  const future = new Date(Date.now() + 86_400_000).toISOString()
  expect((await owner.apps.setShare({ pageId, expiresAt: future })).page.expiresAt).toBe(future)
  await expect(owner.apps.setShare({ pageId, expiresAt: new Date(Date.now() - 1000).toISOString() })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Hạn dùng đã qua, chọn thời điểm sau hiện tại.' })
  expect((await owner.apps.setShare({ pageId, expiresAt: null })).page.expiresAt).toBeNull()
  // Origin nhúng: sai thì nêu dòng; đúng thì lưu chữ thường.
  await expect(owner.apps.setShare({ pageId, embedOrigins: ['https://a.vn', 'http://sai.vn', '', 'ftp://x', 'https://*.b.vn'] })).rejects.toMatchObject({ code: 'BAD_REQUEST', message: expect.stringContaining('dòng 2, 4') })
  await expect(owner.apps.setShare({ pageId, embedOrigins: Array.from({ length: 21 }, (_, i) => `https://s${i}.vn`) })).rejects.toMatchObject({ code: 'BAD_REQUEST' })
  expect((await owner.apps.setShare({ pageId, embedOrigins: ['https://A.vn', 'https://*.b.vn'] })).page.embedOrigins).toEqual(['https://a.vn', 'https://*.b.vn'])
  // Thu hồi.
  const off = await owner.apps.setShare({ pageId, public: false })
  expect(off.page).toMatchObject({ public: false, publicUrl: null })
  expect((await row(pageId)).publicKey).toBeNull()
})

it('rotateKey: link cũ 404, link mới 200', async () => {
  const { pageId } = await publish(botId, 'doi-khoa', '<p>doi</p>')
  await expect(owner.apps.rotateKey({ pageId })).rejects.toMatchObject({ code: 'BAD_REQUEST' }) // chưa công khai
  await owner.apps.setShare({ pageId, public: true })
  const oldKey = (await row(pageId)).publicKey!
  expect((await api.request(`/a/${oldKey}/`)).status).toBe(200)
  const { publicUrl } = await owner.apps.rotateKey({ pageId })
  const newKey = (await row(pageId)).publicKey!
  expect(newKey).not.toBe(oldKey)
  expect(publicUrl).toBe(`http://localhost:3100/a/${newKey}/`)
  expect((await api.request(`/a/${oldKey}/`)).status).toBe(404)
  expect((await api.request(`/a/${newKey}/`)).status).toBe(200)
})

it('archive: ẩn khỏi danh sách, thu hồi khoá, không sửa tiếp được', async () => {
  const { pageId } = await publish(botId, 'luu-tru', '<p>z</p>')
  await owner.apps.setShare({ pageId, public: true })
  await owner.apps.archive({ pageId })
  const p = await row(pageId)
  expect(p.archivedAt).toBeTruthy(); expect(p.publicKey).toBeNull()
  expect((await owner.apps.list({ spaceId })).items.map((x) => x.slug)).not.toContain('luu-tru')
  await expect(owner.apps.setShare({ pageId, public: true })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

it('restore tạo bản mới; pin rồi bỏ pin', async () => {
  await publish(botId, 'khoi-phuc', '<p>v1</p>')
  const { pageId } = await publish(botId, 'khoi-phuc', '<p>v2</p>')
  const r = await owner.apps.restore({ pageId, n: 1 })
  expect(r).toEqual({ version: 3 })
  const g = await owner.apps.get({ pageId })
  expect(g.versions[0]).toMatchObject({ n: 3, restoredFrom: 1, by: { kind: 'user', name: 'Sếp' } })
  expect(g.page.latestVersion).toBe(3)
  await expect(owner.apps.restore({ pageId, n: 99 })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await owner.apps.pin({ pageId, n: 2 })
  expect((await owner.apps.get({ pageId })).page.pinnedVersion).toBe(2)
  await owner.apps.pin({ pageId, n: null })
  expect((await owner.apps.get({ pageId })).page.pinnedVersion).toBeNull()
  await expect(owner.apps.pin({ pageId, n: 99 })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

it('thành viên không điều khiển được bot: đọc được, ghi bị FORBIDDEN', async () => {
  const { pageId } = await publish(botId, 'chi-doc', '<p>r</p>')
  expect((await ha.apps.get({ pageId })).page.slug).toBe('chi-doc')
  const before = await row(pageId)
  await expect(ha.apps.setShare({ pageId, public: true })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(ha.apps.rotateKey({ pageId })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(ha.apps.restore({ pageId, n: 1 })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(ha.apps.pin({ pageId, n: 1 })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(ha.apps.archive({ pageId })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(ngoai.apps.archive({ pageId })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  const after = await row(pageId)
  expect(after.publicKey).toBeNull(); expect(after.archivedAt).toBeNull(); expect(after.updatedAt).toEqual(before.updatedAt)
})
