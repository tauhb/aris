// Cài đặt tìm kiếm web của công ty: chỉ quản trị, khoá thử rồi mới lưu, không bao giờ ra web.
import { request as httpsRequest } from 'node:https'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { open, schema } from '@aris/db'
import { startFakeSearch, type FakeSearch } from '@aris/testkit'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

const BRAVE = 'brave-khoa-bi-mat-123', TAVILY = 'tavily-khoa-bi-mat-456'
let api: TestApi, fake: FakeSearch
let lan: ReturnType<typeof rpcClient>, binh: ReturnType<typeof rpcClient>
let orgId: string
const seen: unknown[] = []
const keep = <T>(v: T) => { seen.push(v); return v }
/** Lỗi bị từ chối cũng phải sạch khoá: gom cả thông điệp lẫn thân lỗi. */
const rejected = async (p: Promise<unknown>) => { const e = await p.then(() => null, (x: unknown) => x); seen.push(e instanceof Error ? { ...e, message: e.message } : e); return e }
const logs: unknown[] = []

const viaFake = (ca: string) => (url: string, init: { method?: string; headers?: unknown; body?: unknown }) => new Promise<Response>((resolve, reject) => {
  const u = new URL(url)
  const req = httpsRequest({ host: '127.0.0.1', servername: u.hostname, port: u.port, path: u.pathname + u.search, method: init.method ?? 'GET', headers: init.headers as Record<string, string>, ca }, (res) => {
    const chunks: Buffer[] = []
    res.on('data', (c: Buffer) => chunks.push(c)); res.on('end', () => resolve(new Response(Buffer.concat(chunks), { status: res.statusCode })))
  })
  req.on('error', reject); req.end(init.body as string | undefined)
})
const orgRow = async () => (await api.deps.systemDb.select().from(schema.organization).where(eq(schema.organization.id, orgId)))[0]!

beforeAll(async () => {
  for (const m of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, m).mockImplementation((...a: unknown[]) => { logs.push(a) })
  fake = await startFakeSearch()
  api = await startTestApi({ env: { ARIS_BRAVE_URL: fake.url, ARIS_TAVILY_URL: fake.url } })
  api.deps.env.deepseekHosts = [`api.test.vn:${fake.port}`]
  api.deps.env.modelEgress = { internalHosts: [`api.test.vn:${fake.port}`], fetch: viaFake(fake.ca) as never }
  const lanCookie = await api.signUp('lan@anphat.vn', 'Lan'); lan = rpcClient(api, lanCookie)
  await lan.members.invite({ email: 'binh@anphat.vn', role: 'member' })
  binh = rpcClient(api, await api.signUp('binh@anphat.vn', 'Bình'))
  const me = await lan.me.get(); orgId = me.org.id
})
afterAll(async () => {
  const all = JSON.stringify([seen, logs])
  expect(all).not.toContain(BRAVE); expect(all).not.toContain(TAVILY)
  await api?.close(); await fake?.close()
})

test('thành viên không xem, không đổi được', async () => {
  await expect(binh.orgSearch.get({})).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(binh.orgSearch.setKey({ source: 'brave', key: BRAVE })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  await expect(binh.orgSearch.setChain({ chain: ['brave', 'tavily', 'deepseek', 'duckduckgo'].map((source) => ({ source, enabled: true })) as never })).rejects.toMatchObject({ code: 'FORBIDDEN' })
  expect(fake.brave.calls).toHaveLength(0)
})

test('mặc định: DuckDuckGo tắt, chưa có khoá, DeepSeek chưa sẵn sàng', async () => {
  expect(keep(await lan.orgSearch.get({}))).toEqual({
    chain: ['brave', 'tavily', 'deepseek', 'duckduckgo'].map((source) => ({ source, enabled: source !== 'duckduckgo' })),
    hasBraveKey: false, hasTavilyKey: false, deepseekReady: false, errors: {},
  })
})

test('khoá sai: BAD_REQUEST đúng lời, không lưu; lỗi khác: BAD_GATEWAY', async () => {
  fake.brave.fail(401)
  expect(await rejected(lan.orgSearch.setKey({ source: 'brave', key: BRAVE }))).toMatchObject({ code: 'BAD_REQUEST', message: 'Brave không nhận khoá này. Kiểm lại khoá rồi lưu lại.' })
  expect((await orgRow()).braveKey).toBeNull()
  fake.brave.fail(500)
  expect(await rejected(lan.orgSearch.setKey({ source: 'brave', key: BRAVE }))).toMatchObject({ code: 'BAD_GATEWAY' })
  fake.brave.fail(null)
  fake.tavily.fail(401)
  expect(await rejected(lan.orgSearch.setKey({ source: 'tavily', key: TAVILY }))).toMatchObject({ code: 'BAD_REQUEST', message: 'Tavily không nhận khoá này. Kiểm lại khoá rồi lưu lại.' })
  expect((await orgRow()).tavilyKey).toBeNull()
  fake.tavily.fail(null)
})

test('khoá đúng: lưu mã hoá đúng AAD, get chỉ trả cờ; gỡ khoá bằng null', async () => {
  const r = keep(await lan.orgSearch.setKey({ source: 'brave', key: BRAVE }))
  expect(r).toMatchObject({ hasBraveKey: true, hasTavilyKey: false })
  expect(fake.brave.calls.at(-1)!.headers['x-subscription-token']).toBe(BRAVE)
  keep(await lan.orgSearch.setKey({ source: 'tavily', key: TAVILY }))
  expect(fake.tavily.calls.at(-1)!.headers.authorization).toBe(`Bearer ${TAVILY}`)
  const row = await orgRow()
  expect(row.braveKey).not.toContain(BRAVE)
  expect(open(api.deps.env.masterKey, row.braveKey!, `org:${orgId}:brave`)).toBe(BRAVE)
  expect(open(api.deps.env.masterKey, row.tavilyKey!, `org:${orgId}:tavily`)).toBe(TAVILY)
  expect(keep(await lan.orgSearch.get({}))).toMatchObject({ hasBraveKey: true, hasTavilyKey: true })
  expect(keep(await lan.orgSearch.setKey({ source: 'brave', key: null }))).toMatchObject({ hasBraveKey: false, hasTavilyKey: true })
  expect((await orgRow()).braveKey).toBeNull()
})

test('deepseekReady theo credential công ty', async () => {
  const me = await lan.me.get()
  const { seal } = await import('@aris/db')
  await api.deps.systemDb.insert(schema.modelCredential).values({
    id: 'c-ds', orgId, ownerId: me.user.id, spaceId: null, label: 'DeepSeek', baseUrl: `https://api.test.vn:${fake.port}/v1`,
    apiKey: seal(api.deps.env.masterKey, 'ds-khoa', 'model_credential:c-ds'), models: ['deepseek-v4-flash'],
  })
  expect(keep(await lan.orgSearch.get({}))).toMatchObject({ deepseekReady: true })
})

test('setChain: lưu thứ tự và bật/tắt; thiếu hoặc trùng nguồn bị từ chối', async () => {
  const chain = [{ source: 'duckduckgo', enabled: true }, { source: 'tavily', enabled: false }, { source: 'brave', enabled: true }, { source: 'deepseek', enabled: true }] as const
  expect(keep(await lan.orgSearch.setChain({ chain: [...chain] }))).toMatchObject({ chain })
  expect((await orgRow()).searchChain).toEqual(chain)
  expect(await rejected(lan.orgSearch.setChain({ chain: chain.slice(0, 3) as never }))).toMatchObject({ code: 'BAD_REQUEST' })
  expect(await rejected(lan.orgSearch.setChain({ chain: [chain[0], chain[0], chain[2], chain[3]] as never }))).toMatchObject({ code: 'BAD_REQUEST' })
  expect(await rejected(lan.orgSearch.setChain({ chain: [{ source: 'google', enabled: true }, chain[1], chain[2], chain[3]] as never }))).toMatchObject({ code: 'BAD_REQUEST' })
  expect((await orgRow()).searchChain).toEqual(chain)
})

test('lỗi gần nhất mỗi nguồn hiện ở get và bị xoá khi đổi khoá nguồn đó', async () => {
  const { recordSearchError } = await import('@aris/db')
  await recordSearchError(api.deps.systemDb, orgId, 'tavily', 'HTTP 429')
  await recordSearchError(api.deps.systemDb, orgId, 'duckduckgo', 'bị chặn')
  expect(keep(await lan.orgSearch.get({}))).toMatchObject({ errors: { tavily: { message: 'HTTP 429' }, duckduckgo: { message: 'bị chặn' } } })
  const r = keep(await lan.orgSearch.setKey({ source: 'tavily', key: TAVILY }))
  expect(Object.keys(r.errors)).toEqual(['duckduckgo'])
})

test('get che khoá nếu lỗi đã lưu có lặp lại khoá', async () => {
  const { recordSearchError } = await import('@aris/db')
  await recordSearchError(api.deps.systemDb, orgId, 'tavily', `Invalid key ${TAVILY} for request`)
  await recordSearchError(api.deps.systemDb, orgId, 'duckduckgo', 'khoá ds-khoa bị lộ, và ds-khoa lần nữa')
  const g = await lan.orgSearch.get({})
  expect(g.errors.tavily!.message).toBe('Invalid key •••• for request')
  expect(g.errors.duckduckgo!.message).toBe('khoá •••• bị lộ, và •••• lần nữa')
  expect(JSON.stringify(g)).not.toContain(TAVILY)
})
