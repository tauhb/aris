import { afterAll, beforeAll, expect, test } from 'vitest'
import { eq } from 'drizzle-orm'
import { appendMessage, schema } from '@aris/db'
import { RuntimeError } from '../src/runtime-client.ts'
import { issueKey, rpcClient, runtimeCalls, seedCredential, startTestApi, type TestApi } from './helpers.ts'

let api: TestApi, a: ReturnType<typeof rpcClient>, cookieA: string
let spaceId: string, otherSpace: string, botId: string, kRead: string, kRun: string, kOther: string, orgId: string

const call = (method: string, path: string, key: string, body?: unknown) =>
  api.request(path, { method, headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })

beforeAll(async () => {
  api = await startTestApi()
  cookieA = await api.signUp('a@anphat.vn', 'Minh Anh'); a = rpcClient(api, cookieA)
  const me = await a.me.get(); orgId = me.org.id
  spaceId = (await a.spaces.create({ name: 'Kế toán' })).id
  otherSpace = (await a.spaces.create({ name: 'Khác' })).id
  await seedCredential(api, { id: 'cred-1', orgId, ownerId: me.user.id, models: ['m-1'] })
  botId = (await a.bots.create({ spaceId, name: 'Tín' })).id
  await a.bots.update({ id: botId, patch: { modelProvider: 'cred-1', modelId: 'm-1' } })
  kRead = await issueKey(api, cookieA, { spaceId, level: 'read' })
  kRun = await issueKey(api, cookieA, { spaceId, level: 'run' })
  kOther = await issueKey(api, cookieA, { spaceId: otherSpace, level: 'run' })
})
afterAll(async () => { await api?.close() })

test('khoá read gọi new-session: 403', async () => {
  const { threadId } = await a.threads.history({ botId })
  expect((await call('POST', `/v1/conversations/${threadId}/new-session`, kRead)).status).toBe(403)
})

test('hội thoại bot của chủ khoá: 200 và runtime nhận khoá phiên; khoá space khác hay id lạ: 404', async () => {
  const { threadId } = await a.threads.history({ botId })
  const r = await call('POST', `/v1/conversations/${threadId}/new-session`, kRun)
  expect(r.status).toBe(200); expect(await r.json()).toEqual({ ok: true })
  expect(runtimeCalls(api)).toContainEqual(['newSession', botId])
  expect((await call('POST', `/v1/conversations/${threadId}/new-session`, kOther)).status).toBe(404)
  expect((await call('POST', '/v1/conversations/khong-co/new-session', kRun)).status).toBe(404)
})

test('hội thoại api của chủ khoá: runtime nhận khoá <bot>+<thread>', async () => {
  const j = await (await call('POST', `/v1/bots/${botId}/runs`, kRun, { input: 'xin chào' })).json()
  expect((await call('POST', `/v1/conversations/${j.conversationId}/new-session`, kRun)).status).toBe(200)
  expect(runtimeCalls(api).at(-1)).toEqual(['newSession', `${botId}+${j.conversationId}`])
})

test('runtime báo bận: 409 busy', async () => {
  const { threadId } = await a.threads.history({ botId })
  const rt = api.deps.runtime as unknown as { newSession: (s: string) => Promise<void> }
  const old = rt.newSession
  rt.newSession = async () => { throw new RuntimeError('BUSY', 'bận', 409) }
  try {
    const r = await call('POST', `/v1/conversations/${threadId}/new-session`, kRun)
    expect(r.status).toBe(409); expect((await r.json()).error.code).toBe('busy')
  } finally { rt.newSession = old }
})

test('conversations và messages có context; tin vạch chia là system "Phiên mới · lý do"', async () => {
  const { threadId } = await a.threads.history({ botId })
  const [th] = await api.deps.systemDb.select().from(schema.thread).where(eq(schema.thread.id, threadId))
  const before = await (await call('GET', '/v1/conversations', kRead)).json()
  expect(before.conversations.find((c: any) => c.id === threadId).context).toBeNull()
  await api.deps.systemDb.insert(schema.chatSession).values({ orgId, spaceId: th!.spaceId, threadId, segment: 1, reason: 'first', startedAt: new Date('2026-11-28T02:12:00Z'), lastInputTokens: 83_900, contextWindow: 131_072 })
  await api.deps.systemDb.transaction((tx) => appendMessage(tx, api.deps.env.masterKey, { threadId, role: 'system', blocks: [{ type: 'card', card: { kind: 'session_divider', reason: 'idle', segment: 2, startedAt: '2026-11-28T09:00:00.000Z' } }] }))
  const gauge = { usedTokens: 83_900, window: 131_072, sessionStartedAt: '2026-11-28T02:12:00.000Z', level: 'warn' }
  const list = await (await call('GET', '/v1/conversations', kRead)).json()
  expect(list.conversations.find((c: any) => c.id === threadId).context).toEqual(gauge)
  const msgs = await (await call('GET', `/v1/conversations/${threadId}/messages`, kRead)).json()
  expect(msgs.context).toEqual(gauge)
  expect(msgs.messages.find((m: any) => m.role === 'system').text).toBe('Phiên mới · nghỉ hơn 6 giờ')
})
