import { expect, test } from 'vitest'
import { normalizeUrl, parseRobots, websiteLister } from '../src/kb/sync/website.ts'

type Page = { status?: number; html?: string; text?: string }
const site = (pages: Record<string, Page>) => {
  const seen: string[] = []
  return { seen, fetch: async (url: string) => { seen.push(url); const p = pages[url]; return p ? { status: p.status ?? 200, url, html: p.html, text: p.text } : { status: 404, url } } }
}
const noSleep = async () => {}

test('chuẩn hoá URL', () => {
  expect(normalizeUrl('https://AnPhat.vn/ho-tro/?utm_source=x&a=1#top')).toBe('https://anphat.vn/ho-tro?a=1')
  expect(normalizeUrl('https://anphat.vn/')).toBe('https://anphat.vn/')
  expect(normalizeUrl('ftp://x')).toBeNull()
  expect(normalizeUrl('https://u:p@anphat.vn/a')).toBeNull()
  expect(normalizeUrl('không phải url')).toBeNull()
  expect(normalizeUrl('https://a.vn/x?fbclid=1&gclid=2')).toBe('https://a.vn/x')
})

test('robots.txt', () => {
  const ok = parseRobots('User-agent: *\nDisallow: /ho-tro/noi-bo\n\nUser-agent: Googlebot\nDisallow: /')
  expect(ok('/ho-tro/a')).toBe(true)
  expect(ok('/ho-tro/noi-bo/x')).toBe(false)
  const bot = parseRobots('User-agent: ArisBot\nDisallow: /kin # ghi chú\nDisallow:')
  expect(bot('/kin/a')).toBe(false)
  expect(bot('/mo')).toBe(true)
})

test('dò link theo tiền tố, không ra ngoài, tôn trọng robots', async () => {
  const s = site({
    'https://anphat.vn/robots.txt': { text: 'User-agent: *\nDisallow: /ho-tro/an' },
    'https://anphat.vn/ho-tro': { html: '<title>Hỗ trợ</title><main><a href="/ho-tro/lap-dat">x</a><a href="/san-pham">y</a><a href="https://khac.vn/ho-tro">z</a><a href="/ho-tro/an">w</a></main>' },
    'https://anphat.vn/ho-tro/lap-dat': { html: '<title>Lắp đặt</title><main><h1>Lắp đặt</h1><p>Bước 1</p></main>' },
  })
  const l = websiteLister({ startUrl: 'https://anphat.vn/ho-tro', mode: 'prefix', prefix: 'https://anphat.vn/ho-tro', maxPages: 100 }, { fetch: s.fetch, sleep: noSleep })
  const r = await l.list()
  expect(r.complete).toBe(true)
  expect(r.items.map((i) => i.externalId).sort()).toEqual(['https://anphat.vn/ho-tro', 'https://anphat.vn/ho-tro/lap-dat'])
  expect(s.seen).not.toContain('https://anphat.vn/san-pham')
  expect(s.seen).not.toContain('https://anphat.vn/ho-tro/an')
  const item = r.items.find((i) => i.title === 'Lắp đặt')!
  expect(item.mime).toBe('text/markdown')
  expect((await l.download(item)).data.toString()).toContain('Bước 1')
})

test('Markdown giống nhau thì cùng phiên bản dù <head> đổi', async () => {
  const mk = (stamp: string) => site({ 'https://a.vn/robots.txt': { status: 404 }, 'https://a.vn/d': { html: `<head><title>D</title><meta name="t" content="${stamp}"></head><main><p>Nội dung</p></main>` } })
  const v = async (stamp: string) => (await websiteLister({ startUrl: 'https://a.vn/d', mode: 'prefix', prefix: 'https://a.vn/d', maxPages: 5 }, { fetch: mk(stamp).fetch, sleep: noSleep }).list()).items[0]!.version
  expect(await v('1')).toBe(await v('2'))
})

test('sitemap index, lọc tiền tố, trần số trang', async () => {
  const s = site({
    'https://anphat.vn/robots.txt': { status: 404 },
    'https://anphat.vn/sitemap.xml': { text: '<sitemapindex><sitemap><loc>https://anphat.vn/sm1.xml</loc></sitemap></sitemapindex>' },
    'https://anphat.vn/sm1.xml': { text: '<urlset><url><loc>https://anphat.vn/ho-tro/a</loc></url><url><loc>https://anphat.vn/ho-tro/b</loc></url><url><loc>https://anphat.vn/ho-tro/c</loc></url><url><loc>https://anphat.vn/khac/d</loc></url></urlset>' },
    'https://anphat.vn/ho-tro/a': { html: '<main><p>A</p></main>' },
    'https://anphat.vn/ho-tro/b': { html: '<main><p>B</p></main>' },
    'https://anphat.vn/ho-tro/c': { html: '<main><p>C</p></main>' },
  })
  const r = await websiteLister({ startUrl: 'https://anphat.vn/ho-tro', mode: 'sitemap', prefix: 'https://anphat.vn/ho-tro', maxPages: 2 }, { fetch: s.fetch, sleep: noSleep }).list()
  expect(r.items.length).toBe(2)
  expect(r.complete).toBe(false)
  expect(r.note).toBe('Có hơn 2 trang, chỉ lấy 2')
  expect(s.seen).not.toContain('https://anphat.vn/khac/d')
  expect(s.seen).not.toContain('https://anphat.vn/ho-tro/c')
})

test('trang 5xx làm danh sách không đủ; 404 vào gone', async () => {
  const s = site({
    'https://anphat.vn/robots.txt': { status: 404 },
    'https://anphat.vn/ho-tro': { html: '<main><a href="/ho-tro/a">a</a><a href="/ho-tro/b">b</a></main>' },
    'https://anphat.vn/ho-tro/a': { status: 500 },
    'https://anphat.vn/ho-tro/b': { status: 404 },
  })
  const r = await websiteLister({ startUrl: 'https://anphat.vn/ho-tro', mode: 'prefix', prefix: 'https://anphat.vn/ho-tro', maxPages: 100 }, { fetch: s.fetch, sleep: noSleep }).list()
  expect(r.complete).toBe(false)
  expect(r.failed.map((f) => f.title)).toContain('https://anphat.vn/ho-tro/a')
  expect(r.gone).toEqual(['https://anphat.vn/ho-tro/b'])
  expect(r.items.length).toBe(1)
})

test('chuyển hướng cùng host ra ngoài tiền tố: bỏ qua, không dò link', async () => {
  const seen: string[] = []
  const fetch = async (url: string) => {
    seen.push(url)
    if (url.endsWith('/robots.txt')) return { status: 404, url }
    if (url === 'https://anphat.vn/ho-tro') return { status: 200, url, html: '<main><a href="/ho-tro/x">x</a></main>' }
    return { status: 200, url: 'https://anphat.vn/dang-nhap', html: '<title>Đăng nhập</title><main><a href="/ho-tro/zzz">z</a></main>' }
  }
  const r = await websiteLister({ startUrl: 'https://anphat.vn/ho-tro', mode: 'prefix', prefix: 'https://anphat.vn/ho-tro', maxPages: 10 }, { fetch, sleep: noSleep }).list()
  expect(r.items.map((i) => i.externalId)).toEqual(['https://anphat.vn/ho-tro'])
  expect(r.skipped).toBe(1)
  expect(seen).not.toContain('https://anphat.vn/ho-tro/zzz')
  const start = websiteLister({ startUrl: 'https://anphat.vn/ho-tro', mode: 'prefix', prefix: 'https://anphat.vn/ho-tro', maxPages: 10 }, { fetch: async (url) => url.endsWith('robots.txt') ? { status: 404, url } : { status: 200, url: 'https://anphat.vn/dang-nhap', html: 'x' }, sleep: noSleep })
  await expect(start.list()).rejects.toMatchObject({ kind: 'temporary' })
})

test('sitemap index lồng quá sâu: complete=false; 404 trong sitemap là skipped', async () => {
  const s = site({
    'https://a.vn/robots.txt': { status: 404 },
    'https://a.vn/sitemap.xml': { text: '<sitemapindex><sitemap><loc>https://a.vn/i1.xml</loc></sitemap></sitemapindex>' },
    'https://a.vn/i1.xml': { text: '<sitemapindex><sitemap><loc>https://a.vn/i2.xml</loc></sitemap></sitemapindex>' },
    'https://a.vn/i2.xml': { text: '<sitemapindex><sitemap><loc>https://a.vn/i3.xml</loc></sitemap></sitemapindex>' },
  })
  const r = await websiteLister({ startUrl: 'https://a.vn/d', mode: 'sitemap', prefix: 'https://a.vn/d', maxPages: 5 }, { fetch: s.fetch, sleep: noSleep }).list()
  expect(r.complete).toBe(false)
  const s2 = site({
    'https://a.vn/robots.txt': { status: 404 },
    'https://a.vn/sitemap.xml': { text: '<urlset><url><loc>https://a.vn/d/a</loc></url></urlset>' },
  })
  const r2 = await websiteLister({ startUrl: 'https://a.vn/d', mode: 'sitemap', prefix: 'https://a.vn/d', maxPages: 5 }, { fetch: s2.fetch, sleep: noSleep }).list()
  expect(r2.gone).toBeUndefined()
  expect(r2.skipped).toBe(1)
})

test('maxPages bị chặn ở trần và có mặc định', async () => {
  const links = Array.from({ length: 600 }, (_, i) => `<a href="/d/${i}">x</a>`).join('')
  const fetch = async (url: string) => url.endsWith('robots.txt') ? { status: 404, url } : { status: 200, url, html: url === 'https://a.vn/d' ? `<main>${links}</main>` : '<main>p</main>' }
  const big = await websiteLister({ startUrl: 'https://a.vn/d', mode: 'prefix', prefix: 'https://a.vn/d', maxPages: 9999 }, { fetch, sleep: noSleep }).list()
  expect(big.items.length).toBe(500)
  const dflt = await websiteLister({ startUrl: 'https://a.vn/d', mode: 'prefix', prefix: 'https://a.vn/d' } as never, { fetch, sleep: noSleep }).list()
  expect(dflt.items.length).toBe(100)
})

test('chuyển hướng khác nguồn gốc và mạng lỗi đều là failed (giữ bản cũ)', async () => {
  const fetch = async (url: string) => {
    if (url.endsWith('/robots.txt')) return { status: 404, url }
    if (url === 'https://a.vn/d') return { status: 200, url, html: '<main><a href="/d/x">x</a><a href="/d/y">y</a></main>' }
    if (url === 'https://a.vn/d/x') throw Object.assign(new Error('[WEB_REDIRECT_BLOCKED] khác origin'), { code: 'WEB_REDIRECT_BLOCKED' })
    throw Object.assign(new Error('[WEB_FETCH_TIMEOUT] quá giờ'), { code: 'WEB_FETCH_TIMEOUT' })
  }
  const r = await websiteLister({ startUrl: 'https://a.vn/d', mode: 'prefix', prefix: 'https://a.vn/d', maxPages: 10 }, { fetch, sleep: noSleep }).list()
  expect(r.skipped).toBe(0)
  expect(r.failed.map((f) => f.title).sort()).toEqual(['https://a.vn/d/x', 'https://a.vn/d/y'])
  expect(r.complete).toBe(false)
})

test('trang bắt đầu lỗi ném SyncError', async () => {
  const mk = (status: number) => websiteLister({ startUrl: 'https://a.vn/d', mode: 'prefix', prefix: 'https://a.vn/d', maxPages: 5 }, { fetch: site({ 'https://a.vn/robots.txt': { status: 404 }, 'https://a.vn/d': { status } }).fetch, sleep: noSleep })
  await expect(mk(404).list()).rejects.toMatchObject({ kind: 'gone', message: 'Không tìm thấy trang bắt đầu' })
  await expect(mk(503).list()).rejects.toMatchObject({ kind: 'temporary', message: 'Không mở được trang bắt đầu (503)' })
})

test('nghỉ giữa hai lần tải trang', async () => {
  const gaps: number[] = []
  const s = site({ 'https://a.vn/robots.txt': { status: 404 }, 'https://a.vn/d': { html: '<main><a href="/d/x">x</a></main>' }, 'https://a.vn/d/x': { html: '<main>x</main>' } })
  await websiteLister({ startUrl: 'https://a.vn/d', mode: 'prefix', prefix: 'https://a.vn/d', maxPages: 5 }, { fetch: s.fetch, sleep: async (ms) => { gaps.push(ms) } }).list()
  expect(gaps).toEqual([500])
})

const pref = (extra: object = {}) => ({ startUrl: 'https://a.vn/d', mode: 'prefix' as const, prefix: 'https://a.vn/d', maxPages: 20, ...extra })

test('trang lỗi khác (401/403/451/429/5xx, chuyển hướng bị chặn) vào failed kèm externalId, không đủ; 404 không đổi', async () => {
  for (const status of [401, 403, 451, 429, 500, 503, 0]) {
    const s = site({
      'https://a.vn/robots.txt': { status: 404 },
      'https://a.vn/d': { html: '<main><a href="/d/x">x</a><a href="/d/gone">g</a></main>' },
      'https://a.vn/d/x': { status },
      'https://a.vn/d/gone': { status: 410 },
    })
    const r = await websiteLister(pref(), { fetch: s.fetch, sleep: noSleep }).list()
    expect(r.failed.map((f) => f.externalId), `status ${status}`).toEqual(['https://a.vn/d/x'])
    expect(r.complete, `status ${status}`).toBe(false)
    expect(r.gone).toEqual(['https://a.vn/d/gone'])
  }
  const sm = site({
    'https://a.vn/robots.txt': { status: 404 },
    'https://a.vn/sitemap.xml': { text: '<urlset><url><loc>https://a.vn/d/x</loc></url><url><loc>https://a.vn/d/y</loc></url></urlset>' },
    'https://a.vn/d/x': { status: 403 }, 'https://a.vn/d/y': { status: 404 },
  })
  const r = await websiteLister(pref({ mode: 'sitemap' }), { fetch: sm.fetch, sleep: noSleep }).list()
  expect(r.failed.map((f) => f.externalId)).toEqual(['https://a.vn/d/x'])
  expect(r.skipped).toBe(1)
  expect(r.gone).toBeUndefined()
})

test('quá nhiều chuyển hướng / lỗi ném ra có externalId', async () => {
  const fetch = async (url: string) => {
    if (url.endsWith('/robots.txt')) return { status: 404, url }
    if (url === 'https://a.vn/d') return { status: 200, url, html: '<main><a href="/d/x">x</a></main>' }
    throw Object.assign(new Error('[WEB_REDIRECT_BLOCKED] quá 5 lần chuyển hướng'), { code: 'WEB_REDIRECT_BLOCKED' })
  }
  const r = await websiteLister(pref(), { fetch, sleep: noSleep }).list()
  expect(r.failed).toEqual([{ title: 'https://a.vn/d/x', reason: expect.any(String), externalId: 'https://a.vn/d/x' }])
  expect(r.complete).toBe(false)
})

test('link nội bộ không phải HTML hoặc quá lớn là bỏ qua, không làm danh sách thiếu; đuôi tệp rõ ràng không tải', async () => {
  const seen: string[] = []
  const fetch = async (url: string) => {
    seen.push(url)
    if (url.endsWith('/robots.txt')) return { status: 404, url }
    if (url === 'https://a.vn/d') return { status: 200, url, html: '<main><a href="/d/a.pdf">p</a><a href="/d/IMG.JPG">j</a><a href="/d/bin">b</a><a href="/d/big">g</a><a href="/d/ok">o</a></main>' }
    if (url === 'https://a.vn/d/bin') throw Object.assign(new Error('[WEB_UNSUPPORTED_CONTENT_TYPE] x'), { code: 'WEB_UNSUPPORTED_CONTENT_TYPE' })
    if (url === 'https://a.vn/d/big') throw Object.assign(new Error('[WEB_FETCH_TOO_LARGE] x'), { code: 'WEB_FETCH_TOO_LARGE' })
    return { status: 200, url, html: '<main>ok</main>' }
  }
  const r = await websiteLister(pref(), { fetch, sleep: noSleep }).list()
  expect(r.complete).toBe(true)
  expect(r.failed).toEqual([])
  expect(r.skipped).toBe(4)
  expect(r.items.map((i) => i.externalId).sort()).toEqual(['https://a.vn/d', 'https://a.vn/d/ok'])
  expect(seen).not.toContain('https://a.vn/d/a.pdf')
  expect(seen).not.toContain('https://a.vn/d/IMG.JPG')
})

test('hết hạn giờ: dừng dò, complete=false kèm ghi chú, giữ phần đã có', async () => {
  let t = 0
  const s = site({
    'https://a.vn/robots.txt': { status: 404 },
    'https://a.vn/d': { html: '<main><a href="/d/a">a</a><a href="/d/b">b</a><a href="/d/c">c</a></main>' },
    'https://a.vn/d/a': { html: '<main>a</main>' }, 'https://a.vn/d/b': { html: '<main>b</main>' }, 'https://a.vn/d/c': { html: '<main>c</main>' },
  })
  const l = websiteLister(pref(), { fetch: s.fetch, sleep: async () => { t += 1000 }, now: () => t, deadline: new Date(2500) })
  const r = await l.list()
  expect(r.complete).toBe(false)
  expect(r.note).toBe('Hết giờ, lần sau làm tiếp.')
  expect(r.items.length).toBeGreaterThan(0)
  expect(r.items.length).toBeLessThan(4)
  const sm = site({
    'https://a.vn/robots.txt': { status: 404 },
    'https://a.vn/sitemap.xml': { text: '<urlset><url><loc>https://a.vn/d/a</loc></url><url><loc>https://a.vn/d/b</loc></url><url><loc>https://a.vn/d/c</loc></url></urlset>' },
    'https://a.vn/d/a': { html: '<main>a</main>' }, 'https://a.vn/d/b': { html: '<main>b</main>' }, 'https://a.vn/d/c': { html: '<main>c</main>' },
  })
  t = 0
  const r2 = await websiteLister(pref({ mode: 'sitemap' }), { fetch: sm.fetch, sleep: async () => { t += 1000 }, now: () => t, deadline: new Date(1500) }).list()
  expect(r2.complete).toBe(false)
  expect(r2.note).toBe('Hết giờ, lần sau làm tiếp.')
  expect(r2.items.length).toBeLessThan(3)
})
