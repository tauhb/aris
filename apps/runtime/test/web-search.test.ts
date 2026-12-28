import { randomBytes } from 'node:crypto'
import { createServer } from 'node:https'
import type { AddressInfo } from 'node:net'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'
import { createDb, runMigrations, schema, seal, type Db } from '@aris/db'
import { createTestDatabase, selfSigned, startFakeSearch, type FakeSearch, type TestDatabase } from '@aris/testkit'
import { runSearchChain, SEARCH_CHAIN_BUDGET_MS, SEARCH_NET, SearchUnavailable, type SearchNet } from '../src/web-search/chain.ts'
import { search as ddg } from '../src/web-search/duckduckgo.ts'
import { search as brave } from '../src/web-search/brave.ts'
import type { IncomingMessage, ServerResponse } from 'node:http'

const master = randomBytes(32)
const BRAVE = 'brave-key-SECRET-1', TAVILY = 'tavily-key-SECRET-2', DEEP = 'deepseek-key-SECRET-3'
let t: TestDatabase, db: Db, fake: FakeSearch, net: SearchNet
const ends: Array<() => Promise<void>> = []
const sig = () => new AbortController().signal
const run = (o: Partial<{ maxResults: number }> = {}) => runSearchChain({ db, master, net, orgId: 'o1', query: 'aris', maxResults: o.maxResults ?? 8, deepseekHosts: [`api.test.vn:${fake.port}`] }, sig())
const errors = async () => (await db.select({ e: schema.organization.searchErrors }).from(schema.organization).where(eq(schema.organization.id, 'o1')))[0]!.e

async function setup(o: { brave?: boolean; tavily?: boolean; deepseek?: boolean; chain?: unknown } = { brave: true, tavily: true, deepseek: true }) {
  await db.delete(schema.modelCredential)
  await db.update(schema.organization).set({
    braveKey: o.brave ? seal(master, BRAVE, 'org:o1:brave') : null, tavilyKey: o.tavily ? seal(master, TAVILY, 'org:o1:tavily') : null,
    searchChain: (o.chain ?? null) as never, searchErrors: {} as never,
  }).where(eq(schema.organization.id, 'o1'))
  if (o.deepseek) await db.insert(schema.modelCredential).values({ id: 'c-ds', orgId: 'o1', ownerId: 'minh', spaceId: null, label: 'ds', baseUrl: `${fake.url}/v1`, apiKey: seal(master, DEEP, 'model_credential:c-ds'), models: ['m'] })
  for (const s of [fake.brave, fake.tavily, fake.deepseek]) { s.fail(null); s.calls.length = 0 }
}

beforeAll(async () => {
  t = await createTestDatabase(); await runMigrations(t.ownerUrl)
  const s = createDb(t.ownerUrl); db = s.db; ends.push(() => s.pool.end())
  await db.insert(schema.user).values({ id: 'minh', name: 'minh', email: 'minh@x.vn' })
  await db.insert(schema.organization).values({ id: 'o1', name: 'O1', slug: 'o1' })
  fake = await startFakeSearch(); ends.push(fake.close)
  const origin = fake.url
  net = { ...SEARCH_NET, timeoutMs: 5000, ca: fake.ca, ports: [fake.port], lookup: async () => ['127.0.0.1'], isBlocked: (ip) => ip !== '127.0.0.1', baseUrls: { brave: origin, tavily: origin, deepseek: origin, duckduckgo: origin } }
})
afterAll(async () => { for (const e of ends.reverse()) await e(); await t.drop() })
beforeEach(() => setup())

test('chuỗi mặc định dùng Brave khi có khoá, ghi Nguồn: Brave', async () => {
  const r = await run()
  expect(r.content).toBe('Nguồn: Brave')
  expect(r.sources[0]).toMatchObject({ url: expect.stringMatching(/^https:/), title: expect.any(String), snippet: expect.any(String) })
  expect(fake.brave.calls).toHaveLength(1)
  expect(fake.brave.calls[0]!.headers['x-subscription-token']).toBe(BRAVE)
  expect(fake.brave.calls[0]!.query).toContain('q=aris')
  expect(fake.tavily.calls).toHaveLength(0)
})

test('Brave 429 thì sang Tavily và ghi lỗi Brave; thành công xoá lỗi', async () => {
  fake.brave.fail(429)
  const r = await run()
  expect(r.content).toBe('Nguồn: Tavily')
  expect(JSON.parse(fake.tavily.calls[0]!.body)).toMatchObject({ query: 'aris' })
  expect(fake.tavily.calls[0]!.headers.authorization).toBe(`Bearer ${TAVILY}`)
  expect(fake.tavily.calls[0]!.body).not.toContain(TAVILY)
  expect((await errors()).brave?.message).toContain('429')
  fake.brave.fail(null)
  expect((await run()).content).toBe('Nguồn: Brave')
  expect((await errors()).brave).toBeUndefined()
})

test('tắt Tavily thì sang DeepSeek (bỏ trùng url, đoạn trích từ citations); không khoá nào thì DuckDuckGo', async () => {
  await setup({ brave: true, tavily: true, deepseek: true, chain: [{ source: 'brave', enabled: true }, { source: 'tavily', enabled: false }, { source: 'deepseek', enabled: true }, { source: 'duckduckgo', enabled: true }] })
  fake.brave.fail(500)
  const r = await run()
  expect(r.content).toBe('Nguồn: DeepSeek')
  expect(fake.tavily.calls).toHaveLength(0)
  expect(r.sources.map((s) => s.url)).toEqual(['https://example.vn/gia-vang', 'https://example.vn/ty-gia'])
  expect(r.sources[0]).toMatchObject({ snippet: 'Giá vàng SJC hôm nay tăng nhẹ.', publishedAt: '1 ngày trước' })
  const body = JSON.parse(fake.deepseek.calls[0]!.body)
  expect(body).toMatchObject({ model: 'deepseek-v4-flash', tools: [{ type: 'web_search_20250305', name: 'web_search' }] })
  await setup({ chain: [{ source: 'brave', enabled: true }, { source: 'tavily', enabled: true }, { source: 'deepseek', enabled: true }, { source: 'duckduckgo', enabled: true }] })
  const d = await run()
  expect(d.content).toBe('Nguồn: DuckDuckGo')
  expect(d.sources[0]).toMatchObject({ url: 'https://example.vn/gia-vang', title: 'Giá vàng hôm nay', snippet: 'Giá vàng SJC hôm nay tăng nhẹ.' })
  expect(fake.brave.calls.length + fake.tavily.calls.length + fake.deepseek.calls.length).toBe(0)
})

test('cắt theo maxResults và báo truncated', async () => {
  const r = await run({ maxResults: 1 })
  expect(r.sources).toHaveLength(1)
  expect(r.truncated).toBe(true)
})

test('không nguồn nào được: WEB_SEARCH_UNAVAILABLE, không lộ khoá', async () => {
  fake.brave.fail(401); fake.tavily.fail(403); fake.deepseek.fail(429)
  await db.update(schema.organization).set({ searchChain: [{ source: 'brave', enabled: true }, { source: 'tavily', enabled: true }, { source: 'deepseek', enabled: true }, { source: 'duckduckgo', enabled: false }] }).where(eq(schema.organization.id, 'o1'))
  const e = await run().then(() => null, (x: unknown) => x)
  expect(e).toBeInstanceOf(SearchUnavailable)
  const msg = (e as Error).message
  expect(msg).toMatch(/^\[WEB_SEARCH_UNAVAILABLE\] Không tìm được: /)
  expect(msg).toContain('Brave'); expect(msg).toContain('Tavily'); expect(msg).toContain('DeepSeek')
  const stored = JSON.stringify(await errors())
  for (const k of [BRAVE, TAVILY, DEEP]) { expect(msg).not.toContain(k); expect(stored).not.toContain(k) }
  expect(Object.keys(await errors()).sort()).toEqual(['brave', 'deepseek', 'tavily'])
})

test('nguồn không có kết quả: không ghi thành lỗi nguồn (thông báo cuối vẫn nhắc tới)', async () => {
  const tls = selfSigned()
  const srv = createServer(tls, (_req, res) => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ web: { results: [] } })) })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
  const port = (srv.address() as AddressInfo).port
  try {
    await db.update(schema.organization).set({ searchChain: [{ source: 'brave', enabled: true }, { source: 'tavily', enabled: false }, { source: 'deepseek', enabled: false }, { source: 'duckduckgo', enabled: false }] }).where(eq(schema.organization.id, 'o1'))
    const empty: SearchNet = { ...net, ca: tls.cert, ports: [port], baseUrls: { brave: `https://api.test.vn:${port}` } }
    const e = await runSearchChain({ db, master, net: empty, orgId: 'o1', query: 'x', maxResults: 5 }, sig()).then(() => null, (x: unknown) => x as Error)
    expect(e).toBeInstanceOf(SearchUnavailable)
    expect(e!.message).toContain('không có kết quả')
    expect((await errors()).brave).toBeUndefined()
  } finally { srv.closeAllConnections(); srv.close() }
})

test('lỗi giống hệt lần đã lưu thì không ghi lại', async () => {
  fake.brave.fail(429)
  await run()
  const first = (await errors()).brave
  expect(first?.message).toContain('429')
  await new Promise((r) => setTimeout(r, 15))
  await run()
  expect((await errors()).brave).toEqual(first)
  fake.brave.fail(500)
  await run()
  expect((await errors()).brave?.message).toContain('500')
})

test('máy chủ trả về chuỗi khoá trong snippet thì bị che', async () => {
  const tls = selfSigned()
  const srv = createServer(tls, (_req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ web: { results: [{ title: `tiêu đề ${BRAVE}`, url: `https://example.vn/?k=${BRAVE}`, description: `khoá là ${BRAVE} và ${TAVILY}` }] } }))
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
  const port = (srv.address() as AddressInfo).port
  try {
    const leaky: SearchNet = { ...net, ca: tls.cert, ports: [port], baseUrls: { brave: `https://api.test.vn:${port}` } }
    const r = await runSearchChain({ db, master, net: leaky, orgId: 'o1', query: 'x', maxResults: 5 }, sig())
    const all = JSON.stringify(r)
    expect(all).not.toContain(BRAVE); expect(all).not.toContain(TAVILY)
    expect(r.sources[0]!.snippet).toBe('khoá là •••• và ••••')
  } finally { srv.closeAllConnections(); srv.close() }
})

test('địa chỉ nguồn phân giải về IP nội bộ bị chặn, không nối tới máy chủ', async () => {
  const blocked: SearchNet = { ...net, lookup: async () => ['10.1.2.3'], isBlocked: undefined }
  const before = fake.brave.calls.length
  await db.update(schema.organization).set({ searchChain: [{ source: 'brave', enabled: true }, { source: 'tavily', enabled: false }, { source: 'deepseek', enabled: false }, { source: 'duckduckgo', enabled: false }] }).where(eq(schema.organization.id, 'o1'))
  const e = await runSearchChain({ db, master, net: blocked, orgId: 'o1', query: 'x', maxResults: 5 }, sig()).then(() => null, (x: unknown) => x as Error)
  expect(e).toBeInstanceOf(SearchUnavailable)
  expect(e!.message).toContain('mạng nội bộ')
  expect(fake.brave.calls.length).toBe(before)
  // 127.0.0.1 với luật chặn mặc định cũng bị chặn.
  const loop: SearchNet = { ...net, isBlocked: undefined }
  await expect(runSearchChain({ db, master, net: loop, orgId: 'o1', query: 'x', maxResults: 5 }, sig())).rejects.toThrow(/mạng nội bộ/)
  expect(fake.brave.calls.length).toBe(before)
})

test('DuckDuckGo: bóc trang mẫu ra tiêu đề, đường dẫn, đoạn trích; trang lạ thì BAD_RESPONSE', async () => {
  const r = await ddg({ query: 'x', maxResults: 8 }, net, sig())
  expect(r.sources).toEqual([
    { url: 'https://example.vn/gia-vang', title: 'Giá vàng hôm nay', snippet: 'Giá vàng SJC hôm nay tăng nhẹ.' },
    { url: 'https://example.vn/ty-gia', title: 'Tỷ giá USD', snippet: 'Tỷ giá USD ngân hàng đi ngang.' },
  ])
  expect(fake.duckduckgoHtml).toContain('result__a')
  const tls = selfSigned()
  const srv = createServer(tls, (_q, res) => { res.writeHead(200, { 'content-type': 'text/html' }); res.end('<html><body><form id="challenge">Unfortunately, bots use DuckDuckGo too.</form></body></html>') })
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', () => ok()))
  const port = (srv.address() as AddressInfo).port
  try {
    const odd: SearchNet = { ...net, ca: tls.cert, ports: [port], baseUrls: { duckduckgo: `https://api.test.vn:${port}` } }
    await expect(ddg({ query: 'x', maxResults: 8 }, odd, sig())).rejects.toMatchObject({ code: 'BAD_RESPONSE' })
  } finally { srv.closeAllConnections(); srv.close() }
})

test('huỷ giữa chừng thì ném, không sang nguồn sau', async () => {
  const ac = new AbortController(); ac.abort()
  await expect(runSearchChain({ db, master, net, orgId: 'o1', query: 'x', maxResults: 5 }, ac.signal)).rejects.toThrow(/huỷ/)
  expect(fake.brave.calls).toHaveLength(0)
})

/** Máy chủ https riêng cho một test; trả net trỏ mọi nguồn tới nó. */
async function custom(h: (q: IncomingMessage, r: ServerResponse) => void, over: Partial<SearchNet> = {}) {
  const tls = selfSigned()
  const srv = createServer(tls, h)
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', () => ok()))
  const port = (srv.address() as AddressInfo).port
  const u = `https://api.test.vn:${port}`
  return { net: { ...net, ca: tls.cert, ports: [port], baseUrls: { brave: u, tavily: u, deepseek: u, duckduckgo: u }, ...over } as SearchNet, close: () => { srv.closeAllConnections(); srv.close() } }
}

test('quá trần byte thì lỗi "phản hồi quá lớn"', async () => {
  const c = await custom((_q, r) => { r.writeHead(200, { 'content-type': 'application/json' }); r.write('{"web":{"results":['); r.end(' '.repeat(5000)) }, { maxBytes: 1000 })
  try { await expect(brave({ query: 'x', maxResults: 3, key: 'k' }, c.net, sig())).rejects.toMatchObject({ code: 'BAD_RESPONSE', message: expect.stringContaining('quá lớn') }) } finally { c.close() }
})

test('nguồn không trả lời quá hạn: ghi lỗi quá giây rồi sang nguồn sau', async () => {
  const c = await custom((q, r) => {
    if (q.url?.startsWith('/res/v1/web/search')) return // Brave treo
    r.writeHead(200, { 'content-type': 'application/json' }); r.end(JSON.stringify({ results: [{ title: 'T', url: 'https://example.vn/t', content: 'c' }] }))
  }, { timeoutMs: 300 })
  try {
    const r = await runSearchChain({ db, master, net: c.net, orgId: 'o1', query: 'x', maxResults: 5 }, sig())
    expect(r.content).toBe('Nguồn: Tavily')
    expect((await errors()).brave?.message).toMatch(/quá .* giây/)
  } finally { c.close() }
})

test('thứ tự chuỗi tuỳ chỉnh được giữ: DuckDuckGo đứng đầu', async () => {
  await setup({ brave: true, tavily: true, deepseek: true, chain: [{ source: 'duckduckgo', enabled: true }, { source: 'brave', enabled: true }, { source: 'tavily', enabled: true }, { source: 'deepseek', enabled: true }] })
  expect((await run()).content).toBe('Nguồn: DuckDuckGo')
  expect(fake.brave.calls).toHaveLength(0)
})

test('DeepSeek gọi đúng /anthropic/v1/messages; khoá không sang nguồn khác', async () => {
  await setup({ brave: true, tavily: true, deepseek: true, chain: [{ source: 'deepseek', enabled: true }, { source: 'brave', enabled: false }, { source: 'tavily', enabled: false }, { source: 'duckduckgo', enabled: false }] })
  await db.update(schema.modelCredential).set({ baseUrl: 'https://api.deepseek.com/v1' }).where(eq(schema.modelCredential.id, 'c-ds'))
  expect((await run()).content).toBe('Nguồn: DeepSeek')
  expect(fake.deepseek.calls[0]!.path).toBe('/anthropic/v1/messages')
  expect(fake.deepseek.calls[0]!.headers['x-api-key']).toBe(DEEP)
  for (const s of [fake.brave, fake.tavily]) expect(s.calls).toHaveLength(0)
  // credential trỏ chỗ khác (host lạ) thì không đủ điều kiện, khoá không đi đâu cả.
  await db.update(schema.modelCredential).set({ baseUrl: 'https://evil.test.vn/v1' }).where(eq(schema.modelCredential.id, 'c-ds'))
  fake.deepseek.calls.length = 0
  await expect(run()).rejects.toBeInstanceOf(SearchUnavailable)
  expect(fake.deepseek.calls).toHaveLength(0)
})

test('DuckDuckGo: bỏ quảng cáo và liên kết nội bộ duckduckgo.com, theo chuyển hướng cùng origin, không theo origin khác', async () => {
  const page = `<div class="results">
<div class="result result--ad"><h2><a class="result__a" href="https://duckduckgo.com/y.js?ad_domain=x.vn&amp;u=1">Quảng cáo</a></h2><a class="result__snippet" href="#">mua ngay</a></div>
<div class="result"><h2><a class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent('https://ok.vn/a')}">Thật</a></h2><a class="result__snippet" href="#">thật đấy</a></div>
<div class="result"><h2><a class="result__a" href="/html/?q=noi-bo">Nội bộ</a></h2></div>
<div class="result"><h2><a class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent('javascript:alert(1)')}">Xấu</a></h2></div>
<div class="result"><h2><a class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent('https://khong-dong.vn/')}">Không đóng`
  const c = await custom((q, r) => {
    if (q.url?.startsWith('/html/?q=cu')) { r.writeHead(302, { location: '/html/?q=moi' }); return void r.end() }
    if (q.url?.startsWith('/html/?q=ra-ngoai')) { r.writeHead(302, { location: 'https://khac.test.vn/x' }); return void r.end() }
    r.writeHead(200, { 'content-type': 'text/html' }); r.end(page)
  })
  try {
    const r = await ddg({ query: 'cu', maxResults: 8 }, c.net, sig())
    expect(r.sources).toEqual([{ url: 'https://ok.vn/a', title: 'Thật', snippet: 'thật đấy' }])
    await expect(ddg({ query: 'ra-ngoai', maxResults: 8 }, c.net, sig())).rejects.toMatchObject({ code: 'BAD_RESPONSE' })
  } finally { c.close() }
})

test('hạn chung của chuỗi: nguồn treo bị cắt ở thời gian còn lại, ghi lỗi; nguồn sau chưa thử vì hết thời gian; trả rõ trước hạn', async () => {
  expect(SEARCH_CHAIN_BUDGET_MS).toBe(50_000)
  await setup({ brave: true, chain: [{ source: 'brave', enabled: true }, { source: 'duckduckgo', enabled: true }, { source: 'tavily', enabled: false }, { source: 'deepseek', enabled: false }] })
  let ddgHits = 0
  const c = await custom((q) => { if (q.url?.startsWith('/html')) ddgHits++ /* mọi nguồn treo */ }, { timeoutMs: 5000, budgetMs: 600 })
  try {
    const t0 = Date.now()
    const e = await runSearchChain({ db, master, net: c.net, orgId: 'o1', query: 'x', maxResults: 5 }, sig()).then(() => null, (x: unknown) => x as Error)
    const took = Date.now() - t0
    expect(e).toBeInstanceOf(SearchUnavailable)
    expect(e!.message).toMatch(/^\[WEB_SEARCH_UNAVAILABLE\] Không tìm được: Brave: quá 0,\d giây chưa có phản hồi; DuckDuckGo: chưa thử vì hết thời gian$/)
    expect(took).toBeLessThan(1500)
    expect(ddgHits).toBe(0)
    expect((await errors()).brave?.message).toMatch(/quá .* giây/)
    expect((await errors()).duckduckgo).toBeUndefined()
  } finally { c.close() }
})

test('một đồng hồ cho cả chuỗi chuyển hướng: mỗi lượt nhanh nhưng tổng quá hạn thì lỗi quá giây', async () => {
  const c = await custom((q, r) => {
    const n = Number(new URL(q.url ?? '/', 'https://x').searchParams.get('r') ?? 0)
    setTimeout(() => {
      if (n < 3) { r.writeHead(302, { location: `/html/?q=x&r=${n + 1}` }); r.end(); return }
      r.writeHead(200, { 'content-type': 'text/html' }); r.end(fake.duckduckgoHtml)
    }, 200)
  }, { timeoutMs: 500 })
  try {
    const t0 = Date.now()
    await expect(ddg({ query: 'x', maxResults: 8 }, c.net, sig())).rejects.toMatchObject({ code: 'NETWORK', message: expect.stringMatching(/quá 0,5 giây/) })
    expect(Date.now() - t0).toBeLessThan(800)
    // Hạn đủ rộng thì cùng chuỗi chuyển hướng đi tới trang kết quả.
    expect((await ddg({ query: 'x', maxResults: 8 }, { ...c.net, timeoutMs: 3000 }, sig())).sources).toHaveLength(2)
  } finally { c.close() }
})
