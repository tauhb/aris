// NC23a: threads.fork: thread của chính người gọi, bot CLI bị chặn, tin phải của bot, bận thì CONFLICT.
import { afterAll, beforeAll, expect, test } from 'vitest'
import { eq } from 'drizzle-orm'
import { appendMessage, privateSessionKey, schema } from '@aris/db'
import { RuntimeError } from '../src/runtime-client.ts'
import { rpcClient, runtimeCalls, seedCredential, startTestApi, type TestApi } from './helpers.ts'

type Rpc = ReturnType<typeof rpcClient>
let api: TestApi, minh: Rpc, lan: Rpc, spaceId: string, botId: string, cliBotId: string, orgId: string, lanId: string
let minhThread: string, botMsg: string, userMsg: string, lanBotMsg: string

const post = (threadId: string, role: 'user' | 'bot', text: string, authorId?: string) =>
  api.deps.systemDb.transaction((tx) => appendMessage(tx, api.deps.env.masterKey, { threadId, role, blocks: [{ type: 'text', text }], ...(authorId ? { authorId } : {}) })).then((m) => m.id)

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
  cliBotId = (await minh.bots.create({ spaceId, name: 'Kho CLI' })).id
  const me = await minh.me.get()
  await seedCredential(api, { id: 'c', orgId: me.org.id, ownerId: me.user.id, models: ['m'] })
  await api.deps.systemDb.update(schema.bot).set({ modelProvider: 'c', modelId: 'm' }).where(eq(schema.bot.id, botId))
  await api.deps.systemDb.update(schema.bot).set({ engine: 'agent', agent: 'codex', agentModel: 'gpt-5' }).where(eq(schema.bot.id, cliBotId))
  minhThread = (await minh.threads.history({ botId })).threadId
  userMsg = await post(minhThread, 'user', 'Hỏi gì đó', me.user.id)
  botMsg = await post(minhThread, 'bot', 'Trả lời gì đó')
  const lanThread = (await lan.threads.history({ botId })).threadId
  lanBotMsg = await post(lanThread, 'bot', 'Trả lời cho Lan')
})
afterAll(async () => { await api?.close() })

test('fork gọi runtime với khoá phiên của chính người xem và đúng tin', async () => {
  await expect(minh.threads.fork({ botId, messageId: botMsg })).resolves.toEqual({ ok: true })
  expect(runtimeCalls(api)).toContainEqual(['fork', botId, { messageId: botMsg }])
  const [th] = await api.deps.systemDb.select().from(schema.thread).where(eq(schema.thread.id, (await lan.threads.history({ botId })).threadId))
  await lan.threads.fork({ botId, messageId: lanBotMsg })
  const [b] = await api.deps.systemDb.select().from(schema.bot).where(eq(schema.bot.id, botId))
  expect(runtimeCalls(api).at(-1)).toEqual(['fork', privateSessionKey(th!, b!), { messageId: lanBotMsg }])
})

test('tin của thread người khác: NOT_FOUND', async () => {
  await expect(lan.threads.fork({ botId, messageId: botMsg })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('tin của người, tin không có: NOT_FOUND', async () => {
  await expect(minh.threads.fork({ botId, messageId: userMsg })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  await expect(minh.threads.fork({ botId, messageId: 'khong-co' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
})

test('bot CLI: FORBIDDEN', async () => {
  await expect(minh.threads.fork({ botId: cliBotId, messageId: botMsg })).rejects.toMatchObject({ code: 'FORBIDDEN' })
})

test('runtime báo bận: CONFLICT đúng câu', async () => {
  const rt = api.deps.runtime as unknown as { fork: (s: string, p: { messageId: string }) => Promise<void> }
  const old = rt.fork
  rt.fork = async () => { throw new RuntimeError('BUSY', 'bận', 409) }
  try { await expect(minh.threads.fork({ botId, messageId: botMsg })).rejects.toMatchObject({ code: 'CONFLICT', message: 'Bot đang làm. Dừng hoặc chờ xong rồi rẽ nhánh' }) } finally { rt.fork = old }
})

test('bot đã lưu trữ: PRECONDITION_FAILED như khi gửi tin', async () => {
  const id = (await minh.bots.create({ spaceId, name: 'Kho cũ' })).id
  await api.deps.systemDb.update(schema.bot).set({ archivedAt: new Date() }).where(eq(schema.bot.id, id))
  await expect(minh.threads.fork({ botId: id, messageId: botMsg })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED', message: 'Bot đang lưu trữ, khôi phục trong Cài đặt → Đã lưu trữ.' })
})
