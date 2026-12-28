import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { eq } from 'drizzle-orm'
import { schema } from '@aris/db'
import { createApp } from '../src/app.ts'
import { PUBLIC_ROUTES } from '../src/public/routes.ts'
import { issueKey, rpcClient, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, a: ReturnType<typeof rpcClient>, cookieB: string, bao: ReturnType<typeof rpcClient>
let spaceId: string, keyB: string
const UNAUTH = { error: { code: 'unauthorized', message: 'Khoá API không hợp lệ, đã hết hạn hoặc đã bị thu hồi.' } }
const get = (path: string, key?: string, ip = '10.0.0.1') => api.request(path, { headers: { ...(key ? { authorization: `Bearer ${key}` } : {}), 'x-forwarded-for': ip } })

beforeAll(async () => {
  api = await startTestApi()
  a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  await a.members.invite({ email: 'bao@anphat.vn', role: 'member' })
  cookieB = await api.signUp('bao@anphat.vn', 'Phạm Quốc Bảo'); bao = rpcClient(api, cookieB)
  spaceId = (await a.spaces.create({ name: 'Kế toán' })).id
  await a.spaces.addMembers({ spaceId, userIds: [(await bao.me.get()).user.id], role: 'member' })
  keyB = await issueKey(api, cookieB, { spaceId, level: 'read' })
})
afterAll(async () => { await api?.close() })

test('/v1/me trả khoá, space, người; không lộ khoá', async () => {
  const r = await get('/v1/me', keyB)
  expect(r.status).toBe(200)
  const j = await r.json()
  expect(j).toMatchObject({ key: { level: 'read', prefix: keyB.slice(5, 13) }, space: { id: spaceId, name: 'Kế toán' }, user: { name: 'Phạm Quốc Bảo' } })
  expect(JSON.stringify(j)).not.toContain(keyB)
})

test('thiếu khoá, sai dạng, khoá lạ, thu hồi, hết hạn, rời space: cùng một 401', async () => {
  for (const k of [undefined, 'abc', `aris_zzzzzzzz_${'A'.repeat(43)}`]) {
    const r = await get('/v1/me', k, '10.0.0.2'); expect(r.status).toBe(401); expect(await r.json()).toEqual(UNAUTH)
  }
  const k2 = await issueKey(api, cookieB, { spaceId, level: 'read' })
  const [row] = await api.deps.systemDb.select().from(schema.apiKey).where(eq(schema.apiKey.prefix, k2.slice(5, 13)))
  await api.deps.systemDb.update(schema.apiKey).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(schema.apiKey.id, row!.id))
  expect(await (await get('/v1/me', k2, '10.0.0.3')).json()).toEqual(UNAUTH)
  const k3 = await issueKey(api, cookieB, { spaceId, level: 'read' })
  await a.spaces.removeMember({ spaceId, userId: (await bao.me.get()).user.id })
  expect(await (await get('/v1/me', k3, '10.0.0.3')).json()).toEqual(UNAUTH)
  await a.spaces.addMembers({ spaceId, userIds: [(await bao.me.get()).user.id], role: 'member' })
  expect((await get('/v1/me', k3, '10.0.0.3')).status).toBe(200)
})

test('quá 10 lần khoá sai mỗi phút từ một IP thì 429 có Retry-After', async () => {
  for (let i = 0; i < 10; i++) await get('/v1/me', `aris_badbadba_${'B'.repeat(43)}`, '10.9.9.9')
  const r = await get('/v1/me', `aris_badbadba_${'B'.repeat(43)}`, '10.9.9.9')
  expect(r.status).toBe(429); expect(Number(r.headers.get('retry-after'))).toBeGreaterThan(0)
  expect((await r.json()).error.code).toBe('rate_limited')
})

test('IP đã bị chặn thì khoá đúng cũng 429; IP khác vẫn 200; đường dẫn lạ trả phong bì JSON', async () => {
  for (let i = 0; i < 10; i++) await get('/v1/me', `aris_badbadba_${'C'.repeat(43)}`, '10.8.8.8')
  const r = await get('/v1/me', keyB, '10.8.8.8')
  expect(r.status).toBe(429); expect(r.headers.get('retry-after')).toBeTruthy()
  expect((await get('/v1/me', keyB, '10.8.8.9')).status).toBe(200)
  const nf = await get('/v1/khong-co', keyB, '10.8.8.9')
  expect(nf.status).toBe(404); expect(await nf.json()).toEqual({ error: { code: 'not_found', message: 'Không tìm thấy.' } })
})

test('sau proxy ở container khác (ARIS_TRUST_PROXY=1): mỗi khách một bộ đếm khoá sai', async () => {
  vi.stubEnv('ARIS_TRUST_PROXY', '1')
  try {
    // Địa chỉ socket là của proxy, không phải loopback.
    const behindProxy = createApp(api.deps)
    const from = (ip: string) => behindProxy.request('http://localhost:3100/v1/me', { headers: { authorization: 'Bearer sai', 'x-forwarded-for': ip } }, { incoming: { socket: { remoteAddress: '10.0.0.9' } } })
    for (let i = 0; i < 11; i++) await from('203.0.113.7')
    expect((await from('203.0.113.7')).status).toBe(429)
    expect((await from('203.0.113.8')).status).toBe(401)
  } finally { vi.unstubAllEnvs() }
})

test('danh sách route đúng bảng cho phép; không route nào chạm khoá, duyệt, xoá, bí mật, memory, máy tính', async () => {
  const want = [
    'GET /v1/me', 'GET /v1/openapi.json', 'GET /v1/bots', 'GET /v1/bots/:id', 'GET /v1/channels', 'GET /v1/conversations', 'GET /v1/conversations/:id/messages',
    'GET /v1/conversations/:id/events', 'GET /v1/search', 'GET /v1/runs/:id', 'GET /v1/tasks', 'POST /v1/bots/:id/runs', 'POST /v1/runs/:id/stop', 'POST /v1/conversations/:id/new-session',
    'POST /v1/bots', 'PATCH /v1/bots/:id', 'PATCH /v1/channels/:id', 'POST /v1/tasks', 'PATCH /v1/tasks/:id', 'POST /v1/teams/apply',
  ]
  expect(PUBLIC_ROUTES.map((r) => `${r.method} ${r.path}`).sort()).toEqual(want.sort())
  for (const r of PUBLIC_ROUTES) expect(r.path).not.toMatch(/key|approv|secret|memory|computer|delete|archive|member|setting/i)
})

test('/v1/openapi.json công khai, liệt kê đủ route', async () => {
  const r = await get('/v1/openapi.json')
  expect(r.status).toBe(200)
  const doc = await r.json()
  expect(doc.openapi).toBe('3.1.0')
  expect(Object.keys(doc.paths)).toContain('/v1/bots/{id}/runs')
})

test('request mạng không tự đặt được principal cho /rpc', async () => {
  const r = await api.request('/rpc/me/get', { method: 'POST', headers: { 'content-type': 'application/json', principal: 'x' }, body: '{}' })
  expect(r.status).toBe(401)
})
