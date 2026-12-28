import { request } from 'node:https'
import { afterAll, expect, test } from 'vitest'
import { startFakeSearch } from '../src/index.ts'

type R = { status: number; body: string }
const call = (ca: string, url: string, o: { method?: string; headers?: Record<string, string>; body?: string } = {}) => new Promise<R>((resolve, reject) => {
  const u = new URL(url)
  const req = request({ host: '127.0.0.1', servername: u.hostname, port: u.port, path: u.pathname + u.search, method: o.method ?? 'GET', headers: o.headers, ca }, (res) => {
    let b = ''; res.on('data', (d) => (b += d)); res.on('end', () => resolve({ status: res.statusCode ?? 0, body: b }))
  })
  req.on('error', reject); req.end(o.body)
})
const closers: Array<() => Promise<void>> = []
afterAll(async () => { await Promise.all(closers.map((c) => c())) })

test('Brave giả: kết quả theo khuôn, ghi lời gọi, 401 khi thiếu khoá, fail(429)', async () => {
  const f = await startFakeSearch(); closers.push(f.close)
  const url = `${f.url}/res/v1/web/search?q=gia+vang`
  expect((await call(f.ca, url)).status).toBe(401)
  const ok = await call(f.ca, url, { headers: { 'x-subscription-token': 'k1' } })
  expect(ok.status).toBe(200)
  expect(JSON.parse(ok.body).web.results[0]).toEqual({ title: expect.any(String), url: expect.stringMatching(/^https:/), description: expect.any(String) })
  expect(f.brave.calls).toHaveLength(2)
  expect(f.brave.calls[1]).toMatchObject({ method: 'GET', path: '/res/v1/web/search', query: 'q=gia+vang' })
  f.brave.fail(429)
  expect((await call(f.ca, url, { headers: { 'x-subscription-token': 'k1' } })).status).toBe(429)
  f.brave.fail(null)
  expect((await call(f.ca, url, { headers: { 'x-subscription-token': 'k1' } })).status).toBe(200)
})

test('Tavily giả: khoá trong thân hoặc Bearer; kết quả có content', async () => {
  const f = await startFakeSearch(); closers.push(f.close)
  const post = (headers: Record<string, string>, b: object) => call(f.ca, `${f.url}/search`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(b) })
  expect((await post({}, { query: 'x' })).status).toBe(401)
  const a = await post({}, { api_key: 'tk', query: 'x' })
  expect(JSON.parse(a.body).results[0]).toMatchObject({ title: expect.any(String), url: expect.any(String), content: expect.any(String) })
  expect((await post({ authorization: 'Bearer tk' }, { query: 'x' })).status).toBe(200)
  expect(f.tavily.calls).toHaveLength(3)
  f.tavily.fail(429)
  expect((await post({ authorization: 'Bearer tk' }, { query: 'x' })).status).toBe(429)
})

test('DeepSeek giả: khối web_search_tool_result và citations khớp url', async () => {
  const f = await startFakeSearch(); closers.push(f.close)
  const body = JSON.stringify({ model: 'm', tools: [{ type: 'web_search_20250305', name: 'web_search' }], messages: [] })
  const post = (headers: Record<string, string>) => call(f.ca, `${f.url}/anthropic/v1/messages`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body })
  expect((await post({})).status).toBe(401)
  const r = JSON.parse((await post({ 'x-api-key': 'dk' })).body)
  const result = r.content.find((b: { type: string }) => b.type === 'web_search_tool_result')
  expect(result.content[0]).toMatchObject({ type: 'web_search_result', url: expect.any(String), title: expect.any(String) })
  const text = r.content.find((b: { type: string }) => b.type === 'text')
  expect(text.citations.map((c: { url: string }) => c.url)).toContain(result.content[0].url)
  expect(text.citations[0].cited_text).toBeTruthy()
  expect(JSON.parse(f.deepseek.calls[1]!.body).tools[0].type).toBe('web_search_20250305')
  f.deepseek.fail(500)
  expect((await post({ 'x-api-key': 'dk' })).status).toBe(500)
})

test('DuckDuckGo giả: trang mẫu có result__a với uddg và result__snippet', async () => {
  const f = await startFakeSearch(); closers.push(f.close)
  expect(f.duckduckgoHtml).toContain('class="result__a"')
  expect(f.duckduckgoHtml).toContain('uddg=')
  expect(f.duckduckgoHtml).toContain('result__snippet')
  expect((await call(f.ca, `${f.url}/html`)).body).toBe(f.duckduckgoHtml)
})
