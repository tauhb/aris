// NC23a: skills.draftFromMessage: thread của chính người gọi, gọi runtime, không lưu gì.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { eq } from 'drizzle-orm'
import { appendMessage, schema } from '@aris/db'
import { rpcClient, runtimeCalls, startTestApi, type TestApi } from './helpers.ts'

type Rpc = ReturnType<typeof rpcClient>
let api: TestApi, minh: Rpc, lan: Rpc, spaceId: string, botId: string, minhMsg: string, orgId: string
const post = (threadId: string, text: string) =>
  api.deps.systemDb.transaction((tx) => appendMessage(tx, api.deps.env.masterKey, { threadId, role: 'bot', blocks: [{ type: 'text', text }] })).then((m) => m.id)

beforeAll(async () => {
  api = await startTestApi()
  minh = rpcClient(api, await api.signUp('minh@anphat.vn', 'Minh Anh'))
  await minh.members.invite({ email: 'lan@anphat.vn', role: 'member' })
  lan = rpcClient(api, await api.signUp('lan@anphat.vn', 'Lan'))
  spaceId = (await minh.spaces.create({ name: 'Kho' })).id
  ;[{ orgId }] = await api.deps.systemDb.select({ orgId: schema.space.orgId }).from(schema.space).where(eq(schema.space.id, spaceId))
  const lanId = (await lan.me.get()).user.id
  await api.deps.systemDb.insert(schema.spaceMember).values({ spaceId, userId: lanId, orgId, role: 'member' })
  botId = (await minh.bots.create({ spaceId, name: 'Kho nhập' })).id
  minhMsg = await post((await minh.threads.history({ botId })).threadId, 'Đã làm xong báo cáo')
  await lan.threads.history({ botId })
})
afterAll(async () => { await api?.close() })

test('trả nháp từ runtime, truyền đúng thread và người gọi', async () => {
  const r = await minh.skills.draftFromMessage({ botId, messageId: minhMsg })
  expect(r.source).toBe('helper'); expect(r.draft.name).toBe('bao-cao-doanh-thu')
  const call = runtimeCalls(api).find((c) => c[0] === 'skillDraft')!
  expect(call[1]).toMatchObject({ orgId, spaceId, botId, messageId: minhMsg })
})

test('tin của thread người khác: NOT_FOUND', async () => {
  await expect(lan.skills.draftFromMessage({ botId, messageId: minhMsg })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('tin không có: NOT_FOUND', async () => {
  await expect(minh.skills.draftFromMessage({ botId, messageId: 'khong-co' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('bot đã lưu trữ: PRECONDITION_FAILED', async () => {
  await api.deps.systemDb.update(schema.bot).set({ archivedAt: new Date() }).where(eq(schema.bot.id, botId))
  await expect(minh.skills.draftFromMessage({ botId, messageId: minhMsg })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' })
  await api.deps.systemDb.update(schema.bot).set({ archivedAt: null }).where(eq(schema.bot.id, botId))
})
