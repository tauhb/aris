import { createHmac } from 'node:crypto'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { createRoutine, schema } from '@aris/db'
import { eq } from 'drizzle-orm'
import { rotateKey } from '../src/hooks.ts'
import { type createNoopRuntime, RuntimeError } from '../src/runtime-client.ts'
import { rpcClient, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, spaceId: string, botId: string, userId: string
const calls = () => (api.deps.runtime as ReturnType<typeof createNoopRuntime>).calls
const fires = () => calls().filter(([n]) => n === 'fireRoutine').map(([, p]) => p as { routineId: string; trigger: string; payload: string })

beforeAll(async () => {
  api = await startTestApi()
  const a = rpcClient(api, await api.signUp('a@anphat.vn', 'Minh Anh'))
  userId = (await a.me.get()).user.id
  const b = (await a.bots.list({}))[0]!
  spaceId = b.spaceId; botId = b.id
})
afterAll(async () => { await api?.close() })

const newRoutine = (trigger: unknown) => api.deps.systemDb.transaction((tx) => createRoutine(tx, api.deps.env.masterKey, {
  spaceId, botId, name: 'Từ ngoài', instruction: 'Xử lý', trigger, createdBy: `user:${userId}`,
}))
const hook = (id: string, key: string | null, body = '{"a":1}') => api.request(`/hooks/routines/${id}`, {
  method: 'POST', headers: { 'content-type': 'application/json', ...(key === null ? {} : { 'x-aris-key': key }) }, body,
})
const sign = (secret: string, body: string) => `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`
const gh = (id: string, event: string, body: string, signature: string | null, type = 'application/json') => api.request(`/hooks/github/${id}`, {
  method: 'POST', headers: { 'content-type': type, 'x-github-event': event, ...(signature === null ? {} : { 'x-hub-signature-256': signature }) }, body,
})
const row = async (id: string) => (await api.deps.systemDb.select().from(schema.routine).where(eq(schema.routine.id, id)))[0]!

test('key đúng: 202 kèm runId, runtime nhận fire với payload; DB chỉ lưu hash', async () => {
  const r = await newRoutine({ kind: 'webhook' })
  const { key } = await rotateKey(api.deps, r.id)
  expect(Buffer.from(key, 'base64url')).toHaveLength(32)
  const res = await hook(r.id, key, '{"đơn":42}')
  expect(res.status).toBe(202)
  expect(await res.json()).toEqual({ runId: 'noop' })
  expect(fires().at(-1)).toEqual({ routineId: r.id, trigger: 'webhook', payload: '{"đơn":42}' })
  const stored = await row(r.id)
  expect(stored.webhookKeyHash).toMatch(/^[0-9a-f]{64}$/)
  expect(JSON.stringify(stored)).not.toContain(key)
})

test('key sai, thiếu key, routine tắt, routine không có, sai loại: đều 404 giống hệt nhau', async () => {
  const r = await newRoutine({ kind: 'webhook' })
  const { key } = await rotateKey(api.deps, r.id)
  const n = fires().length
  const wrong = await hook(r.id, 'sai')
  const missing = await hook(r.id, null)
  const unknown = await hook('khong-co', key)
  await api.deps.systemDb.update(schema.routine).set({ enabled: false }).where(eq(schema.routine.id, r.id))
  const disabled = await hook(r.id, key)
  const other = await newRoutine({ kind: 'github', events: ['push'] })
  const kind = await hook(other.id, key)
  const bodies = await Promise.all([wrong, missing, unknown, disabled, kind].map(async (x) => [x.status, await x.text()]))
  for (const b of bodies) expect(b).toEqual(bodies[0])
  expect(bodies[0]![0]).toBe(404)
  expect(fires()).toHaveLength(n)
})

test('routine chưa có key: không key nào vào được, kể cả chuỗi rỗng', async () => {
  const r = await newRoutine({ kind: 'webhook' })
  expect((await hook(r.id, '')).status).toBe(404)
  expect((await hook(r.id, null)).status).toBe(404)
})

test('quá 60 lần mỗi phút cho một routine: 429, routine khác không ảnh hưởng', async () => {
  const r = await newRoutine({ kind: 'webhook' })
  const { key } = await rotateKey(api.deps, r.id)
  for (let i = 0; i < 60; i++) expect((await hook(r.id, key)).status).toBe(202)
  expect((await hook(r.id, key)).status).toBe(429)
  const other = await newRoutine({ kind: 'webhook' })
  const k2 = await rotateKey(api.deps, other.id)
  expect((await hook(other.id, k2.key)).status).toBe(202)
})

test('body quá 64 KiB: 413, runtime không nhận; đúng 64 KiB vẫn qua', async () => {
  const r = await newRoutine({ kind: 'webhook' })
  const { key } = await rotateKey(api.deps, r.id)
  const n = fires().length
  expect((await hook(r.id, key, 'x'.repeat(64 * 1024 + 1))).status).toBe(413)
  expect(fires()).toHaveLength(n)
  expect((await hook(r.id, key, 'x'.repeat(64 * 1024))).status).toBe(202)
})

test('xoay key: key cũ mất hiệu lực, key mới dùng được', async () => {
  const r = await newRoutine({ kind: 'webhook' })
  const a = await rotateKey(api.deps, r.id)
  const b = await rotateKey(api.deps, r.id)
  expect(b.key).not.toBe(a.key)
  expect((await hook(r.id, a.key)).status).toBe(404)
  expect((await hook(r.id, b.key)).status).toBe(202)
})

test('runtime báo routine vừa tắt thì 404; đang backoff thì 503 kèm Retry-After; lỗi khác 503', async () => {
  const r = await newRoutine({ kind: 'webhook' })
  const { key } = await rotateKey(api.deps, r.id)
  const spy = vi.spyOn(api.deps.runtime, 'fireRoutine')
  spy.mockRejectedValueOnce(new RuntimeError('NOT_FOUND', 'x', 404))
  expect((await hook(r.id, key)).status).toBe(404)
  spy.mockRejectedValueOnce(new RuntimeError('BACKOFF', 'x', 503))
  const b = await hook(r.id, key)
  expect(b.status).toBe(503)
  expect(Number(b.headers.get('retry-after'))).toBeGreaterThan(0)
  spy.mockRejectedValueOnce(new Error('sập'))
  expect((await hook(r.id, key)).status).toBe(503)
  spy.mockRestore()
})

test('GitHub: secret lưu mã hoá; chữ ký sai hoặc thiếu thì 401, không fire', async () => {
  const r = await newRoutine({ kind: 'github', events: ['push'] })
  const { key: secret } = await rotateKey(api.deps, r.id)
  const stored = await row(r.id)
  expect(stored.githubSecret).toBeTruthy()
  expect(stored.githubSecret).not.toContain(secret)
  const body = JSON.stringify({ ref: 'refs/heads/main' })
  const n = fires().length
  expect((await gh(r.id, 'push', body, sign('sai', body))).status).toBe(401)
  expect((await gh(r.id, 'push', body, null)).status).toBe(401)
  expect((await gh(r.id, 'push', body, 'sha256=abc')).status).toBe(401)
  expect(fires()).toHaveLength(n)
})

test('GitHub: routine không có, tắt hoặc chưa có secret thì 404', async () => {
  const body = '{}'
  expect((await gh('khong-co', 'push', body, sign('x', body))).status).toBe(404)
  const r = await newRoutine({ kind: 'github', events: ['push'] })
  expect((await gh(r.id, 'push', body, sign('x', body))).status).toBe(404)
  const { key } = await rotateKey(api.deps, r.id)
  await api.deps.systemDb.update(schema.routine).set({ enabled: false }).where(eq(schema.routine.id, r.id))
  expect((await gh(r.id, 'push', body, sign(key, body))).status).toBe(404)
})

test('GitHub: ping trả 200, không fire', async () => {
  const r = await newRoutine({ kind: 'github', events: ['push'] })
  const { key } = await rotateKey(api.deps, r.id)
  const n = fires().length
  const body = '{"zen":"x"}'
  expect((await gh(r.id, 'ping', body, sign(key, body))).status).toBe(200)
  expect((await gh(r.id, 'ping', body, sign('sai', body))).status).toBe(401)
  expect(fires()).toHaveLength(n)
})

test('GitHub: sự kiện hoặc nhánh không khớp thì 202 ignored; khớp thì fire payload rút gọn', async () => {
  const r = await newRoutine({ kind: 'github', events: ['push', 'pull_request', 'issues'], branches: ['main'] })
  const { key } = await rotateKey(api.deps, r.id)
  const n = fires().length
  const send = async (event: string, b: unknown, type?: string, raw?: string) => {
    const body = raw ?? JSON.stringify(b)
    const res = await gh(r.id, event, body, sign(key, body), type)
    return { status: res.status, body: await res.json() }
  }
  const ignored = { status: 202, body: { ignored: true } }
  expect(await send('star', { ref: 'refs/heads/main' })).toEqual(ignored)
  expect(await send('push', { ref: 'refs/heads/dev' })).toEqual(ignored)
  expect(await send('push', { ref: 'refs/tags/main' })).toEqual(ignored)
  expect(await send('pull_request', { action: 'opened', pull_request: { base: { ref: 'dev' }, title: 't' } })).toEqual(ignored)
  expect(fires()).toHaveLength(n)

  const secretField = 'KHONG_DUOC_GIU'
  const push = {
    ref: 'refs/heads/main', compare: 'https://github.com/a/b/compare/1...2', repository: { full_name: 'a/b', html_url: 'https://github.com/a/b', description: secretField },
    sender: { login: 'minhanh', avatar_url: secretField }, commits: [{ message: 'sửa lỗi đăng nhập', tree_id: secretField }, { message: 'thêm test' }],
  }
  expect(await send('push', push)).toEqual({ status: 202, body: { runId: 'noop' } })
  const p = fires().at(-1)!
  expect(p).toMatchObject({ routineId: r.id, trigger: 'github' })
  for (const s of ['a/b', 'push', 'main', 'minhanh', 'sửa lỗi đăng nhập', 'thêm test', 'https://github.com/a/b/compare/1...2']) expect(p.payload).toContain(s)
  expect(p.payload).not.toContain(secretField)

  expect((await send('pull_request', { action: 'opened', pull_request: { base: { ref: 'main' }, title: 'Thêm webhook', html_url: 'https://github.com/a/b/pull/1' }, sender: { login: 'an' } })).status).toBe(202)
  expect(fires().at(-1)!.payload).toContain('Thêm webhook')
  expect(fires().at(-1)!.payload).toContain('https://github.com/a/b/pull/1')
  // Issue không gắn nhánh thì không bị lọc theo nhánh.
  expect((await send('issues', { action: 'opened', issue: { title: 'Lỗi', html_url: 'https://github.com/a/b/issues/2' } })).status).toBe(202)

  // Dạng mặc định của GitHub: form có trường payload; chữ ký tính trên body thô.
  const form = new URLSearchParams({ payload: JSON.stringify({ ref: 'refs/heads/main', commits: [{ message: 'từ form' }] }) }).toString()
  expect((await send('push', null, 'application/x-www-form-urlencoded', form)).status).toBe(202)
  expect(fires().at(-1)!.payload).toContain('từ form')
})

test('GitHub: payload rút gọn tối đa 8 KiB dù commit rất nhiều; body hỏng thì 400; quá 1 MiB thì 413', async () => {
  const r = await newRoutine({ kind: 'github', events: ['push'] })
  const { key } = await rotateKey(api.deps, r.id)
  const body = JSON.stringify({ ref: 'refs/heads/x', commits: Array.from({ length: 1000 }, (_, i) => ({ message: `đổi thứ ${i} ${'é'.repeat(100)}` })) })
  expect((await gh(r.id, 'push', body, sign(key, body))).status).toBe(202)
  const p = fires().at(-1)!.payload
  expect(Buffer.byteLength(p)).toBeLessThanOrEqual(8 * 1024)
  expect(p).not.toContain('�')
  expect((await gh(r.id, 'push', 'không phải json', sign(key, 'không phải json'))).status).toBe(400)
  const big = 'x'.repeat((1 << 20) + 1)
  expect((await gh(r.id, 'push', big, sign(key, big))).status).toBe(413)
})

test('rotateKey: routine không phải webhook hay GitHub thì từ chối', async () => {
  const r = await newRoutine({ kind: 'schedule', every: 'hour' })
  await expect(rotateKey(api.deps, r.id)).rejects.toMatchObject({ code: 'INVALID' })
  await expect(rotateKey(api.deps, 'khong-co')).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('nối thật API → runtime: lượt do webhook có trong DB và bị nhiễm; routine tắt thì 404', async () => {
  const real = await startTestApi({ runtime: 'real' })
  try {
    const c = rpcClient(real, await real.signUp('b@anphat.vn', 'Bình'))
    const uid = (await c.me.get()).user.id
    const b = (await c.bots.list({}))[0]!
    const r = await real.deps.systemDb.transaction((tx) => createRoutine(tx, real.deps.env.masterKey, { spaceId: b.spaceId, botId: b.id, name: 'Thật', instruction: 'Xử lý', trigger: { kind: 'webhook' }, createdBy: `user:${uid}` }))
    const { key } = await rotateKey(real.deps, r.id)
    const post = () => real.request(`/hooks/routines/${r.id}`, { method: 'POST', headers: { 'x-aris-key': key }, body: 'dữ liệu' })
    const res = await post()
    expect(res.status).toBe(202)
    const { runId } = await res.json() as { runId: string }
    const [run] = await real.deps.systemDb.select().from(schema.run).where(eq(schema.run.id, runId))
    expect(run).toMatchObject({ tainted: true, taintSource: 'webhook', trigger: 'routine' })
    // API đã kiểm trước đó, nhưng runtime vẫn phải tự từ chối routine vừa tắt.
    await real.deps.systemDb.update(schema.routine).set({ enabled: false }).where(eq(schema.routine.id, r.id))
    await expect(real.deps.runtime.fireRoutine({ routineId: r.id, trigger: 'webhook', payload: 'x' })).rejects.toMatchObject({ code: 'NOT_FOUND', status: 404 })
  } finally { await real.close() }
}, 60_000)
