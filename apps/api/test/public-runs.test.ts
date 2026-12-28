import { afterAll, beforeAll, expect, test } from 'vitest'
import { desc, eq } from 'drizzle-orm'
import { SseParser } from '@aris/contracts/public-api'
import { appendEvent, appendMessage, schema } from '@aris/db'
import { issueKey, rpcClient, seedCredential, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, a: ReturnType<typeof rpcClient>, cookieA: string
let spaceId: string, otherSpace: string, botId: string, otherBot: string, kRead: string, kRun: string, kRunOther: string

const call = (method: string, path: string, key: string, body?: unknown, headers: Record<string, string> = {}) =>
  api.request(path, { method, headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined })

async function finish(runId: string, threadId: string, text: string) {
  const master = api.deps.env.masterKey
  await api.deps.systemDb.transaction(async (tx) => {
    await appendEvent(tx, master, { threadId, runId, event: { type: 'thread.progress', runId, delta: text } })
    const m = await appendMessage(tx, master, { threadId, role: 'bot', blocks: [{ type: 'text', text }], runId })
    await appendEvent(tx, master, { threadId, runId, event: { type: 'thread.message.created', message: m } })
    await tx.update(schema.run).set({ status: 'completed', endedAt: new Date() }).where(eq(schema.run.id, runId))
    await appendEvent(tx, master, { threadId, runId, event: { type: 'run.completed', runId } })
  })
}

beforeAll(async () => {
  api = await startTestApi()
  cookieA = await api.signUp('a@anphat.vn', 'Minh Anh'); a = rpcClient(api, cookieA)
  const me = await a.me.get()
  spaceId = (await a.spaces.create({ name: 'Kế toán' })).id
  otherSpace = (await a.spaces.create({ name: 'Khác' })).id
  await seedCredential(api, { id: 'cred-1', orgId: me.org.id, ownerId: me.user.id, models: ['m-1'] })
  botId = (await a.bots.create({ spaceId, name: 'Tín' })).id
  otherBot = (await a.bots.create({ spaceId: otherSpace, name: 'Ngoài' })).id
  for (const id of [botId, otherBot]) await a.bots.update({ id, patch: { modelProvider: 'cred-1', modelId: 'm-1' } })
  kRead = await issueKey(api, cookieA, { spaceId, level: 'read' })
  kRun = await issueKey(api, cookieA, { spaceId, level: 'run' })
  kRunOther = await issueKey(api, cookieA, { spaceId: otherSpace, level: 'run' })
})
afterAll(async () => { await api?.close() })

test('khoá read không chạy được (403); bot space khác là 404; thân sai là 400', async () => {
  expect((await call('POST', `/v1/bots/${botId}/runs`, kRead, { input: 'x' })).status).toBe(403)
  expect((await call('POST', `/v1/bots/${otherBot}/runs`, kRun, { input: 'x' })).status).toBe(404)
  expect((await call('POST', `/v1/bots/${botId}/runs`, kRunOther, { input: 'x' })).status).toBe(404)
  const bad = await call('POST', `/v1/bots/${botId}/runs`, kRun, { input: '' })
  expect(bad.status).toBe(400); expect((await bad.json()).error.code).toBe('bad_request')
})

test('202 mở hội thoại mới; gửi lại conversationId thì nói tiếp; run có api_key_id; clientNonce chống trùng', async () => {
  const r1 = await call('POST', `/v1/bots/${botId}/runs`, kRun, { input: 'Báo giá đơn #1', clientNonce: 'c1' })
  expect(r1.status).toBe(202)
  const j1 = await r1.json()
  expect(j1).toMatchObject({ status: 'queued' })
  const [run] = await api.deps.systemDb.select().from(schema.run).where(eq(schema.run.id, j1.runId))
  expect(run!.apiKeyId).not.toBeNull(); expect(run!.trigger).toBe('api')
  const dup = await (await call('POST', `/v1/bots/${botId}/runs`, kRun, { input: 'Báo giá đơn #1', conversationId: j1.conversationId, clientNonce: 'c1' })).json()
  expect(dup.runId).toBe(j1.runId)
  const r2 = await (await call('POST', `/v1/bots/${botId}/runs`, kRun, { input: 'Thêm 10 áo', conversationId: j1.conversationId })).json()
  expect(r2.conversationId).toBe(j1.conversationId)
  const r3 = await (await call('POST', `/v1/bots/${botId}/runs`, kRun, { input: 'Đơn khác' })).json()
  expect(r3.conversationId).not.toBe(j1.conversationId)
})

test('conversationId không phải thread api của mình thì 404', async () => {
  const h = await a.threads.history({ botId })
  expect((await call('POST', `/v1/bots/${botId}/runs`, kRun, { input: 'x', conversationId: h.threadId })).status).toBe(404)
})

test('GET /v1/runs/:id?wait trả ngay khi xong; hết giờ trả trạng thái hiện tại', async () => {
  const j = await (await call('POST', `/v1/bots/${botId}/runs`, kRun, { input: 'chờ thử' })).json()
  const t0 = Date.now()
  const s0 = await (await call('GET', `/v1/runs/${j.runId}?wait=1`, kRead)).json()
  expect(s0.status).toBe('queued'); expect(Date.now() - t0).toBeGreaterThanOrEqual(900)
  const waiting = call('GET', `/v1/runs/${j.runId}?wait=30`, kRead)
  await new Promise((r) => setTimeout(r, 300))
  await finish(j.runId, j.conversationId, 'Xong rồi anh')
  const s1 = await (await waiting).json()
  expect(s1).toMatchObject({ status: 'completed', output: 'Xong rồi anh' })
  expect((await call('GET', `/v1/runs/${j.runId}`, kRunOther)).status).toBe(404)
})

test('POST runs với Accept SSE: stream đúng lượt rồi đóng', async () => {
  const res = await call('POST', `/v1/bots/${botId}/runs`, kRun, { input: 'stream' }, { accept: 'text/event-stream' })
  expect(res.headers.get('content-type')).toContain('text/event-stream')
  const reader = res.body!.getReader(); const p = new SseParser(); const got: string[] = []
  const dec = new TextDecoder()
  // Lượt api mới nhất là lượt vừa tạo (POST đã ghi lượt trước khi trả stream).
  const [last] = await api.deps.systemDb.select().from(schema.run).where(eq(schema.run.trigger, 'api')).orderBy(desc(schema.run.createdAt)).limit(1)
  await finish(last!.id, last!.threadId, 'Chào')
  for (;;) { const { value, done } = await reader.read(); if (done) break; for (const e of p.push(dec.decode(value))) got.push(e.event) }
  expect(got).toEqual(['message.delta', 'message.completed', 'run.completed'])
})

test('SSE hội thoại đọc tiếp bằng Last-Event-ID; stop ngắt lượt', async () => {
  const j = await (await call('POST', `/v1/bots/${botId}/runs`, kRun, { input: 'tiếp' })).json()
  await finish(j.runId, j.conversationId, 'Một')
  const ac = new AbortController()
  const res = await api.request(`/v1/conversations/${j.conversationId}/events`, { headers: { authorization: `Bearer ${kRun}`, 'last-event-id': '0' }, signal: ac.signal })
  const reader = res.body!.getReader(); const p = new SseParser(); const ids: number[] = []
  const dec = new TextDecoder()
  while (ids.length < 3) { const { value } = await reader.read(); for (const e of p.push(dec.decode(value))) ids.push(e.id!) }
  ac.abort()
  const res2 = await api.request(`/v1/conversations/${j.conversationId}/events`, { headers: { authorization: `Bearer ${kRun}`, 'last-event-id': String(ids[1]) } })
  const r2 = res2.body!.getReader(); const p2 = new SseParser()
  const { value } = await r2.read(); const first = p2.push(dec.decode(value))[0]!
  expect(first.id).toBe(ids[2]); await r2.cancel()
  const j2 = await (await call('POST', `/v1/bots/${botId}/runs`, kRun, { input: 'dừng' })).json()
  await api.deps.systemDb.update(schema.run).set({ status: 'queued' }).where(eq(schema.run.id, j2.runId))
  expect(await (await call('POST', `/v1/runs/${j2.runId}/stop`, kRun)).json()).toEqual({ stopped: true })
  expect((await call('POST', `/v1/runs/${j2.runId}/stop`, kRead)).status).toBe(403)
})

test('lượt ở chat web chính của chủ khoá: GET và stop đều 404 (khoá chỉ thấy thread api của mình)', async () => {
  const main = await a.threads.send({ botId, text: 'chat chính', clientNonce: 'web-1' })
  expect((await call('GET', `/v1/runs/${main.runId}`, kRun)).status).toBe(404)
  expect((await call('POST', `/v1/runs/${main.runId}/stop`, kRun)).status).toBe(404)
  const [run] = await api.deps.systemDb.select().from(schema.run).where(eq(schema.run.id, main.runId))
  expect(run!.status).not.toBe('cancelled')
})

test('stop lượt đã kết thúc trả stopped:false và không huỷ lượt mới hơn cùng hội thoại', async () => {
  const j1 = await (await call('POST', `/v1/bots/${botId}/runs`, kRun, { input: 'cũ' })).json()
  await finish(j1.runId, j1.conversationId, 'Xong')
  const j2 = await (await call('POST', `/v1/bots/${botId}/runs`, kRun, { input: 'mới', conversationId: j1.conversationId })).json()
  expect(await (await call('POST', `/v1/runs/${j1.runId}/stop`, kRun)).json()).toEqual({ stopped: false })
  const [r2] = await api.deps.systemDb.select().from(schema.run).where(eq(schema.run.id, j2.runId))
  expect(r2!.status).not.toBe('cancelled')
})

test('lượt thứ 31 trong một phút của một khoá: 429 rate_limited kèm retry-after', async () => {
  const k = await issueKey(api, cookieA, { spaceId, level: 'run' })
  for (let i = 0; i < 30; i++) expect((await call('POST', `/v1/bots/${botId}/runs`, k, { input: `l${i}` })).status).toBe(202)
  const res = await call('POST', `/v1/bots/${botId}/runs`, k, { input: 'l31' })
  expect(res.status).toBe(429)
  expect(Number(res.headers.get('retry-after'))).toBeGreaterThanOrEqual(1)
  expect((await res.json()).error.code).toBe('rate_limited')
}, 60_000)

test('SSE hội thoại của thread api người khác trong cùng space: 404', async () => {
  await a.members.invite({ email: 'bao@anphat.vn', role: 'member' })
  const cookieBao = await api.signUp('bao@anphat.vn', 'Bảo')
  const bao = rpcClient(api, cookieBao)
  await a.spaces.addMembers({ spaceId, userIds: [(await bao.me.get()).user.id], role: 'member' })
  const kBao = await issueKey(api, cookieBao, { spaceId, level: 'run' })
  const j = await (await call('POST', `/v1/bots/${botId}/runs`, kRun, { input: 'riêng của anh Minh' })).json()
  expect((await call('GET', `/v1/conversations/${j.conversationId}/events`, kBao)).status).toBe(404)
  expect((await call('GET', `/v1/runs/${j.runId}`, kBao)).status).toBe(404)
})

test('clientNonce chống trùng cả ở lần gọi đầu (chưa có conversationId): cùng runId, cùng hội thoại, một thread', async () => {
  const nonce = `dau-${Date.now()}`
  const j1 = await (await call('POST', `/v1/bots/${botId}/runs`, kRun, { input: 'Gọi lần đầu', clientNonce: nonce })).json()
  const j2 = await (await call('POST', `/v1/bots/${botId}/runs`, kRun, { input: 'Gọi lần đầu', clientNonce: nonce })).json()
  expect(j2.runId).toBe(j1.runId); expect(j2.conversationId).toBe(j1.conversationId)
  const msgs = await api.deps.systemDb.select().from(schema.message).where(eq(schema.message.clientNonce, nonce))
  expect(new Set(msgs.map((m) => m.threadId)).size).toBe(1)
})

test('startRun lỗi sau khi tạo thread mới: xoá thread trống, không để hội thoại rỗng ở "Từ API"', async () => {
  const noModel = (await a.bots.create({ spaceId, name: 'Không model' })).id
  const before = (await api.deps.systemDb.select().from(schema.thread).where(eq(schema.thread.botId, noModel))).length
  const r = await call('POST', `/v1/bots/${noModel}/runs`, kRun, { input: 'x' })
  expect(r.status).toBeGreaterThanOrEqual(400)
  expect((await api.deps.systemDb.select().from(schema.thread).where(eq(schema.thread.botId, noModel))).length).toBe(before)
})

test('thân quá 5 MB: 413 với phong bì too_large', async () => {
  const r = await call('POST', `/v1/bots/${botId}/runs`, kRun, { input: 'a'.repeat(5 * 1024 * 1024 + 10) })
  expect(r.status).toBe(413); expect((await r.json()).error.code).toBe('too_large')
})

test('GET /api/cli/aris.mjs kèm header x-aris-cli-version', async () => {
  const r = await api.request('/api/cli/aris.mjs')
  if (r.status === 200) expect(r.headers.get('x-aris-cli-version')).toBeTruthy()
  else expect(r.status).toBe(404)
})
