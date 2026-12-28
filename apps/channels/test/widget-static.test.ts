import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startHarness } from './harness.ts'
import { connectWidget, updateWidget } from '../src/internal.ts'
import { publicApp } from '../src/server.ts'
import { loadWidgetChannel } from '@aris/db'

let h: Awaited<ReturnType<typeof startHarness>>, key: string, app: ReturnType<typeof publicApp>
beforeAll(async () => {
  h = await startHarness()
  key = (await connectWidget(h.d, { orgId: 'o1', spaceId: 's1', ownerId: 'lan', botId: 'b1', name: 'Website', origins: ['https://an-phat.vn'] })).publicKey
  app = publicApp(h.d)
})
afterAll(async () => { await h.close() })

describe('khung chat tĩnh', () => {
  it('frame có frame-ancestors đúng danh sách, CSP không cho script nội tuyến', async () => {
    const r = await app.request(`/w/${key}/frame`)
    expect(r.status).toBe(200)
    expect(r.headers.get('content-type')).toContain('text/html')
    const csp = r.headers.get('content-security-policy')!
    expect(csp).toContain('frame-ancestors https://an-phat.vn')
    // Chung tên miền với web: khung chỉ được nạp và gọi trong `/w/` của dịch vụ kênh, không tới `/rpc` hay `/api`.
    const w = `${h.d.env.publicUrl}/w/`
    // `default-src 'none'` chặn cả iframe cùng origin (nếu không, mã lạ mở /sign-in trong iframe rồi gọi /rpc qua đó).
    expect(csp).toContain(`default-src 'none'; img-src 'self' data:; connect-src ${w}; style-src ${w}; script-src ${w};`)
    expect(csp).toContain("base-uri 'none'; form-action 'none'")
    expect(csp).not.toContain('unsafe-inline')
    expect(r.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin')
    const html = await r.text()
    expect(html).toContain('<meta name="referrer" content="strict-origin-when-cross-origin">')
    expect(html).toContain('id="aris-frame"')
    // Đường tương đối: khung chạy được cả ở `/w/…` lẫn dưới tiền tố `/channels/w/…`.
    expect(html).toContain('href="../frame.css"'); expect(html).toContain('src="../frame.js"')
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)[^>]*>/i) // không có script nội tuyến
  })
  it('preview=1: frame-ancestors là web Aris (không phải danh sách website), Referer lạ không bị chặn; frame.js có chế độ xem trước', async () => {
    const r = await app.request(`/w/${key}/frame?preview=1`, { headers: { referer: 'http://localhost:5190/app/kenh' } })
    const csp = r.headers.get('content-security-policy')!
    expect(csp).toContain('frame-ancestors http://localhost:5190;')
    expect(csp).not.toContain('an-phat.vn')
    expect(await r.text()).toContain('id="aris-frame"')
    const k2 = (await connectWidget(h.d, { orgId: 'o1', spaceId: 's1', ownerId: 'lan', botId: 'b1', name: 'Xem trước', origins: [] })).publicKey
    expect((await app.request(`/w/${k2}/frame?preview=1`)).headers.get('content-security-policy')).toContain('frame-ancestors http://localhost:5190;')
    expect((await app.request(`/w/${k2}/frame`)).headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
    const js = await (await app.request('/w/frame.js')).text()
    expect(js).toContain('preview=1'); expect(js).toContain('aris:preview')
  })
  it('danh sách origin trống: frame-ancestors none', async () => {
    const k2 = (await connectWidget(h.d, { orgId: 'o1', spaceId: 's1', ownerId: 'lan', botId: 'b1', name: 'Trống', origins: [] })).publicKey
    const r = await app.request(`/w/${k2}/frame`)
    expect(r.headers.get('content-security-policy')).toContain("frame-ancestors 'none'")
  })
  it('Referer ngoài danh sách: trang chưa được phép; trong danh sách thì vào được', async () => {
    const bad = await app.request(`/w/${key}/frame`, { headers: { referer: 'https://evil.vn/x' } })
    const blocked = await bad.text()
    expect(blocked).toContain('chưa được phép nhúng'); expect(blocked).toContain('href="../frame.css"')
    expect(bad.headers.get('content-security-policy')).toContain('frame-ancestors https://an-phat.vn')
    const ok = await app.request(`/w/${key}/frame`, { headers: { referer: 'https://an-phat.vn/may-loc' } })
    expect(await ok.text()).toContain('id="aris-frame"')
  })
  it('frame.js lấy gốc API từ phần trước `/w/` của địa chỉ khung, giữ được tiền tố', async () => {
    const js = await (await app.request('/w/frame.js')).text()
    const line = js.split('\n').find((l) => l.trim().startsWith('var BASE ='))!
    const base = (pathname: string) => new Function('location', `${line}\nreturn BASE`)({ origin: 'https://aris.test', pathname })
    expect(base('/channels/w/k1/frame')).toBe('https://aris.test/channels')
    expect(base('/w/k1/frame')).toBe('https://aris.test')
  })
  it('khoá sai hoặc kênh ngắt: frame 404', async () => {
    expect((await app.request('/w/sai/frame')).status).toBe(404)
  })
  it('loader.js của khoá sai vẫn 200 và chỉ cảnh báo', async () => {
    const r = await app.request('/w/sai/loader.js')
    expect(r.status).toBe(200)
    expect(r.headers.get('content-type')).toContain('application/javascript')
    const t = await r.text()
    expect(t).toContain("console.warn('Aris: mã nhúng không còn dùng được.')")
    expect(t).not.toContain('createElement')
  })
  it('loader.js của khoá đúng là loader, nhỏ hơn 3 KB', async () => {
    const r = await app.request(`/w/${key}/loader.js`)
    expect(r.status).toBe(200)
    const t = await r.text()
    expect(t).toContain('/config')
    expect(Buffer.byteLength(t)).toBeLessThan(3 * 1024)
  })
  it('frame.js và frame.css tĩnh, cache 5 phút', async () => {
    for (const [p, type] of [['frame.js', 'application/javascript'], ['frame.css', 'text/css']] as const) {
      const r = await app.request(`/w/${p}`)
      expect(r.status).toBe(200)
      expect(r.headers.get('content-type')).toContain(type)
      expect(r.headers.get('cache-control')).toBe('max-age=300')
      expect((await r.text()).length).toBeGreaterThan(100)
    }
  })
  it('frame.js không dùng innerHTML; ô nhập là textarea nhiều dòng', async () => {
    const t = await (await app.request('/w/frame.js')).text()
    expect(t).toContain("el('textarea'")
    expect(await (await app.request('/w/frame.css')).text()).toContain('.field textarea')
    expect(t).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML|document\.write|eval\(/)
  })
  it('CORS của config: mở đúng cho origin trong danh sách, không mở cho origin lạ', async () => {
    const ok = await app.request(`/w/${key}/config`, { headers: { origin: 'https://an-phat.vn' } })
    expect(ok.headers.get('access-control-allow-origin')).toBe('https://an-phat.vn')
    const no = await app.request(`/w/${key}/config`, { headers: { origin: 'https://evil.vn' } })
    expect(no.headers.get('access-control-allow-origin')).toBe(h.d.env.publicUrl)
    const wild = await connectWidget(h.d, { orgId: 'o1', spaceId: 's1', ownerId: 'lan', botId: 'b1', name: 'Sao', origins: ['https://*.an-phat.vn'] })
    const w = await app.request(`/w/${wild.publicKey}/config`, { headers: { origin: 'https://shop.an-phat.vn' } })
    expect(w.headers.get('access-control-allow-origin')).toBe('https://shop.an-phat.vn')
    const ch = (await loadWidgetChannel(h.d.sys, key))!
    expect(ch.allowedOrigins).toEqual(['https://an-phat.vn'])
    void updateWidget
  })
})
