import { afterAll, beforeAll, expect, test } from 'vitest'
import { eq } from 'drizzle-orm'
import { schema } from '@aris/db'
import { fmtSessionTime, sessionTime } from '../src/new-session.ts'
import { RuntimeError } from '../src/runtime-client.ts'
import type { UserCtx } from '../src/send.ts'
import { rpcClient, runtimeCalls, seedCredential, startTestApi, type TestApi } from './helpers.ts'

type Rpc = ReturnType<typeof rpcClient>
let api: TestApi, minh: Rpc, lan: Rpc, spaceId: string, botId: string, orgId: string, lanId: string

beforeAll(async () => {
  api = await startTestApi()
  minh = rpcClient(api, await api.signUp('minh@anphat.vn', 'Minh Anh'))
  await minh.members.invite({ email: 'lan@anphat.vn', role: 'member' })
  lan = rpcClient(api, await api.signUp('lan@anphat.vn', 'Lan'))
  spaceId = (await minh.spaces.create({ name: 'Kho' })).id
  ;[{ orgId }] = await api.deps.systemDb.select({ orgId: schema.space.orgId }).from(schema.space).where(eq(schema.space.id, spaceId))
  lanId = (await lan.me.get()).user.id
  await api.deps.systemDb.insert(schema.spaceMember).values({ spaceId, userId: lanId, orgId, role: 'member' })
  botId = (await minh.bots.create({ spaceId, name: 'Kho nhập' })).id
  const me = await minh.me.get()
  await seedCredential(api, { id: 'c', orgId: me.org.id, ownerId: me.user.id, models: ['m'] })
  await api.deps.systemDb.update(schema.bot).set({ modelProvider: 'c', modelId: 'm' }).where(eq(schema.bot.id, botId))
})
afterAll(async () => { await api?.close() })

test('newSession gọi runtime với khoá phiên của chính người xem', async () => {
  await minh.threads.newSession({ botId })
  expect(runtimeCalls(api)).toContainEqual(['newSession', botId])
  await lan.threads.newSession({ botId })
  const lanThread = (await lan.threads.history({ botId })).threadId
  expect(runtimeCalls(api).at(-1)).toEqual(['newSession', `${botId}+${lanThread}`])
})

test('runtime báo bận: CONFLICT', async () => {
  const rt = api.deps.runtime as unknown as { newSession: (s: string) => Promise<void> }
  const old = rt.newSession
  rt.newSession = async () => { throw new RuntimeError('BUSY', 'bận', 409) }
  try { await expect(minh.threads.newSession({ botId })).rejects.toMatchObject({ code: 'CONFLICT' }) } finally { rt.newSession = old }
})

test('hội thoại API của người khác hoặc không có: NOT_FOUND', async () => {
  await expect(lan.threads.newSession({ botId, apiThreadId: 'khong-co' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  const own = (await minh.threads.history({ botId })).threadId
  await expect(lan.threads.newSession({ botId, apiThreadId: own })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('context: chưa có phiên thì null; có số đo thì gauge', async () => {
  expect(await minh.threads.context({ botId })).toEqual({ gauge: null, sessionStartedAt: null })
  const { threadId } = await minh.threads.history({ botId })
  const [th] = await api.deps.systemDb.select().from(schema.thread).where(eq(schema.thread.id, threadId))
  await api.deps.systemDb.insert(schema.chatSession).values({ orgId, spaceId: th!.spaceId, threadId, segment: 1, reason: 'first', startedAt: new Date('2026-11-28T02:12:00Z'), lastInputTokens: 83_900, contextWindow: 131_072 })
  expect(await minh.threads.context({ botId })).toEqual({
    gauge: { usedTokens: 83_900, window: 131_072, sessionStartedAt: '2026-11-28T02:12:00.000Z', level: 'warn' }, sessionStartedAt: '2026-11-28T02:12:00.000Z',
  })
  expect(await lan.threads.context({ botId })).toEqual({ gauge: null, sessionStartedAt: null })
})

test('sessionTime: cùng ngày chỉ giờ, khác ngày thêm dd/MM, theo múi giờ', async () => {
  const now = new Date('2026-11-28T08:00:00Z')
  expect(fmtSessionTime('2026-11-28T02:12:00.000Z', 'Asia/Ho_Chi_Minh', now)).toBe('09:12')
  expect(fmtSessionTime('2026-11-27T07:02:00.000Z', 'Asia/Ho_Chi_Minh', now)).toBe('27/11 14:02')
  expect(fmtSessionTime('2026-11-28T02:12:00.000Z', 'UTC', now)).toBe('02:12')
  // Ngày địa phương, không phải ngày UTC: 23:30 UTC hôm trước đã là 06:30 sáng nay ở Hà Nội.
  expect(fmtSessionTime('2026-11-27T23:30:00.000Z', 'Asia/Ho_Chi_Minh', now)).toBe('06:30')
})

test('sessionTime theo múi giờ hồ sơ người dùng, mặc định Asia/Ho_Chi_Minh', async () => {
  const ctx = { deps: api.deps } as unknown as UserCtx
  Object.assign(ctx, { user: { id: lanId } })
  expect(await sessionTime(new Date(Date.now() - 60_000).toISOString(), ctx)).toMatch(/^\d\d:\d\d$/)
  expect(await sessionTime('2020-01-02T07:02:00.000Z', ctx)).toBe('02/01 14:02')
})
