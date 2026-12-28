// Phục vụ trang App (NC8b): /a/<key> công khai, mật khẩu, hạn, tài sản, thư viện /a-lib, xem nội bộ /app-preview.
import { randomBytes } from 'node:crypto'
import { runInNewContext } from 'node:vm'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { APP_CALL, APP_LIB_VERSION } from '@aris/contracts/apps'
import { pinVersion, publishVersion, schema } from '@aris/db'
import { hashPassword } from '../src/apps/password.ts'
import { appServeRoutes } from '../src/apps/serve.ts'
import { WORKFLOW_CALL_TIMEOUT_MS } from '../src/runtime-client.ts'
import { startTestApi, rpcClient, type TestApi } from './helpers.ts'

// Đếm số lần thật sự chạy scrypt để kiểm khoá giữ chỗ trước khi băm.
const verifyCalls = vi.hoisted(() => ({ n: 0 }))
vi.mock('../src/apps/password.ts', async (orig) => {
  const m = await orig<typeof import('../src/apps/password.ts')>()
  return { ...m, verifyPassword: async (pw: string, h: string) => { verifyCalls.n++; return m.verifyPassword(pw, h) } }
})

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64')
const PW = 'mat-khau-trang-123'
const newKey = () => randomBytes(24).toString('base64url')

let api: TestApi, ownerCookie: string, outsiderCookie: string, botId: string

async function seedPage(slug: string, html: string, o: { assets?: Array<{ name: string; mime: string; data: Buffer }>; key?: string | null } = {}) {
  const master = api.deps.env.masterKey
  const { pageId } = await api.deps.systemDb.transaction((tx) => publishVersion(tx, master, { botId, slug, title: `Trang ${slug}`, html, assets: o.assets ?? [], runId: null, userId: null }))
  const key = o.key === undefined ? newKey() : o.key
  await api.deps.systemDb.update(schema.appPage).set({ publicKey: key }).where(eq(schema.appPage.id, pageId))
  return { pageId, key: key! }
}
const addVersion = (slug: string, html: string) => api.deps.systemDb.transaction((tx) => publishVersion(tx, api.deps.env.masterKey, { botId, slug, title: `Trang ${slug}`, html, assets: [], runId: null, userId: null }))
const setPage = (pageId: string, v: Partial<typeof schema.appPage.$inferInsert>) => api.deps.systemDb.update(schema.appPage).set(v).where(eq(schema.appPage.id, pageId))
const pageRow = async (pageId: string) => (await api.deps.systemDb.select().from(schema.appPage).where(eq(schema.appPage.id, pageId)))[0]!
const versionsOf = (pageId: string) => api.deps.systemDb.select().from(schema.appVersion).where(eq(schema.appVersion.pageId, pageId))
const cookieOf = (r: Response) => r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ')
const unlock = (key: string, password: string, headers: Record<string, string> = {}) => api.request(`/a/${key}/unlock`, {
  method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers }, body: new URLSearchParams({ password }).toString(),
})
/** Đi theo chuyển hướng (giữ cookie), trả phản hồi cuối. */
async function follow(path: string, cookie = ''): Promise<Response> {
  let r = await api.request(path, { headers: cookie ? { cookie } : {} })
  for (let i = 0; i < 5 && r.status >= 300 && r.status < 400; i++) r = await api.request(new URL(r.headers.get('location')!, 'http://localhost:3100').pathname, { headers: cookie ? { cookie } : {} })
  return r
}

beforeAll(async () => {
  api = await startTestApi()
  ownerCookie = await api.signUp('sep@anphat.vn', 'Sếp')
  const owner = rpcClient(api, ownerCookie)
  outsiderCookie = await api.signUp('khac@congtykhac.vn', 'Người Ngoài')
  const space = await owner.spaces.create({ name: 'Kinh doanh' })
  botId = (await owner.bots.create({ spaceId: space.id, name: 'Tín', mascot: 'lam' })).id
})
afterAll(async () => { await api?.close() })

describe('phục vụ trang App', () => {
  it('/a/<key> chuyển sang /a/<key>/ để asset/<tên> tương đối trỏ đúng chỗ', async () => {
    const { key } = await seedPage('chuyen', '<p>x</p>')
    const r = await api.request(`/a/${key}`)
    expect(r.status).toBe(308)
    expect(r.headers.get('location')).toBe(`/a/${key}/`)
  })

  it('trang công khai: 200, CSP sandbox không same-origin, nosniff, no-referrer, no-store; cộng lượt xem', async () => {
    const { key, pageId } = await seedPage('tuan-47', '<h1>Tuần 47</h1>')
    const r = await api.request(`/a/${key}/`)
    expect(r.status).toBe(200)
    expect(r.headers.get('content-type')).toBe('text/html; charset=utf-8')
    const csp = r.headers.get('content-security-policy')!
    expect(csp).toContain('sandbox allow-scripts allow-modals'); expect(csp).not.toContain('allow-same-origin')
    expect(csp).toContain("connect-src 'none'")
    expect(csp).toContain(`script-src 'unsafe-inline' http://localhost:3100/a-lib/${APP_LIB_VERSION}/`)
    expect(csp).toContain(`img-src data: http://localhost:3100/a/${key}/asset/ http://localhost:3100/a-lib/${APP_LIB_VERSION}/`)
    expect(csp).toContain("frame-ancestors 'none'")
    expect(r.headers.get('x-content-type-options')).toBe('nosniff'); expect(r.headers.get('referrer-policy')).toBe('no-referrer')
    expect(r.headers.get('cache-control')).toBe('no-store')
    expect(await r.text()).toContain('<h1>Tuần 47</h1>')
    const p = await pageRow(pageId)
    expect(p.viewCount).toBe(1); expect(p.lastViewedAt).toBeTruthy()
  })

  it('bản ghim thắng bản mới nhất', async () => {
    const { key, pageId } = await seedPage('ghim', '<p>bản một</p>')
    await addVersion('ghim', '<p>bản hai</p>')
    expect(await (await api.request(`/a/${key}/`)).text()).toContain('bản hai')
    await api.deps.systemDb.transaction((tx) => pinVersion(tx, { pageId, n: 1 }))
    expect(await (await api.request(`/a/${key}/`)).text()).toContain('bản một')
  })

  it('khoá sai, đã đổi khoá, đã thu hồi, đã lưu trữ: cùng 404, cùng thân, cùng header', async () => {
    const rotated = await seedPage('doi-khoa', '<p>a</p>')
    await setPage(rotated.pageId, { publicKey: newKey() })
    const revoked = await seedPage('thu-hoi', '<p>b</p>')
    await setPage(revoked.pageId, { publicKey: null })
    const archived = await seedPage('luu-tru', '<p>c</p>')
    await setPage(archived.pageId, { archivedAt: new Date() })
    const shots = await Promise.all([newKey(), rotated.key, revoked.key, archived.key, 'khoá lạ;x'].map(async (k) => {
      const r = await api.request(`/a/${encodeURIComponent(k)}/`)
      return { status: r.status, body: await r.text(), headers: [...r.headers.entries()].sort() }
    }))
    expect(shots[0]!.status).toBe(404)
    expect(shots[0]!.body).toContain('Không tìm thấy trang')
    expect(shots[0]!.body).toContain('Link không đúng hoặc không còn dùng được.')
    expect(shots[0]!.headers).toContainEqual(['content-type', 'text/html; charset=utf-8'])
    for (const s of shots.slice(1)) expect(s).toEqual(shots[0])
    // Tài sản và mở khoá của khoá không còn dùng: cùng 404.
    const a = await api.request(`/a/${rotated.key}/asset/anh.png`)
    expect(a.status).toBe(404); expect(await a.text()).toBe(shots[0]!.body)
    const u = await unlock(revoked.key, PW)
    expect(u.status).toBe(404); expect(await u.text()).toBe(shots[0]!.body)
  })

  it('hết hạn: 410 "Link đã hết hạn", không cộng lượt xem', async () => {
    const { key, pageId } = await seedPage('het-han', '<p>cũ</p>')
    await setPage(pageId, { expiresAt: new Date(Date.now() - 1000) })
    const r = await api.request(`/a/${key}/`)
    expect(r.status).toBe(410)
    expect(r.headers.get('content-type')).toBe('text/html; charset=utf-8')
    const t = await r.text()
    expect(t).toContain('Link đã hết hạn'); expect(t).toContain('Bạn liên hệ người gửi link để xin link mới.')
    expect(t).not.toContain('cũ')
    expect((await pageRow(pageId)).viewCount).toBe(0)
    expect((await api.request(`/a/${key}/asset/anh.png`)).status).toBe(410)
  })

  it('mật khẩu: form → sai 401 → đúng đặt cookie → xem được; đổi mật khẩu làm cookie cũ hết hiệu lực', async () => {
    const { key, pageId } = await seedPage('mat-khau', '<h1>Bí mật</h1><img src="asset/anh.png">', { assets: [{ name: 'anh.png', mime: 'image/png', data: PNG }] })
    await setPage(pageId, { passwordHash: await hashPassword(PW), embedOrigins: ['https://an-phat.vn'] })
    const form = await api.request(`/a/${key}/`)
    expect(form.status).toBe(200)
    expect(form.headers.get('content-security-policy')).toBe("default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'")
    expect(form.headers.get('cache-control')).toBe('no-store')
    const ft = await form.text()
    expect(ft).toContain('Trang này cần mật khẩu.'); expect(ft).toContain(`action="/a/${key}/unlock"`); expect(ft).not.toContain('Bí mật')
    expect(ft).not.toMatch(/<script|<link|https?:\/\/fonts/i)
    expect((await pageRow(pageId)).viewCount).toBe(0)
    // Tài sản trang có mật khẩu không lấy được qua đường không có vé.
    expect((await api.request(`/a/${key}/asset/anh.png`)).status).toBe(404)

    const bad = await unlock(key, 'sai-roi', { 'x-forwarded-for': '10.0.0.1' })
    expect(bad.status).toBe(401)
    expect(await bad.text()).toContain('Mật khẩu chưa đúng.')
    expect(bad.headers.getSetCookie()).toEqual([])

    const ok = await unlock(key, PW, { 'x-forwarded-for': '10.0.0.1' })
    expect(ok.status).toBe(303)
    expect(ok.headers.get('location')).toBe(`/a/${key}/`)
    const setCookie = ok.headers.getSetCookie()
    expect(setCookie).toHaveLength(1)
    expect(setCookie[0]).toMatch(new RegExp(`^aris_app_${pageId}=`))
    expect(setCookie[0]).toContain(`Path=/a/${key}`); expect(setCookie[0]).toContain('HttpOnly'); expect(setCookie[0]).toContain('SameSite=Lax')
    expect(setCookie[0]).toContain('Max-Age=43200')
    // ARIS_BASE_URL của test là http://localhost: bỏ Secure (xem serve.ts).
    expect(setCookie[0]).not.toContain('Secure')
    const cookie = cookieOf(ok)

    // Đã mở khoá: /a/<key>/ chuyển sang đường có vé tài sản; trang hiện, có mật khẩu thì frame-ancestors 'none' dù có danh sách nhúng.
    const go = await api.request(`/a/${key}/`, { headers: { cookie } })
    expect(go.status).toBe(303)
    const ticketPath = go.headers.get('location')!
    expect(ticketPath).toMatch(new RegExp(`^/a/${key}/u/[^/]+/$`))
    const page = await api.request(ticketPath, { headers: { cookie } })
    expect(page.status).toBe(200)
    expect(await page.text()).toContain('<h1>Bí mật</h1>')
    const csp = page.headers.get('content-security-policy')!
    expect(csp).toContain("frame-ancestors 'none'"); expect(csp).not.toContain('an-phat.vn')
    expect(csp).toContain(`img-src data: http://localhost:3100${ticketPath}asset/ `)
    expect((await pageRow(pageId)).viewCount).toBe(1)
    // Ảnh tải từ trang sandbox (origin rỗng) không mang cookie SameSite=Lax: vé trong đường dẫn đủ.
    const img = await api.request(`${ticketPath}asset/anh.png`)
    expect(img.status).toBe(200); expect(img.headers.get('content-type')).toBe('image/png')
    // Vé sửa bậy: 404. Đường có vé mà không có cookie: lại form.
    expect((await api.request(`${ticketPath.replace(/u\/[^/]+/, 'u/123.abc')}asset/anh.png`)).status).toBe(404)
    const noCookie = await api.request(ticketPath)
    expect(noCookie.status).toBe(200); expect(await noCookie.text()).toContain('Trang này cần mật khẩu.')

    // Đổi mật khẩu: cookie cũ và vé cũ hết hiệu lực.
    await setPage(pageId, { passwordHash: await hashPassword('mat-khau-moi-456') })
    const after = await api.request(`/a/${key}/`, { headers: { cookie } })
    expect(after.status).toBe(200); expect(await after.text()).toContain('Trang này cần mật khẩu.')
    expect((await api.request(`${ticketPath}asset/anh.png`)).status).toBe(404)
  })

  it('đổi khoá làm cookie mở khoá cũ hết hiệu lực', async () => {
    const { key, pageId } = await seedPage('doi-khoa-mk', '<h1>Kín</h1>')
    await setPage(pageId, { passwordHash: await hashPassword(PW) })
    const cookie = cookieOf(await unlock(key, PW, { 'x-forwarded-for': '10.0.0.2' }))
    expect(await (await follow(`/a/${key}/`, cookie)).text()).toContain('<h1>Kín</h1>')
    const key2 = newKey()
    await setPage(pageId, { publicKey: key2 })
    const name = cookie.split('=')[0]
    const moved = `${name}=${cookie.slice(name!.length + 1)}`
    expect(await (await follow(`/a/${key2}/`, moved)).text()).toContain('Trang này cần mật khẩu.')
  })

  it('5 lần sai trong 15 phút: khoá, "Thử lại sau 15 phút." (429), kể cả mật khẩu đúng; IP khác vẫn thử được', async () => {
    const { key, pageId } = await seedPage('khoa-sai', '<p>k</p>')
    await setPage(pageId, { passwordHash: await hashPassword(PW) })
    const ip = { 'x-forwarded-for': '1.2.3.4, 10.9.9.9' }
    for (let i = 0; i < 4; i++) expect((await unlock(key, `sai-${i}`, ip)).status).toBe(401)
    const fifth = await unlock(key, 'sai-5', ip)
    expect(fifth.status).toBe(429)
    expect(await fifth.text()).toContain('Thử lại sau 15 phút.')
    const right = await unlock(key, PW, ip)
    expect(right.status).toBe(429); expect(right.headers.getSetCookie()).toEqual([])
    // Mục phải nhất của X-Forwarded-For (proxy loopback thêm) là IP; IP khác không bị khoá.
    expect((await unlock(key, PW, { 'x-forwarded-for': '1.2.3.4, 10.9.9.8' })).status).toBe(303)
  })

  it('10 lần sai gửi cùng lúc: tối đa 5 lần tới scrypt, còn lại 429; đang khoá thì mật khẩu đúng cũng 429; hết 15 phút thì mở được', async () => {
    const { key, pageId } = await seedPage('khoa-song-song', '<p>k</p>')
    await setPage(pageId, { passwordHash: await hashPassword(PW) })
    const ip = { 'x-forwarded-for': '1.2.3.4, 10.7.7.1' }
    const before = verifyCalls.n
    const rs = await Promise.all(Array.from({ length: 10 }, (_, i) => unlock(key, `sai-song-song-${i}`, ip)))
    const st = rs.map((r) => r.status)
    expect(verifyCalls.n - before).toBeLessThanOrEqual(5)
    expect(st.filter((s) => s === 401).length).toBeLessThanOrEqual(5)
    expect(st.filter((s) => s === 401 || s === 429)).toHaveLength(10)
    expect(st.filter((s) => s === 429).length).toBeGreaterThanOrEqual(5)
    const t0 = Date.now()
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(t0 + 14 * 60_000)
      const right = await unlock(key, PW, ip)
      expect(right.status).toBe(429); expect(right.headers.getSetCookie()).toEqual([])
      vi.setSystemTime(t0 + 15 * 60_000 + 1000)
      expect((await unlock(key, PW, ip)).status).toBe(303)
    } finally { vi.useRealTimers() }
  })

  it('khoá cố định 15 phút tính từ lần sai thứ 5, không trượt theo lần sai đầu', async () => {
    const { key, pageId } = await seedPage('khoa-co-dinh', '<p>k</p>')
    await setPage(pageId, { passwordHash: await hashPassword(PW) })
    const ip = { 'x-forwarded-for': '1.2.3.4, 10.7.7.2' }
    const t0 = Date.now()
    vi.useFakeTimers({ toFake: ['Date'] })
    try {
      vi.setSystemTime(t0)
      expect((await unlock(key, 'sai-0', ip)).status).toBe(401)
      vi.setSystemTime(t0 + 10 * 60_000)
      for (let i = 1; i < 4; i++) expect((await unlock(key, `sai-${i}`, ip)).status).toBe(401)
      expect((await unlock(key, 'sai-4', ip)).status).toBe(429)
      // Lần sai đầu đã ra khỏi cửa sổ 15 phút, nhưng khoá vẫn còn tới 15 phút sau lần sai thứ 5.
      vi.setSystemTime(t0 + 16 * 60_000)
      expect((await unlock(key, PW, ip)).status).toBe(429)
      vi.setSystemTime(t0 + 25 * 60_000 + 1000)
      expect((await unlock(key, PW, ip)).status).toBe(303)
    } finally { vi.useRealTimers() }
  })

  it('nhúng: frame-ancestors đúng danh sách khi không có mật khẩu', async () => {
    const { key, pageId } = await seedPage('nhung', '<p>n</p>')
    await setPage(pageId, { embedOrigins: ['https://an-phat.vn', 'https://*.an-phat.vn'] })
    const csp = (await api.request(`/a/${key}/`)).headers.get('content-security-policy')!
    expect(csp).toContain('frame-ancestors https://an-phat.vn https://*.an-phat.vn')
  })

  it('tài sản: đúng tên trả đúng mime; tên lạ 404; không lọt ../', async () => {
    const { key } = await seedPage('tai-san', '<img src="asset/logo.png">', { assets: [{ name: 'logo.png', mime: 'image/png', data: PNG }, { name: 'hinh.svg', mime: 'image/svg+xml', data: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>') }] })
    const r = await api.request(`/a/${key}/asset/logo.png`)
    expect(r.status).toBe(200)
    expect(r.headers.get('content-type')).toBe('image/png')
    expect(r.headers.get('cache-control')).toBe('private, max-age=300')
    expect(r.headers.get('content-security-policy')).toBe("sandbox; default-src 'none'")
    expect(r.headers.get('x-content-type-options')).toBe('nosniff')
    expect(Buffer.from(await r.arrayBuffer()).equals(PNG)).toBe(true)
    const svg = await api.request(`/a/${key}/asset/hinh.svg`)
    expect(svg.headers.get('content-type')).toBe('image/svg+xml')
    for (const bad of ['khong-co.png', '..%2F..%2Fetc%2Fpasswd', '%2E%2E%2Flogo.png', 'logo.png.html', 'LOGO.PNG']) {
      const x = await api.request(`/a/${key}/asset/${bad}`)
      expect(x.status, bad).toBe(404)
      expect(x.headers.get('content-type')).toBe('text/html; charset=utf-8')
    }
  })

  it('a-lib: chart.umd.js, mermaid.min.js, aris-app.css có, immutable; phiên bản khác hay tệp lạ 404', async () => {
    const chart = await api.request(`/a-lib/${APP_LIB_VERSION}/chart.umd.js`)
    expect(chart.status).toBe(200)
    expect(chart.headers.get('content-type')).toBe('text/javascript; charset=utf-8')
    expect(chart.headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    expect(chart.headers.get('x-content-type-options')).toBe('nosniff')
    expect(await chart.text()).toContain('Chart')
    const mm = await api.request(`/a-lib/${APP_LIB_VERSION}/mermaid.min.js`)
    expect(mm.status).toBe(200); expect((await mm.arrayBuffer()).byteLength).toBeGreaterThan(100_000)
    const css = await api.request(`/a-lib/${APP_LIB_VERSION}/aris-app.css`)
    expect(css.status).toBe(200); expect(css.headers.get('content-type')).toBe('text/css; charset=utf-8')
    const cssText = await css.text()
    expect(Buffer.byteLength(cssText)).toBeLessThanOrEqual(8 * 1024); expect(cssText).not.toContain('@import')
    expect((await api.request(`/a-lib/0/chart.umd.js`)).status).toBe(404)
    expect((await api.request(`/a-lib/${APP_LIB_VERSION}/package.json`)).status).toBe(404)
    expect((await api.request(`/a-lib/${APP_LIB_VERSION}/chart.umd.js.map`)).status).toBe(404)
  })

  it('NC25b: aris-app.js phục vụ cạnh aris-app.css (cùng phiên bản thư viện, hỏi lại bằng ETag); CSP trang công khai và xem nội bộ không đổi (so chuỗi)', async () => {
    const js = await api.request(`/a-lib/1/aris-app.js`)
    expect(js.status).toBe(200)
    expect(js.headers.get('content-type')).toBe('text/javascript; charset=utf-8')
    // Riêng aris-app.js: đường giữ /a-lib/1/ (CSP không đổi) nhưng hỏi lại máy chủ mỗi lần (ETag), để lần sửa sau tới trình duyệt.
    expect(js.headers.get('cache-control')).toBe('no-cache')
    const etag = js.headers.get('etag')!
    expect(etag).toMatch(/^"[0-9a-f]{16,}"$/)
    const again = await api.request(`/a-lib/1/aris-app.js`, { headers: { 'if-none-match': etag } })
    expect(again.status).toBe(304)
    expect(await again.text()).toBe('')
    // Thư viện khác vẫn immutable.
    expect((await api.request(`/a-lib/1/aris-app.css`)).headers.get('cache-control')).toBe('public, max-age=31536000, immutable')
    const text = await js.text()
    expect(text).toContain('runWorkflow'); expect(Buffer.byteLength(text)).toBeLessThanOrEqual(8 * 1024)
    // Thư viện không tự mở mạng: không fetch, XHR, WebSocket hay import động.
    expect(text).not.toMatch(/fetch\(|XMLHttpRequest|WebSocket|import\(/)
    const { key, pageId } = await seedPage('csp-giu-nguyen', '<script src="/a-lib/1/aris-app.js"></script>')
    const pub = await api.request(`/a/${key}/`)
    expect(pub.headers.get('content-security-policy')).toBe("sandbox allow-scripts allow-modals; default-src 'none'; script-src 'unsafe-inline' http://localhost:3100/a-lib/1/; "
      + `style-src 'unsafe-inline' http://localhost:3100/a-lib/1/; img-src data: http://localhost:3100/a/${key}/asset/ http://localhost:3100/a-lib/1/; `
      + `font-src http://localhost:3100/a-lib/1/ http://localhost:3100/a/${key}/asset/; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-src 'none'; frame-ancestors 'none'`)
    const [v] = await versionsOf(pageId)
    const go = await api.request(`/app-preview/${pageId}/${v!.id}`, { headers: { cookie: ownerCookie } })
    const t = go.headers.get('location')!
    const pre = await api.request(t, { headers: { cookie: ownerCookie } })
    expect(pre.headers.get('content-security-policy')).toBe("sandbox allow-scripts allow-modals; default-src 'none'; script-src 'unsafe-inline' http://localhost:3100/a-lib/1/; "
      + `style-src 'unsafe-inline' http://localhost:3100/a-lib/1/; img-src data: http://localhost:3100${t}asset/ http://localhost:3100/a-lib/1/; `
      + `font-src http://localhost:3100/a-lib/1/ http://localhost:3100${t}asset/; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-src 'none'; frame-ancestors http://localhost:3100`)
  })

  it('NC25b: aris.runWorkflow trên link công khai (không có khung) từ chối sau 1 giây "Đăng nhập Aris để dùng"; trong khung xem nội bộ gửi lên đúng origin Aris và chỉ nhận trả lời của khung', async () => {
    const code = await (await api.request(`/a-lib/1/aris-app.js`)).text()
    type Msg = { data: unknown; source: unknown; origin: string }
    function load(path: string, framed: boolean) {
      const listeners: Array<(e: Msg) => void> = []
      const posted: Array<[unknown, string]> = []
      const timers: Array<[() => void, number]> = []
      const cleared = new Set<number>()
      const parent = { postMessage: (m: unknown, o: string) => { posted.push([m, o]) } }
      const win: Record<string, unknown> = { addEventListener: (_t: string, f: (e: Msg) => void) => { listeners.push(f) } }
      win.parent = framed ? parent : win
      runInNewContext(code, {
        window: win, URL, location: { href: `http://localhost:3100${path}`, pathname: path },
        document: { currentScript: { src: 'http://localhost:3100/a-lib/1/aris-app.js' } }, setTimeout: (f: () => void, ms: number) => timers.push([f, ms]) - 1,
        clearTimeout: (i: number) => { cleared.add(i) },
        Promise, Error, Object, Array, Date, String,
      })
      /** Hẹn giờ còn chạy (chưa xoá, chưa tới): [chỉ số, ms]. */
      const live = () => timers.flatMap(([, ms], i) => (cleared.has(i) || fired.has(i) ? [] : [[i, ms] as const]))
      const fired = new Set<number>()
      const fire = (i: number) => { fired.add(i); timers[i]![0]() }
      return { aris: win.aris as { runWorkflow(k: string, i?: object): Promise<any>; canRunWorkflow: boolean }, posted, timers, live, fire, send: (e: Msg) => listeners.forEach((f) => f(e)), parent }
    }
    const pub = load('/a/KEY/', false)
    expect(pub.aris.canRunWorkflow).toBe(false)
    const p = pub.aris.runWorkflow('gui-bao-gia', { khach: 'An' })
    expect(pub.timers.map(([, ms]) => ms)).toEqual([1000])
    pub.timers[0]![0]()
    await expect(p).rejects.toMatchObject({ message: 'Đăng nhập Aris để dùng', code: 'CAN_DANG_NHAP' })
    expect(pub.posted).toEqual([])
    // Nhúng ở website khác (có cửa sổ cha nhưng không phải xem nội bộ): cũng không gửi gì.
    const emb = load('/a/KEY/', true)
    void emb.aris.runWorkflow('gui-bao-gia').catch(() => {})
    expect(emb.posted).toEqual([])

    const pv = load('/app-preview/p1/v1/t/', true)
    expect(pv.aris.canRunWorkflow).toBe(true)
    let settled: unknown = null
    const q = pv.aris.runWorkflow('gui-bao-gia', { khach: 'An', tien: 5 }).then((r) => { settled = r; return r })
    expect(pv.posted).toHaveLength(1)
    const [msg, target] = pv.posted[0] as [{ id: string }, string]
    expect(target).toBe('http://localhost:3100')
    expect(msg).toEqual({ aris: 'workflow.run', v: 1, id: msg.id, key: 'gui-bao-gia', inputs: { khach: 'An', tien: 5 } })
    // Trả lời giả từ cửa sổ khác hay origin khác: bỏ qua.
    pv.send({ data: { aris: 'workflow.result', v: 1, id: msg.id, ok: true, runId: 'gia', status: 'succeeded' }, source: {}, origin: 'http://localhost:3100' })
    pv.send({ data: { aris: 'workflow.result', v: 1, id: msg.id, ok: true, runId: 'gia', status: 'succeeded' }, source: pv.parent, origin: 'null' })
    await Promise.resolve()
    expect(settled).toBeNull()
    pv.send({ data: { aris: 'workflow.result', v: 1, id: msg.id, ok: true, runId: 'r1', status: 'running' }, source: pv.parent, origin: 'http://localhost:3100' })
    expect(await q).toEqual({ runId: 'r1', status: 'running' })
    const no = pv.aris.runWorkflow('gui-bao-gia')
    const [m2] = pv.posted[1] as unknown as [{ id: string }]
    pv.send({ data: { aris: 'workflow.result', v: 1, id: m2.id, ok: false, code: 'TU_CHOI' }, source: pv.parent, origin: 'http://localhost:3100' })
    await expect(no).rejects.toMatchObject({ code: 'TU_CHOI' })
    // Giá trị không phải chữ, số, đúng sai: từ chối ngay, không gửi.
    await expect(pv.aris.runWorkflow('gui-bao-gia', { x: { y: 1 } })).rejects.toMatchObject({ code: 'DAU_VAO_SAI' })
    expect(pv.posted).toHaveLength(2)
    // Đã có trả lời thì không còn hẹn giờ nào chạy.
    expect(pv.live()).toEqual([])
  })

  it('NC25b: aris.runWorkflow luôn kết thúc: khung không báo nhận trong 3 giây → HET_GIO; đang hỏi người thì không hạn; người bấm Chạy thì hạn APP_CALL.runReplyMs (dài hơn lâu nhất máy chủ có thể mất)', async () => {
    const code = await (await api.request(`/a-lib/1/aris-app.js`)).text()
    type Msg = { data: unknown; source: unknown; origin: string }
    const listeners: Array<(e: Msg) => void> = []
    const posted: Array<{ id: string }> = []
    const timers: Array<[() => void, number]> = []
    const done = new Set<number>()
    const parent = { postMessage: (m: { id: string }) => { posted.push(m) } }
    const win: Record<string, unknown> = { addEventListener: (_t: string, f: (e: Msg) => void) => { listeners.push(f) }, parent }
    runInNewContext(code, {
      window: win, URL, location: { href: 'http://localhost:3100/app-preview/p1/v1/t/', pathname: '/app-preview/p1/v1/t/' },
      document: { currentScript: { src: 'http://localhost:3100/a-lib/1/aris-app.js' } },
      setTimeout: (f: () => void, ms: number) => timers.push([f, ms]) - 1, clearTimeout: (i: number) => { done.add(i) },
      Promise, Error, Object, Array, Date, String,
    })
    const aris = win.aris as { runWorkflow(k: string, i?: object): Promise<any> }
    const live = () => timers.flatMap(([, ms], i) => (done.has(i) ? [] : [[i, ms] as const]))
    const fire = (i: number) => { done.add(i); timers[i]![0]() }
    const send = (data: unknown, source: unknown = parent) => listeners.forEach((f) => f({ data, source, origin: 'http://localhost:3100' }))

    // 1. Không có khung (ảnh nhỏ, khung chưa nghe): hết 3 giây → HET_GIO.
    const p1 = aris.runWorkflow('gui-bao-gia')
    expect(live().map(([, ms]) => ms)).toEqual([APP_CALL.ackMs])
    fire(live()[0]![0])
    await expect(p1).rejects.toMatchObject({ code: 'HET_GIO' })

    // 2. Khung báo đang hỏi người: bỏ hạn (người cân nhắc bao lâu cũng được); báo nhận từ cửa sổ khác thì bỏ qua.
    const p2 = aris.runWorkflow('gui-bao-gia')
    const id2 = posted[1]!.id
    send({ aris: 'workflow.ack', v: 1, id: id2, phase: 'ask' }, {})
    expect(live().map(([, ms]) => ms)).toEqual([3000])
    send({ aris: 'workflow.ack', v: 1, id: id2, phase: 'ask' })
    expect(live()).toEqual([])
    // Người bấm Chạy: hạn 45 giây; quá hạn → HET_GIO, trả lời đến muộn bị bỏ qua.
    send({ aris: 'workflow.ack', v: 1, id: id2, phase: 'run' })
    expect(live().map(([, ms]) => ms)).toEqual([APP_CALL.runReplyMs])
    // Hạn sau khi bấm Chạy dài hơn lâu nhất máy chủ có thể mất: gọi runtime (tối đa WORKFLOW_CALL_TIMEOUT_MS) rồi đợi kết quả (outputWaitMs).
    expect(APP_CALL.runReplyMs).toBeGreaterThan(WORKFLOW_CALL_TIMEOUT_MS + APP_CALL.outputWaitMs)
    fire(live()[0]![0])
    await expect(p2).rejects.toMatchObject({ code: 'HET_GIO', message: 'Không nhận được trả lời, thử lại sau' })
    send({ aris: 'workflow.result', v: 1, id: id2, ok: true, runId: 'r', status: 'succeeded' })

    // 3. Trả lời trong hạn: xong, không còn hẹn giờ.
    const p3 = aris.runWorkflow('gui-bao-gia')
    const id3 = posted[2]!.id
    send({ aris: 'workflow.ack', v: 1, id: id3, phase: 'ask' })
    send({ aris: 'workflow.ack', v: 1, id: id3, phase: 'run' })
    send({ aris: 'workflow.result', v: 1, id: id3, ok: true, runId: 'r3', status: 'succeeded' })
    expect(await p3).toEqual({ runId: 'r3', status: 'succeeded' })
    expect(live()).toEqual([])
  })

  it('app-preview: chưa đăng nhập 401; người ngoài space 404; thành viên 200, không cộng lượt xem', async () => {
    const { pageId } = await seedPage('xem-truoc', '<h1>Nháp</h1><img src="asset/anh.png">', { key: null, assets: [{ name: 'anh.png', mime: 'image/png', data: PNG }] })
    const [v] = await versionsOf(pageId)
    const base = `/app-preview/${pageId}/${v!.id}`
    expect((await api.request(base)).status).toBe(401)
    const outsider = await api.request(base, { headers: { cookie: outsiderCookie } })
    expect(outsider.status).toBe(404)
    expect((await api.request(`/app-preview/${pageId}/khong-co`, { headers: { cookie: ownerCookie } })).status).toBe(404)
    const go = await api.request(base, { headers: { cookie: ownerCookie } })
    expect(go.status).toBe(303)
    const ticketPath = go.headers.get('location')!
    expect(ticketPath).toMatch(new RegExp(`^${base}/[^/]+/$`))
    expect((await api.request(ticketPath)).status).toBe(401)
    expect((await api.request(ticketPath, { headers: { cookie: outsiderCookie } })).status).toBe(404)
    const r = await api.request(ticketPath, { headers: { cookie: ownerCookie } })
    expect(r.status).toBe(200)
    expect(r.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(await r.text()).toContain('<h1>Nháp</h1>')
    const csp = r.headers.get('content-security-policy')!
    expect(csp).toContain('sandbox allow-scripts allow-modals'); expect(csp).not.toContain('allow-same-origin')
    expect(csp).toContain('frame-ancestors http://localhost:3100')
    expect(csp).toContain(`img-src data: http://localhost:3100${ticketPath}asset/ `)
    expect(r.headers.get('cache-control')).toBe('no-store')
    expect((await pageRow(pageId)).viewCount).toBe(0)
    // Ảnh của trang sandbox không mang cookie phiên (SameSite=Lax): vé trong đường dẫn đủ; vé sửa bậy 404.
    const img = await api.request(`${ticketPath}asset/anh.png`)
    expect(img.status).toBe(200); expect(img.headers.get('content-type')).toBe('image/png')
    expect((await api.request(`${base}/1.abc/asset/anh.png`)).status).toBe(404)
  })

  it('ARIS_APP_ORIGIN: Host khác thì /a/* 404 (và /a-lib/* ở host lạ); Host đúng thì phục vụ, CSP trỏ origin riêng', async () => {
    const { key } = await seedPage('origin-rieng', '<p>riêng</p>')
    const routes = appServeRoutes({ ...api.deps, env: { ...api.deps.env, appOrigin: 'http://apps.localhost:3200' } })
    const wrong = await routes.request(`http://localhost:3100/a/${key}/`)
    expect(wrong.status).toBe(404)
    // Host lạ (không phải origin trang App, không phải origin chính): /a-lib 404.
    expect((await routes.request(`http://khac.localhost:3300/a-lib/${APP_LIB_VERSION}/chart.umd.js`)).status).toBe(404)
    const right = await routes.request(`http://apps.localhost:3200/a/${key}/`)
    expect(right.status).toBe(200)
    expect(right.headers.get('content-security-policy')).toContain(`img-src data: http://apps.localhost:3200/a/${key}/asset/ http://apps.localhost:3200/a-lib/${APP_LIB_VERSION}/`)
    expect((await routes.request(`http://apps.localhost:3200/a-lib/${APP_LIB_VERSION}/aris-app.css`)).status).toBe(200)
    // ARIS_APP_ORIGIN có ký tự lạ: từ chối khi dựng route.
    expect(() => appServeRoutes({ ...api.deps, env: { ...api.deps.env, appOrigin: 'http://a.vn;x' } })).toThrow()
  })

  it('ARIS_APP_ORIGIN: xem nội bộ trên origin chính lấy thư viện từ origin chính (/a-lib phục vụ cả ở đó); /a/* vẫn chỉ ở origin trang App', async () => {
    const { pageId, key } = await seedPage('xem-truoc-rieng', '<script src="/a-lib/1/chart.umd.js"></script><h1>Nháp riêng</h1>')
    const [v] = await versionsOf(pageId)
    const routes = appServeRoutes({ ...api.deps, env: { ...api.deps.env, appOrigin: 'http://apps.localhost:3200' } })
    const go = await routes.request(`http://localhost:3100/app-preview/${pageId}/${v!.id}`, { headers: { cookie: ownerCookie } })
    expect(go.status).toBe(303)
    const r = await routes.request(`http://localhost:3100${go.headers.get('location')!}`, { headers: { cookie: ownerCookie } })
    expect(r.status).toBe(200)
    const csp = r.headers.get('content-security-policy')!
    expect(csp).toContain(`script-src 'unsafe-inline' http://localhost:3100/a-lib/${APP_LIB_VERSION}/`)
    expect(csp).not.toContain('apps.localhost')
    const lib = await routes.request(`http://localhost:3100/a-lib/${APP_LIB_VERSION}/chart.umd.js`)
    expect(lib.status).toBe(200)
    expect((await routes.request(`http://localhost:3100/a/${key}/`)).status).toBe(404)
    expect((await routes.request(`http://localhost:3100/a/${key}`)).status).toBe(404)
  })
})
