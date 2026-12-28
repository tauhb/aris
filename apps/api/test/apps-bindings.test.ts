// NC18: trang App đọc dữ liệu sống từ bảng: chèn khối aris-data ở trang công khai, trang mật khẩu và xem nội bộ.
import { randomBytes } from 'node:crypto'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { AppBinding } from '@aris/contracts/tables'
import { publishVersion, resolveBindings, schema } from '@aris/db'
import { hashPassword } from '../src/apps/password.ts'
import { startTestApi, rpcClient, type TestApi } from './helpers.ts'

const PW = 'mat-khau-trang-123'
let api: TestApi, ownerCookie: string, botId: string, spaceId: string

const cols = [
  { id: 'c_customer', name: 'Khách', type: 'text' as const }, { id: 'c_tien', name: 'Tiền', type: 'number' as const, number: { decimals: 0 as const } },
  { id: 'c_secret', name: 'Ghi chú nội bộ', type: 'text' as const },
]
const BIND: AppBinding = { name: 'don', table: 'Đơn hàng', columns: ['Khách', 'Tiền'], limit: 100 }

async function seed(slug: string, html: string, bindings: AppBinding[] | null, o: { key?: string | null } = {}) {
  const sb = bindings ? await resolveBindings(api.deps.systemDb, spaceId, bindings) : null
  const { pageId } = await api.deps.systemDb.transaction((tx) => publishVersion(tx, api.deps.env.masterKey, { botId, slug, title: `Trang ${slug}`, html, assets: [], runId: null, userId: null, bindings: sb }))
  const key = o.key === undefined ? randomBytes(24).toString('base64url') : o.key
  await api.deps.systemDb.update(schema.appPage).set({ publicKey: key }).where(eq(schema.appPage.id, pageId))
  return { pageId, key: key! }
}
const dataOf = (html: string) => JSON.parse(/<script type="application\/json" id="aris-data">([\s\S]*?)<\/script>/.exec(html)![1]!)
const unlock = (key: string) => api.request(`/a/${key}/unlock`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'x-forwarded-for': '10.1.1.1' }, body: new URLSearchParams({ password: PW }).toString() })

beforeAll(async () => {
  api = await startTestApi()
  ownerCookie = await api.signUp('sep@anphat.vn', 'Sếp')
  const owner = rpcClient(api, ownerCookie)
  const space = await owner.spaces.create({ name: 'Kinh doanh' }); spaceId = space.id
  botId = (await owner.bots.create({ spaceId: space.id, name: 'Tín', mascot: 'lam' })).id
  const db = api.deps.systemDb
  const [sp] = await db.select({ orgId: schema.space.orgId, ownerId: schema.space.ownerId }).from(schema.space).where(eq(schema.space.id, spaceId))
  await db.insert(schema.dataTable).values({ id: 'tbX', orgId: sp!.orgId, spaceId, name: 'Đơn hàng', columns: cols, createdBy: sp!.ownerId })
  await db.insert(schema.dataTableRow).values([
    { id: 'r1', position: 1, values: { c_customer: 'Hoa Mai', c_tien: 1500000, c_secret: 'BÍ-MẬT-NỘI-BỘ' } },
    { id: 'r2', position: 2, values: { c_customer: '</script><b>x</b>', c_tien: 250000, c_secret: 'BÍ-MẬT-NỘI-BỘ' } },
  ].map((r) => ({ ...r, orgId: sp!.orgId, spaceId, tableId: 'tbX', createdBy: `user:${sp!.ownerId}`, updatedBy: `user:${sp!.ownerId}` })))
})
afterAll(async () => { await api?.close() })

describe('trang App đọc bảng', () => {
  it('/a/<key>/: chèn aris-data đúng cột, thoát </script>, cache-control no-store, CSP không đổi', async () => {
    const { key } = await seed('co-data', '<html><head><title>x</title></head><body><p>trang</p></body></html>', [BIND])
    const r = await api.request(`/a/${key}/`)
    expect(r.status).toBe(200)
    expect(r.headers.get('cache-control')).toContain('no-store')
    expect(r.headers.get('content-security-policy')).toContain('sandbox allow-scripts allow-modals')
    const t = await r.text()
    expect(t).toContain('id="aris-data"')
    expect(t.indexOf('id="aris-data"')).toBeLessThan(t.indexOf('</head>'))
    expect(t).not.toContain('BÍ-MẬT-NỘI-BỘ'); expect(t).not.toContain('Ghi chú nội bộ')
    expect(t.match(/<\/script>/g)).toHaveLength(1)
    const d = dataOf(t)
    expect(d.don).toMatchObject({ columns: ['Khách', 'Tiền'], total: 2 })
    expect(d.don.rows).toEqual([{ Khách: 'Hoa Mai', Tiền: 1500000 }, { Khách: '</script><b>x</b>', Tiền: 250000 }])
    expect(typeof d.don.at).toBe('string')
  })

  it('bảng đã lưu trữ: trang vẫn mở, mục đó là { error }', async () => {
    const { key } = await seed('bang-mat', '<p>x</p>', [BIND])
    await api.deps.systemDb.update(schema.dataTable).set({ archivedAt: new Date() }).where(eq(schema.dataTable.id, 'tbX'))
    try {
      const r = await api.request(`/a/${key}/`)
      expect(r.status).toBe(200)
      expect(dataOf(await r.text())).toEqual({ don: { error: 'Bảng không còn' } })
    } finally { await api.deps.systemDb.update(schema.dataTable).set({ archivedAt: null }).where(eq(schema.dataTable.id, 'tbX')) }
  })

  it('trang không khai bindings: không có aris-data', async () => {
    const { key } = await seed('khong-data', '<h1>Tuần 47</h1>', null)
    const r = await api.request(`/a/${key}/`)
    expect(r.headers.get('cache-control')).toBe('no-store')
    expect(await r.text()).not.toContain('aris-data')
  })

  it('có mật khẩu: chưa mở khoá không có dữ liệu (form); mở khoá xong thì có', async () => {
    const { key, pageId } = await seed('mk-data', '<h1>Kín</h1>', [BIND])
    await api.deps.systemDb.update(schema.appPage).set({ passwordHash: await hashPassword(PW) }).where(eq(schema.appPage.id, pageId))
    const form = await api.request(`/a/${key}/`)
    const ft = await form.text()
    expect(ft).toContain('Trang này cần mật khẩu.'); expect(ft).not.toContain('aris-data'); expect(ft).not.toContain('Hoa Mai')
    const u = await unlock(key)
    const cookie = u.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
    const go = await api.request(`/a/${key}/`, { headers: { cookie } })
    expect(go.status).toBe(303)
    const page = await api.request(go.headers.get('location')!, { headers: { cookie } })
    expect(page.headers.get('cache-control')).toContain('no-store')
    expect(dataOf(await page.text()).don.total).toBe(2)
    // Có vé nhưng không có cookie: lại form, không dữ liệu.
    const bare = await (await api.request(go.headers.get('location')!)).text()
    expect(bare).not.toContain('aris-data'); expect(bare).not.toContain('Hoa Mai')
  })

  it('hết hạn: 410, không có dữ liệu', async () => {
    const { key, pageId } = await seed('het-han-data', '<p>x</p>', [BIND])
    await api.deps.systemDb.update(schema.appPage).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(schema.appPage.id, pageId))
    const r = await api.request(`/a/${key}/`)
    expect(r.status).toBe(410)
    expect(await r.text()).not.toContain('Hoa Mai')
  })

  it('app-preview: thành viên thấy dữ liệu, người ngoài không', async () => {
    const { pageId } = await seed('xem-data', '<p>x</p>', [BIND], { key: null })
    const [v] = await api.deps.systemDb.select().from(schema.appVersion).where(eq(schema.appVersion.pageId, pageId))
    const base = `/app-preview/${pageId}/${v!.id}`
    const go = await api.request(base, { headers: { cookie: ownerCookie } })
    const r = await api.request(go.headers.get('location')!, { headers: { cookie: ownerCookie } })
    expect(r.status).toBe(200)
    expect(r.headers.get('cache-control')).toContain('no-store')
    expect(dataOf(await r.text()).don.rows[0]).toEqual({ Khách: 'Hoa Mai', Tiền: 1500000 })
    expect((await api.request(go.headers.get('location')!)).status).toBe(401)
  })
})
